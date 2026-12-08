import { blockedSandboxes, chargeSandboxUsage } from "@repo/billing"
import { stopBlockedComputers } from "@repo/lor/agent-computer"
import { stopBlockedSandboxes } from "@repo/lor/beta-compute"
import { boatSandboxUsage, deleteIdleBoatSandboxes } from "@repo/lor/boat"
import { computerOfUsageName, computerUsage } from "@repo/lor/computer-usage"
import { blaxelSandboxUsage } from "@repo/lor/sandbox-usage"
import { logger } from "@/lib/logger"

export const SANDBOX_STOP_SWEEP_EVERY_MS = 5 * 60 * 1000
export const SANDBOX_CHARGE_EVERY_MS = 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
// Blaxel's billing data lags a few minutes, so an hour is charged once it
// has been closed this long. Two hours back gives each hour one retry.
const SETTLE_MS = 30 * 60 * 1000
const CHARGE_HOURS = 2
// Computers' hours are counted by Lor, so a failed read is not a late one:
// each closed hour is charged again on this many later runs (a charge is
// keyed by computer and hour, so only the first one lands).
const COMPUTER_CHARGE_HOURS = 6

// Hourly compute from all three: Blaxel's Billing API, Boat's per sandbox
// usage for those that went there when Blaxel was full, and the running
// time Lor counts for agents' computers (Orgo reports none).
// A Boat or computer failure never holds up Blaxel's charges: its hours are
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

const computersUsage = (start: Date, end: Date) =>
  computerUsage(start, end).catch((err: unknown) => {
    logger.error({ err }, "Computer usage failed; the next run retries")
    return []
  })

// Every 5 minutes: beta teams out of credits, expired or halted get the
// sandboxes and agents' computers still running this hour stopped. The two
// are apart: Blaxel's billing or a sandbox stop failing never leaves a
// blocked team's computers running, and the failure still reaches the job.
export async function sweepBlockedSandboxes() {
  const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS
  const start = new Date(thisHour)
  const end = new Date(thisHour + HOUR_MS)
  const [sandboxes, computers] = await Promise.allSettled([
    sandboxesUsage(start, end)
      .then(blockedSandboxes)
      .then(stopBlockedSandboxes),
    computersUsage(start, end)
      .then(blockedSandboxes)
      .then((blocked) =>
        stopBlockedComputers(
          blocked.flatMap((b) => {
            const id = computerOfUsageName(b.sandboxName)
            return id ? [id] : []
          })
        )
      ),
  ])
  if (sandboxes.status === "rejected") throw sandboxes.reason
  if (computers.status === "rejected") throw computers.reason
}

// Hourly: charge closed sandbox-hours to the credit pool, and delete Boat
// sandboxes stopped longer than the idle TTL (Blaxel deletes its own).
export async function chargeClosedSandboxHours() {
  const settledBefore = Math.floor((Date.now() - SETTLE_MS) / HOUR_MS) * HOUR_MS
  const end = new Date(settledBefore)
  const [sandboxes, computers] = await Promise.all([
    sandboxesUsage(new Date(settledBefore - CHARGE_HOURS * HOUR_MS), end),
    computersUsage(
      new Date(settledBefore - COMPUTER_CHARGE_HOURS * HOUR_MS),
      end
    ),
  ])
  await chargeSandboxUsage([...sandboxes, ...computers])
  await deleteIdleBoatSandboxes().catch((err: unknown) =>
    logger.error({ err }, "Deleting idle Boat sandboxes failed")
  )
}
