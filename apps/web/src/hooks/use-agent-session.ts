import { authClient } from "@repo/auth/client"
import type {
  AgentSessionUpdatedEvent,
  RealtimeAgentSession,
} from "@repo/realtime-types"
import { toast } from "@repo/ui/components/toast"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect } from "react"
import { useSocket } from "@/context/socket-context"
import {
  type ChannelSession,
  channelSessionsKey,
} from "@/hooks/use-channel-sessions"
import { repoTreeKey, sessionChangesKey } from "@/hooks/use-session-changes"
import { prefetchThread } from "@/hooks/use-thread-messages"
import {
  type ThreadSubscriber,
  threadSubscribersKey,
} from "@/hooks/use-thread-subscribers"
import {
  cancelSidebarFetch,
  patchSidebarSession,
  settleSidebarSessions,
  sidebarRowFor,
  sidebarSessionMutationKey,
} from "@/hooks/use-workspace-activity"
import {
  dropWorkspaceSessions,
  settleWorkspaceSessions,
  workspaceSessionsKey,
} from "@/hooks/use-workspace-sessions"
import { apiClient } from "@/lib/api-client"

// Repeated hovers within this window reuse the prefetched pages.
const PREFETCH_FRESH_MS = 10_000

export function agentSessionQueryOptions(sessionId: string) {
  return {
    queryKey: ["agent-session", sessionId] as const,
    queryFn: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].$get({
        param: { sessionId },
      })
      if (!res.ok) throw new Error("Session not found")
      return res.json()
    },
  }
}

// Every file Lor made in the session and every upload, for the rail.
export function sessionFilesQueryOptions(sessionId: string) {
  return {
    queryKey: ["agent-session-files", sessionId] as const,
    queryFn: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].files.$get({
        param: { sessionId },
      })
      if (!res.ok) throw new Error("Couldn't load session files")
      return res.json()
    },
  }
}

// The messages the session started with, for the fold atop its transcript.
export function sessionContextQueryOptions(sessionId: string) {
  return {
    queryKey: ["agent-session-context", sessionId] as const,
    queryFn: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].context.$get({
        param: { sessionId },
      })
      if (!res.ok) throw new Error("Couldn't load the session's context")
      return res.json()
    },
    // Written once at the start; a fork's source can't change before its
    // reply either.
    staleTime: Number.POSITIVE_INFINITY,
  }
}

export type SessionContextSegment = Awaited<
  ReturnType<ReturnType<typeof sessionContextQueryOptions>["queryFn"]>
>["segments"][number]

// What the session's runs touched, for the Details panel.
export function sessionTouchesQueryOptions(sessionId: string) {
  return {
    queryKey: ["agent-session-touches", sessionId] as const,
    queryFn: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].touches.$get({
        param: { sessionId },
      })
      if (!res.ok) throw new Error("Couldn't load what the session touched")
      return res.json()
    },
  }
}

export type SessionTouch = Awaited<
  ReturnType<ReturnType<typeof sessionTouchesQueryOptions>["queryFn"]>
>["items"][number]

export function useAgentSession(sessionId: string) {
  return useQuery(agentSessionQueryOptions(sessionId))
}

export type AgentSessionDetail = NonNullable<
  ReturnType<typeof useAgentSession>["data"]
>

// Warms a session's page and its first transcript page together (row hover,
// click), so opening it doesn't wait for one and then the other.
export function prefetchSession(
  queryClient: QueryClient,
  workspaceSlug: string,
  row: { id: string; channelId: string; threadRootId: string }
) {
  void queryClient.prefetchQuery({
    ...agentSessionQueryOptions(row.id),
    staleTime: PREFETCH_FRESH_MS,
  })
  prefetchThread(
    queryClient,
    { workspaceSlug, channelId: row.channelId, threadRootId: row.threadRootId },
    PREFETCH_FRESH_MS
  )
}

// The session a thread belongs to, from a session page already loaded, so a
// send or an approval there can move its sidebar row optimistically.
export function cachedSessionForThread(
  queryClient: QueryClient,
  threadRootId: string
) {
  return queryClient
    .getQueriesData<AgentSessionDetail>({ queryKey: ["agent-session"] })
    .map(([, detail]) => detail?.session)
    .find((session) => session?.threadRootId === threadRootId)
}

