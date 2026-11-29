import { createHash, createHmac, randomBytes } from "node:crypto"
import { and, db, eq, schema, sql } from "@repo/db"
import { env } from "@repo/env/server"
import { decryptSecret, encryptSecret } from "@repo/utils/crypto"
import { logger } from "../logger"
import type { SourceProvider } from "./types"

// Login with Railway (OAuth 2.0 + OIDC) and Railway's public GraphQL API.
// Vendor facts and the setup checklist: reference/railway-connector.md.

const AUTHORIZE_URL = "https://backboard.railway.com/oauth/auth"
const TOKEN_URL = "https://backboard.railway.com/oauth/token"
const USERINFO_URL = "https://backboard.railway.com/oauth/me"
const GRAPHQL_URL = "https://backboard.railway.com/graphql/v2"
const DASHBOARD_URL = "https://railway.com"
const REQUEST_TIMEOUT_MS = 15_000
// Access tokens last an hour; refresh a minute early.
const REFRESH_SKEW_MS = 60_000

// offline_access only yields a refresh token with prompt=consent. Workspace
// and project scopes let the person pick what Lor sees on Railway's consent
// screen; member is the lowest role that can restart, redeploy and create
// project webhooks. email + profile are required for `me.workspaces`.
export const RAILWAY_SCOPES = [
  "openid",
  "email",
  "profile",
  "offline_access",
  "workspace:member",
  "project:member",
] as const

// The custom header Lor's webhook rules carry; Railway doesn't sign deliveries.
export const RAILWAY_WEBHOOK_HEADER = "X-Webhook-Secret"

export const RAILWAY_WEBHOOK_EVENT_TYPES = [
  "Deployment.crashed",
  "Deployment.oom_killed",
  "Deployment.failed",
  "Monitor.triggered",
  "VolumeAlert.triggered",
] as const

function encryptionKey(): string {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key) {
    throw new Error(
      "INTEGRATION_ENCRYPTION_KEY is not set; Railway is unavailable"
    )
  }
  return key
}

// PKCE without server-side storage: the verifier is an HMAC of the signed,
// short-lived OAuth state, so only this server can recompute it at the callback.
function pkceVerifier(state: string): string {
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`railway-pkce:${state}`)
    .digest("base64url")
}

export function railwayAuthorizeUrl(
  state: string,
  redirectUri: string
): string | null {
  if (!(env.RAILWAY_OAUTH_CLIENT_ID && env.RAILWAY_OAUTH_CLIENT_SECRET)) {
    return null
  }
  const challenge = createHash("sha256")
    .update(pkceVerifier(state))
    .digest("base64url")
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.RAILWAY_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: RAILWAY_SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "consent",
  })
  return `${AUTHORIZE_URL}?${params.toString()}`
}

type RailwayTokens = {
  accessToken: string
  refreshToken: string | null
  expiresAt: Date
  scope: string | null
}

type TokenResult =
  | { ok: true; tokens: RailwayTokens }
  | { ok: false; error: string | null }

