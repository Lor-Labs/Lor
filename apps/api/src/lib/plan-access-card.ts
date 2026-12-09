import { and, db, eq, schema } from "@repo/db"
import { resolveChannelAccess } from "@repo/db/queries/channel-access"
import type { Embed, PlanAccessCard } from "@repo/db/schema"
import {
  discordThreadForRoot,
  editAgentDiscordMessage,
} from "@repo/lor/discord"
import { decidedPlanAccessCard } from "@repo/lor/discord-ui"
import { channelEventContent } from "@repo/messaging"
import type { RealtimeMessage } from "@repo/realtime-types"
import { channelRoom, threadRoom } from "@repo/realtime-types/rooms"
import { flushAgentInbox } from "@/lib/agent-inbox-queue"
import { getEmitter } from "@/lib/bot-messages"
import { logger } from "@/lib/logger"
import { notifyWorkspaceActivity } from "@/lib/workspace-activity"

// The card an agent posts when a code session would run on the plan of a
// person who hasn't allowed that agent to use it (Embed.planAccess, decision
// 62). Only that person answers. Allow is remembered for that agent
// (agent_plan_access), with the plan they picked, and wakes the agent to
// start the session; Not now only closes the card.

type Provider = PlanAccessCard["providers"][number]

const PLAN_NAMES: Record<Provider, string> = {
  claude: "Claude Code",
  chatgpt: "Codex",
}

export type PlanAccessAnswer =
  | { status: "ok"; state: PlanAccessCard["state"] }
  | { status: "not_found" | "not_yours" | "not_linked" }

type Person = { id: string; name: string; image: string | null }

export async function answerPlanAccessCard(
  person: Person,
  messageId: string,
  allow: boolean,
  // The plan they picked, when they have several; their first otherwise.
  picked: Provider | undefined
): Promise<PlanAccessAnswer> {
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
    const index = embeds.findIndex((embed) => embed.planAccess)
    const card = embeds[index]?.planAccess
    const workspaceId = row?.workspaceId
    if (!row || !card || !workspaceId) return { status: "not_found" as const }
    if (card.userId !== person.id) return { status: "not_yours" as const }
    // Someone who has left the chat since can't answer into it, or wake its
    // agent to spend their plan.
    const access = await resolveChannelAccess(person.id, row.channelId)
    if (!(access.ok && access.access.canWrite)) {
      return { status: "not_found" as const }
    }
    if (card.state !== "asking") {
      return { status: "ok" as const, state: card.state, changed: null }
    }
    let provider: Provider | undefined
    if (allow) {
      provider =
        picked && card.providers.includes(picked) ? picked : card.providers[0]
      if (!provider) return { status: "not_linked" as const }
      const [agent] = await tx
        .select({ id: schema.agent.id })
        .from(schema.agent)
        .where(
          and(
            eq(schema.agent.id, card.agentId),
            eq(schema.agent.workspaceId, workspaceId)
          )
        )
      if (!agent) return { status: "not_found" as const }
      // The plan may have been unlinked since the card was posted.
      const [account] = await tx
        .select({ id: schema.personalAccount.id })
        .from(schema.personalAccount)
        .where(
          and(
            eq(schema.personalAccount.userId, person.id),
            eq(schema.personalAccount.provider, provider)
          )
        )
        .limit(1)
      if (!account) return { status: "not_linked" as const }
      await tx
        .insert(schema.agentPlanAccess)
        .values({ userId: person.id, agentId: card.agentId, provider })
        .onConflictDoUpdate({
          target: [
            schema.agentPlanAccess.userId,
            schema.agentPlanAccess.agentId,
          ],
          set: { provider },
        })
    }
    const next: PlanAccessCard = {
      ...card,
      ...(provider ? { provider } : {}),
      state: allow ? "allowed" : "declined",
      decidedAt: new Date().toISOString(),
    }
    const updated = embeds.map((embed, at) =>
      at === index ? { ...embed, planAccess: next } : embed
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
        provider,
      },
    }
  })
  if (decided.status !== "ok") return decided
  // Its copy in a Discord place loses its buttons, whether it was answered
  // there or in Lor; a card answered before closes a copy left open.
  void closeDiscordCard(messageId).catch((err) =>
    logger.warn({ err, messageId }, "Plan access card in Discord not closed")
  )
  const { changed } = decided
  if (!changed) return { status: "ok", state: decided.state }

  const { row, card, embeds, provider } = changed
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
      logger.warn({ err, messageId }, "Plan access card broadcast failed")
    )
  if (card.state === "allowed" && provider) {
    await goAhead(person, row, card, provider, messageId).catch((err) =>
      logger.error({ err, messageId }, "Plan access go-ahead failed")
    )
  }
  return { status: "ok", state: card.state }
}

