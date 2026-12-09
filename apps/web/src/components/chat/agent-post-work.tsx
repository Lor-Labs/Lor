import { CONNECTORS } from "@repo/connectors"
import { LorActivity } from "@/components/chat/lor-activity"
import { LorToolTrail } from "@/components/chat/lor-tool-trail"
import { lorWorkedMs } from "@/components/chat/lor-work-time"
import type { Message } from "@/lib/api-types"
import { connectorForTool } from "@/lib/connector-ui"

// What an agent did before a post in a chat: the session's activity fold
// ("Worked for 4m"), above the answer's bubble. Closed, it names where the
// work happened; open, it lists each tool call and what came back. The calls
// are the ones the worker attached to the post (turnWorkLog in
// agent-inbox.ts): those made since the agent's previous post.
export function AgentPostWork({
  message,
}: {
  message: Pick<Message, "createdAt" | "lorRun" | "lorToolCalls">
}) {
  const toolCalls = message.lorToolCalls ?? []
  const where = [
    ...new Set(
      toolCalls.flatMap((call) => {
        const connector = connectorForTool(call.toolName)
        return connector ? [CONNECTORS[connector].label] : []
      })
    ),
  ].join(", ")
  return (
    <LorActivity
      active={false}
      failed={false}
      toolCount={toolCalls.length}
      errorCount={toolCalls.filter((call) => call.status === "error").length}
      workedMs={lorWorkedMs(message)}
      where={where || undefined}
    >
      <LorToolTrail toolCalls={toolCalls} embedded />
    </LorActivity>
  )
}
