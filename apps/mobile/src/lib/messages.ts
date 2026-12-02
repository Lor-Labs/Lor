import type {
  RealtimeMessage,
  RealtimeMessageReactionUpdated,
  RealtimeMessageThreadUpdated,
} from "@repo/realtime-types"
import type { Message } from "@/lib/api-types"

export function mergeMessages(...groups: Message[][]) {
  const byId = new Map<string, Message>()
  for (const group of groups) {
    for (const message of group) {
      const kept = byId.get(message.id)
      if (!kept) byId.set(message.id, message)
      else if (message.clientKey && !kept.clientKey) {
        byId.set(message.id, { ...kept, clientKey: message.clientKey })
      }
    }
  }

  return [...byId.values()].sort((left, right) => {
    const timeDifference =
      new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
    return timeDifference || right.id.localeCompare(left.id)
  })
}

const isNonce = (id: string) => id.startsWith("mobile-")

// The server's message order, oldest first: by time, then id.
export function sortsBefore(left: Message, right: Message) {
  return (
    left.createdAt < right.createdAt ||
    (left.createdAt === right.createdAt && left.id < right.id)
  )
}

// Client-generated nonce ids (`mobile-…`) mark sends awaiting server ack.
export function isOptimisticMessage(message: Message) {
  return isNonce(message.id)
}

// A message row's list key. A message sent from here keeps the key of its
// optimistic row when the server's copy replaces it: with the key following
// the id, the row was unmounted and mounted again after every send, and its
// avatar and images blinked.
export const messageKey = (message: Message) => message.clientKey ?? message.id

export function replaceMessage(
  messages: Message[],
  messageId: string,
  replacement: Message
) {
  const replaced = messages.find((message) => message.id === messageId)
  const clientKey =
    replaced?.clientKey ?? (isNonce(messageId) ? messageId : undefined)
  return mergeMessages(
    [clientKey ? { ...replacement, clientKey } : replacement],
    messages.filter((message) => message.id !== messageId)
  )
}

// A refetched page keeps the list keys of the rows it replaces.
export function carryClientKeys(next: Message[], current: Message[]) {
  const keys = new Map<string, string>()
  for (const message of current) {
    if (message.clientKey) keys.set(message.id, message.clientKey)
  }
  if (keys.size === 0) return next
  return next.map((message) => {
    const clientKey = keys.get(message.id)
    return clientKey ? { ...message, clientKey } : message
  })
}

// The server's copy of a message this device sent, arriving on the socket
// before the send's own answer: it takes the optimistic row's place and key.
export function replaceOptimisticWith(
  messages: Message[],
  nonce: string | undefined,
  received: Message
) {
  if (!nonce) return mergeMessages(messages, [received])
  const optimistic = messages.find((message) => message.id === nonce)
  return mergeMessages(
    messages.filter((message) => message.id !== nonce),
    [optimistic ? { ...received, clientKey: nonce } : received]
  )
}

// Whether a reaction the person tapped is still shown as guessed. The
// server's word on it (a broadcast, an answer, a refetch) replaces the
// guess, so a refused tap undoes itself only while nothing has.
export function createReactionGuesses() {
  const versions = new Map<string, number>()
  let epoch = 0
  const keyOf = (messageId: string, emoji: string) => `${messageId}:${emoji}`
  return {
    // Taken as the guess is shown; isUntouched answers for it later.
    mark(messageId: string, emoji: string) {
      const key = keyOf(messageId, emoji)
      return { key, version: versions.get(key) ?? 0, epoch }
    },
    touch(messageId: string, emoji: string) {
      const key = keyOf(messageId, emoji)
      versions.set(key, (versions.get(key) ?? 0) + 1)
    },
    // A refetch replaced every message.
    touchAll() {
      epoch += 1
    },
    isUntouched(mark: { key: string; version: number; epoch: number }) {
      return (
        mark.epoch === epoch && (versions.get(mark.key) ?? 0) === mark.version
      )
    },
  }
}

// A refused tap whose reaction the server has rewritten since: the count is
// the server's, only the person's own mark is still the guess.
export function setOwnReaction(
  message: Message,
  messageId: string,
  emoji: string,
  me: { id: string; name: string } | undefined,
  reacted: boolean
): Message {
  if (message.id !== messageId) return message
  const reactions = message.reactions ?? []
  if (!reactions.some((reaction) => reaction.emoji === emoji)) return message
  return {
    ...message,
    reactions: reactions.map((reaction) => {
      if (reaction.emoji !== emoji) return reaction
      const others = (reaction.reactors ?? []).filter(
        (reactor) => reactor.id !== me?.id
      )
      return {
        ...reaction,
        reactedByCurrentUser: reacted,
        reactors:
          reacted && me ? [...others, { id: me.id, name: me.name }] : others,
      }
    }),
  }
}

// The person's own reaction, shown the moment they tap; the server's answer
// then sets the true count (applyReactionUpdate).
export function toggleOwnReaction(
  message: Message,
  messageId: string,
  emoji: string,
  me: { id: string; name: string } | undefined
): Message {
  if (message.id !== messageId) return message
  const reactions = message.reactions ?? []
  const current = reactions.find((reaction) => reaction.emoji === emoji)
  if (!current) {
    return {
      ...message,
      reactions: [
        ...reactions,
        {
          emoji,
          count: 1,
          reactedByCurrentUser: true,
          reactors: me ? [{ id: me.id, name: me.name }] : [],
        },
      ],
    }
  }
  const on = !current.reactedByCurrentUser
  const count = current.count + (on ? 1 : -1)
  if (count <= 0) {
    return {
      ...message,
      reactions: reactions.filter((reaction) => reaction.emoji !== emoji),
    }
  }
  const others = (current.reactors ?? []).filter(
    (reactor) => reactor.id !== me?.id
  )
  return {
    ...message,
    reactions: reactions.map((reaction) =>
      reaction.emoji === emoji
        ? {
            ...reaction,
            count,
            reactedByCurrentUser: on,
            reactors:
              on && me ? [...others, { id: me.id, name: me.name }] : others,
          }
        : reaction
    ),
  }
}