// The card as a Discord place shows it (planAccessCard in @repo/lor), once
// answered: the answer in place of its buttons.
async function closeDiscordCard(messageId: string) {
  const [row] = await db
    .select({
      channelId: schema.message.channelId,
      threadRootId: schema.message.threadRootId,
      embeds: schema.message.embeds,
      discordMessageId: schema.discordMessage.discordMessageId,
    })
    .from(schema.message)
    .innerJoin(
      schema.discordMessage,
      eq(schema.discordMessage.messageId, schema.message.id)
    )
    .where(eq(schema.message.id, messageId))
  const plan = ((row?.embeds ?? []) as Embed[]).find(
    (embed) => embed.planAccess
  )?.planAccess
  if (!row || !plan || plan.state === "asking") return
  await editAgentDiscordMessage({
    channelId: row.channelId,
    agentId: plan.agentId,
    discordMessageId: row.discordMessageId,
    discordThreadId: row.threadRootId
      ? await discordThreadForRoot(row.threadRootId)
      : null,
    components: decidedPlanAccessCard({
      name: plan.name,
      agentName: plan.agentName,
      provider:
        plan.state === "allowed"
          ? (plan.provider ?? plan.providers[0] ?? null)
          : null,
    }),
  })
}

// The person's line under the card, which is also what wakes the agent: it
// reads as their go-ahead, and the turn it wakes is theirs, so the session
// it starts runs on their plan.
async function goAhead(
  person: Person,
  place: {
    channelId: string
    threadRootId: string | null
    workspaceId: string
  },
  card: PlanAccessCard,
  provider: Provider,
  cardMessageId: string
) {
  const eventPayload = {
    agentId: card.agentId,
    agentName: card.agentName,
    provider,
    cardMessageId,
  }
  const content = channelEventContent({
    eventType: "plan_access_allowed",
    actorName: person.name,
    agentName: card.agentName,
    planName: PLAN_NAMES[provider],
  })
  const [line] = await db
    .insert(schema.message)
    .values({
      channelId: place.channelId,
      authorId: person.id,
      threadRootId: place.threadRootId,
      type: "event",
      eventType: "plan_access_allowed",
      eventPayload,
      content,
      excludedFromMemory: true,
      clientKey: `plan_access_allowed:${cardMessageId}`,
    })
    .onConflictDoNothing()
    .returning({ id: schema.message.id, createdAt: schema.message.createdAt })
  if (!line) return
  const message: RealtimeMessage = {
    id: line.id,
    channelId: place.channelId,
    content,
    type: "event",
    eventType: "plan_access_allowed",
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
  io.to(
    place.threadRootId
      ? threadRoom(place.threadRootId)
      : channelRoom(place.channelId)
  ).emit("message:created", message)
  notifyWorkspaceActivity(place.workspaceId)

  // The conversation that asked, woken by the person's line like a message
  // from them.
  const added = await db
    .insert(schema.agentInbox)
    .values({
      workspaceId: place.workspaceId,
      conversationId: card.wake.conversationId,
      channelId: place.channelId,
      source: "message",
      sourceId: line.id,
      messageId: line.id,
      lane: "wake",
    })
    .onConflictDoNothing()
    .returning({ id: schema.agentInbox.id })
  if (added.length > 0) await flushAgentInbox(card.wake.conversationId)
}
