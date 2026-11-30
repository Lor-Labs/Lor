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

// "rejected": Railway answered and refused (the refresh token was not spent).
// "unknown": no usable answer (timeout, 5xx, unreadable body), so Railway may
// have rotated the refresh token anyway.
type TokenResult =
  | { ok: true; tokens: RailwayTokens }
  | { ok: false; kind: "rejected" | "unknown"; error: string | null }

// Confidential client: HTTP Basic client_id:client_secret.
async function requestTokens(
  body: Record<string, string>
): Promise<TokenResult> {
  const id = env.RAILWAY_OAUTH_CLIENT_ID
  const secret = env.RAILWAY_OAUTH_CLIENT_SECRET
  if (!(id && secret)) {
    return { ok: false, kind: "rejected", error: "not_configured" }
  }
  let res: Response
  try {
    res = await fetch(TOKEN_URL, {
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
  } catch (err) {
    logger.error({ err }, "Railway token request got no answer")
    return { ok: false, kind: "unknown", error: null }
  }
  const data = (await res.json().catch(() => null)) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    scope?: string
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
      },
    }
  }
  logger.error(
    { status: res.status, error: data?.error },
    "Railway token request failed"
  )
  const definite = res.status >= 400 && res.status < 500 && res.status !== 408
  return {
    ok: false,
    kind: definite ? "rejected" : "unknown",
    error: data?.error ?? null,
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
  // Unencrypted, for reconciling project webhooks before it is stored.
  plainAccessToken: string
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
    plainAccessToken: tokens.accessToken,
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

// A refresh token that may already be spent is dropped, never resent:
// reusing a rotated one revokes the whole authorization on Railway's side.
// The connection then asks for a reconnect.
// Only the refresh token that was read (`stored`, its ciphertext): a
// reconnect may have replaced it meanwhile, and its tokens must stay.
async function quarantineRefreshToken(externalId: string, stored: string) {
  await db
    .update(schema.integrationConnection)
    .set({ refreshToken: null })
    .where(
      and(
        activeRailway(externalId),
        eq(schema.integrationConnection.refreshToken, stored)
      )
    )
    .catch((err) =>
      logger.error(
        { err, externalId },
        "Railway refresh token could not be quarantined"
      )
    )
}

// A usable access token, refreshed and re-persisted near expiry. `rejected`
// is a token Railway just refused: it forces a refresh unless another caller
// already replaced it. Railway rotates refresh tokens and revokes the whole
// authorization when a rotated one is reused, so refreshes are serialized per
// connection with an advisory lock, the newest refresh_token is always
// stored, and a refresh with an unknown outcome quarantines the old one.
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

  // `spent`: the stored refresh token may be used up (Railway rotated it, or
  // the outcome is unknown), so a failed save must quarantine it. `stored` is
  // the refresh token's ciphertext as read under the lock; every write below
  // is conditioned on it, so a reconnect that replaced the credentials
  // meanwhile is never overwritten.
  const progress: { spent: boolean; stored: string | null } = {
    spent: false,
    stored: null,
  }
  try {
    return await db.transaction(async (tx) => {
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
      if (!refreshToken || !current.refreshToken) return null
      progress.stored = current.refreshToken
      const unchanged = and(
        eq(schema.integrationConnection.id, current.id),
        eq(schema.integrationConnection.refreshToken, current.refreshToken)
      )
      const result = await requestTokens({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      })
      if (!result.ok) {
        // invalid_grant: the token is dead anyway.
        if (result.kind === "unknown" || result.error === "invalid_grant") {
          progress.spent = true
          await tx
            .update(schema.integrationConnection)
            .set({ refreshToken: null })
            .where(unchanged)
        }
        logger.warn(
          { externalId, kind: result.kind, error: result.error },
          "Railway token refresh failed"
        )
        return null
      }
      progress.spent = true
      const { tokens } = result
      let saved: { id: string }[]
      try {
        saved = await tx.transaction(async (save) =>
          save
            .update(schema.integrationConnection)
            .set({
              accessToken: encryptSecret(tokens.accessToken, key),
              refreshToken: tokens.refreshToken
                ? encryptSecret(tokens.refreshToken, key)
                : current.refreshToken,
              tokenExpiresAt: tokens.expiresAt,
              scope: tokens.scope,
            })
            .where(unchanged)
            .returning({ id: schema.integrationConnection.id })
        )
      } catch (err) {
        logger.error(
          { err, externalId },
          "Railway refreshed tokens could not be saved"
        )
        await tx
          .update(schema.integrationConnection)
          .set({ refreshToken: null })
          .where(unchanged)
        return null
      }
      // A reconnect replaced the credentials meanwhile: keep its tokens. This
      // access token (from the old authorization) still serves this call.
      if (saved.length === 0) {
        logger.info({ externalId }, "Railway refresh superseded by a reconnect")
      }
      return tokens.accessToken
    })
  } catch (err) {
    logger.error({ err, externalId }, "Railway token refresh not saved")
    if (progress.spent && progress.stored) {
      await quarantineRefreshToken(externalId, progress.stored)
    }
    return null
  }
}

