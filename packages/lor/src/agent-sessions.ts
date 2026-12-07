import {
  and,
  db,
  eq,
  inArray,
  isUniqueViolation,
  LOR_USER_ID,
  schema,
} from "@repo/db"
import { channelAgentId } from "@repo/db/queries/agents"
import {
  assertHostedHarness,
  assertWorkspaceActive,
} from "@repo/db/queries/beta-access"
import { listChannelAudienceUserIds } from "@repo/db/queries/channel-access"
import { getHarnessSettings } from "@repo/db/queries/personal-accounts"
import { subscribeToThread } from "@repo/db/queries/thread-subscriptions"
import type { AgentSession, Loop } from "@repo/db/schema"
import type { RealtimeAgentSession } from "@repo/realtime-types/events"
import {
  assertHarnessEnabled,
  isCodeSessionHarness,
} from "@repo/utils/features"
import type { Exact, SerializedDates } from "./wire-guard"

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

// Drift guard (see wire-guard.ts), minus deliberate omissions.
type OffWireSessionColumns =
  // Overlap checks only (session-overlap.ts); up to a file list per session.
  | "uncommittedPaths"
  // The agent's conversation that started it: the worker's routing only.
  | "conversationId"
  // A chat's preview card reads it from GET /sessions/:id/preview.
  | "previewPicture"
  // Stale GitHub read guard (session-reviews.ts) only.
  | "openPullRequestVersion"
const _realtimeAgentSessionMirrorsDbRow: Exact<
  Omit<SerializedDates<AgentSession>, OffWireSessionColumns>,
  RealtimeAgentSession
> = true
void _realtimeAgentSessionMirrorsDbRow

