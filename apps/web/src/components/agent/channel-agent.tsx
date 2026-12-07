import { LOR_USER_ID } from "@repo/db/constants"
import type {
  AgentNeed,
  ChannelActivity,
  TypingIndicatorEvent,
} from "@repo/realtime-types"
import type { CreatureState } from "@repo/utils/bestiary"
import type { FaceRef } from "@repo/utils/faces"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"
import { useSocket } from "@/context/socket-context"
import {
  agentCreature,
  useAgentsById,
  type WorkspaceAgent,
} from "@/hooks/use-agents"
import { workspaceActivityKey } from "@/hooks/use-workspace-activity"
import { channelQueryOptions } from "@/lib/channel-query"

export type ChannelAgent = {
  // The agent's own id: one agent can be in several channels.
  id: string
  channelId: string
  name: string
  // Its creature in its colour (agentCreature).
  creature: FaceRef
  state: CreatureState
  // Its turn here just failed: for a few seconds, so its face shows it.
  failed: boolean
}

const WORKING_FOR_MS = 15_000
// How long a failed turn is remembered: long enough for the face to show it.
const FAILED_FOR_MS = 5_000

type WorkingEvent = {
  channelId: string
  working: boolean
  agentId?: string | null
  failed?: boolean
}

type Deadlines = {
  channelId: string
  // Per agent: working until, and a failed turn shown until.
  until: Map<string, number>
  failed: Map<string, number>
}

const NONE = new Map<string, number>()

function liveIds(deadlines: Map<string, number>, now: number) {
  return [...deadlines]
    .filter(([, at]) => at > now)
    .map(([id]) => id)
    .sort()
    .join(",")
}

// Which of a channel's agents are working: the worker beats "agent:working"
// every 10s while a turn runs (showWorking), and typing counts too. A chat
// can hold several agents, so each event names its agent; one that names
// none is the chat's first agent's. `failed` holds, for a few seconds, the
// agents whose turn just ended in failure.
function useAgentsWorking(
  channelId: string,
  firstAgentId: string | null
): { working: Set<string>; failed: Set<string> } {
  const socket = useSocket()
  // The deadlines belong to the channel that set them.
  const [deadlines, setDeadlines] = useState<Deadlines>({
    channelId,
    until: NONE,
    failed: NONE,
  })
  const mine = deadlines.channelId === channelId
  const until = mine ? deadlines.until : NONE
  const failedUntil = mine ? deadlines.failed : NONE
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!socket) return
    const set = (
      agentId: string | null | undefined,
      at: number,
      failedAt = 0
    ) => {
      const id = agentId ?? firstAgentId
      if (!id) return
      setDeadlines((current) => {
        const same = current.channelId === channelId
        const next = new Map(same ? current.until : NONE)
        const failed = new Map(same ? current.failed : NONE)
        if (at > 0) next.set(id, at)
        else next.delete(id)
        if (failedAt > 0) failed.set(id, failedAt)
        else failed.delete(id)
        return { channelId, until: next, failed }
      })
    }
    const onTyping = (payload: TypingIndicatorEvent) => {
      if (payload.channelId !== channelId || payload.userId !== LOR_USER_ID)
        return
      set(payload.agentId, Date.now() + WORKING_FOR_MS)
    }
    const onWorking = (payload: WorkingEvent) => {
      if (payload.channelId !== channelId) return
      const now = Date.now()
      set(
        payload.agentId,
        payload.working ? now + WORKING_FOR_MS : 0,
        !payload.working && payload.failed ? now + FAILED_FOR_MS : 0
      )
    }
    socket.on("typing:update", onTyping)
    socket.on("agent:working", onWorking)
    return () => {
      socket.off("typing:update", onTyping)
      socket.off("agent:working", onWorking)
    }
  }, [socket, channelId, firstAgentId])
  const now = Date.now()
  const pending = [...until.values(), ...failedUntil.values()].filter(
    (at) => at > now
  )
  const soonest = pending.length > 0 ? Math.min(...pending) : 0
  useEffect(() => {
    if (soonest === 0) return
    const timer = setTimeout(
      () => setTick((tick) => tick + 1),
      soonest - Date.now() + 50
    )
    return () => clearTimeout(timer)
  }, [soonest])
  const workingKey = liveIds(until, now)
  const failedKey = liveIds(failedUntil, now)
  return useMemo(
    () => ({
      working: new Set(workingKey ? workingKey.split(",") : []),
      failed: new Set(failedKey ? failedKey.split(",") : []),
    }),
    [workingKey, failedKey]
  )
}

