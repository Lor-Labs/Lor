import { LOR_USER_ID } from "@repo/db/constants"
import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import type { MentionCandidate } from "@/components/chat/composer/mention-types"
import {
  agentCreature,
  channelAgentOf,
  useAgentsById,
} from "@/hooks/use-agents"
import { apiClient } from "@/lib/api-client"
import { broadcastMentionCandidates } from "@/lib/broadcast-mentions"
import { channelQueryOptions } from "@/lib/channel-query"

function useChannelAudience(workspaceSlug: string, channelId: string) {
  const { data: membersData } = useQuery({
    queryKey: ["workspace-members", workspaceSlug],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].members.$get({
        param: { workspaceSlug },
      })
      if (!res.ok) throw new Error("Failed to fetch workspace members")
      return res.json()
    },
  })
  const { data: channel } = useQuery(
    channelQueryOptions(workspaceSlug, channelId)
  )
  // Under the channel key so channel and project membership invalidations
  // refresh it too.
  const { data: audience } = useQuery({
    queryKey: ["channel", workspaceSlug, channelId, "audience"],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].audience.$get({ param: { workspaceSlug, channelId } })
      if (!res.ok) throw new Error("Failed to fetch who is in the chat")
      return res.json()
    },
  })
  return { members: membersData?.members, channel, audience }
}

// Composer @ suggestions: only people who can see the channel, the same
// audience the server notifies. Bots (Lor) aren't channel members but can be
// mentioned anywhere, except in voice session chats, which are human-only.
// Broadcasts come last, as the @ menu lists them. Session composers pass
// `broadcasts: false`: the server ignores @chat and @here in sessions.
// In a text channel's chat and threads, Lor is the channel's agent and goes
// by its name and creature (reference/always-on-agents.md, decision 32).
// Session composers pass `agent: false`: there Lor is the session's agent.
// They pass `allAgents` too: any agent of the workspace can be brought into
// a session by name (decision 57).
export function useMentionCandidates(
  workspaceSlug: string,
  channelId: string,
  {
    broadcasts = true,
    agent = true,
    allAgents = false,
  }: { broadcasts?: boolean; agent?: boolean; allAgents?: boolean } = {}
) {
  const { members, channel, audience } = useChannelAudience(
    workspaceSlug,
    channelId
  )

  const agents = useAgentsById(workspaceSlug)

  return useMemo<MentionCandidate[]>(() => {
    const humanOnly = channel?.type === "voice"
    // In a text channel's chat, Lor is the agent in that channel. A channel
    // with no agent has nobody to mention.
    const inChat = agent && channel?.type === "text"
    const placed = inChat ? channelAgentOf(channel, agents) : null
    // A chat can hold several agents (reference/agents-and-chats.md,
    // decision 32), and each is mentioned by its own id, which the server
    // routes to it. Lor's own id is not offered beside them: in a chat it
    // only ever meant the first agent.
    const here = allAgents
      ? [...agents.values()]
      : placed
        ? (channel?.agentIds ?? []).flatMap((id) => agents.get(id) ?? [])
        : []
    const audienceIds = new Set(audience?.userIds ?? [])
    const people = (members ?? []).filter((member) =>
      member.isBot
        ? !humanOnly &&
          !(inChat && member.userId === LOR_USER_ID) &&
          !(allAgents && agents.has(member.userId))
        : audienceIds.has(member.userId)
    )
    return [
      ...here.map((item, index) => ({
        id: item.id,
        label: item.name,
        name: item.name,
        // "@lor" still finds the agent that answers by default.
        ...(index === 0 && !allAgents ? { search: "lor" } : {}),
        image: null,
        creature: agentCreature(item),
      })),
      ...people.map((member) => ({
        id: member.userId,
        label: member.name,
        name: member.name,
        image: member.image,
      })),
      ...(broadcasts ? broadcastMentionCandidates() : []),
    ]
  }, [members, channel, audience, broadcasts, agent, allAgents, agents])
}

// People who can see the channel, so who can follow its threads. Bots never
// subscribe.
export function useChannelPeople(workspaceSlug: string, channelId: string) {
  const { members, audience } = useChannelAudience(workspaceSlug, channelId)
  return useMemo(() => {
    const audienceIds = new Set(audience?.userIds ?? [])
    return (members ?? []).filter(
      (member) => !member.isBot && audienceIds.has(member.userId)
    )
  }, [members, audience])
}
