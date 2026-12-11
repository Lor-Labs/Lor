import { and, db, eq, gt, isNull, lt, or, schema, sql } from "@repo/db"
import type { Computer } from "@repo/db/schema"
import type { SandboxUsageBucket } from "../sandbox/blaxel-usage"
import { orgoHourlyUsd } from "./orgo"

// What an agent's computer costs a team (reference/agent-computer.md): the
// seconds its sandbox was active, from Blaxel's billing like any sandbox,
// under the sandbox's name `agc-<computer id>`. `computer_usage` keeps the
// stretches Lor counts it awake: the workspace each computer charges, and
// which of its hours are charged (chargeSandboxUsage).

export const COMPUTER_USAGE_PREFIX = "agc-"

export const computerOfUsageName = (name: string) =>
  name.startsWith(COMPUTER_USAGE_PREFIX)
    ? name.slice(COMPUTER_USAGE_PREFIX.length)
    : null

// The computer is usable from now on. A no-op when a stretch is already
// open, so every slow start may call it.
export async function openComputerUsage(
  computer: Pick<Computer, "id" | "memoryGb" | "provider">,
  workspaceId: string,
  // The transaction that marks the computer running.
  executor: Pick<typeof db, "insert"> = db
): Promise<void> {
  await executor
    .insert(schema.computerUsage)
    .values({
      computerId: computer.id,
      workspaceId,
      memoryGb: computer.memoryGb,
      provider: computer.provider,
    })
    .onConflictDoNothing()
}

// The computer stopped at `at`. A no-op when no stretch is open.
export async function closeComputerUsage(
  computerId: string,
  at: Date,
  executor: Pick<typeof db, "update"> = db
): Promise<void> {
  await executor
    .update(schema.computerUsage)
    .set({
      stoppedAt: sql`greatest(${schema.computerUsage.startedAt}, ${at.toISOString()}::timestamp)`,
    })
    .where(
      and(
        eq(schema.computerUsage.computerId, computerId),
        isNull(schema.computerUsage.stoppedAt)
      )
    )
}

const HOUR_MS = 3_600_000
const ORGO_USAGE_PREFIX = "cmp-"

// Orgo's hours, counted by Lor as before the move to Blaxel (2026-12-09):
// those still unsettled when the new worker took over are charged by it, under
// the same `cmp-` keys, so none is missed or charged twice. Each stretch says
// which provider ran it. Remove once no Orgo computer is left and six hours
// have passed.
export async function orgoComputerUsage(
  start: Date,
  end: Date
): Promise<SandboxUsageBucket[]> {
  const stretches = await db
    .select({
      computerId: schema.computerUsage.computerId,
      memoryGb: schema.computerUsage.memoryGb,
      startedAt: schema.computerUsage.startedAt,
      stoppedAt: schema.computerUsage.stoppedAt,
    })
    .from(schema.computerUsage)
    .where(
      and(
        lt(schema.computerUsage.startedAt, end),
        or(
          isNull(schema.computerUsage.stoppedAt),
          gt(schema.computerUsage.stoppedAt, start)
        ),
        eq(schema.computerUsage.provider, "orgo")
      )
    )
  const now = Date.now()
  const buckets = new Map<string, SandboxUsageBucket>()
  for (const stretch of stretches) {
    const from = stretch.startedAt.getTime()
    const to = stretch.stoppedAt?.getTime() ?? now
    for (let hour = start.getTime(); hour < end.getTime(); hour += HOUR_MS) {
      const seconds =
        (Math.min(to, hour + HOUR_MS) - Math.max(from, hour)) / 1000
      if (seconds <= 0) continue
      const key = `${stretch.computerId}:${hour}`
      const bucket = buckets.get(key) ?? {
        sandboxName: `${ORGO_USAGE_PREFIX}${stretch.computerId}`,
        hourStart: new Date(hour),
        usageGbs: 0,
        costUsd: 0,
      }
      bucket.usageGbs += seconds * stretch.memoryGb
      bucket.costUsd += (seconds / 3600) * orgoHourlyUsd(stretch.memoryGb)
      buckets.set(key, bucket)
    }
  }
  return [...buckets.values()]
}
