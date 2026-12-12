import {
  blockedSandboxes,
  blockedWorkspaces,
  chargeSandboxUsage,
} from "@repo/billing"
import { awakeComputers, stopBlockedComputers } from "@repo/lor/agent-computer"
import { stopBlockedSandboxes } from "@repo/lor/beta-compute"
import { boatSandboxUsage, deleteIdleBoatSandboxes } from "@repo/lor/boat"
import {
  computerOfUsageName,
  orgoComputerUsage,
} from "@repo/lor/computer-usage"
import { deleteUnusedPrebuilds } from "@repo/lor/prebuilds"
import { blaxelSandboxUsage } from "@repo/lor/sandbox-usage"
import {
  deleteIdleSpritesSandboxes,
  spritesSandboxUsage,
} from "@repo/lor/sprites"
import { logger } from "@/lib/logger"

export const SANDBOX_STOP_SWEEP_EVERY_MS = 5 * 60 * 1000
export const SANDBOX_CHARGE_EVERY_MS = 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
// Blaxel's billing data lags a few minutes, so an hour is charged once it
// has been closed this long. Two hours back gives each hour one retry.
const SETTLE_MS = 30 * 60 * 1000
const CHARGE_HOURS = 2
// Orgo's hours were counted by Lor, so a failed read is not a late one: each
// is charged again on this many later runs, as before the move to Blaxel.
const ORGO_CHARGE_HOURS = 6

// Hourly compute from Blaxel's Billing API (agents' computers included, as
// `agc-` sandboxes), Boat's per sandbox usage for those that went there
// when Blaxel was full, and Fly's for code sessions on Sprites. A Boat or
// Sprites failure never holds up Blaxel's charges: its hours are charged on
// a later run (each hour has a retry, and charges are idempotent).
async function sandboxesUsage(start: Date, end: Date) {
  const [blaxel, boat, sprites] = await Promise.all([
    blaxelSandboxUsage(start, end),
    boatSandboxUsage(start, end).catch((err: unknown) => {
      logger.error({ err }, "Boat sandbox usage failed; the next run retries")
      return []
    }),
    spritesSandboxUsage(start, end).catch((err: unknown) => {
      logger.error({ err }, "Sprites usage failed; the next run retries")
      return []
    }),
  ])
  return [...blaxel, ...boat, ...sprites]
}

// Every 5 minutes: beta teams out of credits, expired or halted get the
// sandboxes active this hour and their agents' computers that are awake
// stopped. The two are apart: computers are listed from their table, so
// Blaxel's billing failing (or BL_ACCOUNT_ID unset) or a sandbox stop
// failing never leaves a blocked team's computers awake, and the failure
// still reaches the job.
export async function sweepBlockedSandboxes() {
  const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS
  const start = new Date(thisHour)
  const end = new Date(thisHour + HOUR_MS)
  const [sandboxes, computers] = await Promise.allSettled([
    sandboxesUsage(start, end)
      .then(blockedSandboxes)
      // A computer only has Lor's commands ended, never its desktop.
      .then((blocked) =>
        stopBlockedSandboxes(
          blocked.filter((b) => !computerOfUsageName(b.sandboxName))
        )
      ),
    awakeComputers().then(async (awake) => {
      const blocked = await blockedWorkspaces(awake.map((c) => c.workspaceId))
      await stopBlockedComputers(
        awake.filter((c) => blocked.has(c.workspaceId)).map((c) => c.id)
      )
    }),
  ])
  if (sandboxes.status === "rejected") throw sandboxes.reason
  if (computers.status === "rejected") throw computers.reason
}

// Hourly: charge closed sandbox-hours to the credit pool, and delete Boat
// sandboxes and code session Sprites idle past their TTL (Blaxel deletes
// its own).
export async function chargeClosedSandboxHours() {
  const settledBefore = Math.floor((Date.now() - SETTLE_MS) / HOUR_MS) * HOUR_MS
  const end = new Date(settledBefore)
  const [sandboxes, orgo] = await Promise.all([
    sandboxesUsage(new Date(settledBefore - CHARGE_HOURS * HOUR_MS), end),
    orgoComputerUsage(
      new Date(settledBefore - ORGO_CHARGE_HOURS * HOUR_MS),
      end
    ).catch((err: unknown) => {
      logger.error({ err }, "Orgo computer usage failed; the next run retries")
      return []
    }),
  ])
  await chargeSandboxUsage([...sandboxes, ...orgo])
  await deleteIdleBoatSandboxes().catch((err: unknown) =>
    logger.error({ err }, "Deleting idle Boat sandboxes failed")
  )
  await deleteIdleSpritesSandboxes().catch((err: unknown) =>
    logger.error({ err }, "Deleting idle Sprites failed")
  )
  await deleteUnusedPrebuilds().catch((err: unknown) =>
    logger.error({ err }, "Deleting unused prebuilds failed")
  )
}
