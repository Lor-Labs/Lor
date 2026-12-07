import { LOR_USER_ID } from "@repo/db/constants"
import type { AgentNeed, TypingIndicatorEvent } from "@repo/realtime-types"
import type { CreatureState } from "@repo/utils/bestiary"
import type { FaceRef } from "@repo/utils/faces"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"
import { useSocket } from "@/context/socket-context"
import { useWorkspace } from "@/context/workspace-context"
import {
  agentCreature,
  channelAgentOf,
  useAgentsById,
  type WorkspaceAgent,
} from "@/hooks/use-agents"
import { useChannelDetail } from "@/hooks/use-channel-detail"
import { useWorkspaceActivity } from "@/hooks/use-workspace-activity"

export type ChannelAgent = {
  id: string
  channelId: string
  name: string
  // Its creature in its colour (agentCreature).
  creature: FaceRef
}

const WORKING_FOR_MS = 15_000
// How long a failed turn is remembered: long enough for the face to show it.
const FAILED_FOR_MS = 5_000

// Working while a turn runs: the worker beats "agent:working" every 10s, and
// the agent typing counts too. As web's channel-agent.tsx. Until a live event
// arrives, the activity snapshot says whether a turn is already running.
// `failed` holds for a few seconds after a turn that ended in failure.
function useAgentWorking(channelId: string, snapshotWorking: boolean) {
  const socket = useSocket()
  // The deadlines belong to the channel that set them.
  const [deadline, setDeadline] = useState<{
    channelId: string | null
    until: number
    failedUntil: number
  }>({ channelId: null, until: 0, failedUntil: 0 })
  const heard = deadline.channelId === channelId
  const until = heard ? deadline.until : 0
  const failedUntil = heard ? deadline.failedUntil : 0
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!socket) return
    const onTyping = (payload: TypingIndicatorEvent) => {
      if (payload.channelId !== channelId || payload.userId !== LOR_USER_ID)
        return
      setDeadline({
        channelId,
        until: Date.now() + WORKING_FOR_MS,
        failedUntil: 0,
      })
    }
    const onWorking = (payload: {
      channelId: string
      working: boolean
      failed?: boolean
    }) => {
      if (payload.channelId !== channelId) return
      const now = Date.now()
      setDeadline({
        channelId,
        until: payload.working ? now + WORKING_FOR_MS : 0,
        failedUntil:
          !payload.working && payload.failed ? now + FAILED_FOR_MS : 0,
      })
    }
    // Events missed while offline: the snapshot refreshed on connect decides.
    const onConnect = () =>
      setDeadline({ channelId: null, until: 0, failedUntil: 0 })
    socket.on("typing:update", onTyping)
    socket.on("agent:working", onWorking)
    socket.on("connect", onConnect)
    return () => {
      socket.off("typing:update", onTyping)
      socket.off("agent:working", onWorking)
      socket.off("connect", onConnect)
    }
  }, [socket, channelId])
  const now = Date.now()
  const pending = until > now
  const failed = failedUntil > now
  const next = Math.min(
    pending ? until : Number.POSITIVE_INFINITY,
    failed ? failedUntil : Number.POSITIVE_INFINITY
  )
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(
      () => setTick((tick) => tick + 1),
      next - Date.now() + 50
    )
    return () => clearTimeout(timer)
  }, [next])
  return { working: heard ? pending : snapshotWorking, failed }
}

// The channel's row in the workspace activity snapshot: needs you while one
// of its approvals or questions waits on you. The channel screens keep that
// snapshot themselves: a channel opened by a link has no Channels tab under
// it to fetch it or hear its pushes.
function useAgentActivity(workspaceId: string | undefined, channelId: string) {
  const { data: activity } = useWorkspaceActivity(workspaceId)
  return activity?.find((row) => row.channelId === channelId)
}

const ChannelAgentContext = createContext<ChannelAgent | null>(null)
// Every agent in the channel, first one first: a chat can hold several
// (reference/agents-and-chats.md, decision 32), each posting as its own
// bot user.
const NO_AGENTS: ChannelAgent[] = []
const ChannelAgentsContext = createContext<ChannelAgent[]>(NO_AGENTS)
// Apart from who it is, so a change of state doesn't re-render every message.
const ChannelAgentStateContext = createContext<CreatureState>("asleep")
// Its turn here just failed: for a few seconds, so its face shows it.
const ChannelAgentFailedContext = createContext(false)
// What "waiting on you" points at: an approval first, else the newest question.
const ChannelAgentNeedContext = createContext<AgentNeed | null>(null)
// Every approval and question waiting on the person here, newest first.
const NO_NEEDS: AgentNeed[] = []
const ChannelAgentNeedsContext = createContext<AgentNeed[]>(NO_NEEDS)
// A text channel with no agent: plain human chat, where nothing answers @Lor.
const NoChannelAgentContext = createContext(false)
// Every agent in the workspace, so one that has left the chat keeps its name.
const WorkspaceAgentsContext = createContext<{
  channelId: string
  agentsById: ReadonlyMap<string, WorkspaceAgent>
} | null>(null)