export class RailwayApiError extends Error {
  readonly traceId: string | null
  readonly unauthorized: boolean
  // The request may have reached Railway and applied: a timeout, a 5xx, or
  // an unreadable answer.
  readonly unknownOutcome: boolean
  constructor(
    message: string,
    opts: {
      traceId?: string | null
      unauthorized?: boolean
      unknownOutcome?: boolean
    } = {}
  ) {
    super(opts.traceId ? `${message} (Railway trace ${opts.traceId})` : message)
    this.name = "RailwayApiError"
    this.traceId = opts.traceId ?? null
    this.unauthorized = opts.unauthorized ?? false
    this.unknownOutcome = opts.unknownOutcome ?? false
  }
}

const RECONNECT_MESSAGE =
  "Railway's authorization has ended or needs renewing. A workspace admin can reconnect Railway in Settings → Connectors."

const NOT_AUTHORIZED_MESSAGE =
  "Railway refused this request (Not Authorized). The connected person may lack access to that project, or it wasn't shared with Lor on Railway's consent screen."

type GraphqlError = {
  message?: string
  traceId?: string
  extensions?: { code?: string }
}

const isAuthError = (message: string | undefined) =>
  !!message &&
  /not authori[sz]ed|unauthori[sz]ed|unauthenticated/i.test(message)

type GraphqlResult<T> =
  | { kind: "data"; data: T }
  | { kind: "auth"; error: RailwayApiError }
  | { kind: "error"; error: RailwayApiError }

// One request, classified. Railway answers HTTP 200 with an `errors` array,
// auth failures included ("Not Authorized"), so errors are always checked.
async function sendGraphql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>
): Promise<GraphqlResult<T>> {
  let res: Response
  try {
    res = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    return {
      kind: "error",
      error: new RailwayApiError("Railway didn't answer in time.", {
        unknownOutcome: true,
      }),
    }
  }
  const body = (await res.json().catch(() => null)) as {
    data?: T | null
    errors?: GraphqlError[]
  } | null
  const errors = Array.isArray(body?.errors) ? body.errors : []
  const traceId = errors[0]?.traceId ?? null
  const serverError = res.status >= 500
  if (
    res.status === 401 ||
    res.status === 403 ||
    (errors.length > 0 && errors.every((e) => isAuthError(e.message)))
  ) {
    return {
      kind: "auth",
      error: new RailwayApiError(NOT_AUTHORIZED_MESSAGE, {
        traceId,
        unauthorized: true,
      }),
    }
  }
  if (errors.length > 0) {
    return {
      kind: "error",
      error: new RailwayApiError(
        errors[0]?.message ?? "Railway request failed",
        {
          traceId,
          unknownOutcome:
            serverError ||
            errors.some(
              (error) =>
                !isAuthError(error.message) &&
                ![
                  "GRAPHQL_PARSE_FAILED",
                  "GRAPHQL_VALIDATION_FAILED",
                  "BAD_USER_INPUT",
                ].includes(error.extensions?.code ?? "")
            ),
        }
      ),
    }
  }
  if (!res.ok || !body?.data) {
    return {
      kind: "error",
      error: new RailwayApiError(
        `Railway request failed (HTTP ${res.status})`,
        {
          unknownOutcome: res.ok || serverError || res.status === 408,
        }
      ),
    }
  }
  return { kind: "data", data: body.data }
}

// Whether the token itself still works: false only when Railway says so,
// null when the probe is inconclusive (timeout, 5xx, other errors).
async function tokenStillValid(token: string): Promise<boolean | null> {
  const probe = await sendGraphql<{ me: { id: string } | null }>(
    token,
    "query LorRailwayProbe { me { id } }",
    {}
  )
  if (probe.kind === "auth") return false
  if (probe.kind === "data" && probe.data.me?.id) return true
  return null
}

