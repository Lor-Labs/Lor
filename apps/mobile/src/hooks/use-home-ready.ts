import { useQuery } from "@tanstack/react-query"
import { useUnreadReady } from "@/context/unread-context"
import type { Workspace } from "@/context/workspace-context"
import { useActiveMember } from "@/hooks/use-active-member"
import { agentsQueryOptions } from "@/hooks/use-agents"
import {
  useArchivedChats,
  useChatFilter,
  useChats,
  usePlaceChats,
} from "@/hooks/use-chats"
import {
  useWorkspaceActivity,
  useWorkspaceActivitySettled,
} from "@/hooks/use-workspace-activity"
import { workspaceChannelsQueryOptions } from "@/lib/workspace-channels"

// Everything the Home list draws on its first paint: the chats (with the
// archived chats and Discord channels its filter adds), the agents whose
// faces they wear, the session rows and the unread marks. The splash
// waits for all of it to answer (or fail), so the list appears whole instead
// of filling in and shifting once it is on screen. These are the same
// queries the list reads, so waiting here is their first fetch.
export function useHomeReady(workspace: Workspace | null) {
  const slug = workspace?.slug ?? ""
  const chats = useChats(slug)
  const [filter] = useChatFilter(slug)
  const archived = useArchivedChats(slug, filter.archived)
  const { data: activity } = useWorkspaceActivity(workspace?.id)
  const needsChannels = (activity ?? []).some(
    (entry) =>
      !entry.noChat && entry.sessions.length + entry.agentNeeds.length > 0
  )
  const channels = useQuery({
    ...workspaceChannelsQueryOptions(slug),
    enabled: Boolean(slug) && needsChannels,
  })
  const knownIds = new Set(
    [
      ...(channels.data?.uncategorized ?? []),
      ...(channels.data?.categories.flatMap((category) => category.channels) ??
        []),
      ...(chats.data ?? []),
      ...(filter.archived ? (archived.data ?? []) : []),
    ].map((channel) => channel.id)
  )
  // As the list decides it (chat-list.tsx).
  const placeWork = (activity ?? []).some(
    (entry) =>
      chats.data !== undefined &&
      !entry.noChat &&
      !knownIds.has(entry.channelId) &&
      entry.sessions.length + entry.agentNeeds.length > 0
  )
  const places = usePlaceChats(slug, filter.places || placeWork)
  const agents = useQuery({
    ...agentsQueryOptions(slug),
    enabled: Boolean(slug),
  })
  const activitySettled = useWorkspaceActivitySettled(workspace?.id)
  const unreadReady = useUnreadReady()
  // Whether the "Finish setup" card shows above the list rides on the
  // person's role, only while a workspace's setup is open.
  const member = useActiveMember(
    workspace?.setupPending ? workspace.id : undefined
  )
  if (!workspace) return true
  return (
    !chats.isPending &&
    !(filter.archived && archived.isPending) &&
    !(needsChannels && channels.isPending) &&
    !((filter.places || placeWork) && places.isPending) &&
    !agents.isPending &&
    activitySettled &&
    unreadReady &&
    !(workspace.setupPending && member.isPending)
  )
}