// Lor's messages in a channel's chat and threads are its agent's: the name
// and creature the team picked (reference/agents-and-chats.md), and what it
// is doing now. Null in a channel with no agent, and in sessions, which use
// WorkspaceAgentsProvider: Lor stays Lor there.
export function ChannelAgentProvider({
  workspaceSlug,
  channelId,
  children,
}: {
  workspaceSlug: string
  channelId: string
  children: ReactNode
}) {
  const { workspace } = useWorkspace()
  const { channel } = useChannelDetail({ workspaceSlug, channelId })
  const agentsById = useAgentsById(workspaceSlug)
  const found = channelAgentOf(channel, agentsById)
  const agent = useMemo(
    () =>
      found
        ? {
            id: found.id,
            channelId,
            name: found.name,
            creature: agentCreature(found),
          }
        : null,
    [found, channelId]
  )
  const agentIds = channel?.agentIds
  const agents = useMemo(
    () =>
      (agentIds ?? []).flatMap((id) => {
        const item = agentsById.get(id)
        return item
          ? {
              id: item.id,
              channelId,
              name: item.name,
              creature: agentCreature(item),
            }
          : []
      }),
    [agentIds, agentsById, channelId]
  )
  const workspaceAgents = useMemo(
    () => ({ channelId, agentsById }),
    [channelId, agentsById]
  )
  const activity = useAgentActivity(workspace?.id, channelId)
  const { working, failed } = useAgentWorking(
    channelId,
    Boolean(activity?.agentWorking)
  )
  const needs = activity?.agentNeeds ?? NO_NEEDS
  const need =
    needs.find((item) => item.kind === "approval") ?? needs[0] ?? null
  const state: CreatureState = need
    ? "needs_you"
    : working
      ? "working"
      : "asleep"
  return (
    <ChannelAgentContext value={agent}>
      <ChannelAgentsContext value={agents}>
        <ChannelAgentStateContext value={state}>
          <ChannelAgentFailedContext value={failed}>
            <ChannelAgentNeedContext value={need}>
              <ChannelAgentNeedsContext value={needs}>
                <NoChannelAgentContext
                  value={
                    channel?.type === "text" && channel.agentIds.length === 0
                  }
                >
                  <WorkspaceAgentsContext value={workspaceAgents}>
                    {children}
                  </WorkspaceAgentsContext>
                </NoChannelAgentContext>
              </ChannelAgentNeedsContext>
            </ChannelAgentNeedContext>
          </ChannelAgentFailedContext>
        </ChannelAgentStateContext>
      </ChannelAgentsContext>
    </ChannelAgentContext>
  )
}

// A session screen sits outside a channel's layout: an agent that joins a
// session by mention answers there as itself (reference/agents-and-chats.md,
// decision 57), so its posts, replies and typing resolve by its id. It has
// no channel agent: Lor's own messages stay the session's coding agent's.
export function WorkspaceAgentsProvider({
  workspaceSlug,
  channelId,
  children,
}: {
  workspaceSlug: string | undefined
  channelId: string
  children: ReactNode
}) {
  const agentsById = useAgentsById(workspaceSlug)
  const value = useMemo(
    () => ({ channelId, agentsById }),
    [channelId, agentsById]
  )
  return (
    <WorkspaceAgentsContext value={value}>{children}</WorkspaceAgentsContext>
  )
}

export function useChannelAgent() {
  return useContext(ChannelAgentContext)
}

// Every agent in the channel, for resolving a mention of one.
export function useChannelAgents() {
  return useContext(ChannelAgentsContext)
}

// The agent that wrote a message here (`message.agentId`): one that left the
// chat keeps its name; one of Lor's own (no agentId) is the first agent's. A
// deleted agent's is null, so the post keeps its bot user's name.
export function useMessageAgent(
  agentId: string | null | undefined
): ChannelAgent | null {
  const first = useContext(ChannelAgentContext)
  const agents = useContext(ChannelAgentsContext)
  const workspaceAgents = useContext(WorkspaceAgentsContext)
  return useMemo(() => {
    if (!agentId) return first
    const here = agents.find((agent) => agent.id === agentId)
    if (here) return here
    const gone = workspaceAgents?.agentsById.get(agentId)
    return gone && workspaceAgents
      ? {
          id: gone.id,
          channelId: workspaceAgents.channelId,
          name: gone.name,
          creature: agentCreature(gone),
        }
      : null
  }, [agentId, first, agents, workspaceAgents])
}

// Tells an agent from a person by a user id (an agent's id is its bot
// user's): the agent, or null.
export function useAgentById() {
  const workspaceAgents = useContext(WorkspaceAgentsContext)
  return useCallback(
    (id: string | null | undefined): ChannelAgent | null => {
      const agent = id ? workspaceAgents?.agentsById.get(id) : undefined
      return agent && workspaceAgents
        ? {
            id: agent.id,
            channelId: workspaceAgents.channelId,
            name: agent.name,
            creature: agentCreature(agent),
          }
        : null
    },
    [workspaceAgents]
  )
}

export function useChannelAgentState() {
  return useContext(ChannelAgentStateContext)
}

export function useChannelAgentFailed() {
  return useContext(ChannelAgentFailedContext)
}

export function useChannelAgentNeed() {
  return useContext(ChannelAgentNeedContext)
}

export function useChannelAgentNeeds() {
  return useContext(ChannelAgentNeedsContext)
}

// What waits on the person, said plainly, so nobody looks for an approval
// card when the agent only asked them something.
export function agentNeedText(need: AgentNeed) {
  return need.kind === "approval"
    ? "needs your approval"
    : "asked you a question"
}

// False outside a channel (sessions), where Lor is the session's agent.
export function useChannelHasNoAgent() {
  return useContext(NoChannelAgentContext)
}

export const AGENT_STATE_TEXT = {
  asleep: "is resting",
  idle: "is here",
  working: "is working",
  needs_you: "is waiting on you",
} as const satisfies Record<CreatureState, string>