// Confidential client: HTTP Basic client_id:client_secret.
async function requestTokens(
  body: Record<string, string>
): Promise<TokenResult> {
  const id = env.RAILWAY_OAUTH_CLIENT_ID
  const secret = env.RAILWAY_OAUTH_CLIENT_SECRET
  if (!(id && secret)) return { ok: false, error: "not_configured" }
  try {
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(
          `${encodeURIComponent(id)}:${encodeURIComponent(secret)}`
        ).toString("base64")}`,
      },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const data = (await res.json().catch(() => null)) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      scope?: string
      error?: string
    } | null
    if (!(res.ok && data?.access_token)) {
      logger.error(
        { status: res.status, error: data?.error },
        "Railway token request failed"
      )
      return { ok: false, error: data?.error ?? null }
    }
    return {
      ok: true,
      tokens: {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? null,
        expiresAt: new Date(Date.now() + (data.expires_in ?? 3600) * 1000),
        scope: data.scope ?? null,
      },
    }
  } catch (err) {
    logger.error({ err }, "Railway token request error")
    return { ok: false, error: null }
  }
}

type RailwayUser = {
  sub: string
  email?: string
  name?: string
  picture?: string
}

async function fetchUser(accessToken: string): Promise<RailwayUser | null> {
  try {
    const res = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) {
      logger.error({ status: res.status }, "Railway userinfo failed")
      return null
    }
    const user = (await res.json()) as RailwayUser
    return typeof user?.sub === "string" && user.sub ? user : null
  } catch (err) {
    logger.error({ err }, "Railway userinfo error")
    return null
  }
}

// One connection per Railway person per Lor workspace: the same person may
// connect several Lor workspaces, each with its own refresh-token chain.
export function railwayExternalId(sub: string, workspaceId: string): string {
  return `${sub}:${workspaceId}`
}

export async function connectRailway(input: {
  code: string
  state: string
  redirectUri: string
  workspaceId: string
}): Promise<{
  externalId: string
  accountLabel: string | null
  accessToken: string
  refreshToken: string | null
  tokenExpiresAt: Date
  scope: string | null
  webhookSecret: string
} | null> {
  const result = await requestTokens({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: pkceVerifier(input.state),
  })
  if (!result.ok) return null
  const { tokens } = result
  const user = await fetchUser(tokens.accessToken)
  if (!user) return null
  const key = encryptionKey()
  return {
    externalId: railwayExternalId(user.sub, input.workspaceId),
    accountLabel: user.name ?? user.email ?? null,
    accessToken: encryptSecret(tokens.accessToken, key),
    refreshToken: tokens.refreshToken
      ? encryptSecret(tokens.refreshToken, key)
      : null,
    tokenExpiresAt: tokens.expiresAt,
    scope: tokens.scope,
    // Sent by Railway as RAILWAY_WEBHOOK_HEADER on every delivery.
    webhookSecret: encryptSecret(randomBytes(32).toString("base64url"), key),
  }
}

const connectionColumns = {
  id: schema.integrationConnection.id,
  accessToken: schema.integrationConnection.accessToken,
  refreshToken: schema.integrationConnection.refreshToken,
  tokenExpiresAt: schema.integrationConnection.tokenExpiresAt,
}

const activeRailway = (externalId: string) =>
  and(
    eq(schema.integrationConnection.provider, "railway"),
    eq(schema.integrationConnection.externalId, externalId),
    eq(schema.integrationConnection.status, "active")
  )

function isFresh(expiresAt: Date | null): boolean {
  return !!expiresAt && expiresAt.getTime() - REFRESH_SKEW_MS > Date.now()
}

function decrypt(value: string, key: string): string | null {
  try {
    return decryptSecret(value, key)
  } catch {
    return null
  }
}

// A usable access token, refreshed and re-persisted near expiry. `rejected`
// is a token Railway just refused: it forces a refresh unless another caller
// already replaced it. Railway rotates refresh tokens and revokes the whole
// authorization when a rotated one is reused, so refreshes are serialized per
// connection with an advisory lock and the newest refresh_token is always
// stored.
export async function getRailwayAccessToken(
  externalId: string,
  rejected?: string
): Promise<string | null> {
  const key = encryptionKey()
  const row = await db
    .select(connectionColumns)
    .from(schema.integrationConnection)
    .where(activeRailway(externalId))
    .limit(1)
    .then((r) => r[0])
  if (!row?.accessToken) return null
  if (!rejected && isFresh(row.tokenExpiresAt)) {
    return decrypt(row.accessToken, key)
  }

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`railway-refresh:${externalId}`}, 0))`
    )
    const current = await tx
      .select(connectionColumns)
      .from(schema.integrationConnection)
      .where(activeRailway(externalId))
      .limit(1)
      .then((r) => r[0])
    if (!current?.accessToken) return null
    const currentToken = decrypt(current.accessToken, key)
    if (
      currentToken &&
      isFresh(current.tokenExpiresAt) &&
      currentToken !== rejected
    ) {
      return currentToken
    }
    const refreshToken = current.refreshToken
      ? decrypt(current.refreshToken, key)
      : null
    if (!refreshToken) return null
    const result = await requestTokens({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    })
    if (!result.ok) {
      logger.warn(
        { externalId, error: result.error },
        "Railway token refresh failed; the connection needs a reconnect"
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
        scope: tokens.scope,
      })
      .where(eq(schema.integrationConnection.id, current.id))
    return tokens.accessToken
  })
}

export class RailwayApiError extends Error {
  constructor(
    message: string,
    readonly traceId: string | null = null,
    readonly unauthorized = false
  ) {
    super(traceId ? `${message} (Railway trace ${traceId})` : message)
    this.name = "RailwayApiError"
  }
}

type GraphqlError = { message?: string; traceId?: string }

