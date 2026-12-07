import { createHash, randomBytes } from "node:crypto"
import { BETTERSTACK_TOOLS } from "@repo/connectors"
import { and, db, eq, schema } from "@repo/db"
import { env } from "@repo/env/server"
import { decryptSecret, encryptSecret } from "@repo/utils/crypto"
import { logger } from "../logger"
import { connectMcpServer } from "../mcp-servers"
import type { SourceProvider } from "./types"

export const BETTERSTACK_MCP_URL = "https://mcp.betterstack.com"

const INCIDENTS_API = "https://incidents.betterstack.com/api/v3"
const TEAMS_API = "https://betterstack.com/api/v3/teams"
const API_TIMEOUT_MS = 15_000
const MAX_TEAMS = 20

// Lor's incident webhook sends this header on every delivery; the receiver
// compares it with the connection's stored secret.
export const BETTERSTACK_WEBHOOK_HEADER = "X-Lor-Webhook-Secret"

// The body Lor asks Better Stack to send (an outgoing webhook's request
// template), so the receiver reads fields Lor named. Better Stack fills each
// $VARIABLE, a time ending in _ISO8601 as ISO 8601.
const INCIDENT_BODY_TEMPLATE = {
  incident_id: "$INCIDENT_ID",
  incident_url: "$INCIDENT_URL",
  name: "$NAME",
  status: "$STATUS",
  cause: "$CAUSE",
  checked_url: "$URL",
  team: "$TEAM_NAME",
  started_at: "$STARTED_AT_ISO8601",
  acknowledged_at: "$ACKNOWLEDGED_AT_ISO8601",
  acknowledged_by: "$ACKNOWLEDGED_BY",
  resolved_at: "$RESOLVED_AT_ISO8601",
  resolved_by: "$RESOLVED_BY",
  response: "$RESPONSE_CONTENT",
}

export function betterstackHeaders(
  token: string,
  upstreamNames: readonly string[]
) {
  return {
    Authorization: `Bearer ${token}`,
    "X-MCP-Tools-Only": upstreamNames.join(","),
  }
}

async function verifyToken(token: string): Promise<boolean> {
  const session = await connectMcpServer({
    url: BETTERSTACK_MCP_URL,
    headers: betterstackHeaders(
      token,
      BETTERSTACK_TOOLS.filter((tool) => tool.readOnlyHint).map(
        (tool) => tool.upstreamName
      )
    ),
  })
  try {
    return session.discovered.some((tool) =>
      BETTERSTACK_TOOLS.some(
        (known) => known.readOnlyHint && known.upstreamName === tool.name
      )
    )
  } finally {
    await session.client.close().catch(() => {})
  }
}

export async function connectBetterstack(token: string): Promise<{
  externalId: string
  accountLabel: string
  apiKey: string
} | null> {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key || !(await verifyToken(token))) return null
  return {
    externalId: createHash("sha256").update(token).digest("hex"),
    accountLabel: "Better Stack account",
    apiKey: encryptSecret(token, key),
  }
}

function encryptionKey(): string {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key) {
    throw new Error(
      "INTEGRATION_ENCRYPTION_KEY is not set; Better Stack is unavailable"
    )
  }
  return key
}

export function newBetterstackWebhookSecret(): {
  plain: string
  encrypted: string
} {
  const plain = randomBytes(32).toString("base64url")
  return { plain, encrypted: encryptSecret(plain, encryptionKey()) }
}

export function decryptBetterstackWebhookSecret(stored: string): string {
  return decryptSecret(stored, encryptionKey())
}

// Errors are reduced to a status: a fetch error can carry request headers,
// and the bearer token must never be logged.
async function betterstackApi(
  token: string,
  url: string,
  init?: { method: "POST" | "DELETE"; body?: unknown }
): Promise<{ status: number; data: unknown }> {
  try {
    const res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    })
    const data = await res.json().catch(() => null)
    return { status: res.status, data }
  } catch {
    return { status: 0, data: null }
  }
}

const teamQuery = (team: string | null) =>
  team ? `?team_id=${encodeURIComponent(team)}` : ""

async function createIncidentWebhook(
  token: string,
  input: { url: string; secret: string },
  team: string | null
): Promise<{ ok: true; id: string } | { ok: false; status: number }> {
  const res = await betterstackApi(
    token,
    `${INCIDENTS_API}/outgoing-webhook-integrations${teamQuery(team)}`,
    {
      method: "POST",
      body: {
        name: "Lor",
        url: input.url,
        trigger_type: "incident_change",
        on_incident_started: true,
        on_incident_acknowledged: true,
        on_incident_resolved: true,
        on_incident_reopened: true,
        on_incident_comment: false,
        custom_webhook_template_attributes: {
          http_method: "post",
          headers_template: [
            { name: "Content-Type", value: "application/json" },
            { name: BETTERSTACK_WEBHOOK_HEADER, value: input.secret },
          ],
          body_template: INCIDENT_BODY_TEMPLATE,
        },
      },
    }
  )
  const id = (res.data as { data?: { id?: unknown } } | null)?.data?.id
  if (res.status === 201 && (typeof id === "string" || typeof id === "number"))
    return { ok: true, id: String(id) }
  return { ok: false, status: res.status }
}

