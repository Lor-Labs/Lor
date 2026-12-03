import { createHash, createHmac, randomBytes } from "node:crypto"
import { and, db, eq, schema, sql } from "@repo/db"
import { env } from "@repo/env/server"
import { decryptSecret, encryptSecret } from "@repo/utils/crypto"
import { logger } from "../logger"
import type { SourceProvider } from "./types"

// Sign in with PostHog (OAuth 2.0, PKCE, a self-registered public client) and
// the few REST calls Lor makes itself. Tools go through PostHog's hosted MCP
// server (../posthog.ts). Vendor facts: reference/posthog-connector.md.

// PostHog's region-agnostic OAuth host: it registers the client in both
// cloud regions and routes each grant to the region the person signs in to.
const OAUTH_BASE = "https://oauth.posthog.com"
const REGISTER_URL = `${OAUTH_BASE}/oauth/register/`
const AUTHORIZE_URL = `${OAUTH_BASE}/oauth/authorize/`
const TOKEN_URL = `${OAUTH_BASE}/oauth/token/`
export const POSTHOG_MCP_URL = "https://mcp.posthog.com/mcp"

// The only API hosts Lor calls: the token response names one of them.
const REGION_BASE = {
  us: "https://us.posthog.com",
  eu: "https://eu.posthog.com",
} as const
export type PosthogRegion = keyof typeof REGION_BASE

const REQUEST_TIMEOUT_MS = 15_000
// Access tokens last an hour; refresh a minute early.
const REFRESH_SKEW_MS = 60_000

// Read scopes cover everything "Read anything" (PostHog's exec-read) can
// reach, minus administration: billing, access control, members, provider
// keys, approvals and connected integrations are never requested. Write
// scopes match the write tools in POSTHOG_TOOLS, plus hog_function:write for
// Lor's own alert webhook. PostHog drops scopes it won't grant and reports
// what it granted; its consent screen can also grant read-only.
const READ_SCOPES = [
  "action:read",
  "activity_log:read",
  "ai_observability_clusters:read",
  "alert:read",
  "annotation:read",
  "batch_export:read",
  "business_knowledge:read",
  "cohort:read",
  "comment:read",
  "conversation:read",
  "customer_analytics:read",
  "dashboard:read",
  "dashboard_template:read",
  "data_catalog:read",
  "dataset:read",
  "early_access_feature:read",
  "element:read",
  "endpoint:read",
  "error_tracking:read",
  "evaluation:read",
  "event_definition:read",
  "experiment:read",
  "experiment_holdout:read",
  "experiment_saved_metric:read",
  "external_data_source:read",
  "feature_flag:read",
  "file_system:read",
  "group:read",
  "health_issue:read",
  "heatmap:read",
  "hog_flow:read",
  "hog_function:read",
  "insight:read",
  "llm_analytics:read",
  "llm_prompt:read",
  "logs:read",
  "marketing_analytics:read",
  "metrics:read",
  "notebook:read",
  "organization:read",
  "person:read",
  "project:read",
  "property_definition:read",
  "query:read",
  "replay_scanner:read",
  "session_recording:read",
  "session_recording_playlist:read",
  "signal_scout:read",
  "subscription:read",
  "survey:read",
  "task:read",
  "ticket:read",
  "tracing:read",
  "usage_metric:read",
  "vision_alert:read",
  "warehouse_table:read",
  "warehouse_view:read",
  "web_analytics:read",
] as const

const WRITE_SCOPES = [
  "annotation:write",
  "dashboard:write",
  "error_tracking:write",
  "feature_flag:write",
  "insight:write",
] as const

const WEBHOOK_SCOPE = "hog_function:write"

export const POSTHOG_SCOPES = [
  ...READ_SCOPES,
  ...WRITE_SCOPES,
  WEBHOOK_SCOPE,
] as const

// Internal events PostHog raises for alerts, by Lor's event key.
export const POSTHOG_WEBHOOK_EVENTS = {
  error_issue_created: "$error_tracking_issue_created",
  error_issue_reopened: "$error_tracking_issue_reopened",
  error_issue_spiking: "$error_tracking_issue_spiking",
  insight_alert_fired: "$insight_alert_firing",
} as const

// PostHog's webhook destination sends this header on every delivery; the
// value is stored as one of the function's secret headers.
export const POSTHOG_WEBHOOK_HEADER = "X-Lor-Webhook-Secret"

