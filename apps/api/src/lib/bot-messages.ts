import { and, db, schema } from "@repo/db"
import { assertChannelActive } from "@repo/db/queries/beta-access"
import type {
  ChannelEventPayload,
  ChannelEventType,
  Embed,
} from "@repo/db/schema"
import {
  buildMessageFanout,
  sendMessagePushNotifications,
} from "@repo/messaging"
import {
  channelRoom,
  type RealtimeMessage,
  type ServerToClientEvents,
  userRoom,
} from "@repo/realtime-types"
import { Emitter } from "@socket.io/redis-emitter"
import { eq, sql } from "drizzle-orm"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"

let emitter: Emitter<ServerToClientEvents> | null = null

export async function getEmitter() {
  const redis = await getRedisClient()
  if (!emitter) {
    emitter = new Emitter<ServerToClientEvents>(redis)
  }
  return emitter
}

// Await publishes when the caller needs emit failures in its own error path.
export async function publishRealtime(
  emit: (io: Emitter<ServerToClientEvents>) => void
) {
  const redis = await getRedisClient()
  const publishes: Promise<number>[] = []
  const io = new Emitter<ServerToClientEvents>({
    publish(channel: string, message: string | Buffer) {
      const result = redis.publish(channel, message)
      publishes.push(result)
      return result
    },
  })
  try {
    emit(io)
  } finally {
    await Promise.all(publishes)
  }
}

type PostBotMessageInput = {
  // Stable identity for connector retries; insert only once at the write boundary.
  id?: string
  channel: {
    id: string
    workspaceId: string | null
    name: string | null
    workspaceName?: string | null
  }
  authorId: string
  content: string
  type?: "default" | "event"
  eventType?: ChannelEventType
  eventPayload?: ChannelEventPayload
  // Skips unread/mention/push fanout entirely — the row still broadcasts
  // message:created to the channel room. Channel events post silent so they
  // don't bump unreads (loop_fire precedent).
  silent?: boolean
  // Unread for the people in the chat, with no notification (a listener's
  // event with "notify people" off).
  quiet?: boolean
  // Structured cards (webhook embeds/attachments); rendered by the clients.
  embeds?: Embed[]
  overrideName?: string
  overrideAvatarUrl?: string
  excludedFromMemory?: boolean
}

