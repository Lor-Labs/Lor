import { toast } from "@repo/ui/components/toast"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  returnToRunQueue,
  runQueueKey,
  takeFromRunQueue,
} from "@/hooks/use-run-queue"
import { apiClient } from "@/lib/api-client"
import type { Message } from "@/lib/api-types"

const STEER_WHEN_READY_TIMEOUT_MS = 10_000

class QueueRequestError extends Error {
  constructor(
    message: string,
    readonly consumed: boolean
  ) {
    super(message)
  }
}

export function useQueuedMessageSteering({
  messages,
  currentUserId,
  pendingNonces,
}: {
  messages: Message[]
  currentUserId: string | undefined
  pendingNonces?: { current: Set<string> }
}) {
  const [steerWhenReady, setSteerWhenReady] = useState(false)
  const steerWhenReadyRef = useRef(false)
  const steerWhenReadyNonceRef = useRef<string | null>(null)
  const steerWhenReadyScopeRef = useRef<string | null>(null)
  const steerWhenReadyKnownIdsRef = useRef<Set<string>>(new Set())
  // What the deferred Enter asked for: to interrupt Lor, or Send now.
  const steerWhenReadyActionRef = useRef<"interrupt" | "send">("interrupt")
  steerWhenReadyRef.current = steerWhenReady

  const clearDeferredSteering = useCallback(() => {
    steerWhenReadyRef.current = false
    steerWhenReadyActionRef.current = "interrupt"
    steerWhenReadyNonceRef.current = null
    steerWhenReadyScopeRef.current = null
    steerWhenReadyKnownIdsRef.current = new Set()
    setSteerWhenReady(false)
  }, [])

  const latestOwnMessage = useMemo(
    () =>
      [...messages]
        .reverse()
        .find((message) => message.authorId === currentUserId) ?? null,
    [currentUserId, messages]
  )

  // Steering hands the message to Lor's active run, so it leaves the queue
  // (and joins the transcript) at once; a failure puts it back.
  const queryClient = useQueryClient()
  const steer = useMutation({
    mutationFn: async (message: Message) => {
      const res = await apiClient.v1.runs["queued-messages"][
        ":messageId"
      ].steer.$post({ param: { messageId: message.id } })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string
        } | null
        throw new Error(
          body?.message ?? "Couldn't interrupt Lor with this message"
        )
      }
    },
    onMutate: (message) => ({
      previous: takeFromRunQueue(queryClient, message),
    }),
    onError: (error, message, context) => {
      queryClient.setQueryData(
        runQueueKey(message.channelId, message.threadRootId),
        context?.previous
      )
      toast.error(error.message)
    },
  })

  const steerMessage = useCallback(
    (message: Message) => {
      if (steer.isPending || pendingNonces?.current.has(message.id)) return
      steer.mutate(message)
    },
    [pendingNonces, steer]
  )

  // Send now (LOR-137): the run that is already working reads the message
  // at its next step and answers in the reply it is writing. Nothing is
  // stopped, so background subagents keep going. It leaves the queue for
  // the transcript at once; a refusal puts it back.
  const sendNow = useMutation({
    mutationFn: async (message: Message) => {
      const res = await apiClient.v1.runs["queued-messages"][":messageId"][
        "send-now"
      ].$post({ param: { messageId: message.id } })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string
        } | null
        throw new QueueRequestError(
          body?.message ?? "Couldn't send this message now",
          res.status === 409 &&
            body?.message === "Message was already picked up"
        )
      }
    },
    onMutate: (message) => ({
      previous: takeFromRunQueue(queryClient, message),
    }),
    onError: (error, message, context) => {
      if (!(error instanceof QueueRequestError && error.consumed)) {
        returnToRunQueue(queryClient, message, context?.previous)
      }
      toast.error(error.message)
    },
  })
  const sendMessageNow = useCallback(
    (message: Message) => {
      if (sendNow.isPending || pendingNonces?.current.has(message.id)) return
      sendNow.mutate(message)
    },
    [pendingNonces, sendNow]
  )
  // The latest own message still has its optimistic id: remember what Enter
  // asked for until the server echo gives it the real one.
  const deferLatestOwnMessage = useCallback(
    (action: "interrupt" | "send") => {
      if (!latestOwnMessage) return
      const scope = `${latestOwnMessage.channelId}:${latestOwnMessage.threadRootId ?? "channel"}`
      steerWhenReadyRef.current = true
      steerWhenReadyActionRef.current = action
      steerWhenReadyNonceRef.current = latestOwnMessage.id
      steerWhenReadyScopeRef.current = scope
      steerWhenReadyKnownIdsRef.current = new Set(
        messages
          .filter(
            (message) =>
              message.authorId === currentUserId &&
              `${message.channelId}:${message.threadRootId ?? "channel"}` ===
                scope
          )
          .map((message) => message.id)
      )
      setSteerWhenReady(true)
    },
    [currentUserId, latestOwnMessage, messages]
  )

  // Enter on an empty composer, where Send now is offered: the gentle way
  // first, so it does not stop a subagent.
  const sendLatestOwnMessageNow = useCallback(() => {
    if (!latestOwnMessage || sendNow.isPending || steerWhenReadyRef.current) {
      return
    }
    if (pendingNonces?.current.has(latestOwnMessage.id)) {
      deferLatestOwnMessage("send")
      return
    }
    sendNow.mutate(latestOwnMessage)
  }, [deferLatestOwnMessage, latestOwnMessage, pendingNonces, sendNow])

  const steerLatestOwnMessage = useCallback(() => {
    if (!latestOwnMessage || steer.isPending || steerWhenReadyRef.current) {
      return
    }
    if (pendingNonces?.current.has(latestOwnMessage.id)) {
      deferLatestOwnMessage("interrupt")
      return
    }
    steer.mutate(latestOwnMessage)
  }, [deferLatestOwnMessage, latestOwnMessage, pendingNonces, steer])

  // A thread send appears in the queue immediately under its optimistic
  // nonce. If Enter is pressed again before the server echo swaps in the real
  // id, remember the intent and act on it as soon as that id is actionable.
  useEffect(() => {
    if (!steerWhenReady) return
    const timeout = setTimeout(
      clearDeferredSteering,
      STEER_WHEN_READY_TIMEOUT_MS
    )
    return () => clearTimeout(timeout)
  }, [clearDeferredSteering, steerWhenReady])

  useEffect(() => {
    if (!steerWhenReady) return
    const nonce = steerWhenReadyNonceRef.current
    const scope = steerWhenReadyScopeRef.current
    if (!nonce || !scope || pendingNonces?.current.has(nonce)) return

    const replacement = messages.find(
      (message) =>
        message.authorId === currentUserId &&
        `${message.channelId}:${message.threadRootId ?? "channel"}` === scope &&
        !steerWhenReadyKnownIdsRef.current.has(message.id) &&
        !pendingNonces?.current.has(message.id)
    )

    const action = steerWhenReadyActionRef.current
    clearDeferredSteering()
    if (!replacement) return
    if (action === "send") sendNow.mutate(replacement)
    else steer.mutate(replacement)
  }, [
    clearDeferredSteering,
    currentUserId,
    messages,
    pendingNonces,
    sendNow,
    steer,
    steerWhenReady,
  ])

  // A deferred Send now stops nothing, so it does not read as "Stopping Lor".
  const interruptWhenReady =
    steerWhenReady && steerWhenReadyActionRef.current === "interrupt"
  return {
    canSteerLatestOwnMessage: Boolean(latestOwnMessage),
    isSteering: steer.isPending || interruptWhenReady,
    steerLatestOwnMessage,
    steerMessage,
    sendMessageNow,
    sendLatestOwnMessageNow,
    steeringMessageId: steer.isPending
      ? (steer.variables?.id ?? null)
      : interruptWhenReady
        ? steerWhenReadyNonceRef.current
        : null,
  }
}
