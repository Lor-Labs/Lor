import {
  type ChannelActivity,
  type RealtimeAgentSession,
  type SessionUncommittedUpdated,
  type SidebarSession,
  type SidebarSessionState,
  uncommittedLinesOf,
} from "@repo/realtime-types"
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useEffect } from "react"
import { useSocket } from "@/context/socket-context"
import { subscribeAppFocus } from "@/lib/app-focus"
import type { AppSocket } from "@/lib/socket"

// Bursty invalidations (run transition + plan update) collapse into one
// fetch. Fixed deadline: a constant stream cannot postpone it.
const COALESCE_MS = 100
const FETCH_TIMEOUT_MS = 10_000

export const workspaceActivityKey = (workspaceId: string) =>
  ["workspace-activity", workspaceId] as const

// Every change that moves a sidebar session row (archive, rename, subscribe)
// runs under this key. Pushes wait while one is in flight, so a snapshot
// taken before the server saved it can't undo the optimistic row.
export const sidebarSessionMutationKey = ["sidebar-session"] as const

function fetchWorkspaceActivity(socket: AppSocket, workspaceId: string) {
  return new Promise<ChannelActivity[]>((resolve, reject) => {
    if (!socket.connected) {
      reject(new Error("Socket disconnected"))
      return
    }
    const timer = setTimeout(
      () => reject(new Error("Workspace activity timed out")),
      FETCH_TIMEOUT_MS
    )
    socket.emit("workspace:activity", { workspaceId }, (result) => {
      clearTimeout(timer)
      if (result.ok) resolve(result.channels)
      else reject(new Error("Workspace activity failed"))
    })
  })
}

// Refetches once any fetch in flight has settled: one started before a
// change may carry the old snapshot, and the server takes one activity
// request per socket at a time, so a parallel fetch would be refused.
function refetchAfterInFlight(queryClient: QueryClient, workspaceId: string) {
  const queryKey = workspaceActivityKey(workspaceId)
  const cache = queryClient.getQueryCache()
  const query = cache.find({ queryKey })
  if (!query || query.state.fetchStatus !== "fetching") {
    void queryClient.invalidateQueries({ queryKey })
    return
  }
  const unsubscribe = cache.subscribe((event) => {
    if (event.query !== query || query.state.fetchStatus === "fetching") return
    unsubscribe()
    void queryClient.invalidateQueries({ queryKey })
  })
}

// Lor channel activity and the user's session rows for the sidebar, fetched
// over the socket. Push-driven, no polling: workspace:activity:updated and
// thread reads refetch, in the background too, so returning to the app
// never replays a burst of changes (a teammate archiving several sessions).
// Reconnects and refocus refetch as a check for missed pushes.
export function useWorkspaceActivity(workspaceId?: string) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: workspaceActivityKey(workspaceId ?? ""),
    queryFn: () => {
      if (!socket || !workspaceId) throw new Error("No workspace")
      return fetchWorkspaceActivity(socket, workspaceId)
    },
    enabled: Boolean(socket && workspaceId),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  useEffect(() => {
    if (!socket || !workspaceId) return
    let coalesceTimer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      if (coalesceTimer) return
      coalesceTimer = setTimeout(() => {
        coalesceTimer = undefined
        if (
          queryClient.isMutating({ mutationKey: sidebarSessionMutationKey }) > 0
        ) {
          return
        }
        refetchAfterInFlight(queryClient, workspaceId)
      }, COALESCE_MS)
    }
    const onActivityUpdated = (payload: { workspaceId: string }) => {
      if (payload.workspaceId === workspaceId) refresh()
    }
    // A code session's +/− moves with every edit: patched, not refetched.
    const onUncommitted = (payload: SessionUncommittedUpdated) => {
      if (payload.workspaceId === workspaceId) {
        patchUncommittedLines(queryClient, payload)
      }
    }
    const unsubscribeFocus = subscribeAppFocus((focused) => {
      if (focused) refresh()
    })
    socket.on("connect", refresh)
    socket.on("workspace:activity:updated", onActivityUpdated)
    socket.on("session:uncommitted:updated", onUncommitted)
    // Reading a session (on any of the user's devices) clears its unread dot.
    socket.on("thread-read:updated", refresh)
    return () => {
      if (coalesceTimer) clearTimeout(coalesceTimer)
      unsubscribeFocus()
      socket.off("connect", refresh)
      socket.off("workspace:activity:updated", onActivityUpdated)
      socket.off("session:uncommitted:updated", onUncommitted)
      socket.off("thread-read:updated", refresh)
    }
  }, [socket, workspaceId, queryClient])

  return data
}