const isAuthError = (message: string | undefined) =>
  !!message &&
  /not authori[sz]ed|unauthori[sz]ed|unauthenticated/i.test(message)

async function postGraphql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>
): Promise<{ data: T | null; errors: GraphqlError[]; status: number }> {
  const res = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const body = (await res.json().catch(() => null)) as {
    data?: T | null
    errors?: GraphqlError[]
  } | null
  return {
    data: body?.data ?? null,
    errors: body?.errors ?? [],
    status: res.status,
  }
}

// Railway answers HTTP 200 with an `errors` array, including for auth
// failures ("Not Authorized"), so errors are always checked. An expired
// token is refreshed once and the request retried.
export async function railwayGraphql<T>(
  externalId: string,
  query: string,
  variables: Record<string, unknown> = {}
): Promise<T> {
  let token = await getRailwayAccessToken(externalId)
  if (!token) {
    throw new RailwayApiError(
      "Railway isn't connected or its authorization expired. A workspace admin can reconnect Railway in Settings → Connectors.",
      null,
      true
    )
  }
  for (let attempt = 0; ; attempt++) {
    const { data, errors, status } = await postGraphql<T>(
      token,
      query,
      variables
    )
    const authFailed =
      status === 401 ||
      (errors.length > 0 && errors.every((e) => isAuthError(e.message)))
    // "Not Authorized" also means a plain permission denial; refresh only
    // when the token itself no longer reads `me`, so denials don't rotate
    // the refresh token.
    if (
      authFailed &&
      attempt === 0 &&
      (await postGraphql(token, "query LorRailwayProbe { me { id } }", {}))
        .errors.length > 0
    ) {
      const refreshed = await getRailwayAccessToken(externalId, token)
      if (refreshed && refreshed !== token) {
        token = refreshed
        continue
      }
    }
    if (errors.length > 0) {
      const first = errors[0]
      throw new RailwayApiError(
        authFailed
          ? "Railway refused this request (Not Authorized). The connected person may lack access to that project, or it wasn't shared with Lor on Railway's consent screen."
          : (first?.message ?? "Railway request failed"),
        first?.traceId ?? null,
        authFailed
      )
    }
    if (status >= 400 || !data) {
      throw new RailwayApiError(`Railway request failed (HTTP ${status})`)
    }
    return data
  }
}

export function railwayProjectUrl(projectId: string): string {
  return `${DASHBOARD_URL}/project/${projectId}`
}

export function railwayServiceUrl(
  projectId: string,
  serviceId: string,
  environmentId?: string | null
): string {
  const base = `${DASHBOARD_URL}/project/${projectId}/service/${serviceId}`
  return environmentId ? `${base}?environmentId=${environmentId}` : base
}

export function railwayDeploymentUrl(input: {
  projectId: string
  serviceId: string
  environmentId?: string | null
  deploymentId: string
}): string {
  const params = new URLSearchParams({ id: input.deploymentId })
  if (input.environmentId) params.set("environmentId", input.environmentId)
  return `${DASHBOARD_URL}/project/${input.projectId}/service/${input.serviceId}?${params.toString()}`
}

export type RailwayProjectSummary = {
  id: string
  name: string
  workspaceId: string
  workspaceName: string
}

type ProjectNode = { id: string; name: string; deletedAt: string | null }

// Workspace scopes reach `me.workspaces`, project scopes `externalWorkspaces`;
// a person may have granted either or both on the consent screen.
export async function listRailwayProjects(
  externalId: string
): Promise<RailwayProjectSummary[]> {
  const [viaWorkspaces, viaProjects] = await Promise.allSettled([
    railwayGraphql<{
      me: {
        workspaces: {
          id: string
          name: string
          projects: { edges: { node: ProjectNode }[] }
        }[]
      }
    }>(
      externalId,
      `query LorRailwayWorkspaces {
        me { workspaces { id name projects(first: 100) { edges { node { id name deletedAt } } } } }
      }`
    ),
    railwayGraphql<{
      externalWorkspaces: {
        id: string
        name: string
        projects: ProjectNode[]
      }[]
    }>(
      externalId,
      `query LorRailwayExternalWorkspaces {
        externalWorkspaces { id name projects { id name deletedAt } }
      }`
    ),
  ])
  if (
    viaWorkspaces.status === "rejected" &&
    viaProjects.status === "rejected"
  ) {
    throw viaWorkspaces.reason
  }
  const projects = new Map<string, RailwayProjectSummary>()
  const add = (
    workspace: { id: string; name: string },
    project: ProjectNode
  ) => {
    if (project.deletedAt || projects.has(project.id)) return
    projects.set(project.id, {
      id: project.id,
      name: project.name,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    })
  }
  if (viaWorkspaces.status === "fulfilled") {
    for (const workspace of viaWorkspaces.value.me.workspaces) {
      for (const edge of workspace.projects.edges) add(workspace, edge.node)
    }
  }
  if (viaProjects.status === "fulfilled") {
    for (const workspace of viaProjects.value.externalWorkspaces) {
      for (const project of workspace.projects) add(workspace, project)
    }
  }
  return [...projects.values()].sort(
    (a, b) =>
      a.workspaceName.localeCompare(b.workspaceName) ||
      a.name.localeCompare(b.name)
  )
}