function patchSessionCache(
  queryClient: QueryClient,
  sessionId: string,
  patch: Partial<RealtimeAgentSession>
) {
  queryClient.setQueryData<AgentSessionDetail>(
    agentSessionQueryOptions(sessionId).queryKey,
    (detail) =>
      detail ? { ...detail, session: { ...detail.session, ...patch } } : detail
  )
}

// The sidebar row and the session's cache take the same event in the same
// tick, so a new title types out in the header and the sidebar together
// instead of waiting for the sidebar refetch.
async function applySessionUpdate(
  queryClient: QueryClient,
  session: RealtimeAgentSession
) {
  await cancelSidebarFetch(queryClient, session.workspaceId)
  patchSidebarSession(
    queryClient,
    {
      workspaceId: session.workspaceId,
      channelId: session.channelId,
      sessionId: session.id,
    },
    session.archivedAt
      ? { hide: true }
      : { title: session.title, titleEdited: session.titleEditedAt !== null }
  )
  patchSessionCache(queryClient, session.id, session)
}

// Renames, generated titles and archives from anyone land live on the open
// session (the channel room carries them).
export function useAgentSessionUpdates(sessionId: string) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!socket) return
    const onUpdated = ({ session }: AgentSessionUpdatedEvent) => {
      if (session.id === sessionId)
        void applySessionUpdate(queryClient, session)
    }
    socket.on("session:updated", onUpdated)
    return () => {
      socket.off("session:updated", onUpdated)
    }
  }, [socket, queryClient, sessionId])
}

// Every session the user follows, wherever they are: generated titles also
// reach each subscriber's user room, so they type out in the sidebar even
// when the session isn't open, and opening it shows the new title.
export function useWorkspaceSessionUpdates(workspaceId: string | undefined) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!socket || !workspaceId) return
    const onUpdated = ({ session }: AgentSessionUpdatedEvent) => {
      if (session.workspaceId === workspaceId) {
        void applySessionUpdate(queryClient, session)
      }
    }
    socket.on("session:updated", onUpdated)
    return () => {
      socket.off("session:updated", onUpdated)
    }
  }, [socket, queryClient, workspaceId])
}

// "Fork from here" (code-sessions-runbook.md chunk 6): the server makes the
// session, then it joins your sidebar and opens.
export function useForkSession(workspaceSlug: string) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: async (fork: { sessionId: string; messageId: string }) => {
      const res = await apiClient.v1.sessions[":sessionId"].fork.$post({
        param: { sessionId: fork.sessionId },
        json: { messageId: fork.messageId },
      })
      if (!res.ok) {
        throw new Error(await refusal(res, "Couldn't fork the session"))
      }
      return res.json()
    },
    onSuccess: async ({ session }) => {
      await cancelSidebarFetch(queryClient, session.workspaceId)
      patchSidebarSession(
        queryClient,
        {
          workspaceId: session.workspaceId,
          channelId: session.channelId,
          sessionId: session.id,
        },
        { show: sidebarRowFor(session) }
      )
      void queryClient.invalidateQueries({
        queryKey: channelSessionsKey(session.channelId),
      })
      void navigate({
        to: "/$workspaceSlug/session/$sessionId",
        params: { workspaceSlug, sessionId: session.id },
      })
    },
    onError: (err) => toast.error(err.message),
  })
}

// "Rewind to here": the server moves Lor back; its event row, arriving like
// any message, folds the later turns for everyone.
export function useRewindSession(sessionId: string) {
  return useMutation({
    mutationFn: async (messageId: string) => {
      const res = await apiClient.v1.sessions[":sessionId"].rewind.$post({
        param: { sessionId },
        json: { messageId },
      })
      if (!res.ok) {
        throw new Error(await refusal(res, "Couldn't rewind the session"))
      }
      return res.json()
    },
    onError: (err) => toast.error(err.message),
  })
}

// The server's reason for a refused fork or rewind.
async function refusal(res: Response, fallback: string) {
  const body = (await res.json().catch(() => null)) as {
    message?: string
  } | null
  return body?.message ?? fallback
}

async function patchAgentSession(
  sessionId: string,
  body: { title?: string; archived?: boolean }
) {
  const res = await apiClient.v1.sessions[":sessionId"].$patch({
    param: { sessionId },
    json: body,
  })
  if (!res.ok) throw new Error("Couldn't update the session")
  return res.json()
}

