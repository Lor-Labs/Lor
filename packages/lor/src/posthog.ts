import { enabledConnectorTools, POSTHOG_TOOLS } from "@repo/connectors"
import type { ToolSet } from "ai"
import { logger } from "./logger"
import { connectMcpServer } from "./mcp-servers"
import {
  getPosthogAccessToken,
  getPosthogConnection,
  POSTHOG_MCP_URL,
} from "./providers/posthog"

// PostHog's hosted MCP server, one session per kind per response
// (reference/posthog-connector.md). The named tools come from a tools-mode
// session that asks only for the selected upstream names; "Read anything" is
// PostHog's exec-read from a cli-mode session with writes split off, which
// PostHog refuses to run a write through. Nothing else it lists is bound.

// A turn's sessions hold one access token: ask for one that outlasts it.
const SESSION_TOKEN_VALIDITY_MS = 20 * 60 * 1000

type McpSession = Awaited<ReturnType<typeof connectMcpServer>>

function mcpUrl(projectId: string, params: Record<string, string>): string {
  const url = new URL(POSTHOG_MCP_URL)
  url.search = new URLSearchParams({
    // The token is limited to this project; pin it as the session's project.
    project_id: projectId,
    resources: "none",
    ...params,
  }).toString()
  return url.toString()
}

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// PostHog's descriptions name its own tools ("call read-data-schema first").
// Bound tools are renamed to Lor's; names of tools that aren't bound are left
// alone, since explore_posthog calls them by PostHog's name.
function renameInDescription(
  description: string,
  bound: readonly { name: string; upstreamName: string }[]
): string {
  let text = description
  for (const tool of bound) {
    text = text.replace(
      new RegExp(
        `(?<![\\w-])${escapeRegExp(tool.upstreamName)}(?![\\w-])`,
        "g"
      ),
      tool.name
    )
  }
  return text
}

export async function posthogMcpTools(
  workspaceId: string,
  selectedTools: ReadonlySet<string>
): Promise<{ tools: ToolSet; close: () => Promise<void> } | null> {
  const sessions: McpSession[] = []
  const close = async () => {
    await Promise.allSettled(sessions.map((s) => s.client.close()))
  }
  try {
    const connection = await getPosthogConnection(workspaceId)
    if (!connection) return null
    const enabled = new Set(
      enabledConnectorTools("posthog", connection.enabledTools)
    )
    const catalog = POSTHOG_TOOLS.filter(
      (tool) => enabled.has(tool.name) && selectedTools.has(tool.name)
    )
    if (catalog.length === 0) return null
    const token = await getPosthogAccessToken(connection.externalId, {
      minValidityMs: SESSION_TOKEN_VALIDITY_MS,
    })
    if (!token) {
      logger.warn("PostHog needs reconnecting: no usable access token")
      return null
    }
    const headers = { Authorization: `Bearer ${token}` }
    const named = catalog.filter((tool) => tool.session === "tools")
    const cli = catalog.filter((tool) => tool.session === "cli")
    const connect = (params: Record<string, string>) =>
      connectMcpServer({
        url: mcpUrl(connection.projectId, params),
        headers,
      }).then(
        (session) => {
          sessions.push(session)
          return session
        },
        // SDK errors can contain request headers; never log the bearer token.
        () => null
      )
    const [namedSession, cliSession] = await Promise.all([
      named.length > 0
        ? connect({
            mode: "tools",
            tools: named.map((tool) => tool.upstreamName).join(","),
          })
        : null,
      cli.length > 0 ? connect({ mode: "cli", split_writes: "true" }) : null,
    ])

    const tools: ToolSet = {}
    const listed = named.filter(
      (tool) => namedSession?.tools[tool.upstreamName]
    )
    for (const descriptor of listed) {
      const upstream = namedSession?.tools[descriptor.upstreamName]
      if (!upstream) continue
      tools[descriptor.name] =
        typeof upstream.description === "string"
          ? {
              ...upstream,
              description: renameInDescription(upstream.description, listed),
            }
          : upstream
    }
    // exec-read's description stays as PostHog wrote it: its commands take
    // PostHog's tool names.
    for (const descriptor of cli) {
      const upstream = cliSession?.tools[descriptor.upstreamName]
      if (upstream) tools[descriptor.name] = upstream
    }
    const missing = catalog.filter((tool) => !Object.hasOwn(tools, tool.name))
    if (missing.length > 0) {
      // A renamed or withdrawn upstream tool, or a session that didn't open.
      logger.warn(
        { missing: missing.map((tool) => tool.upstreamName) },
        "PostHog MCP did not list every selected tool"
      )
    }
    if (Object.keys(tools).length === 0) {
      await close()
      return null
    }
    return { tools, close }
  } catch {
    logger.warn("PostHog MCP unavailable")
    await close()
    return null
  }
}

// Gated per bound tool, so Lor is never told about a tool the turn lacks.
export function posthogPromptLine(has: (toolName: string) => boolean): string {
  const writes = POSTHOG_TOOLS.some(
    (tool) => !tool.readOnlyHint && has(tool.name)
  )
  return [
    "- The team's PostHog (one project): product and web analytics, error tracking, feature flags, experiments, session replays, surveys, logs and LLM traces.",
    has("read_posthog_schema")
      ? "Look up real event and property names with read_posthog_schema before writing a query; never guess them."
      : null,
    has("query_posthog")
      ? "Prefer a saved insight or dashboard when one answers the question and SQL otherwise; bound every query in time and rows."
      : null,
    has("explore_posthog")
      ? "explore_posthog reaches every other read-only PostHog tool, one command per call: `search <words>` to find a tool, `info <tool>` for its inputs, then `call <tool> <json>`. It uses PostHog's own tool names, which is how descriptions refer to tools you don't have by name. Use your named PostHog tools first."
      : null,
    writes
      ? "Change PostHog only when asked; a feature flag change alters what real users see, so say exactly what will change first."
      : null,
    "People and session replays are about real users: share only what the question needs. Cite PostHog URLs from results with normal Markdown links.",
  ]
    .filter((part) => part !== null)
    .join(" ")
}