// "Not Authorized" also means a plain permission denial; the token is
// refreshed (and the request retried once) only when a probe confirms the
// token itself was refused, so denials don't rotate the refresh token. An
// inconclusive probe keeps the original error.
export async function railwayGraphql<T>(
  externalId: string,
  query: string,
  variables: Record<string, unknown> = {}
): Promise<T> {
  const token = await getRailwayAccessToken(externalId)
  if (!token) {
    throw new RailwayApiError(RECONNECT_MESSAGE, { unauthorized: true })
  }
  let result = await sendGraphql<T>(token, query, variables)
  if (result.kind === "auth" && (await tokenStillValid(token)) === false) {
    const refreshed = await getRailwayAccessToken(externalId, token)
    if (!refreshed) {
      throw new RailwayApiError(RECONNECT_MESSAGE, { unauthorized: true })
    }
    if (refreshed !== token) {
      result = await sendGraphql<T>(refreshed, query, variables)
    }
  }
  if (result.kind === "data") return result.data
  throw result.error
}

// For a token that isn't (or is no longer) stored on a connection: connect
// reconciliation and cleanup on disconnect or an account switch.
export async function railwayGraphqlWithToken<T>(
  token: string,
  query: string,
  variables: Record<string, unknown> = {}
): Promise<T> {
  const result = await sendGraphql<T>(token, query, variables)
  if (result.kind === "data") return result.data
  throw result.error
}

type GraphqlRunner = <T>(
  query: string,
  variables?: Record<string, unknown>
) => Promise<T>

const runnerFor =
  (externalId: string): GraphqlRunner =>
  (query, variables) =>
    railwayGraphql(externalId, query, variables)

const runnerWithToken =
  (token: string): GraphqlRunner =>
  (query, variables) =>
    railwayGraphqlWithToken(token, query, variables)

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

// `truncated`: a bound below was hit, so some projects are missing.
export type RailwayProjectList = {
  projects: RailwayProjectSummary[]
  truncated: boolean
}

type ProjectNode = { id: string; name: string; deletedAt: string | null }

type PageInfo = { hasNextPage: boolean; endCursor: string | null }

const PROJECT_PAGE = 100
const PROJECT_PAGES_MAX = 10
const WORKSPACES_MAX = 50

// Workspace scopes reach `me.workspaces`, project scopes `externalWorkspaces`;
// a person may have granted either or both on the consent screen. Each
// workspace's projects are paged up to PROJECT_PAGES_MAX pages.
async function listProjectsWith(
  run: GraphqlRunner
): Promise<RailwayProjectList> {
  let truncated = false
  const viaWorkspaces = async () => {
    const { me } = await run<{
      me: { workspaces: { id: string; name: string }[] }
    }>("query LorRailwayWorkspaces { me { workspaces { id name } } }")
    if (me.workspaces.length > WORKSPACES_MAX) truncated = true
    const found: [{ id: string; name: string }, ProjectNode][] = []
    let usable = me.workspaces.length === 0
    let pageError: unknown
    for (const workspace of me.workspaces.slice(0, WORKSPACES_MAX)) {
      try {
        let after: string | null = null
        for (let page = 0; ; page++) {
          if (page === PROJECT_PAGES_MAX) {
            truncated = true
            break
          }
          const data: {
            workspace: {
              projects: {
                edges: { node: ProjectNode }[]
                pageInfo: PageInfo
              }
            }
          } = await run(
            `query LorRailwayWorkspaceProjects($workspaceId: String!, $first: Int, $after: String) {
            workspace(workspaceId: $workspaceId) {
              projects(first: $first, after: $after) {
                edges { node { id name deletedAt } }
                pageInfo { hasNextPage endCursor }
              }
            }
          }`,
            { workspaceId: workspace.id, first: PROJECT_PAGE, after }
          )
          usable = true
          const { edges, pageInfo } = data.workspace.projects
          for (const edge of edges) found.push([workspace, edge.node])
          if (!(pageInfo.hasNextPage && pageInfo.endCursor)) break
          after = pageInfo.endCursor
        }
      } catch (err) {
        pageError = err
        truncated = true
        logger.warn(
          { err, workspaceId: workspace.id },
          "Railway workspace projects partially read"
        )
      }
    }
    if (!usable && pageError) throw pageError
    return found
  }
  const viaProjects = async () => {
    const data = await run<{
      externalWorkspaces: {
        id: string
        name: string
        projects: ProjectNode[]
      }[]
    }>(
      `query LorRailwayExternalWorkspaces {
        externalWorkspaces { id name projects { id name deletedAt } }
      }`
    )
    return data.externalWorkspaces.flatMap((workspace) =>
      workspace.projects.map(
        (project): [{ id: string; name: string }, ProjectNode] => [
          workspace,
          project,
        ]
      )
    )
  }
  const [fromWorkspaces, fromProjects] = await Promise.allSettled([
    viaWorkspaces(),
    viaProjects(),
  ])
  if (
    fromWorkspaces.status === "rejected" &&
    fromProjects.status === "rejected"
  ) {
    throw fromWorkspaces.reason
  }
  const projects = new Map<string, RailwayProjectSummary>()
  for (const result of [fromWorkspaces, fromProjects]) {
    if (result.status !== "fulfilled") continue
    for (const [workspace, project] of result.value) {
      if (project.deletedAt || projects.has(project.id)) continue
      projects.set(project.id, {
        id: project.id,
        name: project.name,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
      })
    }
  }
  return {
    projects: [...projects.values()].sort(
      (a, b) =>
        a.workspaceName.localeCompare(b.workspaceName) ||
        a.name.localeCompare(b.name)
    ),
    // One of the two sources failed: what was listed may be incomplete.
    truncated:
      truncated ||
      fromWorkspaces.status === "rejected" ||
      fromProjects.status === "rejected",
  }
}

