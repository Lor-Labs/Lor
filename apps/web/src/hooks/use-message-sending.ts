import { usePostHog } from "@posthog/react"
import {
  type AgentNeed,
  type ChannelActivity,
  type RealtimeMessageEmbedsUpdated,
  type SendMessageAck,
  type SendMessagePayload,
  sessionTitleFromPrompt,
} from "@repo/realtime-types"
import type { InfiniteData, QueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef } from "react"
import type {
  SessionStart,
  SessionStartHandlers,
} from "@/hooks/use-session-start"
import type { ThreadPage } from "@/hooks/use-thread-messages"
import type { Message } from "@/lib/api-types"
import { updateMessagesAcrossPages } from "@/lib/message-cache-utils"
import {
  createOptimisticMessage,
  realtimeMessageToMessage,
} from "@/lib/realtime-adapter"
import type { AppSocket } from "@/lib/socket"

type MessageWithRealtimeShape = ReturnType<typeof realtimeMessageToMessage>

interface MessagePage {
  data: MessageWithRealtimeShape[]
}

interface MessageSenderUser {
  id: string
  name: string
  image?: string | null
}

interface UseMessageSendingOptions {
  socket: AppSocket | null
  queryClient: QueryClient
  channelId: string
  currentUser?: MessageSenderUser
  /**
   * When set, optimistic writes target the thread cache (`["thread", id]`)
   * and the send payload carries `threadRootId`. Use this from the thread
   * panel composer.
   */
  threadRootId?: string
  /** Called with the send nonce when the server rejects the send, so callers
   * can undo state they mirrored off the returned nonce (e.g. the run queue). */
  onSendFailed?: (nonce: string) => void
  /** Set where a send can start a Lor session (channel chat, a human thread,
   * New session): the session shows before the ack. */
  sessionStart?: SessionStartHandlers
}

