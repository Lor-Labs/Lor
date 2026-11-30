import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo } from "react"
import {
  fetchThreadPage,
  threadQueryOptions,
} from "@/hooks/use-thread-messages"
import { collectSessionTasks, settledTaskStatus } from "@/lib/lor-subagents"

// A session's subagents and background tasks, from the replies the session
// page has loaded. Same query as the page, so it shares its cache and the
// live tool frames.
export function useSessionTasks(session: {
  workspaceSlug: string
  channelId: string
  threadRootId: string
}) {
  const queryClient = useQueryClient()
  const { workspaceSlug, channelId, threadRootId } = session
  const { data } = useInfiniteQuery(
    threadQueryOptions(queryClient, threadRootId, (params) =>
      fetchThreadPage({ workspaceSlug, channelId, threadRootId }, params)
    )
  )
  return useMemo(() => {
    const tasks = collectSessionTasks(
      (data?.pages ?? []).flatMap((page) => page.data)
    )
    return {
      tasks,
      running: tasks.filter(
        (task) => settledTaskStatus(task.call.task, task.live) === "running"
      ).length,
    }
  }, [data])
}