export function listRailwayProjects(
  externalId: string
): Promise<RailwayProjectList> {
  return listProjectsWith(runnerFor(externalId))
}

export function listRailwayProjectsWithToken(
  token: string
): Promise<RailwayProjectList> {
  return listProjectsWith(runnerWithToken(token))
}

const RULE_CREATE = `mutation LorRailwayWebhookCreate($input: CreateNotificationRuleInput!) {
  notificationRuleCreate(input: $input) { id }
}`

// The webhook channel config is an untyped JSON scalar; its `headers` are a
// name-to-value map, as Railway's own dashboard sends them.
export async function createRailwayWebhook(
  externalId: string,
  input: {
    workspaceId: string
    projectId: string
    url: string
    secret: string
    includePreview: boolean
  },
  token?: string
): Promise<string> {
  const run = token ? runnerWithToken(token) : runnerFor(externalId)
  const data = await run<{
    notificationRuleCreate: { id: string } | null
  }>(RULE_CREATE, {
    input: {
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      eventTypes: [...RAILWAY_WEBHOOK_EVENT_TYPES],
      ephemeralEnvironments: input.includePreview,
      channelConfigs: [
        {
          type: "webhook",
          url: input.url,
          headers: { [RAILWAY_WEBHOOK_HEADER]: input.secret },
        },
      ],
    },
  })
  const id = data.notificationRuleCreate?.id
  if (!id) {
    throw new RailwayApiError("Railway didn't return the webhook's id.", {
      unknownOutcome: true,
    })
  }
  return id
}

export async function updateRailwayWebhook(
  externalId: string,
  ruleId: string,
  includePreview: boolean,
  token?: string
): Promise<void> {
  const run = token ? runnerWithToken(token) : runnerFor(externalId)
  const data = await run<{
    notificationRuleUpdate: { id: string } | null
  }>(
    `mutation LorRailwayWebhookUpdate($id: String!, $input: UpdateNotificationRuleInput!) {
      notificationRuleUpdate(id: $id, input: $input) { id }
    }`,
    { id: ruleId, input: { ephemeralEnvironments: includePreview } }
  )
  if (!data.notificationRuleUpdate?.id) {
    throw new RailwayApiError("Railway didn't confirm the webhook change.", {
      unknownOutcome: true,
    })
  }
}

const RULE_DELETE = `mutation LorRailwayWebhookDelete($id: String!) { notificationRuleDelete(id: $id) }`

// A rule Railway no longer has counts as deleted.
async function deleteRuleWith(run: GraphqlRunner, ruleId: string) {
  try {
    const data = await run<{ notificationRuleDelete: boolean | null }>(
      RULE_DELETE,
      { id: ruleId }
    )
    if (data.notificationRuleDelete !== true) {
      throw new RailwayApiError("Railway didn't confirm the webhook removal.")
    }
  } catch (err) {
    if (
      err instanceof RailwayApiError &&
      !err.unauthorized &&
      /not found/i.test(err.message)
    ) {
      return
    }
    throw err
  }
}

export function deleteRailwayWebhook(
  externalId: string,
  ruleId: string
): Promise<void> {
  return deleteRuleWith(runnerFor(externalId), ruleId)
}

// Deletes each rule with an explicit token; returns the rule ids Railway did
// not confirm removing, so callers can keep or report them.
export async function deleteRailwayWebhooksWithToken(
  token: string,
  ruleIds: readonly string[]
): Promise<string[]> {
  const results = await Promise.allSettled(
    ruleIds.map((id) => deleteRuleWith(runnerWithToken(token), id))
  )
  return ruleIds.filter((id, i) => {
    const result = results[i]
    if (result?.status !== "rejected") return false
    logger.warn(
      { ruleId: id, err: result.reason },
      "Railway webhook left registered"
    )
    return true
  })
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