export function useMessageSending({
  socket,
  queryClient,
  channelId,
  currentUser,
  threadRootId,
  onSendFailed,
  sessionStart,
}: UseMessageSendingOptions) {
  const posthog = usePostHog()
  const pendingNonces = useRef(new Set<string>())
  const sessionStartRef = useRef(sessionStart)
  sessionStartRef.current = sessionStart
  // A cancelled refetch is owed until every send has settled: running it while
  // another send is unacknowledged could commit a snapshot without that send.
  const refetchOwed = useRef(false)
  // Bounded sends that timed out, by everything they sent: sending the same
  // again reuses the nonce, and the server's nonce dedupe returns the original
  // message. Same text with other attachments or settings is a new send.
  const unconfirmed = useRef(new Map<string, string>())

  // Memoize so it's a stable reference across renders — otherwise the
  // useCallback deps below would invalidate every render.
  const cacheKey = useMemo<readonly unknown[]>(
    () => (threadRootId ? ["thread", threadRootId] : ["messages", channelId]),
    [threadRootId, channelId]
  )

  const updateMessagesInCache = useCallback(
    (
      updater: (
        messages: MessageWithRealtimeShape[]
      ) => MessageWithRealtimeShape[]
    ) => {
      queryClient.setQueryData<InfiniteData<MessagePage>>(cacheKey, (old) => {
        if (!old) return old
        return updateMessagesAcrossPages(old, updater)
      })
    },
    [queryClient, cacheKey]
  )

  const prependToFirstPage = useCallback(
    (message: MessageWithRealtimeShape) => {
      queryClient.setQueryData<InfiniteData<MessagePage>>(cacheKey, (old) => {
        if (!old) return old
        return {
          ...old,
          pages: old.pages.map((page, i) =>
            i === 0 ? { ...page, data: [message, ...page.data] } : page
          ),
        }
      })
    },
    [queryClient, cacheKey]
  )

  // A list refetch already in flight would commit a snapshot taken before this
  // send and wipe it from the cache (it reappears only on reload). Cancel it —
  // the rollback is synchronous — and refetch once the send settles.
  const cancelInFlightRefetch = useCallback(() => {
    if (queryClient.isFetching({ queryKey: cacheKey, exact: true }) === 0) {
      return false
    }
    void queryClient.cancelQueries({ queryKey: cacheKey, exact: true })
    return true
  }, [queryClient, cacheKey])

  // Own-nonce reconciliation only; live messages from others live in useChannelMessages.
  useEffect(() => {
    if (!socket) return

    const handleMessageCreated = (
      message: Parameters<typeof realtimeMessageToMessage>[0]
    ) => {
      if (message.channelId !== channelId) return
      if (!message.nonce || !pendingNonces.current.has(message.nonce)) return

      pendingNonces.current.delete(message.nonce)
      updateMessagesInCache((messages) =>
        messages.map((m) =>
          m.id === message.nonce ? realtimeMessageToMessage(message) : m
        )
      )
    }

    socket.on("message:created", handleMessageCreated)
    return () => {
      socket.off("message:created", handleMessageCreated)
    }
  }, [socket, channelId, updateMessagesInCache])

  useEffect(() => {
    if (!socket) return

    const handleEmbedsUpdated = (update: RealtimeMessageEmbedsUpdated) => {
      if (update.channelId !== channelId) return

      updateMessagesInCache((messages) =>
        messages.map((m) =>
          m.id === update.messageId ? { ...m, embeds: update.embeds } : m
        )
      )
      if (threadRootId === update.messageId) {
        queryClient.setQueryData<InfiniteData<ThreadPage>>(
          ["thread", threadRootId],
          (old) =>
            old
              ? {
                  ...old,
                  pages: old.pages.map((page) => ({
                    ...page,
                    root: page.root
                      ? { ...page.root, embeds: update.embeds }
                      : page.root,
                  })),
                }
              : old
        )
      }
    }

    socket.on("message:embeds:updated", handleEmbedsUpdated)
    return () => {
      socket.off("message:embeds:updated", handleEmbedsUpdated)
    }
  }, [socket, channelId, threadRootId, queryClient, updateMessagesInCache])

  const handleSend = useCallback(
    (
      content: string,
      options?: {
        mentions: Message["mentions"]
        referencedMessage?: Message["referencedMessage"]
        attachments?: Message["attachments"]
        toPeople?: boolean
        // New session view: start a session in this channel.
        startSession?: boolean
        // A session start: this repo and branch, or a new branch made from
        // it.
        code?: SendMessagePayload["code"]
        // With code: Claude Code or Codex runs it instead of Lor's own agent.
        harness?: SendMessagePayload["harness"]
        // With startSession: the tool profile the session works with.
        agentProfileId?: string
        // A Claude Code session: the mode for the turn this message starts.
        claudeCodeMode?: SendMessagePayload["claudeCodeMode"]
        // In a session: the model, effort and fast mode for that turn, as
        // the session's harness names them.
        model?: string
        effort?: string
        fast?: boolean
        // With startSession: "Continue in Code" from this session.
        continueFrom?: { id: string; title: string }
        // Cmd+Enter: a session start stays where it was sent.
        stay?: boolean
        onFailed?: (error: string) => void
        // Fail the send when the server hasn't answered by then.
        ackTimeoutMs?: number
      }
    ) => {
      if (!socket?.connected || !currentUser) return undefined

      const { onFailed: _onFailed, ackTimeoutMs, ...sent } = options ?? {}
      const sendKey = JSON.stringify([threadRootId, content, sent])
      const nonce =
        (ackTimeoutMs && unconfirmed.current.get(sendKey)) ||
        crypto.randomUUID()
      pendingNonces.current.add(nonce)

      const author = {
        id: currentUser.id,
        name: currentUser.name,
        image: currentUser.image ?? null,
      }

      if (cancelInFlightRefetch()) refetchOwed.current = true
      // Only New session starts a session. `@Lor` in the chat or a human
      // thread is a normal post that wakes the channel's agent, which
      // answers where it was asked.
      const handlers = sessionStartRef.current
      const startsSession = Boolean(options?.startSession)
      // The client picks the new session's ids, so it can show the session
      // before the ack; the server inserts the rows under them.
      const startIds =
        startsSession && handlers
          ? { id: crypto.randomUUID(), threadRootId: crypto.randomUUID() }
          : null
      const code = startsSession ? options?.code : undefined
      const harness = code ? options?.harness : undefined
      const source = options?.startSession ? options.continueFrom : undefined
      const start: SessionStart | null = startIds
        ? {
            ...startIds,
            origin: "new",
            ...(code ? { code } : {}),
            ...(harness ? { harness } : {}),
            ...(source ? { source } : {}),
            agentProfileId: options?.agentProfileId ?? null,
            title: sessionTitleFromPrompt(content),
            stay: Boolean(options?.stay),
            message: {
              ...createOptimisticMessage(
                nonce,
                channelId,
                content || null,
                author,
                options?.mentions ?? [],
                undefined,
                options?.attachments ?? [],
                true
              ),
              threadRootId: startIds.threadRootId,
            },
          }
        : null
      if (start) handlers?.starting(start)
      if (!startsSession) {
        prependToFirstPage(
          createOptimisticMessage(
            nonce,
            channelId,
            content || null,
            author,
            options?.mentions ?? [],
            options?.referencedMessage ?? undefined,
            options?.attachments ?? [],
            options?.toPeople ? false : null
          )
        )
      }

      const referencedMessageId = options?.referencedMessage?.id
      const attachments = options?.attachments ?? undefined
      const payload: SendMessagePayload = {
        channelId,
        content: content || undefined,
        nonce,
        referencedMessageId,
        threadRootId,
        attachments,
        toPeople: options?.toPeople || undefined,
        startSession: options?.startSession || undefined,
        code,
        harness,
        agentProfileId: start ? (start.agentProfileId ?? undefined) : undefined,
        claudeCodeMode: options?.claudeCodeMode,
        model: options?.model,
        effort: options?.effort,
        fast: options?.fast || undefined,
        continueFrom: source?.id,
        newSession: start
          ? { id: start.id, threadRootId: start.threadRootId }
          : undefined,
      }
      const refetchWhenSettled = () => {
        if (refetchOwed.current && pendingNonces.current.size === 0) {
          refetchOwed.current = false
          void queryClient.invalidateQueries({
            queryKey: cacheKey,
            exact: true,
          })
        }
      }
      const onAck: SendMessageAck = (result) => {
        if (cancelInFlightRefetch()) refetchOwed.current = true
        pendingNonces.current.delete(nonce)
        if (result.ok) {
          // The sender gets no broadcast of their own message: the chat
          // list learns of it here (its preview is written by the server).
          if (!threadRootId) {
            void queryClient.invalidateQueries({ queryKey: ["chats"] })
          }
          // A post answers an agent's questions in the same place (the
          // chat, or the thread on or of the question): they clear now,
          // not when the agent's turn ends (LOR-180). The refetch confirms.
          const place = threadRootId ?? null
          const answers = (need: AgentNeed) =>
            need.kind === "question" &&
            (need.threadRootId === place || need.messageId === place)
          for (const [key, rows] of queryClient.getQueriesData<
            ChannelActivity[]
          >({ queryKey: ["workspace-activity"] })) {
            const row = rows?.find((item) => item.channelId === channelId)
            if (!row?.agentNeeds.some(answers)) continue
            queryClient.setQueryData<ChannelActivity[]>(key, (current) =>
              current?.map((item) =>
                item.channelId === channelId
                  ? {
                      ...item,
                      agentNeeds: item.agentNeeds.filter(
                        (need) => !answers(need)
                      ),
                    }
                  : item
              )
            )
            void queryClient.invalidateQueries({ queryKey: key })
          }
          // The server moved the message into a new Lor session (`@Lor` in
          // chat or a human thread), so it leaves this list.
          const movedToSession =
            result.message.threadRootId !== (threadRootId ?? null)
          if (start) {
            if (movedToSession && result.session) {
              posthog.capture("session_started", {
                origin: start.origin,
                session_mode: result.session.mode,
                harness: result.session.harness,
                continued_session: Boolean(start.source),
              })
              sessionStartRef.current?.started(start, result.session)
            } else {
              // The server posted it here instead; the list refetches.
              sessionStartRef.current?.failed(start)
              refetchOwed.current = true
            }
          } else {
            posthog.capture("message_sent", {
              message_context: threadRootId ? "thread" : "channel",
              has_attachments: Boolean(attachments?.length),
              sent_to_people: Boolean(options?.toPeople),
            })
          }
          updateMessagesInCache((messages) =>
            movedToSession
              ? messages.filter((message) => message.id !== nonce)
              : messages.map((message) =>
                  message.id === nonce
                    ? realtimeMessageToMessage(result.message)
                    : message
                )
          )
        } else {
          console.error("[chat] send failed:", result.error)
          updateMessagesInCache((messages) =>
            messages.filter((message) => message.id !== nonce)
          )
          onSendFailed?.(nonce)
          options?.onFailed?.(result.error)
          if (start) sessionStartRef.current?.failed(start)
        }
        refetchWhenSettled()
      }
      if (ackTimeoutMs) {
        // An unanswered send fails, but the server may still post it: a late
        // answer refetches the list (the sender gets no created echo), and
        // sending the same message again reuses this nonce.
        let timedOut = false
        const timer = setTimeout(() => {
          timedOut = true
          unconfirmed.current.set(sendKey, nonce)
          refetchOwed.current = true
          onAck({ ok: false, error: "Couldn't confirm it was sent. Try again" })
        }, ackTimeoutMs)
        socket.emit("message:send", payload, (result) => {
          clearTimeout(timer)
          if (result.ok && unconfirmed.current.get(sendKey) === nonce) {
            unconfirmed.current.delete(sendKey)
          }
          if (!timedOut) return onAck(result)
          if (!result.ok) return
          refetchOwed.current = true
          refetchWhenSettled()
        })
      } else {
        socket.emit("message:send", payload, onAck)
      }
      // The optimistic message's id until the created echo — callers use it
      // to mirror the send into other optimistic state (e.g. the run queue).
      return nonce
    },
    [
      socket,
      currentUser,
      channelId,
      threadRootId,
      queryClient,
      cacheKey,
      cancelInFlightRefetch,
      prependToFirstPage,
      updateMessagesInCache,
      onSendFailed,
      posthog,
    ]
  )

  return { handleSend, pendingNonces }
}
