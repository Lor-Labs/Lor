import { db, inArray, schema } from "@repo/db"
import {
  assertBetaSandbox,
  getBetaExemption,
} from "@repo/db/queries/beta-access"
import { createLogger } from "@repo/logger"
import { trackSandboxUsage } from "./autumn"
import { isBetaWorkspace } from "./beta-credits"

const logger = createLogger("billing")

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type SandboxUsage = {
  sandboxName: string
  hourStart: Date
  usageGbs: number
  costUsd: number
  // Set for providers after Blaxel and Boat (`sprites`), whose charge keys
  // name it: a session that used two providers in one hour is charged for
  // both. Unset keeps the keys Blaxel's hours were charged under.
  provider?: string
}

// Session sandboxes are `ses-<session id>`, voice calls `call-<call id>`,
// and an agent's computer is `agc-<computer id>` (`cmp-` for the hours Lor
// counted on Orgo): its workspace comes from `computer_usage`, which
// outlives the computer's row.
async function sandboxWorkspaces(names: string[]) {
  const ids = (prefix: string) =>
    names
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length))
      .filter((id) => UUID.test(id))
  const sessionIds = ids("ses-")
  const callIds = ids("call-")
  const runIds = ids("run-")
  const computerIds = [...ids("agc-"), ...ids("cmp-")]
  const sessions = sessionIds.length
    ? await db
        .select({
          id: schema.agentSession.id,
          workspaceId: schema.agentSession.workspaceId,
        })
        .from(schema.agentSession)
        .where(inArray(schema.agentSession.id, sessionIds))
    : []
  const calls = callIds.length
    ? await db
        .select({
          id: schema.voiceSession.id,
          workspaceId: schema.voiceSession.workspaceId,
        })
        .from(schema.voiceSession)
        .where(inArray(schema.voiceSession.id, callIds))
    : []
  const runs = runIds.length
    ? await db
        .select({
          id: schema.agentRun.id,
          workspaceId: schema.agentRun.workspaceId,
        })
        .from(schema.agentRun)
        .where(inArray(schema.agentRun.id, runIds))
    : []
  const computers = computerIds.length
    ? await db
        .selectDistinct({
          id: schema.computerUsage.computerId,
          workspaceId: schema.computerUsage.workspaceId,
        })
        .from(schema.computerUsage)
        .where(inArray(schema.computerUsage.computerId, computerIds))
    : []
  return new Map<string, string>([
    ...computers.map((c): [string, string] => [`agc-${c.id}`, c.workspaceId]),
    ...computers.map((c): [string, string] => [`cmp-${c.id}`, c.workspaceId]),
    ...runs.map((r): [string, string] => [`run-${r.id}`, r.workspaceId]),
    ...sessions.map((s): [string, string] => [`ses-${s.id}`, s.workspaceId]),
    ...calls.map((c): [string, string] => [`call-${c.id}`, c.workspaceId]),
  ])
}

const HOUR_MS = 3_600_000

// Which hours of an agent's computer (`agc-`) are charged: those a
// `computer_usage` stretch overlaps, except the hour its machine was made.
// Blaxel reports one total per sandbox and hour, so setup before its first
// use (made ahead, or made by that use) can't be told from the use in the
// same hour: that hour is left uncharged rather than charge the setup.
async function computerHours(names: string[]) {
  const ids = names
    .filter((name) => name.startsWith("agc-"))
    .map((name) => name.slice(4))
    .filter((id) => UUID.test(id))
  const [stretches, made] = ids.length
    ? await Promise.all([
        db
          .select({
            computerId: schema.computerUsage.computerId,
            startedAt: schema.computerUsage.startedAt,
            stoppedAt: schema.computerUsage.stoppedAt,
          })
          .from(schema.computerUsage)
          .where(inArray(schema.computerUsage.computerId, ids)),
        db
          .select({
            id: schema.computer.id,
            createdAt: schema.computer.createdAt,
          })
          .from(schema.computer)
          .where(inArray(schema.computer.id, ids)),
      ])
    : [[], []]
  const madeAt = new Map(made.map((row) => [row.id, row.createdAt.getTime()]))
  return (name: string, hourStart: Date) => {
    if (!name.startsWith("agc-")) return true
    const id = name.slice(4)
    const from = hourStart.getTime()
    const to = from + HOUR_MS
    const createdAt = madeAt.get(id)
    if (createdAt !== undefined && createdAt >= from && createdAt < to) {
      return false
    }
    return stretches.some(
      (s) =>
        s.computerId === id &&
        s.startedAt.getTime() < to &&
        (!s.stoppedAt || s.stoppedAt.getTime() > from)
    )
  }
}

