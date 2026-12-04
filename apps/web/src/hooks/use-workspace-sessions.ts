import type { InferResponseType } from "@repo/api-client"
import { toast } from "@repo/ui/components/toast"
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { useEffect } from "react"
import { useSocket } from "@/context/socket-context"
import { channelSessionsKey } from "@/hooks/use-channel-sessions"
import {
  cancelSidebarFetch,
  patchSidebarSession,
  settleSidebarSessions,
  sidebarSessionMutationKey,
} from "@/hooks/use-workspace-activity"
import { apiClient } from "@/lib/api-client"

type WorkspaceSessionsPage = InferResponseType<
  (typeof apiClient.v1.workspaces)[":workspaceSlug"]["sessions"]["$get"],
  200
>
export type WorkspaceSession = WorkspaceSessionsPage["sessions"][number]

export type WorkspaceSessionsFilter = {
  // "mine": sessions the person started or follows.
  scope: "mine" | "all"
  status: "open" | "archived" | "all"
  q: string
}

// Every filter of the All sessions page shares this prefix, so an archive
// anywhere in the app refreshes them all.
export const workspaceSessionsKey = ["workspace-sessions"] as const

function workspaceSessionsQueryOptions(
  workspaceSlug: string,
  { scope, status, q }: WorkspaceSessionsFilter
) {
  return infiniteQueryOptions({
    queryKey: [...workspaceSessionsKey, workspaceSlug, status, scope, q],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].sessions.$get(
        {
          param: { workspaceSlug },
          query: {
            scope,
            status,
            ...(q ? { q } : {}),
            offset: String(pageParam),
          },
        }
      )
      if (!res.ok) throw new Error("Failed to load sessions")
      return res.json()
    },
    getNextPageParam: (page) => page.nextOffset ?? undefined,
  })
}

const PREFETCH_FRESH_MS = 15_000

// Warms lists before they are asked for, so opening the page and switching
// its filters show rows at once: the default list on hovering the sidebar's
// Sessions title, every filter once the page is up.
export function prefetchWorkspaceSessions(
  queryClient: QueryClient,
  workspaceSlug: string,
  filters: Omit<WorkspaceSessionsFilter, "q">[] = [
    { scope: "mine", status: "open" },
  ]
) {
  for (const filter of filters) {
    void queryClient.prefetchInfiniteQuery({
      ...workspaceSessionsQueryOptions(workspaceSlug, { ...filter, q: "" }),
      staleTime: PREFETCH_FRESH_MS,
    })
  }
}

// The All sessions page's list (LOR-205): sessions in every chat the person
// can see and the ones with no chat. Runs, titles and archives push
// workspace activity, which refreshes it.
export function useWorkspaceSessions(
  workspaceSlug: string,
  { scope, status, q }: WorkspaceSessionsFilter
) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!socket) return
    // Waits while a session change is in flight, like the sidebar.
    const refresh = () => {
      if (
        queryClient.isMutating({ mutationKey: sidebarSessionMutationKey }) > 0
      ) {
        return
      }
      void queryClient.invalidateQueries({ queryKey: workspaceSessionsKey })
    }
    socket.on("workspace:activity:updated", refresh)
    return () => {
      socket.off("workspace:activity:updated", refresh)
    }
  }, [socket, queryClient])

  return useInfiniteQuery({
    ...workspaceSessionsQueryOptions(workspaceSlug, { scope, status, q }),
    // Typing in the search keeps the last results up (the page narrows them
    // itself) until the new ones land. A filter switch never does: it shows
    // its own cached rows or the loader at once.
    placeholderData: (previous, previousQuery) => {
      const key = previousQuery?.queryKey
      return key?.[1] === workspaceSlug && key[2] === status && key[3] === scope
        ? previous
        : undefined
    },
  })
}

