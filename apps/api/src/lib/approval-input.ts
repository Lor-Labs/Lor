import {
  builtinApprovalTool,
  CONNECTORS,
  parseApprovalTargetKey,
} from "@repo/connectors"
import { and, db, eq, inArray, schema } from "@repo/db"
import type { Approval } from "@repo/db/schema"

// A gated call's arguments as the approval card shows them (approval.payload):
// passed through as the model sent them, for any tool, and only cut so one
// card stays bounded. `truncated` says something was cut.
export type ApprovalInput = {
  arguments: Record<string, unknown>
  truncated: boolean
}

const STRING_MAX_CHARS = 20_000
const TOTAL_MAX_CHARS = 120_000
const MAX_ENTRIES = 200
const MAX_DEPTH = 8

type Bounds = { budget: number; truncated: boolean }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// Entries, keys and small values draw on the same budget as string text, so a
// call made of many tiny values is bounded too.
function spend(bounds: Bounds, cost: number): boolean {
  if (bounds.budget < cost) {
    bounds.truncated = true
    return false
  }
  bounds.budget -= cost
  return true
}

function bounded(value: unknown, depth: number, bounds: Bounds): unknown {
  if (typeof value === "string") {
    const max = Math.max(0, Math.min(STRING_MAX_CHARS, bounds.budget))
    bounds.budget -= Math.min(value.length, max)
    if (value.length <= max) return value
    bounds.truncated = true
    return `${value.slice(0, max)}…`
  }
  if (Array.isArray(value) || isRecord(value)) {
    if (depth >= MAX_DEPTH) {
      bounds.truncated = true
      return "…"
    }
    // Out of budget, a list or group stops taking entries: a placeholder per
    // remaining entry would itself be unbounded.
    if (Array.isArray(value)) {
      if (value.length > MAX_ENTRIES) bounds.truncated = true
      const items: unknown[] = []
      for (const item of value.slice(0, MAX_ENTRIES)) {
        if (!spend(bounds, 1)) break
        items.push(bounded(item, depth + 1, bounds))
      }
      return items
    }
    const entries = Object.entries(value)
    if (entries.length > MAX_ENTRIES) bounds.truncated = true
    const kept: [string, unknown][] = []
    for (const [key, item] of entries.slice(0, MAX_ENTRIES)) {
      if (!spend(bounds, key.length + 1)) break
      kept.push([key, bounded(item, depth + 1, bounds)])
    }
    return Object.fromEntries(kept)
  }
  if (value === null || value === undefined) return null
  return spend(bounds, String(value).length) ? value : "…"
}

export function approvalInput(payload: unknown): ApprovalInput | null {
  if (!isRecord(payload)) return null
  const bounds: Bounds = { budget: TOTAL_MAX_CHARS, truncated: false }
  const args = bounded(payload, 0, bounds)
  return isRecord(args)
    ? { arguments: args, truncated: bounds.truncated }
    : null
}

// Where each gated tool comes from, shown after its name on the card: the
// workspace's MCP server name, the connector, or the session sandbox.
export async function approvalSources(
  workspaceId: string,
  approvals: Pick<Approval, "id" | "kind" | "target">[]
): Promise<Map<string, string>> {
  const targets = new Map(
    approvals.flatMap((approval) => {
      const target =
        approval.kind === "policy" && approval.target
          ? parseApprovalTargetKey(approval.target)
          : null
      return target ? [[approval.id, target] as const] : []
    })
  )
  const serverIds = [
    ...new Set(
      [...targets.values()].flatMap((target) =>
        target.kind === "mcpTool" ? [target.mcpServerId] : []
      )
    ),
  ]
  const serverNames = new Map(
    serverIds.length > 0
      ? (
          await db
            .select({ id: schema.mcpServer.id, name: schema.mcpServer.name })
            .from(schema.mcpServer)
            .where(
              and(
                eq(schema.mcpServer.workspaceId, workspaceId),
                inArray(schema.mcpServer.id, serverIds)
              )
            )
        ).map((server) => [server.id, server.name])
      : []
  )
  const sources = new Map<string, string>()
  for (const approval of approvals) {
    if (approval.kind === "sandbox") sources.set(approval.id, "Session sandbox")
    if (approval.kind === "claude_code") sources.set(approval.id, "Claude Code")
    const target = targets.get(approval.id)
    if (!target) continue
    if (target.kind === "mcpTool") {
      sources.set(
        approval.id,
        serverNames.get(target.mcpServerId) ?? "MCP server"
      )
    } else if (target.kind === "customTool") {
      sources.set(approval.id, "API tool")
    } else {
      const provider = builtinApprovalTool(target.toolName)?.provider
      sources.set(approval.id, provider ? CONNECTORS[provider].label : "Lor")
    }
  }
  return sources
}