// The agents in a channel, in the order they were added: each one's name
// and creature, and what it is doing in this channel now
// (reference/agents-and-chats.md, decision 32). Empty when the channel has
// no agent.
// The channel's row in the sidebar's activity snapshot, read without
// becoming one of its observers, so this never changes how that query
// fetches.
function useChannelActivityRow(
  workspaceSlug: string | undefined,
  channelId: string
) {
  const { data: channel } = useQuery({
    ...channelQueryOptions(workspaceSlug ?? "", channelId),
    enabled: Boolean(workspaceSlug && channelId),
  })
  const queryClient = useQueryClient()
  const activityKey = workspaceActivityKey(channel?.workspaceId ?? "")
  const activity = useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    () => queryClient.getQueryData<ChannelActivity[]>(activityKey)
  )
  return {
    channel,
    row: activity?.find((item) => item.channelId === channelId),
  }
}

export function useChannelAgents(
  workspaceSlug: string | undefined,
  channelId: string
): ChannelAgent[] {
  const { channel, row } = useChannelActivityRow(workspaceSlug, channelId)
  const agents = useAgentsById(workspaceSlug)
  const agentIds = channel?.agentIds
  const { working, failed } = useAgentsWorking(channelId, agentIds?.[0] ?? null)
  // What waits on a person is the channel's, not one agent's: the first
  // agent shows it.
  const needsYou = Boolean(row?.agentNeeds.length)
  return useMemo(
    () =>
      (agentIds ?? []).flatMap((id, index) => {
        const agent = agents.get(id)
        if (!agent) return []
        return {
          id: agent.id,
          channelId,
          name: agent.name,
          creature: agentCreature(agent),
          state:
            needsYou && index === 0
              ? ("needs_you" as const)
              : working.has(id)
                ? ("working" as const)
                : ("asleep" as const),
          failed: failed.has(id),
        }
      }),
    [agents, agentIds, channelId, needsYou, working, failed]
  )
}

// The agent that answers when nobody is named: the first one added. Null
// when the channel has no agent.
export function useChannelAgent(
  workspaceSlug: string | undefined,
  channelId: string
): ChannelAgent | null {
  return useChannelAgents(workspaceSlug, channelId)[0] ?? null
}

type ChannelAgentsValue = {
  agents: ChannelAgent[]
  // The agent with this id, here or since removed. An agent's id is also
  // its bot user's, so this tells an agent from a person by a user id.
  byId: (id: string | null | undefined) => ChannelAgent | null
  // The agent that wrote a message here (`message.agentId`), or for one of
  // Lor's own (no agentId) the chat's first agent. Null for an unknown id.
  of: (agentId: string | null | undefined) => ChannelAgent | null
}

const NO_CHANNEL_AGENTS: ChannelAgentsValue = {
  agents: [],
  byId: () => null,
  of: () => null,
}
const ChannelAgentsContext =
  createContext<ChannelAgentsValue>(NO_CHANNEL_AGENTS)
// The approvals and questions waiting on the person here, newest first.
const NO_NEEDS: AgentNeed[] = []
const ChannelAgentNeedsContext = createContext<{
  needs: AgentNeed[]
  workspaceId: string | null
}>({ needs: NO_NEEDS, workspaceId: null })

