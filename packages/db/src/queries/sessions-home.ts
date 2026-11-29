import { and, eq } from "drizzle-orm"
import { db } from "../index"
import { channel } from "../schemas/channels"

type Executor = Pick<typeof db, "select" | "insert">

// The workspace's hidden home for sessions that belong to no chat
// (reference/agents-and-chats.md, decision 55): a `channel` row of kind
// "sessions" that holds their messages, plans and files. It is open to the
// whole workspace, so anyone opens such a session by its link; no list shows
// it and nobody writes in it.
export async function sessionsHomeChannelId(
  workspaceId: string,
  executor: Executor = db
): Promise<string | null> {
  const [row] = await executor
    .select({ id: channel.id })
    .from(channel)
    .where(
      and(eq(channel.workspaceId, workspaceId), eq(channel.kind, "sessions"))
    )
    .limit(1)
  return row?.id ?? null
}

// Made on first use; the unique index keeps it to one per workspace.
export async function ensureSessionsHomeChannelId(
  workspaceId: string,
  executor: Executor = db
): Promise<string> {
  const found = await sessionsHomeChannelId(workspaceId, executor)
  if (found) return found
  await executor
    .insert(channel)
    .values({
      workspaceId,
      name: "Sessions",
      type: "text",
      kind: "sessions",
      audience: "workspace",
    })
    .onConflictDoNothing()
  const made = await sessionsHomeChannelId(workspaceId, executor)
  if (!made) throw new Error("The workspace's sessions home is unavailable")
  return made
}