type SessionChange = {
  workspaceId: string
  channelId: string
  sessionId: string
  title?: string
  archived?: boolean
}

// Rename, archive and unarchive show at once on the session page, in the
// sidebar, in the channel's Sessions list and on the All sessions page. A failure rolls the page back;
// the lists refetch. Archiving offers Undo, since the session leaves view.
export function useUpdateAgentSession() {
  const queryClient = useQueryClient()
  const { data: auth } = authClient.useSession()
  const currentUserId = auth?.user.id ?? null
  const mutation = useMutation({
    mutationKey: sidebarSessionMutationKey,
    mutationFn: ({ sessionId, title, archived }: SessionChange) =>
      patchAgentSession(sessionId, { title, archived }),
    onMutate: async (change) => {
      const { sessionId, workspaceId, channelId, title, archived } = change
      if (archived === true) {
        toast("Session archived", {
          action: {
            label: "Undo",
            onClick: () => mutation.mutate({ ...change, archived: false }),
          },
        })
      }
      const queryKey = agentSessionQueryOptions(sessionId).queryKey
      const listKey = channelSessionsKey(channelId)
      await Promise.all([
        queryClient.cancelQueries({ queryKey }),
        queryClient.cancelQueries({ queryKey: listKey }),
        queryClient.cancelQueries({ queryKey: workspaceSessionsKey }),
        cancelSidebarFetch(queryClient, workspaceId),
      ])
      if (archived !== undefined) {
        dropWorkspaceSessions(queryClient, [sessionId], archived)
      }
      const previous = queryClient.getQueryData<AgentSessionDetail>(queryKey)
      // Archive and unarchive move the row to the other filter's list.
      queryClient.setQueriesData<ChannelSession[]>(
        { queryKey: listKey },
        (rows) =>
          archived === undefined
            ? rows?.map((row) =>
                row.id === sessionId && title !== undefined
                  ? { ...row, title, titleEdited: true }
                  : row
              )
            : rows?.filter((row) => row.id !== sessionId)
      )
      if (title !== undefined) {
        patchSessionCache(queryClient, sessionId, {
          title,
          titleEditedAt: new Date().toISOString(),
        })
        patchSidebarSession(queryClient, change, { title, titleEdited: true })
      }
      if (archived === true) {
        patchSessionCache(queryClient, sessionId, {
          archivedAt: new Date().toISOString(),
          archivedById: currentUserId,
        })
        patchSidebarSession(queryClient, change, { hide: true })
      }
      if (archived === false) {
        patchSessionCache(queryClient, sessionId, {
          archivedAt: null,
          archivedById: null,
        })
        // Back in your sidebar only if you follow it.
        const session = previous?.session
        const subscribed = session
          ? queryClient
              .getQueryData<ThreadSubscriber[]>(
                threadSubscribersKey(session.threadRootId)
              )
              ?.some((person) => person.id === currentUserId)
          : false
        if (session && subscribed) {
          patchSidebarSession(queryClient, change, {
            show: sidebarRowFor(session),
          })
        }
      }
      return { previous }
    },
    onSuccess: ({ session }) =>
      patchSessionCache(queryClient, session.id, session),
    onError: (err, { sessionId }, context) => {
      if (context?.previous) {
        queryClient.setQueryData(
          agentSessionQueryOptions(sessionId).queryKey,
          context.previous
        )
      }
      toast.error(err.message)
    },
    onSettled: (
      _data,
      _err,
      { sessionId, workspaceId, channelId, archived }
    ) => {
      // An archived session's files are a read-only snapshot; unarchived,
      // they come from its sandbox again.
      if (archived === false) {
        for (const queryKey of [
          sessionChangesKey(sessionId),
          repoTreeKey(sessionId),
          ["repo-file", sessionId],
          ["session-change-diff", sessionId],
        ])
          void queryClient.invalidateQueries({ queryKey })
      }
      settleSidebarSessions(queryClient, workspaceId)
      void queryClient.invalidateQueries({
        queryKey: channelSessionsKey(channelId),
      })
      settleWorkspaceSessions(queryClient)
    },
  })
  return mutation
}
