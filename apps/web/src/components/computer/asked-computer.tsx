import { AnimatePresence } from "motion/react"
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"
import { ComputerOverlay } from "@/components/computer/computer-overlay"
import { useAgents } from "@/hooks/use-agents"
import { useChatComputers } from "@/hooks/use-chat-computers"

// The computer opened from an agent's sign-in ask in the chat (LOR-175). It
// is held by the chat, not by the ask's marker: the marker goes when the
// ask is answered or the activity refreshes, and the view a person is
// working in must stay until they close it.
const AskedComputerContext = createContext<(agentId: string) => void>(
  () => undefined
)

export const useOpenAskedComputer = () => useContext(AskedComputerContext)

export function AskedComputerProvider({
  workspaceSlug,
  channelId,
  children,
}: {
  workspaceSlug: string | undefined
  channelId: string
  children: ReactNode
}) {
  const [agentId, setAgentId] = useState<string | null>(null)
  const agents = useAgents(workspaceSlug)
  const { data: computers } = useChatComputers(channelId, agentId !== null)
  // As the chat's panel: the chat's agents that have a computer.
  const eligible = useMemo(
    () =>
      agents.filter((agent) =>
        computers?.some((item) => item.agentId === agent.id)
      ),
    [agents, computers]
  )
  // Its agent left the chat or lost its computer: closed, never another's.
  const gone =
    agentId !== null &&
    computers !== undefined &&
    !eligible.some((agent) => agent.id === agentId)
  useEffect(() => {
    if (gone) setAgentId(null)
  }, [gone])
  // Another chat has its own.
  useEffect(() => {
    if (channelId) setAgentId(null)
  }, [channelId])
  return (
    <AskedComputerContext value={setAgentId}>
      {children}
      <AnimatePresence>
        {agentId !== null && eligible.some((agent) => agent.id === agentId) && (
          <ComputerOverlay
            channelId={channelId}
            agents={eligible}
            agentId={agentId}
            onAgentChange={setAgentId}
            onClose={() => setAgentId(null)}
            origin={null}
          />
        )}
      </AnimatePresence>
    </AskedComputerContext>
  )
}