const RULE_CREATE = `mutation LorRailwayWebhookCreate($input: CreateNotificationRuleInput!) {
  notificationRuleCreate(input: $input) { id }
}`

// The webhook channel config is an untyped JSON scalar. Railway's MCP tools
// take headers as a name-to-value map; if Railway refuses that shape, the
// GraphQL WebhookHeaderInput list form is tried once.
export async function createRailwayWebhook(
  externalId: string,
  input: {
    workspaceId: string
    projectId: string
    url: string
    secret: string
    includePreview: boolean
  }
): Promise<string> {
  const ruleInput = (headers: unknown) => ({
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    eventTypes: [...RAILWAY_WEBHOOK_EVENT_TYPES],
    ephemeralEnvironments: input.includePreview,
    channelConfigs: [{ type: "webhook", url: input.url, headers }],
  })
  try {
    const data = await railwayGraphql<{
      notificationRuleCreate: { id: string }
    }>(externalId, RULE_CREATE, {
      input: ruleInput({ [RAILWAY_WEBHOOK_HEADER]: input.secret }),
    })
    return data.notificationRuleCreate.id
  } catch (err) {
    if (
      !(err instanceof RailwayApiError) ||
      err.unauthorized ||
      !/header/i.test(err.message)
    ) {
      throw err
    }
    const data = await railwayGraphql<{
      notificationRuleCreate: { id: string }
    }>(externalId, RULE_CREATE, {
      input: ruleInput([{ name: RAILWAY_WEBHOOK_HEADER, value: input.secret }]),
    })
    return data.notificationRuleCreate.id
  }
}

export async function updateRailwayWebhook(
  externalId: string,
  ruleId: string,
  includePreview: boolean
): Promise<void> {
  await railwayGraphql(
    externalId,
    `mutation LorRailwayWebhookUpdate($id: String!, $input: UpdateNotificationRuleInput!) {
      notificationRuleUpdate(id: $id, input: $input) { id }
    }`,
    { id: ruleId, input: { ephemeralEnvironments: includePreview } }
  )
}

export async function deleteRailwayWebhook(
  externalId: string,
  ruleId: string
): Promise<void> {
  await railwayGraphql(
    externalId,
    `mutation LorRailwayWebhookDelete($id: String!) { notificationRuleDelete(id: $id) }`,
    { id: ruleId }
  )
}

// Disconnect and account switches wipe the connection's tokens, so they take
// a token first and clean Railway up with it afterwards. Best effort.
export async function deleteRailwayWebhooksWithToken(
  token: string,
  ruleIds: readonly string[]
): Promise<void> {
  await Promise.allSettled(
    ruleIds.map(async (id) => {
      const { errors } = await postGraphql(
        token,
        `mutation LorRailwayWebhookDelete($id: String!) { notificationRuleDelete(id: $id) }`,
        { id }
      )
      if (errors.length > 0) {
        logger.warn(
          {
            ruleId: id,
            error: errors[0]?.message,
            traceId: errors[0]?.traceId,
          },
          "Railway webhook left registered"
        )
      }
    })
  )
}

export function decryptRailwayWebhookSecret(stored: string): string {
  return decryptSecret(stored, encryptionKey())
}

export const railwayProvider: SourceProvider = {
  async verifyConnection(connection) {
    const data = await railwayGraphql<{
      me: { name: string | null; email: string }
    }>(connection.externalId, "query LorRailwayMe { me { name email } }").catch(
      () => null
    )
    return data ? { accountLabel: data.me.name ?? data.me.email } : null
  },
}
