import { LOR_USER_ID } from "@repo/db/constants"
import type {
  AgentWork,
  RealtimeMessage,
  TypingIndicatorEvent,
} from "@repo/realtime-types"
import { useCallback, useEffect, useRef, useState } from "react"
import type { AppSocket } from "@/lib/socket"

export type TypingUser = {
  userId: string
  // Agents all type as Lor (`userId`); this says which one. Null for people
  // and older events.
  agentId: string | null
  name: string
  // An agent's turn: what it is doing and how many tool calls have landed,
  // for its face. Null and 0 until the worker says.
  work: AgentWork | null
  steps: number
  expiresAt: number
}

const sameTyper = (user: TypingUser, userId: string, agentId: string | null) =>
  user.userId === userId && user.agentId === agentId

const TYPING_THROTTLE_MS = 3000
const TYPING_EXPIRE_MS = 5000

export function useTypingIndicator({
  socket,
  channelId,
  currentUserId,
  threadRootId,
}: {
  socket: AppSocket | null
  channelId: string
  currentUserId: string | undefined
  // When set, the hook scopes to a thread: it emits + only listens for typing
  // in that thread, ignoring channel-level typing (and vice-versa).
  threadRootId?: string
}) {
  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([])
  const lastEmitRef = useRef(0)

  const emitTyping = useCallback(() => {
    if (!socket?.connected || !channelId) return
    const now = Date.now()
    if (now - lastEmitRef.current < TYPING_THROTTLE_MS) return
    lastEmitRef.current = now
    socket.emit("typing:start", { channelId, threadRootId })
  }, [socket, channelId, threadRootId])

  useEffect(() => {
    if (!socket) return

    const onTypingUpdate = (payload: TypingIndicatorEvent) => {
      if (payload.channelId !== channelId) return
      if ((payload.threadRootId ?? undefined) !== threadRootId) return
      if (payload.userId === currentUserId) return

      const agentId = payload.agentId ?? null
      setTypingUsers((prev) => {
        const expiresAt = Date.now() + TYPING_EXPIRE_MS
        const existing = prev.find((user) =>
          sameTyper(user, payload.userId, agentId)
        )
        if (existing) {
          return prev.map((user) =>
            sameTyper(user, payload.userId, agentId)
              ? {
                  ...user,
                  name: payload.name,
                  work: payload.work ?? user.work,
                  steps: payload.steps ?? user.steps,
                  expiresAt,
                }
              : user
          )
        }
        return [
          ...prev,
          {
            userId: payload.userId,
            agentId,
            name: payload.name,
            work: payload.work ?? null,
            steps: payload.steps ?? 0,
            expiresAt,
          },
        ]
      })
    }

    // A message from someone ends their typing at once, Lor's included.
    const onMessageCreated = (message: RealtimeMessage) => {
      if (message.channelId !== channelId) return
      // Only a post in this scope ends typing here, as onTypingUpdate scopes.
      if ((message.threadRootId ?? undefined) !== threadRootId) return
      setTypingUsers((prev) => {
        // An agent types as Lor and posts as its own bot user: only its own
        // typing ends (and an older event that named no agent).
        const active = prev.filter(
          (user) =>
            user.userId !== message.author.id &&
            !(
              message.agentId &&
              user.userId === LOR_USER_ID &&
              (user.agentId === null || user.agentId === message.agentId)
            )
        )
        return active.length === prev.length ? prev : active
      })
    }

    socket.on("typing:update", onTypingUpdate)
    socket.on("message:created", onMessageCreated)

    return () => {
      socket.off("typing:update", onTypingUpdate)
      socket.off("message:created", onMessageCreated)
    }
  }, [socket, channelId, currentUserId, threadRootId])

  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now()
      setTypingUsers((prev) => {
        const active = prev.filter((user) => user.expiresAt > now)
        return active.length === prev.length ? prev : active
      })
    }, 1000)

    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    setTypingUsers([])
    lastEmitRef.current = 0
  }, [channelId, threadRootId])

  return { typingUsers, emitTyping }
}