// Archive and unarchive move a session to the other status's list: it leaves
// every loaded Open or Archived page at once, and in a status All list, which
// holds both, it stays and changes state. The refetch brings the true pages.
export function dropWorkspaceSessions(
  queryClient: QueryClient,
  sessionIds: string[],
  archived: boolean
) {
  const moved = new Set(sessionIds)
  const archivedAt = archived ? new Date().toISOString() : null
  const lists = queryClient
    .getQueryCache()
    .findAll({ queryKey: workspaceSessionsKey })
  for (const { queryKey } of lists) {
    const mixed = queryKey[2] === "all"
    queryClient.setQueryData<InfiniteData<WorkspaceSessionsPage>>(
      queryKey,
      (data) => {
        if (!data) return data
        if (mixed) {
          return {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              sessions: page.sessions.map((row) =>
                moved.has(row.id)
                  ? { ...row, archivedAt, archivedByName: null }
                  : row
              ),
            })),
          }
        }
        let dropped = 0
        const pages = data.pages.map((page) => {
          const sessions = page.sessions.filter((row) => !moved.has(row.id))
          dropped += page.sessions.length - sessions.length
          return { ...page, sessions }
        })
        return dropped === 0
          ? data
          : {
              ...data,
              pages: pages.map((page) => ({
                ...page,
                total: Math.max(0, page.total - dropped),
              })),
            }
      }
    )
  }
}

const deferredRefresh = new WeakMap<QueryClient, () => void>()

// An archive's list refetch waits while any other session change is in
// flight (its rows would come back with their old state). Whichever change
// settles last, subscribers included, then refetches the lists.
export function settleWorkspaceSessions(queryClient: QueryClient) {
  const pending = () =>
    queryClient.isMutating({ mutationKey: sidebarSessionMutationKey })
  // The settling mutation still counts itself.
  if (pending() <= 1) {
    void queryClient.invalidateQueries({ queryKey: workspaceSessionsKey })
    return
  }
  if (deferredRefresh.has(queryClient)) return
  const unsubscribe = queryClient.getMutationCache().subscribe(() => {
    if (pending() > 0) return
    unsubscribe()
    deferredRefresh.delete(queryClient)
    void queryClient.invalidateQueries({ queryKey: workspaceSessionsKey })
  })
  deferredRefresh.set(queryClient, unsubscribe)
}

// Enough at once to clear a long list quickly without a burst of run stops.
const BULK_CONCURRENCY = 4

async function setArchived(sessionId: string, archived: boolean) {
  const res = await apiClient.v1.sessions[":sessionId"].$patch({
    param: { sessionId },
    json: { archived },
  })
  if (!res.ok) throw new Error("Couldn't update the session")
}

type BulkChange = {
  sessions: Pick<WorkspaceSession, "id" | "channelId">[]
  archived: boolean
}

// Archive or unarchive the sessions picked on the All sessions page: one
// toast for the lot, with Undo after an archive.
export function useBulkArchiveSessions(workspaceId: string | undefined) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationKey: sidebarSessionMutationKey,
    mutationFn: async ({ sessions, archived }: BulkChange) => {
      const queue = [...sessions]
      const done: BulkChange["sessions"] = []
      await Promise.all(
        Array.from({ length: BULK_CONCURRENCY }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            await setArchived(next.id, archived)
              .then(() => done.push(next))
              .catch(() => {})
          }
        })
      )
      return { done, failed: sessions.length - done.length }
    },
    onMutate: async ({ sessions, archived }) => {
      await queryClient.cancelQueries({ queryKey: workspaceSessionsKey })
      dropWorkspaceSessions(
        queryClient,
        sessions.map((session) => session.id),
        archived
      )
      if (archived && workspaceId) {
        await cancelSidebarFetch(queryClient, workspaceId)
        for (const session of sessions) {
          patchSidebarSession(
            queryClient,
            {
              workspaceId,
              channelId: session.channelId,
              sessionId: session.id,
            },
            { hide: true }
          )
        }
      }
    },
    onSuccess: ({ done, failed }, { archived }) => {
      const count = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`
      if (failed > 0) {
        toast.error(
          `Couldn't ${archived ? "archive" : "unarchive"} ${count(failed)}`
        )
      }
      if (done.length === 0) return
      toast(
        `${count(done.length)} ${archived ? "archived" : "unarchived"}`,
        archived
          ? {
              action: {
                label: "Undo",
                onClick: () =>
                  mutation.mutate({ sessions: done, archived: false }),
              },
            }
          : undefined
      )
    },
    onSettled: (_data, _err, { sessions }) => {
      if (workspaceId) settleSidebarSessions(queryClient, workspaceId)
      settleWorkspaceSessions(queryClient)
      for (const channelId of new Set(sessions.map((s) => s.channelId))) {
        void queryClient.invalidateQueries({
          queryKey: channelSessionsKey(channelId),
        })
      }
    },
  })
  return mutation
}