// A row for a session the snapshot doesn't list yet (unarchive, subscribe).
export function sidebarRowFor(session: RealtimeAgentSession): SidebarSession {
  return {
    id: session.id,
    threadRootId: session.threadRootId,
    title: session.title,
    titleEdited: session.titleEditedAt !== null,
    state: "idle",
    loop: session.loopId !== null,
    code: session.mode === "code",
    origin: session.origin,
    creatorId: session.creatorId,
    uncommitted: uncommittedLinesOf(session),
    openPullRequest: session.openPullRequestNumber,
    lastActivityAt: session.lastActivityAt,
  }
}

// A session's sidebar row and its channel, from any loaded snapshot.
export function findSidebarSession(
  queryClient: QueryClient,
  sessionId: string
) {
  for (const [, channels] of queryClient.getQueriesData<ChannelActivity[]>({
    queryKey: ["workspace-activity"],
  })) {
    for (const channel of channels ?? []) {
      const session = channel.sessions.find((row) => row.id === sessionId)
      if (session) return { channelId: channel.channelId, session }
    }
  }
  return undefined
}

export type SidebarSessionChange =
  | { hide: true }
  | { show: SidebarSession }
  | { title: string; titleEdited: boolean }
  // `from`: change only a row in that state (a read clears "unread" but
  // must not stop a spinner).
  | {
      state: SidebarSessionState
      from?: SidebarSessionState
      lastActivityAt?: string
    }

// Await before patchSidebarSession: an in-flight fetch carries an older
// snapshot, and a cancel that lands after the patch would revert it.
export function cancelSidebarFetch(
  queryClient: QueryClient,
  workspaceId: string
) {
  return queryClient.cancelQueries({
    queryKey: workspaceActivityKey(workspaceId),
  })
}

// Edits one session row in place. Synchronous, so a caller can patch the
// session page in the same tick and both type a new title out together.
export function patchSidebarSession(
  queryClient: QueryClient,
  target: {
    workspaceId: string
    channelId: string
    sessionId: string
    // The channel is the sessions home, for an entry made here.
    noChat?: boolean
  },
  change: SidebarSessionChange
) {
  const queryKey = workspaceActivityKey(target.workspaceId)
  queryClient.setQueryData<ChannelActivity[]>(queryKey, (channels) => {
    if (!channels) return channels
    const withChannel = channels.some(
      (channel) => channel.channelId === target.channelId
    )
      ? channels
      : [
          ...channels,
          {
            channelId: target.channelId,
            noChat: target.noChat ?? false,
            sessions: [],
            agentNeeds: [],
            agentWorking: false,
            runningSessions: 0,
          },
        ]
    return withChannel.map((channel) => {
      if (channel.channelId !== target.channelId) return channel
      const listed = channel.sessions.some(
        (session) => session.id === target.sessionId
      )
      if ("hide" in change) {
        return {
          ...channel,
          sessions: channel.sessions.filter(
            (session) => session.id !== target.sessionId
          ),
        }
      }
      if ("show" in change) {
        return listed
          ? channel
          : { ...channel, sessions: [...channel.sessions, change.show] }
      }
      if ("state" in change) {
        return {
          ...channel,
          sessions: channel.sessions.map((session) =>
            session.id === target.sessionId &&
            (!change.from || session.state === change.from)
              ? {
                  ...session,
                  state: change.state,
                  lastActivityAt:
                    change.lastActivityAt ?? session.lastActivityAt,
                }
              : session
          ),
        }
      }
      return {
        ...channel,
        sessions: channel.sessions.map((session) =>
          session.id === target.sessionId
            ? {
                ...session,
                title: change.title,
                titleEdited: change.titleEdited,
              }
            : session
        ),
      }
    })
  })
}

// Only a row the snapshot lists; never adds one.
function patchUncommittedLines(
  queryClient: QueryClient,
  {
    workspaceId,
    channelId,
    sessionId,
    ...uncommitted
  }: SessionUncommittedUpdated
) {
  queryClient.setQueryData<ChannelActivity[]>(
    workspaceActivityKey(workspaceId),
    (channels) =>
      channels?.map((channel) =>
        channel.channelId === channelId
          ? {
              ...channel,
              sessions: channel.sessions.map((session) =>
                session.id === sessionId ? { ...session, uncommitted } : session
              ),
            }
          : channel
      )
  )
}

// Call from onSettled: the last sidebar change in flight refetches the truth,
// which also undoes a failed one.
export function settleSidebarSessions(
  queryClient: QueryClient,
  workspaceId: string
) {
  if (queryClient.isMutating({ mutationKey: sidebarSessionMutationKey }) <= 1) {
    void queryClient.invalidateQueries({
      queryKey: workspaceActivityKey(workspaceId),
    })
  }
}
