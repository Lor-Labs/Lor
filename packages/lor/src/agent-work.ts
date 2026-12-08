import type { AgentWork } from "@repo/realtime-types"

// What kind of work a tool call is, for the agent's face while it runs
// (LOR-179, typing:update `work`). By name, so connector and MCP tools are
// covered without a list to keep: its own machine, a verb that changes or
// sends something, else reading.
const COMPUTER = new Set(["use_computer", "computer_action", "clone_repo"])
const WRITES =
  /^(send|message|remember|memory_(write|edit|link)|create|update|edit|write|append|add|comment|propose|start|stop|cancel|complete|submit|share|react|show|request|wake|redeploy|restart|rollback|suggest|delete|remove|set|post|reply|resolve|acknowledge|archive|close|assign|merge|upload|enable|disable)(_|$)/

export function agentWorkOf(toolName: string): AgentWork {
  if (COMPUTER.has(toolName)) return "computer"
  return WRITES.test(toolName) ? "writing" : "reading"
}
