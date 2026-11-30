import { randomUUID } from "node:crypto"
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
import { eq } from "drizzle-orm"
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
  let fanoutError: unknown = null
  if (!input.silent) {
    try {
      mentions = await sendBotMessageFanout(input, author, inserted.id)
    } catch (err) {
      logger.error({ err, messageId: inserted.id }, "Bot message fanout failed")
      if (input.id) fanoutError = err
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
  // The card is committed: open chats get it even when a stable-ID retry
  // still owes its notifications.
  io.to(channelRoom(input.channel.id)).emit("message:created", message)
  if (fanoutError) throw fanoutError
  return message
}

const FANOUT_LEASE_SECONDS = 120
const RELEASE_IF_OWNER = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`
const RENEW_IF_OWNER = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end`

// One sender per message, held in Redis so no DB connection waits on the
// pool while it is held; each checkpoint commits on its own.
async function withFanoutLease<T>(messageId: string, work: () => Promise<T>) {
  const redis = await getRedisClient()
  const key = `lor:bot-fanout:${messageId}`
  const claim = randomUUID()
  const locked = await redis.set(key, claim, {
    NX: true,
    EX: FANOUT_LEASE_SECONDS,
  })
  if (locked !== "OK") {
    throw new Error("This message's notifications are already being sent")
  }
  const renew = setInterval(
    () =>
      void redis
        .eval(RENEW_IF_OWNER, {
          keys: [key],
          arguments: [claim, String(FANOUT_LEASE_SECONDS)],
        })
        .catch(() => {}),
    (FANOUT_LEASE_SECONDS * 1000) / 3
  )
  try {
    return await work()
  } finally {
    clearInterval(renew)
    await redis
      .eval(RELEASE_IF_OWNER, { keys: [key], arguments: [claim] })
      .catch(() => {})
  }
}

type BotFanoutPlan = Awaited<ReturnType<typeof buildMessageFanout>>

function sendBotMessageFanout(
  input: PostBotMessageInput,
  author: { name: string; image: string | null },
  messageId: string
): Promise<RealtimeMessage["mentions"]> {
  return withFanoutLease(messageId, async () => {
    const progress = await db
      .select()
      .from(schema.botMessageFanout)
      .where(eq(schema.botMessageFanout.messageId, messageId))
      .then((rows) => rows[0])
    if (!progress) throw new Error("Bot notification progress missing")
    const completed = new Set(progress.completed)
    const redis = await getRedisClient()
    let fanout = progress.plan as BotFanoutPlan | null
    if (!fanout) {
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
      fanout = await buildMessageFanout({
        authorId: input.authorId,
        channel: { ...input.channel, workspaceName },
        message: {
          id: messageId,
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
      })
      await db
        .update(schema.botMessageFanout)
        .set({ plan: fanout })
        .where(eq(schema.botMessageFanout.messageId, messageId))
    }
    const plan = fanout
    const checkpoint = (keys: string[]) => {
      for (const key of keys) completed.add(key)
      return db
        .update(schema.botMessageFanout)
        .set({ completed: [...completed] })
        .where(eq(schema.botMessageFanout.messageId, messageId))
    }
    for (const n of plan.unreadNotifications) {
      const key = `unread:${n.userId}`
      if (completed.has(key)) continue
      await publishRealtime((io) => {
        io.to(userRoom(n.userId)).emit("notification:unread", n.payload)
      })
      await checkpoint([key])
    }
    for (const n of plan.mentionNotifications) {
      const key = `mention:${n.userId}`
      if (completed.has(key)) continue
      await publishRealtime((io) => {
        io.to(userRoom(n.userId)).emit("notification:mention", n.payload)
      })
      await checkpoint([key])
    }
    // One batched push for everyone not yet handled: presence, settings,
    // mutes and tokens are each read once.
    const pending = new Set(
      [...plan.unreadNotifications, ...plan.callMentionPushes]
        .map((n) => n.userId)
        .filter((userId) => !completed.has(`push:${userId}`))
    )
    if (pending.size > 0) {
      await sendMessagePushNotifications({
        fanout: {
          unreadNotifications: plan.unreadNotifications.filter((n) =>
            pending.has(n.userId)
          ),
          mentionNotifications: plan.mentionNotifications.filter((n) =>
            pending.has(n.userId)
          ),
          callMentionPushes: plan.callMentionPushes.filter((n) =>
            pending.has(n.userId)
          ),
        },
        redis,
      })
      await checkpoint([...pending].map((userId) => `push:${userId}`))
    }
    return plan.messageMentions
  })
}