function encryptionKey(): string {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key) {
    throw new Error(
      "INTEGRATION_ENCRYPTION_KEY is not set; PostHog is unavailable"
    )
  }
  return key
}

// PKCE without server-side storage: the verifier is an HMAC of the signed,
// short-lived OAuth state, so only this server can recompute it at the callback.
function pkceVerifier(state: string): string {
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`posthog-pkce:${state}`)
    .digest("base64url")
}

// Dynamic client registration (RFC 7591): a public client, so PKCE is its
// only proof. Each connect registers its own; the id is kept with the
// connection because refreshes need it. logo_uri brands PostHog's consent
// screen; PostHog drops a non-HTTPS one (local dev) without failing.
export async function registerPosthogClient(
  redirectUri: string
): Promise<string | null> {
  try {
    const res = await fetch(REGISTER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Lor",
        logo_uri: `${env.APP_BASE_URL}/lor-icon.png`,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => null)) as {
      client_id?: unknown
      error?: unknown
    } | null
    if (res.ok && typeof data?.client_id === "string" && data.client_id) {
      return data.client_id
    }
    logger.error(
      { status: res.status, error: data?.error },
      "PostHog client registration failed"
    )
    return null
  } catch (err) {
    logger.error({ err }, "PostHog client registration got no answer")
    return null
  }
}

// required_access_level=project makes the person pick a project on PostHog's
// consent screen; the token is then limited to it.
export function posthogAuthorizeUrl(input: {
  clientId: string
  state: string
  redirectUri: string
}): string {
  const challenge = createHash("sha256")
    .update(pkceVerifier(input.state))
    .digest("base64url")
  const params = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: POSTHOG_SCOPES.join(" "),
    state: input.state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    required_access_level: "project",
  })
  return `${AUTHORIZE_URL}?${params.toString()}`
}

type PosthogTokens = {
  accessToken: string
  refreshToken: string | null
  expiresAt: Date
  scope: string | null
  projectIds: number[]
  region: PosthogRegion | null
}

// "rejected": PostHog answered and refused. "unknown": no usable answer.
type TokenResult =
  | { ok: true; tokens: PosthogTokens }
  | { ok: false; kind: "rejected" | "unknown"; error: string | null }

function regionOf(data: {
  posthog_region?: unknown
  posthog_base_url?: unknown
}): PosthogRegion | null {
  if (data.posthog_region === "us" || data.posthog_region === "eu") {
    return data.posthog_region
  }
  for (const region of ["us", "eu"] as const) {
    if (data.posthog_base_url === REGION_BASE[region]) return region
  }
  return null
}

// Public client: client_id in the form body, no secret.
async function requestTokens(
  clientId: string,
  body: Record<string, string>
): Promise<TokenResult> {
  let res: Response
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({ ...body, client_id: clientId }).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (err) {
    logger.error({ err }, "PostHog token request got no answer")
    return { ok: false, kind: "unknown", error: null }
  }
  const data = (await res.json().catch(() => null)) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    scope?: string
    scoped_teams?: unknown
    posthog_region?: unknown
    posthog_base_url?: unknown
    error?: string
  } | null
  if (res.ok && data?.access_token) {
    return {
      ok: true,
      tokens: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        expiresAt: new Date(Date.now() + (data.expires_in ?? 3600) * 1000),
        scope: data.scope ?? null,
        projectIds: Array.isArray(data.scoped_teams)
          ? data.scoped_teams
              .map((id) => Number(id))
              .filter((id) => Number.isInteger(id) && id > 0)
          : [],
        region: regionOf(data),
      },
    }
  }
  logger.error(
    { status: res.status, error: data?.error },
    "PostHog token request failed"
  )
  const definite = res.status >= 400 && res.status < 500 && res.status !== 408
  return {
    ok: false,
    kind: definite ? "rejected" : "unknown",
    error: data?.error ?? null,
  }
}

type RestResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string | null }