// Only a global token can list teams; a team token gets none.
async function listTeamIds(token: string): Promise<string[]> {
  const res = await betterstackApi(token, `${TEAMS_API}?per_page=${MAX_TEAMS}`)
  const rows = (res.data as { data?: unknown } | null)?.data
  if (res.status !== 200 || !Array.isArray(rows)) return []
  return rows
    .map((row) => (row as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === "string" && /^t\d+$/.test(id))
}

// Lor's incident webhook (an outgoing webhook integration in Better Stack's
// Incidents API): started, acknowledged, resolved and reopened incidents. A
// token for one team registers one; a token for several must name the team,
// so it registers one per team. The stored id is "id" or "team:id,team:id".
// "forbidden": a read-only token, one without access to Incidents, or a plan
// without outgoing webhooks.
export async function registerBetterstackWebhooks(
  token: string,
  input: { url: string; secret: string }
): Promise<
  | { ok: true; webhookId: string }
  | { ok: false; reason: "forbidden" | "failed" }
> {
  const first = await createIncidentWebhook(token, input, null)
  if (first.ok) return { ok: true, webhookId: first.id }
  const made: string[] = []
  for (const team of await listTeamIds(token)) {
    const res = await createIncidentWebhook(token, input, team)
    if (res.ok) made.push(`${team}:${res.id}`)
  }
  if (made.length > 0) return { ok: true, webhookId: made.join(",") }
  logger.warn(
    { status: first.status },
    "Better Stack incident webhook not registered"
  )
  return {
    ok: false,
    reason:
      first.status === 401 || first.status === 403 ? "forbidden" : "failed",
  }
}

// Best effort: a leftover webhook only reaches a receiver that no longer
// knows its secret.
export async function deleteBetterstackWebhooks(
  token: string,
  webhookId: string
): Promise<void> {
  for (const entry of webhookId.split(",")) {
    const [first, second] = entry.split(":")
    const id = second ?? first
    if (!id) continue
    const res = await betterstackApi(
      token,
      `${INCIDENTS_API}/outgoing-webhook-integrations/${encodeURIComponent(id)}${teamQuery(second ? (first ?? null) : null)}`,
      { method: "DELETE" }
    )
    if (res.status !== 204 && res.status !== 404) {
      logger.warn(
        { status: res.status },
        "Better Stack incident webhook not removed"
      )
    }
  }
}

// The connection's API token, for removing its webhooks; null when it has none.
export async function getBetterstackApiToken(
  externalId: string
): Promise<string | null> {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key) return null
  const row = await db
    .select({ apiKey: schema.integrationConnection.apiKey })
    .from(schema.integrationConnection)
    .where(
      and(
        eq(schema.integrationConnection.provider, "betterstack"),
        eq(schema.integrationConnection.externalId, externalId)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  return row?.apiKey ? decryptSecret(row.apiKey, key) : null
}

export async function getBetterstackConnection(workspaceId: string) {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key) return null
  const row = await db
    .select({
      apiKey: schema.integrationConnection.apiKey,
      enabledTools: schema.integrationConnection.enabledTools,
    })
    .from(schema.integrationConnection)
    .where(
      and(
        eq(schema.integrationConnection.workspaceId, workspaceId),
        eq(schema.integrationConnection.provider, "betterstack"),
        eq(schema.integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!row?.apiKey) return null
  return {
    token: decryptSecret(row.apiKey, key),
    enabledTools: row.enabledTools,
  }
}

export const betterstackProvider: SourceProvider = {
  async verifyConnection(connection) {
    const key = env.INTEGRATION_ENCRYPTION_KEY
    if (!key) return null
    const row = await db
      .select({ apiKey: schema.integrationConnection.apiKey })
      .from(schema.integrationConnection)
      .where(
        and(
          eq(schema.integrationConnection.provider, "betterstack"),
          eq(schema.integrationConnection.externalId, connection.externalId),
          eq(schema.integrationConnection.status, "active")
        )
      )
      .limit(1)
      .then((rows) => rows[0])
    if (!row?.apiKey) return null
    return (await verifyToken(decryptSecret(row.apiKey, key)))
      ? { accountLabel: "Better Stack account" }
      : null
  },
}
