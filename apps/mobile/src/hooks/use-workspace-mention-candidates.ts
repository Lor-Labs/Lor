import { LOR_USER_ID } from "@repo/db/constants"
import { useMemo } from "react"
import { agentCreature, useAgentsById } from "@/hooks/use-agents"
import {
  useChannelAgents,
  useChannelHasNoAgent,
} from "@/hooks/use-channel-agent"
import { useWorkspaceMembers } from "@/hooks/use-workspace-members"
import {
  broadcastMentionCandidates,
  type MentionCandidate,
  workspaceMemberToMentionCandidate,
} from "@/lib/mentions"

export function useWorkspaceMentionCandidates({
  workspaceSlug,
  currentUserId,
  broadcasts = true,
  allAgents = false,
}: {
  workspaceSlug: string
  currentUserId?: string
  // Off in sessions, where the server ignores @chat and @here.
  broadcasts?: boolean
  // In sessions: any agent of the workspace can be brought in by name
  // (decision 57).
  allAgents?: boolean
}) {
  const membersState = useWorkspaceMembers(workspaceSlug)
  // A chat can hold several agents (reference/agents-and-chats.md, decision
  // 32), each mentioned by its own id. Lor's own id is not offered beside
  // them: in a chat it only ever meant the first agent. A chat with no agent
  // has none to mention.
  const chatAgents = useChannelAgents()
  const noAgent = useChannelHasNoAgent()
  const workspaceAgents = useAgentsById(allAgents ? workspaceSlug : undefined)
  const agents = useMemo(
    () =>
      allAgents
        ? [...workspaceAgents.values()].map((agent) => ({
            id: agent.id,
            name: agent.name,
            creature: agentCreature(agent),
          }))
        : chatAgents,
    [allAgents, workspaceAgents, chatAgents]
  )
  const candidates = useMemo<MentionCandidate[]>(
    () => [
      ...agents.map((agent, index) => ({
        id: agent.id,
        userId: agent.id,
        name: agent.name,
        image: null,
        isBot: true,
        status: "online" as const,
        label: agent.name,
        // "@lor" still finds the agent that answers by default.
        search:
          `${agent.name}${index === 0 && !allAgents ? " lor" : ""}`.toLocaleLowerCase(),
        creature: agent.creature,
      })),
      ...membersState.members
        .filter(
          (member) =>
            member.userId !== currentUserId &&
            !(
              (noAgent || agents.length > 0) &&
              member.userId === LOR_USER_ID
            ) &&
            !agents.some((agent) => agent.id === member.userId)
        )
        .map(workspaceMemberToMentionCandidate),
      ...(broadcasts ? broadcastMentionCandidates() : []),
    ],
    [
      membersState.members,
      currentUserId,
      broadcasts,
      agents,
      noAgent,
      allAgents,
    ]
  )

  return { ...membersState, candidates }
}