export function toRealtimeAgentSession(
  row: AgentSession
): RealtimeAgentSession {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    channelId: row.channelId,
    threadRootId: row.threadRootId,
    creatorId: row.creatorId,
    origin: row.origin,
    agentProfileId: row.agentProfileId,
    mode: row.mode,
    harness: row.harness,
    repoFullName: row.repoFullName,
    baseBranch: row.baseBranch,
    newBranch: row.newBranch,
    environmentId: row.environmentId,
    sandboxMemoryMb: row.sandboxMemoryMb,
    uncommittedAdditions: row.uncommittedAdditions,
    uncommittedDeletions: row.uncommittedDeletions,
    openPullRequestNumber: row.openPullRequestNumber,
    sourceSessionId: row.sourceSessionId,
    forkedFromMessageId: row.forkedFromMessageId,
    title: row.title,
    titleEditedAt: row.titleEditedAt?.toISOString() ?? null,
    loopId: row.loopId,
    triggerId: row.triggerId,
    triggerSubject: row.triggerSubject,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    archivedById: row.archivedById,
    lastActivityAt: row.lastActivityAt.toISOString(),
    harnessCommands: row.harnessCommands,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export type CreateSessionArgs = {
  // Client-chosen ids for an optimistic start; generated when unset.
  id?: string
  threadRootId?: string
  workspaceId: string
  channelId: string
  // Anchor author: the person who started it, or Lor for loops and triggers.
  authorId: string
  creatorId: string | null
  origin: AgentSession["origin"]
  // Set for a code session; checked against the channel's repos by the caller.
  code?: {
    repoFullName: string
    baseBranch: string
    newBranch?: string | null
    // Checked to be the workspace's and to include the repo by the caller.
    environmentId?: string | null
    sandboxMemoryMb?: number | null
  }
  // Claude Code: checked against the starter's Claude account by the caller.
  harness?: AgentSession["harness"]
  // "Continue in Code" or a fork: checked to be in the same channel by the
  // caller.
  sourceSessionId?: string
  forkedFromMessageId?: string
  title: string
  loopId?: string
  triggerId?: string
  triggerSubject?: string | null
  contextMessageIds?: string[]
  subscriberIds?: string[]
  // Origin "agent": the agent's conversation that starts it.
  conversationId?: string | null
  // The tool profile a person picked; checked to be the workspace's by the
  // caller.
  agentProfileId?: string | null
}

// Anchor, session row, context and subscriptions in the caller's
// transaction, so a retried send (same nonce) can't leave an orphan session.
const CODE_SESSION_HARNESS_REQUIRED =
  "A code session runs on Claude Code or Codex. Pick one of them to start it."

export async function createSession(
  tx: Tx,
  args: CreateSessionArgs
): Promise<AgentSession> {
  await assertWorkspaceActive(args.workspaceId)
  assertHostedHarness(args.harness ?? "pi")
  assertHarnessEnabled(args.harness ?? "pi")
  // Decision 34: a new code session never runs on Pi. A fork keeps its
  // source's harness so earlier Pi sessions still fork.
  if (args.code && !args.sourceSessionId && !isCodeSessionHarness(args.harness))
    throw new Error(CODE_SESSION_HARNESS_REQUIRED)
  const [anchor] = await tx
    .insert(schema.message)
    .values({
      id: args.threadRootId,
      channelId: args.channelId,
      authorId: args.authorId,
      type: "agent_session",
    })
    .returning({ id: schema.message.id })
  if (!anchor) throw new Error("Failed to create session anchor")

  const [session] = await tx
    .insert(schema.agentSession)
    .values({
      id: args.id,
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      threadRootId: anchor.id,
      creatorId: args.creatorId,
      origin: args.origin,
      conversationId: args.conversationId ?? null,
      agentProfileId: args.agentProfileId ?? null,
      mode: args.code ? "code" : "chat",
      harness: args.harness ?? "pi",
      repoFullName: args.code?.repoFullName ?? null,
      baseBranch: args.code?.baseBranch ?? null,
      newBranch: args.code?.newBranch ?? null,
      environmentId: args.code?.environmentId ?? null,
      sandboxMemoryMb: args.code?.sandboxMemoryMb ?? null,
      sourceSessionId: args.sourceSessionId ?? null,
      forkedFromMessageId: args.forkedFromMessageId ?? null,
      title: args.title,
      loopId: args.loopId ?? null,
      triggerId: args.triggerId ?? null,
      triggerSubject: args.triggerSubject ?? null,
    })
    .returning()
  if (!session) throw new Error("Failed to create session")

  const requested = args.contextMessageIds ?? []
  if (requested.length > 0) {
    // Context comes only from the session's own channel, so it never carries
    // anything the session's audience can't already see.
    const inChannel = await tx
      .select({ id: schema.message.id })
      .from(schema.message)
      .where(
        and(
          inArray(schema.message.id, requested),
          eq(schema.message.channelId, args.channelId)
        )
      )
    if (inChannel.length > 0) {
      await tx
        .insert(schema.agentSessionContext)
        .values(
          inChannel.map((row) => ({ sessionId: session.id, messageId: row.id }))
        )
    }
  }

  if (args.subscriberIds?.length) {
    const audience = new Set(
      await listChannelAudienceUserIds(args.channelId, tx)
    )
    await subscribeToThread(
      anchor.id,
      args.subscriberIds.filter((userId) => audience.has(userId)),
      tx
    )
  }

  return session
}

async function findLoopSession(loopId: string) {
  const [row] = await db
    .select()
    .from(schema.agentSession)
    .where(eq(schema.agentSession.loopId, loopId))
    .limit(1)
  return row ?? null
}

// A loop's one recurring session, created on its first fire. Archive only
// dismisses a loop's session, so each fire brings it back. Only a Loop in a
// channel that is not a text chat has one, so it always has a channel.
export async function ensureLoopSession(
  loop: Pick<Loop, "id" | "workspaceId" | "creatorId" | "name"> & {
    channelId: string
  }
): Promise<AgentSession> {
  const existing = await findLoopSession(loop.id)
  if (existing) {
    if (!existing.archivedAt) return existing
    const [unarchived] = await db
      .update(schema.agentSession)
      .set({ archivedAt: null, archivedById: null })
      .where(eq(schema.agentSession.id, existing.id))
      .returning()
    return unarchived ?? existing
  }

  const settings = await getHarnessSettings({
    agentId: await channelAgentId(loop.channelId),
  })
  try {
    return await db.transaction((tx) =>
      createSession(tx, {
        harness: settings.defaultHarness,
        workspaceId: loop.workspaceId,
        channelId: loop.channelId,
        authorId: LOR_USER_ID,
        creatorId: null,
        origin: "loop",
        title: loop.name,
        loopId: loop.id,
        subscriberIds: loop.creatorId ? [loop.creatorId] : [],
      })
    )
  } catch (err) {
    // A concurrent fire created it first (agent_session_loopId_uidx).
    if (!isUniqueViolation(err)) throw err
    const winner = await findLoopSession(loop.id)
    if (!winner) throw err
    return winner
  }
}
