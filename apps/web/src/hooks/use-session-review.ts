import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useEffect } from "react"
import { useSocket } from "@/context/socket-context"
import { apiClient } from "@/lib/api-client"

// A code session's pull request review, read live from GitHub. The review
// card in the thread and the Details panel's Review list share it; GitHub's
// webhooks say when to refetch (reference/planned/pr-reviews.md).

const REVIEW_STALE_MS = 60_000
// CI sends a check_run/status webhook every second or so while it runs, and
// each one broadcasts session:review:updated: refetch at most this often.
const REVIEW_REFETCH_COALESCE_MS = 3_000
// After a failed read, webhooks don't refetch until this long has passed;
// the error state has a Retry button.
const REVIEW_ERROR_COOLDOWN_MS = 60_000

export const sessionReviewKey = (sessionId: string) =>
  ["session-review", sessionId] as const

export class SessionReviewError extends Error {
  constructor(readonly status: number) {
    super("Couldn't load the review")
  }
}

export function sessionReviewQueryOptions(sessionId: string) {
  return {
    queryKey: sessionReviewKey(sessionId),
    queryFn: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].review.$get({
        param: { sessionId },
      })
      if (!res.ok) throw new SessionReviewError(res.status)
      const { review } = await res.json()
      return review
    },
    staleTime: REVIEW_STALE_MS,
    // One bounded retry for a 5xx; none for 4xx or rate limits.
    retry: (failureCount: number, error: Error) =>
      failureCount < 1 &&
      !(error instanceof SessionReviewError && error.status < 500),
    retryDelay: 2_000,
    // A card scrolling back into view doesn't re-read a failed review.
    retryOnMount: false,
  }
}

// One socket listener per session however many components read the review,
// so a webhook burst becomes one coalesced refetch, not one per component.
type ReviewListener = {
  count: number
  off: () => void
  timer: ReturnType<typeof setTimeout> | null
}
const listenersBySocket = new WeakMap<object, Map<string, ReviewListener>>()

function refetchReviewSoon(
  queryClient: QueryClient,
  sessionId: string,
  entry: { timer: ReturnType<typeof setTimeout> | null },
  delay = REVIEW_REFETCH_COALESCE_MS
) {
  if (entry.timer) return
  entry.timer = setTimeout(() => {
    entry.timer = null
    const queryKey = sessionReviewKey(sessionId)
    const state = queryClient.getQueryState(queryKey)
    // A read already in flight may predate the webhook: try again after it.
    if (state?.fetchStatus === "fetching") {
      refetchReviewSoon(queryClient, sessionId, entry)
      return
    }
    if (
      state?.status === "error" &&
      Date.now() - state.errorUpdatedAt < REVIEW_ERROR_COOLDOWN_MS
    ) {
      refetchReviewSoon(
        queryClient,
        sessionId,
        entry,
        REVIEW_ERROR_COOLDOWN_MS - (Date.now() - state.errorUpdatedAt)
      )
      return
    }
    void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false })
  }, delay)
}

export function useSessionReview(
  sessionId: string,
  threadRootId: string,
  enabled = true
) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!socket || !enabled) return
    let listeners = listenersBySocket.get(socket)
    if (!listeners) {
      listeners = new Map()
      listenersBySocket.set(socket, listeners)
    }
    const key = `${sessionId}:${threadRootId}`
    let entry = listeners.get(key)
    if (!entry) {
      const created: ReviewListener = { count: 0, timer: null, off: () => {} }
      const onUpdated = (payload: { threadRootId: string }) => {
        if (payload.threadRootId !== threadRootId) return
        refetchReviewSoon(queryClient, sessionId, created)
      }
      socket.on("session:review:updated", onUpdated)
      created.off = () => {
        socket.off("session:review:updated", onUpdated)
        if (created.timer) clearTimeout(created.timer)
      }
      entry = created
      listeners.set(key, entry)
    }
    entry.count++
    const current = entry
    const map = listeners
    return () => {
      current.count--
      if (current.count === 0) {
        current.off()
        if (map.get(key) === current) map.delete(key)
      }
    }
  }, [socket, queryClient, sessionId, threadRootId, enabled])
  return useQuery({ ...sessionReviewQueryOptions(sessionId), enabled })
}

export type SessionReview = NonNullable<
  ReturnType<typeof useSessionReview>["data"]
>
export type ReviewThread = SessionReview["threads"][number]