// One REST call to the project's region. `status: 0` = no answer.
async function posthogRest<T>(
  region: PosthogRegion,
  token: string,
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<RestResult<T>> {
  let res: Response
  try {
    res = await fetch(`${REGION_BASE[region]}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(init?.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (err) {
    logger.warn({ err, path }, "PostHog request got no answer")
    return { ok: false, status: 0, message: null }
  }
  const data = (await res.json().catch(() => null)) as
    | (T & { detail?: unknown })
    | null
  if (res.ok && data) return { ok: true, data }
  return {
    ok: false,
    status: res.status,
    message:
      typeof data?.detail === "string" ? data.detail.slice(0, 300) : null,
  }
}

// The token response normally names the region; otherwise ask each.
async function findProject(
  token: string,
  projectId: number,
  hint: PosthogRegion | null
): Promise<{ region: PosthogRegion; name: string | null } | null> {
  for (const region of hint ? [hint] : (["us", "eu"] as const)) {
    const res = await posthogRest<{ name?: unknown }>(
      region,
      token,
      `/api/projects/${projectId}/`
    )
    if (res.ok) {
      return {
        region,
        name: typeof res.data.name === "string" ? res.data.name : null,
      }
    }
    // The hinted region is the project's even when its name can't be read.
    if (hint) return { region: hint, name: null }
  }
  return null
}

// A grant that names no project (the person allowed everything) still
// connects when the account can reach exactly one.
async function onlyProject(
  token: string,
  hint: PosthogRegion | null
): Promise<{ region: PosthogRegion; id: number; name: string | null } | null> {
  for (const region of hint ? [hint] : (["us", "eu"] as const)) {
    const res = await posthogRest<{ results?: unknown }>(
      region,
      token,
      "/api/projects/?limit=2"
    )
    if (!res.ok) continue
    const results = Array.isArray(res.data.results) ? res.data.results : []
    const first = results[0] as { id?: unknown; name?: unknown } | undefined
    const id = Number(first?.id)
    if (results.length !== 1 || !Number.isInteger(id) || id <= 0) return null
    return {
      region,
      id,
      name: typeof first?.name === "string" ? first.name : null,
    }
  }
  return null
}

// One connection per PostHog project per Lor workspace. Dashes, not colons:
// the id is also the last segment of the webhook URL.
export function posthogExternalId(
  region: PosthogRegion,
  projectId: number,
  workspaceId: string
): string {
  return `${region}-${projectId}-${workspaceId}`
}

export function posthogProjectUrl(
  region: PosthogRegion,
  projectId: string | number
): string {
  return `${REGION_BASE[region]}/project/${projectId}`
}

export type PosthogConnectError = "exchange_failed" | "pick_one_project"

export async function connectPosthog(input: {
  code: string
  state: string
  clientId: string
  redirectUri: string
  workspaceId: string
}): Promise<
  | {
      externalId: string
      accountLabel: string
      region: PosthogRegion
      projectId: number
      accessToken: string
      refreshToken: string | null
      tokenExpiresAt: Date
      scope: string | null
      // The registered OAuth client id, encrypted; refreshes send it.
      clientId: string
      canRegisterWebhook: boolean
      // Unencrypted, for setting up the webhook before it is stored.
      plainAccessToken: string
    }
  | PosthogConnectError
> {
  const result = await requestTokens(input.clientId, {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: pkceVerifier(input.state),
  })
  if (!result.ok) return "exchange_failed"
  const { tokens } = result
  if (tokens.projectIds.length > 1) return "pick_one_project"
  const scoped = tokens.projectIds[0]
  let projectId: number
  let project: { region: PosthogRegion; name: string | null } | null
  if (scoped === undefined) {
    const only = await onlyProject(tokens.accessToken, tokens.region)
    if (!only) return "pick_one_project"
    projectId = only.id
    project = only
  } else {
    projectId = scoped
    project = await findProject(tokens.accessToken, scoped, tokens.region)
  }
  if (!project) return "exchange_failed"
  const key = encryptionKey()
  // A response without `scope` means everything asked for was granted.
  const granted = new Set(
    (tokens.scope ?? POSTHOG_SCOPES.join(" ")).split(/\s+/)
  )
  return {
    externalId: posthogExternalId(project.region, projectId, input.workspaceId),
    accountLabel: project.name ?? `Project ${projectId}`,
    region: project.region,
    projectId,
    accessToken: encryptSecret(tokens.accessToken, key),
    refreshToken: tokens.refreshToken
      ? encryptSecret(tokens.refreshToken, key)
      : null,
    tokenExpiresAt: tokens.expiresAt,
    scope: tokens.scope,
    clientId: encryptSecret(input.clientId, key),
    canRegisterWebhook: granted.has(WEBHOOK_SCOPE),
    plainAccessToken: tokens.accessToken,
  }
}

const connectionColumns = {
  id: schema.integrationConnection.id,
  accessToken: schema.integrationConnection.accessToken,
  refreshToken: schema.integrationConnection.refreshToken,
  tokenExpiresAt: schema.integrationConnection.tokenExpiresAt,
  // The OAuth client id (encrypted).
  appKey: schema.integrationConnection.appKey,
}

const activePosthog = (externalId: string) =>
  and(
    eq(schema.integrationConnection.provider, "posthog"),
    eq(schema.integrationConnection.externalId, externalId),
    eq(schema.integrationConnection.status, "active")
  )

function isFresh(expiresAt: Date | null, validityMs: number): boolean {
  return !!expiresAt && expiresAt.getTime() - validityMs > Date.now()
}

function decrypt(value: string, key: string): string | null {
  try {
    return decryptSecret(value, key)
  } catch {
    return null
  }
}

// A usable access token, refreshed and re-persisted near expiry.
// `minValidityMs` asks for one that stays valid that long (an MCP session
// keeps the token it opened with). `rejected` is a token PostHog just
// refused: it forces a refresh unless another caller already replaced it.
// PostHog rotates refresh tokens and revokes the grant
// when a rotated one is reused after a two-minute grace, so refreshes are
// serialized per connection with an advisory lock and every write is
// conditioned on the refresh token that was read (a reconnect meanwhile keeps
// its own tokens). A refresh with no answer keeps the token: retrying inside
// the grace is safe, and later the grant is gone either way.
export async function getPosthogAccessToken(
  externalId: string,
  opts: { rejected?: string; minValidityMs?: number } = {}
): Promise<string | null> {
  const { rejected } = opts
  const validityMs = Math.max(opts.minValidityMs ?? 0, REFRESH_SKEW_MS)
  const key = encryptionKey()
  const row = await db
    .select(connectionColumns)
    .from(schema.integrationConnection)
    .where(activePosthog(externalId))
    .limit(1)
    .then((r) => r[0])
  if (!row?.accessToken) return null
  if (!rejected && isFresh(row.tokenExpiresAt, validityMs)) {
    return decrypt(row.accessToken, key)
  }

  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`posthog-refresh:${externalId}`}, 0))`
      )
      const current = await tx
        .select(connectionColumns)
        .from(schema.integrationConnection)
        .where(activePosthog(externalId))
        .limit(1)
        .then((r) => r[0])
      if (!current?.accessToken) return null
      const currentToken = decrypt(current.accessToken, key)
      if (
        currentToken &&
        isFresh(current.tokenExpiresAt, validityMs) &&
        currentToken !== rejected
      ) {
        return currentToken
      }
      const refreshToken = current.refreshToken
        ? decrypt(current.refreshToken, key)
        : null
      const clientId = current.appKey ? decrypt(current.appKey, key) : null
      if (!refreshToken || !current.refreshToken || !clientId) return null
      const unchanged = and(
        eq(schema.integrationConnection.id, current.id),
        eq(schema.integrationConnection.refreshToken, current.refreshToken)
      )
      const result = await requestTokens(clientId, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      })
      if (!result.ok) {
        // invalid_grant: the grant is revoked or expired; ask for a reconnect.
        if (result.error === "invalid_grant") {
          await tx
            .update(schema.integrationConnection)
            .set({ refreshToken: null })
            .where(unchanged)
        }
        logger.warn(
          { externalId, kind: result.kind, error: result.error },
          "PostHog token refresh failed"
        )
        return null
      }
      const { tokens } = result
      await tx
        .update(schema.integrationConnection)
        .set({
          accessToken: encryptSecret(tokens.accessToken, key),
          refreshToken: tokens.refreshToken
            ? encryptSecret(tokens.refreshToken, key)
            : current.refreshToken,
          tokenExpiresAt: tokens.expiresAt,
          ...(tokens.scope ? { scope: tokens.scope } : {}),
        })
        .where(unchanged)
      return tokens.accessToken
    })
  } catch (err) {
    logger.error({ err, externalId }, "PostHog token refresh not saved")
    return null
  }
}