// An agent that isn't one of the channel's own, with nothing running here.
function restingAgent(agent: WorkspaceAgent, channelId: string): ChannelAgent {
  return {
    id: agent.id,
    channelId,
    name: agent.name,
    creature: agentCreature(agent),
    state: "asleep",
    failed: false,
  }
}

// Under this provider an agent's messages wear its name and creature, and
// Lor's own are the chat's first agent's. Session views use
// WorkspaceAgentsProvider, so Lor stays Lor there.
export function ChannelAgentProvider({
  workspaceSlug,
  channelId,
  children,
}: {
  workspaceSlug: string | undefined
  channelId: string
  children: ReactNode
}) {
  const agents = useChannelAgents(workspaceSlug, channelId)
  const activityRow = useChannelActivityRow(workspaceSlug, channelId)
  const needs = activityRow.row?.agentNeeds ?? NO_NEEDS
  const workspaceId = activityRow.channel?.workspaceId ?? null
  const needsValue = useMemo(
    () => ({ needs, workspaceId }),
    [needs, workspaceId]
  )
  const all = useAgentsById(workspaceSlug)
  const value = useMemo<ChannelAgentsValue>(() => {
    const first = agents[0] ?? null
    // An agent that has since left the channel keeps its name.
    const byId: ChannelAgentsValue["byId"] = (id) => {
      if (!id) return null
      const placed = agents.find((agent) => agent.id === id)
      if (placed) return placed
      const gone = all.get(id)
      return gone ? restingAgent(gone, channelId) : null
    }
    // A deleted agent's posts keep their bot user's name, not the first agent's.
    return {
      agents,
      byId,
      of: (agentId) => (agentId ? byId(agentId) : first),
    }
  }, [agents, all, channelId])
  return (
    <ChannelAgentsContext value={value}>
      <ChannelAgentNeedsContext value={needsValue}>
        {children}
      </ChannelAgentNeedsContext>
    </ChannelAgentsContext>
  )
}

// A session view: an agent that joins a session by mention answers there as
// itself (reference/agents-and-chats.md, decision 57), so its posts, typing
// and subscriber face resolve by its id across the workspace. Lor's own
// messages belong to no agent here: they are the session's coding agent's.
export function WorkspaceAgentsProvider({
  workspaceSlug,
  channelId,
  children,
}: {
  workspaceSlug: string | undefined
  channelId: string
  children: ReactNode
}) {
  const all = useAgentsById(workspaceSlug)
  const value = useMemo<ChannelAgentsValue>(() => {
    const byId: ChannelAgentsValue["byId"] = (id) => {
      const agent = id ? all.get(id) : undefined
      return agent ? restingAgent(agent, channelId) : null
    }
    return { agents: NO_CHANNEL_AGENTS.agents, byId, of: byId }
  }, [all, channelId])
  return <ChannelAgentsContext value={value}>{children}</ChannelAgentsContext>
}

export function useChannelAgentNeeds() {
  return useContext(ChannelAgentNeedsContext).needs
}

export function useChannelAgentNeedsWorkspaceId() {
  return useContext(ChannelAgentNeedsContext).workspaceId
}

// Every agent in the channel.
export function useChannelAgentsContext() {
  return useContext(ChannelAgentsContext).agents
}

// The channel's first agent: the one Lor's own mention, and messages from
// before agents shared a chat, belong to.
export function useChannelAgentContext() {
  return useContext(ChannelAgentsContext).agents[0] ?? null
}

// The agent that wrote a message in this channel.
export function useMessageAgent(agentId: string | null | undefined) {
  return useContext(ChannelAgentsContext).of(agentId)
}

// Tells an agent from a person by a user id: the agent, or null.
export function useAgentById() {
  return useContext(ChannelAgentsContext).byId
}

// The same lookup for a list, where a hook per row can't be called.
export function useAgentOf() {
  return useContext(ChannelAgentsContext).of
}