// Insert + broadcast a bot-authored channel message (webhook executions,
// connector notifications) — the API-side counterpart of the realtime
// server's createMessage, without a socket.
export async function postBotMessage(
  input: PostBotMessageInput
): Promise<RealtimeMessage> {
  // Archived channels (e.g. an archived project's) are read-only for bots
  // and webhooks too, not just users.
  const target = await db
    .select({ archivedAt: schema.channel.archivedAt })
    .from(schema.channel)
    .where(eq(schema.channel.id, input.channel.id))
    .limit(1)
    .then((rows) => rows[0])
  if (!target) throw new Error("Channel not found")
  // The line that says it was archived is the one message it still takes.
  if (target.archivedAt && input.eventType !== "channel_archived") {
    throw new Error("This channel is archived")
  }

  await assertChannelActive(input.channel.id)
  // Resolve prerequisites first. Stable IDs deduplicate retries after either
  // message creation or notification fanout fails.
  const author = await db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      image: schema.user.image,
    })
    .from(schema.user)
    .where(eq(schema.user.id, input.authorId))
    .then((rows) => rows[0])
  if (!author) throw new Error(`Bot author user missing: ${input.authorId}`)
  const io = await getEmitter()

  const created = await db.transaction(async (tx) => {
    const created = await tx
      .insert(schema.message)
      .values({
        ...(input.id ? { id: input.id } : {}),
        channelId: input.channel.id,
        authorId: input.authorId,
        content: input.content,
        type: input.type ?? "default",
        eventType: input.eventType ?? null,
        eventPayload: input.eventPayload ?? null,
        embeds: input.embeds ?? [],
        overrideName: input.overrideName ?? null,
        overrideAvatarUrl: input.overrideAvatarUrl ?? null,
        excludedFromMemory: input.excludedFromMemory ?? false,
      })
      .onConflictDoNothing({ target: schema.message.id })
      .returning({
        id: schema.message.id,
        createdAt: schema.message.createdAt,
      })
      .then((rows) => rows[0])
    const messageId = created?.id ?? input.id
    if (messageId && !input.silent) {
      await tx
        .insert(schema.botMessageFanout)
        .values({ messageId })
        .onConflictDoNothing()
    }
    return created
  })
  const inserted =
    created ??
    (input.id
      ? await db
          .select({
            id: schema.message.id,
            createdAt: schema.message.createdAt,
          })
          .from(schema.message)
          .where(
            and(
              eq(schema.message.id, input.id),
              eq(schema.message.channelId, input.channel.id)
            )
          )
          .then((rows) => rows[0])
      : null)
  if (!inserted) throw new Error("Bot message insert returned no row")

  // Stable retries resume notification effects from their durable checkpoints.
  let mentions: RealtimeMessage["mentions"] = []
  if (!input.silent) {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`bot-fanout:${inserted.id}`}, 0))`
        )
        const progress = await tx
          .select()
          .from(schema.botMessageFanout)
          .where(eq(schema.botMessageFanout.messageId, inserted.id))
          .then((rows) => rows[0])
        if (!progress) throw new Error("Bot notification progress missing")
        const completed = new Set(progress.completed)
        const workspaceName =
          input.channel.workspaceName ??
          (input.channel.workspaceId
            ? await db
                .select({ name: schema.workspace.name })
                .from(schema.workspace)
                .where(eq(schema.workspace.id, input.channel.workspaceId))
                .limit(1)
                .then((rows) => rows[0]?.name ?? null)
            : null)
        const redis = await getRedisClient()
        const fanout =
          (progress.plan as Awaited<
            ReturnType<typeof buildMessageFanout>
          > | null) ??
          (await buildMessageFanout({
            authorId: input.authorId,
            channel: { ...input.channel, workspaceName },
            message: {
              id: inserted.id,
              type: input.type ?? "default",
              content: input.content,
              author: {
                name: input.overrideName ?? author.name,
                image: input.overrideAvatarUrl ?? author.image,
              },
              attachments: [],
              embeds: input.embeds,
            },
            redis,
            quiet: input.quiet,
          }))
        if (!progress.plan) {
          // Checkpoints commit outside the serialization transaction so a failed
          // later effect cannot roll earlier notifications back to unfinished.
          await db
            .update(schema.botMessageFanout)
            .set({ plan: fanout })
            .where(eq(schema.botMessageFanout.messageId, inserted.id))
        }
        mentions = fanout.messageMentions
        const effect = async (key: string, send: () => Promise<void>) => {
          if (completed.has(key)) return
          await send()
          completed.add(key)
          await db
            .update(schema.botMessageFanout)
            .set({ completed: [...completed] })
            .where(eq(schema.botMessageFanout.messageId, inserted.id))
        }
        for (const n of fanout.unreadNotifications) {
          await effect(`unread:${n.userId}`, () =>
            publishRealtime((io) => {
              io.to(userRoom(n.userId)).emit("notification:unread", n.payload)
            })
          )
        }
        for (const n of fanout.mentionNotifications) {
          await effect(`mention:${n.userId}`, () =>
            publishRealtime((io) => {
              io.to(userRoom(n.userId)).emit("notification:mention", n.payload)
            })
          )
        }
        const pushRecipients = new Set(
          [...fanout.unreadNotifications, ...fanout.callMentionPushes].map(
            (n) => n.userId
          )
        )
        for (const userId of pushRecipients) {
          await effect(`push:${userId}`, () =>
            sendMessagePushNotifications({
              fanout: {
                unreadNotifications: fanout.unreadNotifications.filter(
                  (n) => n.userId === userId
                ),
                mentionNotifications: fanout.mentionNotifications.filter(
                  (n) => n.userId === userId
                ),
                callMentionPushes: fanout.callMentionPushes.filter(
                  (n) => n.userId === userId
                ),
              },
              redis,
            })
          )
        }
      })
    } catch (err) {
      logger.error({ err, messageId: inserted.id }, "Bot message fanout failed")
      if (input.id) throw err
    }
  }

  const message: RealtimeMessage = {
    id: inserted.id,
    channelId: input.channel.id,
    content: input.content,
    type: input.type ?? "default",
    eventType: input.eventType ?? null,
    eventPayload: input.eventPayload ?? null,
    pinned: false,
    createdAt: inserted.createdAt.toISOString(),
    author,
    overrideName: input.overrideName ?? null,
    overrideAvatarUrl: input.overrideAvatarUrl ?? null,
    mentions,
    reactions: [],
    attachments: [],
    embeds: input.embeds ?? [],
    referencedMessage: null,
    threadRootId: null,
  }
  io.to(channelRoom(input.channel.id)).emit("message:created", message)

  return message
}