function isRegion(value: string | null): value is PosthogRegion {
  return value === "us" || value === "eu"
}

// The workspace's active connection, for the tool module.
export async function getPosthogConnection(workspaceId: string) {
  const row = await db
    .select({
      externalId: schema.integrationConnection.externalId,
      projectId: schema.integrationConnection.providerWorkspaceId,
      site: schema.integrationConnection.site,
      enabledTools: schema.integrationConnection.enabledTools,
    })
    .from(schema.integrationConnection)
    .where(
      and(
        eq(schema.integrationConnection.workspaceId, workspaceId),
        eq(schema.integrationConnection.provider, "posthog"),
        eq(schema.integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!(row?.projectId && isRegion(row.site))) return null
  return {
    externalId: row.externalId,
    projectId: row.projectId,
    region: row.site,
    enabledTools: row.enabledTools,
  }
}

type WebhookTarget = {
  region: PosthogRegion
  projectId: string | number
  token: string
}

export function newPosthogWebhookSecret(): {
  plain: string
  encrypted: string
} {
  const plain = randomBytes(32).toString("base64url")
  return { plain, encrypted: encryptSecret(plain, encryptionKey()) }
}

// One webhook destination for every alert Lor hears: a PostHog function of
// type internal_destination on the HTTP Webhook template, filtered to the
// internal alert events. Events nobody listens to are dropped by the receiver.
export async function createPosthogWebhook(
  target: WebhookTarget,
  input: { url: string; secret: string }
): Promise<{ ok: true; id: string } | { ok: false; status: number }> {
  const res = await posthogRest<{ id?: unknown }>(
    target.region,
    target.token,
    `/api/projects/${target.projectId}/hog_functions/`,
    {
      method: "POST",
      body: {
        type: "internal_destination",
        template_id: "template-webhook",
        name: "Lor alerts",
        description:
          "Sends error tracking and insight alerts to Lor. Made by the Lor connector; disconnecting PostHog in Lor removes it.",
        enabled: true,
        filters: {
          source: "internal-events",
          events: Object.values(POSTHOG_WEBHOOK_EVENTS).map((id) => ({
            id,
            type: "events",
          })),
        },
        inputs: {
          url: { value: input.url },
          method: { value: "POST" },
          body: { value: { event: "{event}", project: "{project}" } },
          headers: { value: { "Content-Type": "application/json" } },
          secret_headers: {
            value: { [POSTHOG_WEBHOOK_HEADER]: input.secret },
          },
        },
      },
    }
  )
  if (res.ok && typeof res.data.id === "string" && res.data.id) {
    return { ok: true, id: res.data.id }
  }
  logger.warn(
    {
      status: res.ok ? 200 : res.status,
      message: res.ok ? null : res.message,
    },
    "PostHog webhook destination not created"
  )
  return { ok: false, status: res.ok ? 0 : res.status }
}

// Whether Lor's destination is still there and switched on; null means the
// lookup failed, so callers must preserve the existing webhook binding.
export async function posthogWebhookActive(
  target: WebhookTarget,
  functionId: string
): Promise<boolean | null> {
  const res = await posthogRest<{ enabled?: unknown; deleted?: unknown }>(
    target.region,
    target.token,
    `/api/projects/${target.projectId}/hog_functions/${encodeURIComponent(functionId)}/`
  )
  if (!res.ok) return res.status === 404 ? false : null
  if (res.data.deleted === true) return false
  return typeof res.data.enabled === "boolean" ? res.data.enabled : null
}

// PostHog deletes functions softly. Best effort: a leftover destination only
// reaches a receiver that no longer knows its connection.
export async function deletePosthogWebhook(
  target: WebhookTarget,
  functionId: string
): Promise<boolean> {
  const res = await posthogRest<Record<string, unknown>>(
    target.region,
    target.token,
    `/api/projects/${target.projectId}/hog_functions/${encodeURIComponent(functionId)}/`,
    { method: "PATCH", body: { deleted: true } }
  )
  if (!res.ok && res.status !== 404) {
    logger.warn(
      { status: res.status },
      "PostHog webhook destination not removed"
    )
  }
  return res.ok || res.status === 404
}

export function decryptPosthogWebhookSecret(stored: string): string {
  return decryptSecret(stored, encryptionKey())
}

export const posthogProvider: SourceProvider = {
  async verifyConnection(connection) {
    const row = await db
      .select({
        accountLogin: schema.integrationConnection.accountLogin,
        projectId: schema.integrationConnection.providerWorkspaceId,
        site: schema.integrationConnection.site,
      })
      .from(schema.integrationConnection)
      .where(activePosthog(connection.externalId))
      .limit(1)
      .then((rows) => rows[0])
    if (!(row?.projectId && isRegion(row.site))) return null
    const token = await getPosthogAccessToken(connection.externalId)
    if (!token) return null
    const res = await posthogRest<{ name?: unknown }>(
      row.site,
      token,
      `/api/projects/${row.projectId}/`
    )
    if (!res.ok) return null
    return {
      accountLabel:
        typeof res.data.name === "string" ? res.data.name : row.accountLogin,
    }
  },
}
