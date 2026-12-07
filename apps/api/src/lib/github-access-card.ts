import { and, db, eq, schema } from "@repo/db"
import { resolveChannelAccess } from "@repo/db/queries/channel-access"
import type { Embed, GithubAccessCard } from "@repo/db/schema"
import { channelEventContent, loadThreadSummary } from "@repo/messaging"
import type { RealtimeMessage } from "@repo/realtime-types"
import { channelRoom, threadRoom } from "@repo/realtime-types/rooms"
import { flushAgentInbox } from "@/lib/agent-inbox-queue"
import { getEmitter } from "@/lib/bot-messages"
import { logger } from "@/lib/logger"
import { startScopeContinuationRun } from "@/lib/scope-runs"
import { notifyWorkspaceActivity } from "@/lib/workspace-activity"

// The card an agent posts when it would act on GitHub as a person who hasn't
// allowed it (Embed.githubAccess, LOR-201). Only that person answers. Allow
// switches their opt-in on, folds the card into a line in its place and
// wakes the agent that asked to go on; Not now only folds it.

export type GithubAccessAnswer =
  | { status: "ok"; state: GithubAccessCard["state"] }
  | { status: "not_found" | "not_yours" | "not_linked" }

type Person = { id: string; name: string; image: string | null }

export async function answerGithubAccessCard(
  person: Person,
  messageId: string,
  allow: boolean
): Promise<GithubAccessAnswer> {
  // One answer per card: the row lock keeps a double click from waking the
  // agent twice.
  const decided = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        channelId: schema.message.channelId,
        threadRootId: schema.message.threadRootId,
        embeds: schema.message.embeds,
        workspaceId: schema.channel.workspaceId,
      })
      .from(schema.message)
      .innerJoin(
        schema.channel,
        eq(schema.channel.id, schema.message.channelId)
      )
      .where(eq(schema.message.id, messageId))
      .limit(1)
      .for("update", { of: schema.message })
    const embeds = (row?.embeds ?? []) as Embed[]
    const index = embeds.findIndex((embed) => embed.githubAccess)
    const card = embeds[index]?.githubAccess
    const workspaceId = row?.workspaceId
    if (!row || !card || !workspaceId) return { status: "not_found" as const }
    if (card.userId !== person.id) return { status: "not_yours" as const }
    // Someone who has left the chat since can't answer into it, or wake its
    // agent to act as them.
    const access = await resolveChannelAccess(person.id, row.channelId)
    if (!(access.ok && access.access.canWrite)) {
      return { status: "not_found" as const }
    }
    if (card.state !== "asking") {
      return { status: "ok" as const, state: card.state, changed: null }
    }
    let login: string | null = null
    if (allow) {
      const [account] = await tx
        .update(schema.personalAccount)
        .set({ agentAccess: true })
        .where(
          and(
            eq(schema.personalAccount.userId, person.id),
            eq(schema.personalAccount.provider, "github")
          )
        )
        .returning({ login: schema.personalAccount.login })
      if (!account) return { status: "not_linked" as const }
      login = account.login
    }
    const next: GithubAccessCard = {
      ...card,
      login: login ?? card.login,
      state: allow ? "allowed" : "declined",
      decidedAt: new Date().toISOString(),
    }
    const updated = embeds.map((embed, at) =>
      at === index ? { ...embed, githubAccess: next } : embed
    )
    await tx
      .update(schema.message)
      .set({ embeds: updated })
      .where(eq(schema.message.id, messageId))
    return {
      status: "ok" as const,
      state: next.state,
      changed: {
        row: {
          channelId: row.channelId,
          threadRootId: row.threadRootId,
          workspaceId,
        },
        card: next,
        embeds: updated,
        login,
      },
    }
  })
  if (decided.status !== "ok") return decided
  const { changed } = decided
  if (!changed) return { status: "ok", state: decided.state }

  const { row, card, embeds, login } = changed
  const room = row.threadRootId
    ? threadRoom(row.threadRootId)
    : channelRoom(row.channelId)
  // The answer is saved: a failed broadcast must not keep the agent waiting.
  await getEmitter()
    .then((io) =>
      io.to(room).emit("message:embeds:updated", {
        channelId: row.channelId,
        messageId,
        embeds,
      })
    )
    .catch((err) =>
      logger.warn({ err, messageId }, "GitHub access card broadcast failed")
    )
  if (card.state === "allowed" && login) {
    await goAhead(person, { ...row, login }, card, messageId).catch((err) =>
      logger.error({ err, messageId }, "GitHub access go-ahead failed")
    )
  }
  return { status: "ok", state: card.state }
}

// The person's line under the card, which is also what wakes the agent: it
// reads as their go-ahead.
async function goAhead(
  person: Person,
  place: {
    channelId: string
    threadRootId: string | null
    workspaceId: string
    login: string
  },
  card: GithubAccessCard,
  cardMessageId: string
) {
  const eventPayload = { login: place.login, cardMessageId }
  const content = channelEventContent({
    eventType: "github_access_allowed",
    actorName: person.name,
    login: place.login,
  })
  const [line] = await db
    .insert(schema.message)
    .values({
      channelId: place.channelId,
      authorId: person.id,
      threadRootId: place.threadRootId,
      type: "event",
      eventType: "github_access_allowed",
      eventPayload,
      content,
      excludedFromMemory: true,
      clientKey: `github_access_allowed:${cardMessageId}`,
    })
    .onConflictDoNothing()
    .returning({ id: schema.message.id, createdAt: schema.message.createdAt })
  if (!line) return
  const message: RealtimeMessage = {
    id: line.id,
    channelId: place.channelId,
    content,
    type: "event",
    eventType: "github_access_allowed",
    eventPayload,
    pinned: false,
    createdAt: line.createdAt.toISOString(),
    author: { id: person.id, name: person.name, image: person.image },
    overrideName: null,
    overrideAvatarUrl: null,
    mentions: [],
    reactions: [],
    attachments: [],
    embeds: [],
    referencedMessage: null,
    threadRootId: place.threadRootId,
  }
  const io = await getEmitter()
  if (place.threadRootId) {
    io.to(threadRoom(place.threadRootId)).emit("message:created", message)
    const summary = await loadThreadSummary(
      place.channelId,
      place.threadRootId
    ).catch(() => null)
    if (summary) {
      io.to(channelRoom(place.channelId)).emit(
        "message:thread:updated",
        summary
      )
    }
  } else {
    io.to(channelRoom(place.channelId)).emit("message:created", message)
  }
  notifyWorkspaceActivity(place.workspaceId)

  const wake = card.wake
  if (wake.kind === "session") {
    await startScopeContinuationRun({
      workspaceId: place.workspaceId,
      channelId: place.channelId,
      scopeKey: wake.threadRootId,
      threadRootId: wake.threadRootId,
      triggerMessageId: line.id,
      senderId: person.id,
    })
    return
  }
  // The conversation that asked, woken by the person's line like a message
  // from them: its turn acts as them.
  const added = await db
    .insert(schema.agentInbox)
    .values({
      workspaceId: place.workspaceId,
      conversationId: wake.conversationId,
      channelId: place.channelId,
      source: "message",
      sourceId: line.id,
      messageId: line.id,
      lane: "wake",
    })
    .onConflictDoNothing()
    .returning({ id: schema.agentInbox.id })
  if (added.length > 0) await flushAgentInbox(wake.conversationId)
}