export function removeMessage(messages: Message[], messageId: string) {
  return messages.filter((message) => message.id !== messageId)
}

export function updateMessageContent(
  messages: Message[],
  messageId: string,
  content: string,
  editedAt: string,
  mentions?: Message["mentions"]
) {
  return messages.map((message) =>
    message.id === messageId
      ? {
          ...message,
          content,
          editedAt,
          mentions: mentions ?? message.mentions,
        }
      : message
  )
}

export function rollbackOptimisticReply(
  messages: Message[],
  messageId: string,
  totalReplyCount: number
) {
  return {
    messages: removeMessage(messages, messageId),
    totalReplyCount: Math.max(0, totalReplyCount - 1),
  }
}

export function applyThreadSummaryUpdate(
  messages: Message[],
  update: RealtimeMessageThreadUpdated
) {
  const threadSummary =
    update.replyCount === 0 || !update.lastReplyAt
      ? null
      : {
          replyCount: update.replyCount,
          lastReplyAt: update.lastReplyAt,
          participants: update.participants,
        }

  return messages.map((message) =>
    message.id === update.threadRootId ? { ...message, threadSummary } : message
  )
}

export function applyReactionUpdate(
  message: Message,
  update: RealtimeMessageReactionUpdated,
  currentUserId?: string
): Message {
  if (message.id !== update.messageId) return message
  const reactions = [...(message.reactions ?? [])]
  const index = reactions.findIndex(
    (reaction) => reaction.emoji === update.emoji
  )
  if (update.count <= 0) {
    if (index >= 0) reactions.splice(index, 1)
    return { ...message, reactions }
  }

  const current = index >= 0 ? reactions[index] : undefined
  const reactors = [...(current?.reactors ?? [])]
  const actorIndex = reactors.findIndex(
    (reactor) => reactor.id === update.actorUserId
  )
  if (update.reactedByActor && actorIndex < 0) {
    reactors.push({ id: update.actorUserId, name: update.actorName })
  } else if (!update.reactedByActor && actorIndex >= 0) {
    reactors.splice(actorIndex, 1)
  }
  const nextReaction = {
    emoji: update.emoji,
    count: update.count,
    reactedByCurrentUser:
      currentUserId === update.actorUserId
        ? update.reactedByActor
        : (current?.reactedByCurrentUser ?? false),
    reactors,
  }
  if (index >= 0) reactions[index] = nextReaction
  else reactions.push(nextReaction)
  return { ...message, reactions }
}

export function realtimeMessageToMessage(message: RealtimeMessage): Message {
  return {
    id: message.id,
    channelId: message.channelId,
    authorId: message.author.id,
    content: message.content,
    type: message.type,
    eventType: message.eventType ?? null,
    eventPayload: message.eventPayload ?? null,
    status: message.status ?? (message.streaming ? "pending" : "complete"),
    createdAt: message.createdAt,
    author: message.author,
    referencedMessageId:
      message.referencedMessage?.id ?? message.forwarded?.messageId ?? null,
    referencedMessage: message.referencedMessage ?? null,
    forwarded: message.forwarded ?? null,
    attachments: message.attachments ?? [],
    embeds: message.embeds ?? [],
    pinned: message.pinned,
    editedAt: message.editedAt ?? null,
    mentions: message.mentions,
    reactions: message.reactions,
    threadRootId: message.threadRootId ?? null,
    routedToLor: message.routedToLor ?? null,
    agentId: message.agentId ?? null,
    threadSummary: null,
    lorReasoning: null,
    lorReasoningSegments: [],
    // Marks a run reply live, so its approval card shows without a reload.
    lorTriggerMessageId: message.lorTriggerMessageId ?? null,
    overrideName: message.overrideName ?? null,
    overrideAvatarUrl: message.overrideAvatarUrl ?? null,
  }
}

export function createOptimisticMessage({
  nonce,
  channelId,
  content,
  author,
  threadRootId = null,
  referencedMessage = null,
  attachments = [],
}: {
  nonce: string
  channelId: string
  content: string | null
  author: {
    id: string
    name: string
    image?: string | null
  }
  threadRootId?: string | null
  referencedMessage?: NonNullable<Message["referencedMessage"]> | null
  attachments?: NonNullable<Message["attachments"]>
}): Message {
  return {
    id: nonce,
    channelId,
    authorId: author.id,
    content,
    type: referencedMessage ? "reply" : "default",
    eventType: null,
    eventPayload: null,
    status: "complete",
    createdAt: new Date().toISOString(),
    author: {
      id: author.id,
      name: author.name,
      image: author.image ?? null,
    },
    referencedMessageId: referencedMessage?.id ?? null,
    referencedMessage,
    forwarded: null,
    attachments,
    embeds: [],
    pinned: false,
    editedAt: null,
    mentions: [],
    reactions: [],
    threadRootId,
    routedToLor: null,
    agentId: null,
    threadSummary: null,
    lorReasoning: null,
    lorReasoningSegments: [],
    overrideName: null,
    overrideAvatarUrl: null,
  }
}
