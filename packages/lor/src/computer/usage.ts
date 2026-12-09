import { and, db, eq, isNull, schema, sql } from "@repo/db"
import type { Computer } from "@repo/db/schema"

// What an agent's computer costs a team (reference/agent-computer.md): the
// seconds its sandbox was active, from Blaxel's billing like any sandbox,
// under the sandbox's name `agc-<computer id>`. `computer_usage` keeps the
// stretches Lor counts it awake: the workspace each computer charges, and
// nothing is charged for a computer before its first use.

export const COMPUTER_USAGE_PREFIX = "agc-"

export const computerOfUsageName = (name: string) =>
  name.startsWith(COMPUTER_USAGE_PREFIX)
    ? name.slice(COMPUTER_USAGE_PREFIX.length)
    : null

// The computer is usable from now on. A no-op when a stretch is already
// open, so every slow start may call it.
export async function openComputerUsage(
  computer: Pick<Computer, "id" | "memoryGb">,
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