// Charges closed sandbox-hours to the workspace's shared credit pool: each
// hour's final GB-hours go to Autumn once, whose credit system prices them
// (autumn.config.ts). Usage history lives in Autumn and the provider's
// billing data; the Autumn key names the sandbox-hour, so a repeat is
// rejected (409) instead of charged twice. Beta-mode debits cap at the
// balance (no customer debt).
export async function chargeSandboxUsage(buckets: SandboxUsage[]) {
  const names = [...new Set(buckets.map((b) => b.sandboxName))]
  const [workspaces, charged] = await Promise.all([
    sandboxWorkspaces(names),
    computerHours(names),
  ])
  const beta = new Map<string, boolean>()
  const exemptions = new Map<
    string,
    Awaited<ReturnType<typeof getBetaExemption>>
  >()
  for (const bucket of buckets) {
    const workspaceId = workspaces.get(bucket.sandboxName)
    if (!workspaceId || !charged(bucket.sandboxName, bucket.hourStart)) {
      continue
    }
    // Internal workspaces run sandboxes free: an hour that overlaps the
    // exemption is skipped, even when it is read again after removal.
    if (!exemptions.has(workspaceId))
      exemptions.set(workspaceId, await getBetaExemption(workspaceId))
    const exemption = exemptions.get(workspaceId)
    const hourEnd = new Date(bucket.hourStart.getTime() + HOUR_MS)
    if (
      exemption &&
      exemption.createdAt < hourEnd &&
      (!exemption.endedAt || exemption.endedAt > bucket.hourStart)
    )
      continue
    if (!beta.has(workspaceId))
      beta.set(workspaceId, await isBetaWorkspace(workspaceId))
    const status = await trackSandboxUsage(
      workspaceId,
      bucket.usageGbs / 3600,
      `sandbox:${bucket.provider ? `${bucket.provider}:` : ""}${bucket.sandboxName}:${bucket.hourStart.toISOString()}`,
      beta.get(workspaceId) ? "cap" : "overflow"
    )
    if (status === "fail_open")
      logger.error(
        { sandbox: bucket.sandboxName, hour: bucket.hourStart },
        "Sandbox usage charge failed; the next hourly run retries"
      )
  }
}

// The beta workspaces among these that may no longer run a sandbox or a
// computer (expired, out of credits or halted).
export async function blockedWorkspaces(
  workspaceIds: string[]
): Promise<Set<string>> {
  const blocked = new Set<string>()
  for (const workspaceId of new Set(workspaceIds)) {
    if (
      (await isBetaWorkspace(workspaceId)) &&
      (await assertBetaSandbox(workspaceId).then(
        () => false,
        () => true
      ))
    )
      blocked.add(workspaceId)
  }
  return blocked
}

// Sandboxes running this hour in beta workspaces that may no longer use
// one, for the caller to stop.
export async function blockedSandboxes(buckets: SandboxUsage[]) {
  const workspaces = await sandboxWorkspaces([
    ...new Set(buckets.map((b) => b.sandboxName)),
  ])
  const blocked = await blockedWorkspaces([...workspaces.values()])
  const toStop: { sandboxName: string; workspaceId: string }[] = []
  for (const bucket of buckets) {
    const workspaceId = workspaces.get(bucket.sandboxName)
    if (workspaceId && blocked.has(workspaceId))
      toStop.push({ sandboxName: bucket.sandboxName, workspaceId })
  }
  return toStop
}
