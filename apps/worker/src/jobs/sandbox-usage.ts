import { blockedSandboxes, chargeSandboxUsage } from "@repo/billing"
import { stopBlockedComputers } from "@repo/lor/agent-computer"
import { stopBlockedSandboxes } from "@repo/lor/beta-compute"
import { boatSandboxUsage, deleteIdleBoatSandboxes } from "@repo/lor/boat"
import { computerOfUsageName } from "@repo/lor/computer-usage"
import { blaxelSandboxUsage } from "@repo/lor/sandbox-usage"
import { logger } from "@/lib/logger"

export const SANDBOX_STOP_SWEEP_EVERY_MS = 5 * 60 * 1000
export const SANDBOX_CHARGE_EVERY_MS = 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
// Blaxel's billing data lags a few minutes, so an hour is charged once it
// has been closed this long. Two hours back gives each hour one retry.
const SETTLE_MS = 30 * 60 * 1000
const CHARGE_HOURS = 2

// Hourly compute from Blaxel's Billing API (agents' computers included, as
// `agc-` sandboxes) and Boat's per sandbox usage for those that went there
// when Blaxel was full. A Boat failure never holds up Blaxel's charges: its hours are
// charged on a later run (each hour has a retry, and charges are idempotent).
async function sandboxesUsage(start: Date, end: Date) {
  const [blaxel, boat] = await Promise.all([
    blaxelSandboxUsage(start, end),
    boatSandboxUsage(start, end).catch((err: unknown) => {
      logger.error({ err }, "Boat sandbox usage failed; the next run retries")
      return []
    }),
  ])
  return [...blaxel, ...boat]
}

// Every 5 minutes: beta teams out of credits, expired or halted get the
// sandboxes and agents' computers active this hour stopped. The two are
// apart: a sandbox stop failing never leaves a blocked team's computers
// awake, and the failure still reaches the job.
export async function sweepBlockedSandboxes() {
  const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS
  const start = new Date(thisHour)
  const end = new Date(thisHour + HOUR_MS)
  const blocked = await sandboxesUsage(start, end).then(blockedSandboxes)
  // A computer is put to sleep, never has its processes killed (its desktop).
  const computerIds = blocked.flatMap((b) => {
    const id = computerOfUsageName(b.sandboxName)
    return id ? [id] : []
  })
  const [sandboxes, computers] = await Promise.allSettled([
    stopBlockedSandboxes(
      blocked.filter((b) => !computerOfUsageName(b.sandboxName))
    ),
    stopBlockedComputers(computerIds),
  ])
  if (sandboxes.status === "rejected") throw sandboxes.reason
  if (computers.status === "rejected") throw computers.reason
}

// Hourly: charge closed sandbox-hours to the credit pool, and delete Boat
// sandboxes stopped longer than the idle TTL (Blaxel deletes its own).
export async function chargeClosedSandboxHours() {
  const settledBefore = Math.floor((Date.now() - SETTLE_MS) / HOUR_MS) * HOUR_MS
  const end = new Date(settledBefore)
  await chargeSandboxUsage(
    await sandboxesUsage(new Date(settledBefore - CHARGE_HOURS * HOUR_MS), end)
  )
  await deleteIdleBoatSandboxes().catch((err: unknown) =>
    logger.error({ err }, "Deleting idle Boat sandboxes failed")
  )
}
