import { recordUsage } from "@repo/billing"
import {
  CONNECTOR_EVENTS,
  CONNECTOR_LIST,
  CONNECTOR_TOOLS,
  type ConnectorDescriptor,
  enabledConnectorTools,
  isConnectorEvent,
  recommendedConnectorTools,
} from "@repo/connectors"
import { db, schema } from "@repo/db"
import { agentIdsByChannel } from "@repo/db/queries/agents"
import { assertWorkspaceActive } from "@repo/db/queries/beta-access"
import { listAccessibleChannelIds } from "@repo/db/queries/channel-access"
import {
  channel,
  connectorTrigger,
  integrationConnection,
  railwayWebhook,
} from "@repo/db/schema"
import { env } from "@repo/env/server"
import { suggestListeners } from "@repo/lor/listener-suggest"
import {
  connectGranola as connectGranolaKey,
  createPosthogWebhook,
  createRailwayWebhook,
  decryptRailwayWebhookSecret,
  deleteAttioWebhook,
  deleteBetterstackWebhooks,
  deleteGranolaWebhook,
  deletePosthogWebhook,
  deleteRailwayWebhooksWithToken,
  connectAttio as exchangeAttioCode,
  connectLinear as exchangeLinearCode,
  connectNotion as exchangeNotionCode,
  connectPosthog as exchangePosthogCode,
  connectRailway as exchangeRailwayCode,
  listRailwayProjects as fetchRailwayProjects,
  type GranolaConnectError,
  getAttioAccessToken,
  getBetterstackApiToken,
  getGranolaApiKey,
  getInstallationOverview,
  getPosthogAccessToken,
  getRailwayAccessToken,
  listRailwayProjectsWithToken,
  newBetterstackWebhookSecret,
  newPosthogWebhookSecret,
  type PosthogConnectError,
  type PosthogRegion,
  posthogAuthorizeUrl,
  posthogWebhookActive,
  RAILWAY_WEBHOOK_HEADER,
  RailwayApiError,
  railwayAuthorizeUrl,
  registerBetterstackWebhooks,
  registerPosthogClient,
  updateRailwayWebhook,
  connectBetterstack as verifyBetterstackToken,
  connectCircleback as verifyCirclebackKey,
  connectCloudwatch as verifyCloudwatchKeys,
  connectDatadog as verifyDatadogKeys,
} from "@repo/lor/providers"
import { decryptSecret, encryptSecret } from "@repo/utils/crypto"
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm"
import { actCodeChanged, actCodeOf, checkActTarget } from "@/lib/act-target"
import {
  githubAccountToken,
  githubAuthorizeUrl,
  verifyGithubInstallationOwner,
} from "@/lib/github-account"
import {
  clearGithubConnectIntent,
  readGithubConnectIntent,
  recordGithubConnectIntent,
} from "@/lib/github-connect-intent"
import { invalidateGithubRepoCache } from "@/lib/github-repo-cache"
import * as HttpStatusCodes from "@/lib/helpers/http/status-codes"
import { lastActByTrigger } from "@/lib/last-act"
import { logger } from "@/lib/logger"
import { signOAuthState, verifyOAuthState } from "@/lib/oauth-state"
import {
  assertWorkspaceAuthority,
  hasWorkspaceAuthority,
  resolveWorkspaceAuthority,
} from "@/lib/permissions"
import {
  recordPosthogOAuthClient,
  takePosthogOAuthClient,
} from "@/lib/posthog-connect"
import { userCanAccessChannel } from "@/lib/queries/channel-access"
import type { AppRouteHandler } from "@/lib/types/app-types"
import { ATTIO_WEBHOOK_EVENTS } from "@/routes/v1/integrations/attio/index"
import type {
  CompleteGithubSetupRoute,
  ConnectAttioRoute,
  ConnectBetterstackRoute,
  ConnectCirclebackRoute,
  ConnectCloudwatchRoute,
  ConnectDatadogRoute,
  ConnectGranolaRoute,
  ConnectLinearRoute,
  ConnectNotionRoute,
  ConnectPosthogRoute,
  ConnectRailwayRoute,
  CreateListenerRoute,
  DeleteListenerRoute,
  DisconnectIntegrationRoute,
  GetRailwayWebhookSecretRoute,
  ListenerActivityRoute,
  ListenerSuggestionsRoute,
  ListIntegrationsRoute,
  ListRailwayProjectsRoute,
  SetCirclebackWebhookSecretRoute,
  SetRailwayProjectWebhookRoute,
  StartGithubConnectRoute,
  StartPosthogConnectRoute,
  UpdateIntegrationAgentAccessRoute,
  UpdateIntegrationToolsRoute,
  UpdateListenerRoute,
} from "@/routes/v1/integrations/routes"

// Used for both the authorize URL and the token exchange — they must match.
const linearRedirectUri = () =>
  `${env.APP_BASE_URL}/integrations/linear/callback`

const attioRedirectUri = () => `${env.APP_BASE_URL}/integrations/attio/callback`

// Where Attio delivers events — must be publicly reachable (tunnel in dev).
const attioWebhookTargetUrl = () =>
  `${env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "")}/v1/integrations/attio/webhook`

const apiBase = () => env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "")

// The API's base URL when a provider can reach it (public HTTPS); null in
// local development.
function publicApiBase(): string | null {
  const base = apiBase()
  let url: URL
  try {
    url = new URL(base)
  } catch {
    return null
  }
  if (
    url.protocol !== "https:" ||
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    url.hostname.endsWith(".localhost") ||
    /^(127\.|10\.|192\.168\.|0\.0\.0\.0$)/.test(url.hostname)
  ) {
    return null
  }
  return base
}

// Granola accepts only a public HTTPS URL, so local development connects
// without a webhook. The path names the connection by its key fingerprint.
function granolaWebhookTargetUrl(): ((externalId: string) => string) | null {
  const base = publicApiBase()
  if (!base) return null
  return (externalId) => `${base}/v1/integrations/granola/webhook/${externalId}`
}

const railwayRedirectUri = () =>
  `${env.APP_BASE_URL}/integrations/railway/callback`

// Railway project webhooks deliver here; the custom header authenticates.
const railwayWebhookUrl = (connectionId: string, base = apiBase()) =>
  `${base}/v1/integrations/railway/webhook/${connectionId}`

const posthogRedirectUri = () =>
  `${env.APP_BASE_URL}/integrations/posthog/callback`

// Lor's webhook destination in PostHog delivers here; a secret header
// authenticates. The path names the connection by its external id.
const posthogWebhookUrl = (externalId: string, base: string) =>
  `${base}/v1/integrations/posthog/webhook/${externalId}`

const POSTHOG_CONNECT_ERRORS: Record<PosthogConnectError, string> = {
  exchange_failed: "Couldn't connect PostHog. Try again.",
  pick_one_project:
    "Lor connects one PostHog project. Connect again and, under Organization & project access on PostHog's screen, choose Projects and select one.",
}

// Lor's incident webhook in Better Stack delivers here; a secret header
// authenticates. The path names the connection by its token fingerprint.
const betterstackWebhookUrl = (externalId: string, base: string) =>
  `${base}/v1/integrations/betterstack/webhook/${externalId}`

// Shown on the connector page while a Better Stack connection has no webhook.
const BETTERSTACK_NO_EVENTS_NOTE =
  "Lor's incident webhook isn't set up in Better Stack, so these events won't arrive. Reconnect Better Stack with an API token that can write to set it up."

const BETTERSTACK_NO_EVENTS_WARNINGS = {
  forbidden:
    "Better Stack connected, without incident events: this token can't add Lor's webhook. It may be read-only or have no access to Incidents, or the plan may not include outgoing webhooks. Reconnect with a token that can write to hear them.",
  failed:
    "Better Stack connected, without incident events: Better Stack didn't register Lor's webhook. Reconnect to try again.",
} as const

// Shown on the connector page while a PostHog connection has no webhook.
const POSTHOG_NO_EVENTS_NOTE =
  "Lor's alert webhook isn't set up in this PostHog project, so these events won't arrive. Reconnect PostHog to set it up."

// Pasted into a Circleback automation's "Send webhook request" step.
const circlebackWebhookUrl = (connectionId: string) =>
  `${env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "")}/v1/integrations/circleback/webhook/${connectionId}`

const GRANOLA_CONNECT_ERRORS: Record<GranolaConnectError, string> = {
  invalid_key:
    "Granola didn't accept this API key. Check that it was copied whole and hasn't been revoked.",
  not_workspace_key:
    "This looks like a personal Granola key. Lor needs a workspace API key: a Granola admin creates one in Settings → Connectors → Workspace API keys.",
  webhooks_unavailable:
    "Granola's webhooks aren't available for this workspace. They need a Business or Enterprise plan.",
  webhook_failed:
    "Granola didn't register Lor's webhook. Try again in a minute.",
  key_in_use: "This Granola key is connected to another workspace",
}

const notionRedirectUri = () =>
  `${env.APP_BASE_URL}/integrations/notion/callback`

// actor=app: actions are attributed to the Lor app (and its app user costs
// no Linear seat). Scope is comma-separated per Linear — keep the comma literal.
function linearConnectUrl(state: string): string | null {
  if (!env.LINEAR_CLIENT_ID) return null
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.LINEAR_CLIENT_ID,
    redirect_uri: linearRedirectUri(),
    state,
    actor: "app",
    prompt: "consent",
  })
  return `https://linear.app/oauth/authorize?${params.toString()}&scope=read,write`
}

function attioConnectUrl(state: string): string | null {
  if (!env.ATTIO_CLIENT_ID) return null
  // Attio OAuth scopes are configured on the app in the Developer Console,
  // not requested on this URL. Keep the required reads and webhook:read-write;
  // enable the four reviewed ATTIO_WRITE_SCOPES for CRM writes. Reconnect to
  // receive updated scopes. Tool selections still restrict what Lor can use.
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.ATTIO_CLIENT_ID,
    redirect_uri: attioRedirectUri(),
    state,
  })
  return `https://app.attio.com/authorize?${params.toString()}`
}

function notionConnectUrl(state: string): string | null {
  if (!env.NOTION_CLIENT_ID) return null
  // Notion capabilities are configured in the Developer portal, not requested
  // on this URL. Configure Read/Insert/Update content, Read/Insert comments,
  // and User information without email addresses. New capabilities require
  // reauthorization; workspace and profile tool selections still restrict writes.
  const params = new URLSearchParams({
    owner: "user",
    client_id: env.NOTION_CLIENT_ID,
    redirect_uri: notionRedirectUri(),
    response_type: "code",
    state,
  })
  return `https://api.notion.com/v1/oauth/authorize?${params.toString()}`
}

function githubInstallUrl(state: string): string | null {
  if (!env.GITHUB_APP_SLUG) return null
  return `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new?state=${encodeURIComponent(state)}`
}

// The connect entry point per auth type. The `state` round-trips back to the
// callback/setup redirect as a short-lived signed state, CSRF-bound to the
// user + workspace. Clients start GitHub through startGithubConnect instead,
// which also records the connect intent. null → the connector shows as
// Unavailable.
function connectUrlFor(
  descriptor: ConnectorDescriptor,
  ctx: { slug: string; userId: string }
): string | null {
  switch (descriptor.authType) {
    case "github-app":
      return githubInstallUrl(signOAuthState(ctx.slug, ctx.userId))
    case "oauth":
      switch (descriptor.id) {
        case "linear":
          return linearConnectUrl(signOAuthState(ctx.slug, ctx.userId))
        case "attio":
          return attioConnectUrl(signOAuthState(ctx.slug, ctx.userId))
        case "notion":
          return notionConnectUrl(signOAuthState(ctx.slug, ctx.userId))
        case "railway":
          return railwayAuthorizeUrl(
            signOAuthState(ctx.slug, ctx.userId),
            railwayRedirectUri()
          )
        default:
          return null
      }
    case "api-key":
      // Keyed connectors are entered in-app, not via a redirect.
      return null
    case "token":
      // BYO webhooks are created from channel settings, never connected here.
      return null
  }
}

export const listIntegrations: AppRouteHandler<ListIntegrationsRoute> = async (
  c
) => {
  const canManage = hasWorkspaceAuthority(c.var.authority, {
    connector: ["manage"],
  })
  const workspace = c.var.workspace

  const connections = await db
    .select({
      id: integrationConnection.id,
      provider: integrationConnection.provider,
      accountLogin: integrationConnection.accountLogin,
      enabledTools: integrationConnection.enabledTools,
      agentAccess: integrationConnection.agentAccess,
      externalId: integrationConnection.externalId,
      webhookId: integrationConnection.webhookId,
      webhookSecret: integrationConnection.webhookSecret,
      webhookReceivedAt: integrationConnection.webhookReceivedAt,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.workspaceId, workspace.id),
        eq(integrationConnection.status, "active")
      )
    )
  const byProvider = new Map(connections.map((r) => [r.provider, r]))

  const triggers =
    connections.length > 0
      ? await db
          .select({
            id: connectorTrigger.id,
            connectionId: connectorTrigger.connectionId,
            event: connectorTrigger.event,
            channelId: connectorTrigger.channelId,
            agentId: connectorTrigger.agentId,
            filter: connectorTrigger.filter,
            post: connectorTrigger.post,
            notify: connectorTrigger.notify,
            actInstructions: connectorTrigger.actInstructions,
            actSessionMode: connectorTrigger.actSessionMode,
            actRepoFullName: connectorTrigger.actRepoFullName,
            actBaseBranch: connectorTrigger.actBaseBranch,
            actWindowSeconds: connectorTrigger.actWindowSeconds,
          })
          .from(connectorTrigger)
          .where(
            inArray(
              connectorTrigger.connectionId,
              connections.map((r) => r.id)
            )
          )
          .orderBy(asc(connectorTrigger.createdAt))
      : []
  const accessibleChannels = await listAccessibleChannelIds(
    c.var.user.id,
    workspace.id
  )
  const visibleTriggers = triggers.filter((trigger) =>
    accessibleChannels.has(trigger.channelId)
  )
  // Oldest first, so an event's listeners keep the order they were added in.
  const triggersByEvent = new Map<string, typeof visibleTriggers>()
  for (const trigger of visibleTriggers) {
    const key = `${trigger.connectionId}:${trigger.event}`
    triggersByEvent.set(key, [...(triggersByEvent.get(key) ?? []), trigger])
  }
  // A listener that names no agent is heard by its chat's first one.
  const chatAgents = await agentIdsByChannel([
    ...new Set(visibleTriggers.map((t) => t.channelId)),
  ])

  // Newest agent_run per trigger in one query — one per event would fan out
  // across every connector.
  const lastActs = await lastActByTrigger(
    visibleTriggers.map((t) => t.id),
    [...accessibleChannels]
  )

  if (!env.GITHUB_APP_SLUG) {
    logger.warn(
      { workspaceSlug: workspace.slug },
      "GITHUB_APP_SLUG not set; GitHub integration shows as Unavailable"
    )
  }

  // GitHub surfaces its accessible repos (read-only) + manage URL; other
  // connectors have none. Best-effort — a hiccup leaves them null.
  const MAX_REPOS = 100

  const providers = await Promise.all(
    CONNECTOR_LIST.map(async (descriptor) => {
      const conn = byProvider.get(descriptor.id) ?? null
      let repos:
        | { fullName: string; private: boolean; defaultBranch: string }[]
        | null = null
      let repoCount: number | null = null
      let manageUrl: string | null = null
      if (descriptor.id === "github" && conn) {
        const overview = await getInstallationOverview(conn.externalId).catch(
          () => null
        )
        if (overview) {
          repoCount = overview.repos.length
          repos = overview.repos.slice(0, MAX_REPOS).map((r) => ({
            fullName: r.fullName,
            private: r.private,
            defaultBranch: r.defaultBranch,
          }))
          manageUrl = overview.manageUrl
        }
      }
      const configuredUrl = connectUrlFor(descriptor, {
        slug: workspace.slug,
        userId: c.var.user.id,
      })
      return {
        id: descriptor.id,
        name: descriptor.label,
        description: descriptor.description,
        tools: [...CONNECTOR_TOOLS[descriptor.id]],
        enabledTools: conn
          ? enabledConnectorTools(descriptor.id, conn.enabledTools)
          : recommendedConnectorTools(descriptor.id),
        agentAccess:
          descriptor.id === "github" &&
          connections.some(
            (row) => row.provider === "github" && row.agentAccess
          ),
        connected: !!conn,
        accountLogin: conn?.accountLogin ?? null,
        connectionId: conn?.id ?? null,
        authType: descriptor.authType,
        canManage,
        // Whether the connector is configured server-side — independent of the
        // caller's permission. api-key connectors have no connect URL; they only
        // need the encryption key configured to accept pasted credentials.
        // PostHog's URL is minted on click (startPosthogConnect), so it has
        // none here either.
        available:
          descriptor.authType === "api-key" || descriptor.id === "posthog"
            ? Boolean(env.INTEGRATION_ENCRYPTION_KEY)
            : configuredUrl !== null,
        connectUrl: canManage ? configuredUrl : null,
        repos,
        repoCount,
        manageUrl,
        inboundWebhook:
          descriptor.id === "circleback" && conn && canManage
            ? {
                url: circlebackWebhookUrl(conn.id),
                secretSet: conn.webhookSecret !== null,
                receivedAt: conn.webhookReceivedAt?.toISOString() ?? null,
              }
            : null,
        eventsNote:
          conn && !conn.webhookId
            ? descriptor.id === "posthog"
              ? POSTHOG_NO_EVENTS_NOTE
              : descriptor.id === "betterstack"
                ? BETTERSTACK_NO_EVENTS_NOTE
                : null
            : null,
        events: CONNECTOR_EVENTS[descriptor.id].map((e) => ({
          key: e.key,
          label: e.label,
          listeners: (conn
            ? (triggersByEvent.get(`${conn.id}:${e.key}`) ?? [])
            : []
          ).map((trigger) => ({
            id: trigger.id,
            channelId: trigger.channelId,
            agentId:
              trigger.agentId ?? chatAgents.get(trigger.channelId)?.[0] ?? null,
            filter: trigger.filter,
            post: trigger.post,
            notify: trigger.notify,
            actInstructions: trigger.actInstructions,
            actSessionMode: trigger.actSessionMode,
            actCode: actCodeOf(trigger),
            actWindowSeconds: trigger.actWindowSeconds,
            lastAct: lastActs.get(trigger.id) ?? null,
          })),
        })),
      }
    })
  )

  return c.json({ providers }, HttpStatusCodes.OK)
}

export const startGithubConnect: AppRouteHandler<
  StartGithubConnectRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const user = c.var.user

  await assertWorkspaceActive(workspace.id)
  const unavailable = () =>
    c.json(
      { success: false, message: "GitHub isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  const url = githubInstallUrl(signOAuthState(workspace.slug, user.id))
  if (!url) return unavailable()

  // Setup verifies installation ownership with the person's own GitHub
  // account, so a missing or expired link is authorized first; its callback
  // then asks for the install URL again.
  const account = await githubAccountToken(user.id).catch(() => null)
  if (account?.status !== "ok") {
    const authorizeUrl = githubAuthorizeUrl(user.id, workspace.slug)
    if (!authorizeUrl) return unavailable()
    return c.json(
      { url: authorizeUrl, step: "account" as const },
      HttpStatusCodes.OK
    )
  }

  // Best effort: a fresh install returns the signed state on its own.
  await recordGithubConnectIntent(user.id, workspace.id).catch((err) =>
    logger.warn({ err }, "GitHub connect intent not recorded")
  )
  return c.json({ url, step: "install" as const }, HttpStatusCodes.OK)
}

// GitHub's Setup URL page posts here. Session-scoped because the workspace
// isn't in the URL: the signed state names it on a fresh install, and the
// connect intent covers the configure-page redirect that drops `state`.
export const completeGithubSetup: AppRouteHandler<
  CompleteGithubSetupRoute
> = async (c) => {
  const user = c.var.user
  const { installationId, state } = c.req.valid("json")

  const stateSlug = state ? verifyOAuthState(state, user.id) : null
  const intentWorkspaceId = state
    ? null
    : await readGithubConnectIntent(user.id).catch(() => null)
  const target = stateSlug
    ? eq(schema.workspace.slug, stateSlug)
    : intentWorkspaceId
      ? eq(schema.workspace.id, intentWorkspaceId)
      : null
  const workspace = target
    ? await db
        .select({
          id: schema.workspace.id,
          slug: schema.workspace.slug,
          ownerId: schema.workspace.ownerId,
        })
        .from(schema.workspace)
        .where(target)
        .limit(1)
        .then((rows) => rows[0])
    : undefined
  if (!workspace) {
    return c.json(
      {
        success: false,
        message: "This GitHub connection expired. Start it again from Lor.",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const member = await db
    .select({
      userId: schema.workspaceMember.userId,
      role: schema.workspaceMember.role,
    })
    .from(schema.workspaceMember)
    .where(
      and(
        eq(schema.workspaceMember.workspaceId, workspace.id),
        eq(schema.workspaceMember.userId, user.id)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!member) {
    return c.json(
      { success: false, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  assertWorkspaceAuthority(await resolveWorkspaceAuthority(member, workspace), {
    connector: ["manage"],
  })

  await assertWorkspaceActive(workspace.id)
  const account = await githubAccountToken(user.id).catch(() => null)
  const verified =
    account?.status === "ok"
      ? await verifyGithubInstallationOwner(
          account.token,
          installationId
        ).catch(() => null)
      : null
  if (!verified) {
    return c.json(
      {
        success: false,
        message:
          "Connect the GitHub account that owns this installation. For an organization, an organization owner must connect it.",
      },
      HttpStatusCodes.FORBIDDEN
    )
  }
  const accountLogin = verified.accountLogin

  const ok = await replaceActiveConnection({
    workspaceId: workspace.id,
    provider: "github",
    connectedById: user.id,
    externalId: installationId,
    // A retired installation gives up the workspace's "agents work as Lor"
    // switch: connecting it again later must not bring an old grant back.
    clearOnRevoke: { agentAccess: false },
    values: { accountLogin },
  })
  if (!ok) {
    return c.json(
      {
        success: false,
        message: "This GitHub installation is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  // A (re)install can change the selected repos — drop any stale cached list.
  await invalidateGithubRepoCache(installationId)
  await clearGithubConnectIntent(user.id).catch(() => {})

  return c.json(
    { success: true as const, workspaceSlug: workspace.slug, accountLogin },
    HttpStatusCodes.OK
  )
}

type ConnectionWrite = Partial<typeof integrationConnection.$inferInsert>

// Shared connect transaction: serialize concurrent connects for this
// workspace+provider (advisory lock, held until commit/rollback), refuse an
// externalId connected to another workspace, retire this workspace's other
// active rows (wiping their secrets via clearOnRevoke), and upsert the new
// connection. Returns false when the externalId is connected elsewhere.
async function replaceActiveConnection(opts: {
  workspaceId: string
  provider: ConnectorDescriptor["id"]
  connectedById: string
  externalId: string
  clearOnRevoke: ConnectionWrite
  values: ConnectionWrite
  // Upsert set when it differs from the insert values (defaults to values).
  set?: ConnectionWrite
  // Take over another workspace's revoked row. Only for external ids the
  // connect itself proves (OAuth code exchange, verified keys); a GitHub
  // installation id is client-supplied, so GitHub never reclaims.
  reclaimRevoked?: boolean
  // Keep the row's webhook secret when this workspace's active row already
  // has one (Railway: its rules send it). Read under the connect lock, so two
  // concurrent callbacks can't swap it.
  preserveWebhookSecret?: boolean
  tx?: Tx
}): Promise<boolean> {
  const { workspaceId, provider, externalId } = opts
  const replace = async (tx: Tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${workspaceId}:${provider}`}, 0))`
    )

    const existing = await tx
      .select({
        id: integrationConnection.id,
        workspaceId: integrationConnection.workspaceId,
        status: integrationConnection.status,
        webhookSecret: integrationConnection.webhookSecret,
      })
      .from(integrationConnection)
      .where(
        and(
          eq(integrationConnection.provider, provider),
          eq(integrationConnection.externalId, externalId)
        )
      )
      .limit(1)
      .then((rows) => rows[0])
    const keptSecret =
      opts.preserveWebhookSecret &&
      existing?.workspaceId === workspaceId &&
      existing.status === "active" &&
      existing.webhookSecret
        ? { webhookSecret: existing.webhookSecret }
        : {}
    if (existing && existing.workspaceId !== workspaceId) {
      if (existing.status !== "revoked" || !opts.reclaimRevoked) return false
      // A revoked row (replaced or suspended) no longer serves its old
      // workspace, and retrieval already ignores its sources. Delete it, with
      // its triggers and repo config, so the external id can move here.
      await tx
        .delete(integrationConnection)
        .where(eq(integrationConnection.id, existing.id))
    }

    await tx
      .update(integrationConnection)
      .set({ status: "revoked", ...opts.clearOnRevoke })
      .where(
        and(
          eq(integrationConnection.workspaceId, workspaceId),
          eq(integrationConnection.provider, provider),
          eq(integrationConnection.status, "active"),
          ne(integrationConnection.externalId, externalId)
        )
      )

    const written = await tx
      .insert(integrationConnection)
      .values({
        workspaceId,
        provider,
        externalId,
        status: "active",
        enabledTools: recommendedConnectorTools(provider),
        ...opts.values,
        createdBy: opts.connectedById,
      })
      .onConflictDoUpdate({
        target: [
          integrationConnection.provider,
          integrationConnection.externalId,
        ],
        // Guards the reassignment race the pre-check can't: only update a row
        // this workspace already owns.
        set: {
          workspaceId,
          status: "active",
          ...(opts.set ?? opts.values),
          ...keptSecret,
          createdBy: opts.connectedById,
        },
        setWhere: eq(integrationConnection.workspaceId, workspaceId),
      })
      .returning({ id: integrationConnection.id })

    return written.length > 0
  }
  return opts.tx ? replace(opts.tx) : db.transaction(replace)
}

// Every OAuth connector stores the same rotating-credential columns; wipe them
// all when retiring a row.
const OAUTH_TOKEN_WIPE = {
  accessToken: null,
  refreshToken: null,
  tokenExpiresAt: null,
  scope: null,
  // A revoked row must not keep a stale webhook binding — the receiver looks
  // connections up by webhookId.
  webhookId: null,
  webhookSecret: null,
} satisfies ConnectionWrite

export const connectLinear: AppRouteHandler<ConnectLinearRoute> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { code, state } = c.req.valid("json")

  // Verify the signed OAuth state before spending the code: it must be minted
  // for this user and bound to this workspace (blocks connection fixation).
  if (verifyOAuthState(state, c.var.user.id) !== workspace.slug) {
    return c.json(
      { success: false, message: "Invalid or expired connection request" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // Exchange the code for tokens + resolve the org (returns encrypted tokens).
  const result = await exchangeLinearCode(code, linearRedirectUri()).catch(
    () => null
  )
  if (!result) {
    return c.json(
      { success: false, message: "Couldn't connect Linear" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const ok = await replaceActiveConnection({
    workspaceId: workspace.id,
    provider: "linear",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: OAUTH_TOKEN_WIPE,
    values: {
      accountLogin: result.accountLabel,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tokenExpiresAt: result.tokenExpiresAt,
      scope: result.scope,
    },
  })

  if (!ok) {
    return c.json(
      {
        success: false,
        message: "This Linear workspace is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  return c.json(
    { success: true as const, accountLogin: result.accountLabel },
    HttpStatusCodes.OK
  )
}

export const connectDatadog: AppRouteHandler<ConnectDatadogRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { site, apiKey, appKey } = c.req.valid("json")

  if (!env.INTEGRATION_ENCRYPTION_KEY) {
    return c.json(
      { success: false, message: "Datadog isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // Verify the keys can actually read logs before persisting (returns them
  // encrypted, with the external id fingerprinted from the API key).
  const result = await verifyDatadogKeys({ site, apiKey, appKey }).catch(
    () => null
  )
  if (!result) {
    return c.json(
      {
        success: false,
        message:
          "Couldn't verify the Datadog keys — check the site, API key, and that the application key can read logs",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const ok = await replaceActiveConnection({
    workspaceId: workspace.id,
    provider: "datadog",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: { apiKey: null, appKey: null, site: null },
    values: {
      accountLogin: result.accountLabel,
      apiKey: result.apiKey,
      appKey: result.appKey,
      site,
    },
  })

  if (!ok) {
    return c.json(
      {
        success: false,
        message: "These Datadog keys are connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  return c.json(
    { success: true as const, accountLogin: result.accountLabel },
    HttpStatusCodes.OK
  )
}

export const connectCloudwatch: AppRouteHandler<
  ConnectCloudwatchRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { region, accessKeyId, secretAccessKey } = c.req.valid("json")

  if (!env.INTEGRATION_ENCRYPTION_KEY) {
    return c.json(
      {
        success: false,
        message: "CloudWatch isn't available on this server",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // Verify the keys can resolve their account and read logs before
  // persisting (returns them encrypted, external id = the AWS account id).
  const result = await verifyCloudwatchKeys({
    region,
    accessKeyId,
    secretAccessKey,
  }).catch(() => null)
  if (!result) {
    return c.json(
      {
        success: false,
        message:
          "Couldn't verify the AWS credentials — check the region, access key, and that the key can read CloudWatch logs",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const ok = await replaceActiveConnection({
    workspaceId: workspace.id,
    provider: "cloudwatch",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: { apiKey: null, appKey: null, site: null },
    values: {
      accountLogin: result.accountLabel,
      apiKey: result.accessKeyId,
      appKey: result.secretAccessKey,
      site: region,
    },
  })

  if (!ok) {
    return c.json(
      {
        success: false,
        message: "This AWS account is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  return c.json(
    { success: true as const, accountLogin: result.accountLabel },
    HttpStatusCodes.OK
  )
}

export const connectAttio: AppRouteHandler<ConnectAttioRoute> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { code, state } = c.req.valid("json")

  if (verifyOAuthState(state, c.var.user.id) !== workspace.slug) {
    return c.json(
      { success: false, message: "Invalid or expired connection request" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const result = await exchangeAttioCode(code, attioRedirectUri(), {
    targetUrl: attioWebhookTargetUrl(),
    eventTypes: ATTIO_WEBHOOK_EVENTS,
  }).catch(() => null)
  if (!result) {
    return c.json(
      {
        success: false,
        message:
          "Couldn't connect Attio — verify the app has the required read access and webhook:read-write. Supported CRM write scopes are record_permission, list_entry, note, and task; remove other write scopes.",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // A reconnect to a DIFFERENT Attio workspace revokes the old row and wipes
  // its webhookId/token (OAUTH_TOKEN_WIPE) — capture them first so the old
  // provider-side webhook can be deleted, like the disconnect path does.
  const outgoing = await db
    .select({
      externalId: integrationConnection.externalId,
      webhookId: integrationConnection.webhookId,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.workspaceId, workspace.id),
        eq(integrationConnection.provider, "attio"),
        eq(integrationConnection.status, "active"),
        ne(integrationConnection.externalId, result.externalId)
      )
    )
    .limit(1)
    .then((rows) => rows[0] ?? null)
  const outgoingToken = outgoing?.webhookId
    ? await getAttioAccessToken(outgoing.externalId).catch(() => null)
    : null

  const ok = await replaceActiveConnection({
    workspaceId: workspace.id,
    provider: "attio",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: OAUTH_TOKEN_WIPE,
    values: {
      accountLogin: result.accountLabel,
      accessToken: result.accessToken,
      tokenExpiresAt: result.tokenExpiresAt,
      scope: result.scope,
      webhookId: result.webhookId,
      webhookSecret: result.webhookSecret,
    },
    // Attio issues no refresh token; a reused row must not keep a stale one.
    set: {
      accountLogin: result.accountLabel,
      accessToken: result.accessToken,
      refreshToken: null,
      tokenExpiresAt: result.tokenExpiresAt,
      scope: result.scope,
      webhookId: result.webhookId,
      webhookSecret: result.webhookSecret,
    },
  })

  if (!ok) {
    return c.json(
      {
        success: false,
        message: "This Attio workspace is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  if (outgoingToken && outgoing?.webhookId) {
    // Best effort — a leftover webhook just degrades on Attio's side.
    void deleteAttioWebhook(outgoingToken, outgoing.webhookId)
  } else if (outgoing?.webhookId) {
    // No token means no way to delete it — leave a trace of the leak.
    logger.warn(
      { webhookId: outgoing.webhookId, externalId: outgoing.externalId },
      "Old Attio webhook left registered; token unavailable for cleanup"
    )
  }

  return c.json(
    { success: true as const, accountLogin: result.accountLabel },
    HttpStatusCodes.OK
  )
}

export const connectNotion: AppRouteHandler<ConnectNotionRoute> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { code, state } = c.req.valid("json")

  if (verifyOAuthState(state, c.var.user.id) !== workspace.slug) {
    return c.json(
      { success: false, message: "Invalid or expired connection request" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const result = await exchangeNotionCode(code, notionRedirectUri()).catch(
    () => null
  )
  if (!result) {
    return c.json(
      {
        success: false,
        message:
          "Couldn't connect Notion — verify the connection has Read content, Read comments, and user information without email addresses",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const ok = await replaceActiveConnection({
    workspaceId: workspace.id,
    provider: "notion",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: OAUTH_TOKEN_WIPE,
    values: {
      providerWorkspaceId: result.providerWorkspaceId,
      accountLogin: result.accountLabel,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tokenExpiresAt: null,
      scope: result.scope,
    },
  })

  if (!ok) {
    return c.json(
      {
        success: false,
        message: "This Notion authorization is connected elsewhere",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  return c.json(
    { success: true as const, accountLogin: result.accountLabel },
    HttpStatusCodes.OK
  )
}

// The connection a listener route names, when it is this workspace's and
// has events of its own. Channel webhooks are managed under webhook:manage.
async function listenerConnection(workspaceId: string, connectionId: string) {
  const connection = await db
    .select({
      id: integrationConnection.id,
      provider: integrationConnection.provider,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.id, connectionId),
        eq(integrationConnection.workspaceId, workspaceId)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  return connection && connection.provider !== "webhook" ? connection : null
}

// A chat a listener can be anchored to: a text chat of this workspace the
// caller can see. Pointing one at a chat they can't see would let an admin
// read a private chat's replies.
async function listenerChat(
  workspaceId: string,
  channelId: string,
  userId: string
): Promise<boolean> {
  const target = await db
    .select({ id: channel.id })
    .from(channel)
    .where(
      and(
        eq(channel.id, channelId),
        eq(channel.workspaceId, workspaceId),
        eq(channel.type, "text")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  return !!target && (await userCanAccessChannel(channelId, userId))
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

// Serializes listener writes for one event, so two requests can't both pass
// the duplicate check.
async function lockListenerEvent(tx: Tx, connectionId: string, event: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`connector_trigger:${connectionId}:${event}`}, 0))`
  )
}

// Why a listener can't be added or moved: another one of the event is heard
// by the same agent. A listener that names no agent is heard by its chat's
// first one, so nobody is woken twice; in a chat with no agent, two unnamed
// listeners would post the event twice.
async function duplicateListener(
  tx: Tx,
  input: {
    connectionId: string
    event: string
    channelId: string
    agentId: string | null
    excludeId?: string
  }
): Promise<string | null> {
  const others = (
    await tx
      .select({
        id: connectorTrigger.id,
        agentId: connectorTrigger.agentId,
        channelId: connectorTrigger.channelId,
      })
      .from(connectorTrigger)
      .where(
        and(
          eq(connectorTrigger.connectionId, input.connectionId),
          eq(connectorTrigger.event, input.event)
        )
      )
  ).filter((row) => row.id !== input.excludeId)
  const firstAgents = await agentIdsByChannel(
    [
      input.channelId,
      ...others.filter((row) => !row.agentId).map((row) => row.channelId),
    ],
    tx
  )
  const heardBy = (row: { agentId: string | null; channelId: string }) =>
    row.agentId ?? firstAgents.get(row.channelId)?.[0] ?? null
  const mine = heardBy(input)
  if (mine) {
    if (!others.some((row) => heardBy(row) === mine)) return null
    return input.agentId
      ? "That agent already listens to this event"
      : "This chat's agent already listens to this event"
  }
  return others.some((row) => !row.agentId && row.channelId === input.channelId)
    ? "This event is already posted in that chat"
    : null
}

// Several agents can listen to one event, each once
// (reference/agents-and-chats.md, decision 42).
export const createListener: AppRouteHandler<CreateListenerRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { connectionId } = c.req.valid("param")
  const body = c.req.valid("json")

  const connection = await listenerConnection(workspace.id, connectionId)
  if (!connection) {
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (!isConnectorEvent(connection.provider, body.event)) {
    return c.json(
      { success: false, message: "Unknown event for this connector" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  if (!(await listenerChat(workspace.id, body.channelId, c.var.user.id))) {
    return c.json(
      { success: false, message: "Chat not found in this workspace" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  // The agent that listens reports in this chat, so it has to be in it.
  const inChat =
    (await agentIdsByChannel([body.channelId])).get(body.channelId) ?? []
  if (body.agentId && !inChat.includes(body.agentId)) {
    return c.json(
      { success: false, message: "That agent is not in this chat" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const sessionMode = body.actSessionMode ?? "per_event"
  const actTarget = await checkActTarget({
    workspaceId: workspace.id,
    channelId: body.channelId,
    sessionMode,
    code: body.actCode ?? null,
    recheck: true,
  })
  if (!actTarget.ok) {
    return c.json(
      { success: false, message: actTarget.message },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const created = await db.transaction(async (tx) => {
    await lockListenerEvent(tx, connection.id, body.event)
    const duplicate = await duplicateListener(tx, {
      connectionId: connection.id,
      event: body.event,
      channelId: body.channelId,
      agentId: body.agentId ?? null,
    })
    if (duplicate) return { ok: false as const, message: duplicate }
    const [row] = await tx
      .insert(connectorTrigger)
      .values({
        connectionId: connection.id,
        event: body.event,
        channelId: body.channelId,
        agentId: body.agentId,
        filter: body.filter?.trim() || null,
        // A new listener wakes its agent, which decides what to say; with no
        // agent named, the event is only posted.
        post: body.post ?? !body.agentId,
        notify: body.notify ?? false,
        actInstructions:
          body.actInstructions !== undefined
            ? body.actInstructions
            : body.agentId
              ? ""
              : null,
        actSessionMode: sessionMode,
        configuredById: c.var.user.id,
        ...actTarget.columns,
        // Absent = keep the column default.
        ...(body.actWindowSeconds !== undefined
          ? { actWindowSeconds: body.actWindowSeconds }
          : {}),
      })
      .returning({ id: connectorTrigger.id })
    return { ok: true as const, id: row?.id }
  })
  if (!created.ok) {
    return c.json(
      { success: false, message: created.message },
      HttpStatusCodes.CONFLICT
    )
  }
  if (!created.id) {
    return c.json(
      { success: false, message: "Failed to add the listener" },
      HttpStatusCodes.INTERNAL_SERVER_ERROR
    )
  }
  return c.json({ success: true as const, id: created.id }, HttpStatusCodes.OK)
}

// The listener a route names, when the caller can see the chat it is
// anchored to: a manager can't move or remove a private chat's listener.
async function savedListener(
  workspaceId: string,
  connectionId: string,
  listenerId: string,
  userId: string
) {
  const connection = await listenerConnection(workspaceId, connectionId)
  if (!connection) return null
  const saved = await db
    .select({
      id: connectorTrigger.id,
      connectionId: connectorTrigger.connectionId,
      event: connectorTrigger.event,
      channelId: connectorTrigger.channelId,
      agentId: connectorTrigger.agentId,
      actSessionMode: connectorTrigger.actSessionMode,
      actRepoFullName: connectorTrigger.actRepoFullName,
      actBaseBranch: connectorTrigger.actBaseBranch,
    })
    .from(connectorTrigger)
    .where(
      and(
        eq(connectorTrigger.id, listenerId),
        eq(connectorTrigger.connectionId, connection.id)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!saved || !(await userCanAccessChannel(saved.channelId, userId))) {
    return null
  }
  return saved
}

export const updateListener: AppRouteHandler<UpdateListenerRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { connectionId, listenerId } = c.req.valid("param")
  const body = c.req.valid("json")

  const saved = await savedListener(
    workspace.id,
    connectionId,
    listenerId,
    c.var.user.id
  )
  if (!saved) {
    return c.json(
      { success: false, message: "Listener not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }

  const channelId = body.channelId ?? saved.channelId
  const moved = channelId !== saved.channelId
  if (moved) {
    if (!(await listenerChat(workspace.id, channelId, c.var.user.id))) {
      return c.json(
        { success: false, message: "Chat not found in this workspace" },
        HttpStatusCodes.BAD_REQUEST
      )
    }
    // Its agent reports in the chat, so it has to be in the new one.
    const inChat = (await agentIdsByChannel([channelId])).get(channelId) ?? []
    if (saved.agentId && !inChat.includes(saved.agentId)) {
      return c.json(
        { success: false, message: "That agent is not in this chat" },
        HttpStatusCodes.BAD_REQUEST
      )
    }
  }

  const savedCode = actCodeOf(saved)
  const actTarget = await checkActTarget({
    workspaceId: workspace.id,
    channelId,
    sessionMode: body.actSessionMode ?? saved.actSessionMode,
    code: body.actCode !== undefined ? body.actCode : savedCode,
    // A moved listener needs the repo checked against its new chat.
    recheck: moved || actCodeChanged(body.actCode, savedCode),
  })
  if (!actTarget.ok) {
    return c.json(
      { success: false, message: actTarget.message },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // Only the fields sent are written, so a filter-only edit can't undo
  // another manager's move or Act change made since the read.
  const duplicate = await db.transaction(async (tx) => {
    if (moved) {
      await lockListenerEvent(tx, saved.connectionId, saved.event)
      const conflict = await duplicateListener(tx, {
        connectionId: saved.connectionId,
        event: saved.event,
        channelId,
        agentId: saved.agentId,
        excludeId: saved.id,
      })
      if (conflict) return conflict
    }
    await tx
      .update(connectorTrigger)
      .set({
        configuredById: c.var.user.id,
        ...(moved ? { channelId } : {}),
        ...(body.actSessionMode !== undefined
          ? { actSessionMode: body.actSessionMode }
          : {}),
        ...(moved || body.actCode !== undefined ? actTarget.columns : {}),
        // An empty filter clears it.
        ...(body.filter !== undefined
          ? { filter: body.filter?.trim() || null }
          : {}),
        ...(body.post !== undefined ? { post: body.post } : {}),
        ...(body.notify !== undefined ? { notify: body.notify } : {}),
        ...(body.actInstructions !== undefined
          ? { actInstructions: body.actInstructions }
          : {}),
        ...(body.actWindowSeconds !== undefined
          ? { actWindowSeconds: body.actWindowSeconds }
          : {}),
      })
      .where(eq(connectorTrigger.id, saved.id))
    return null
  })
  if (duplicate) {
    return c.json(
      { success: false, message: duplicate },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

export const deleteListener: AppRouteHandler<DeleteListenerRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const { connectionId, listenerId } = c.req.valid("param")
  const saved = await savedListener(
    c.var.workspace.id,
    connectionId,
    listenerId,
    c.var.user.id
  )
  if (!saved) {
    return c.json(
      { success: false, message: "Listener not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  await db.delete(connectorTrigger).where(eq(connectorTrigger.id, saved.id))
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

// Which agent fits each event nobody listens to yet, so connecting a service
// needs no picking by hand (reference/agents-and-chats.md, decision 40). The
// chat is the first one the agent is in that the caller can see.
export const listenerSuggestions: AppRouteHandler<
  ListenerSuggestionsRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { connectionId } = c.req.valid("param")
  const connection = await db
    .select({
      id: integrationConnection.id,
      provider: integrationConnection.provider,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.id, connectionId),
        eq(integrationConnection.workspaceId, workspace.id)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  const descriptor = CONNECTOR_LIST.find(
    (item) => item.id === connection?.provider
  )
  if (!connection || !descriptor) {
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const [listened, placed, accessible] = await Promise.all([
    db
      .select({ event: connectorTrigger.event })
      .from(connectorTrigger)
      .where(eq(connectorTrigger.connectionId, connection.id))
      .then((rows) => new Set(rows.map((row) => row.event))),
    db
      .select({
        id: schema.agent.id,
        name: schema.agent.name,
        role: schema.agent.role,
        brief: schema.agent.brief,
        channelId: schema.channelAgent.channelId,
      })
      .from(schema.channelAgent)
      .innerJoin(schema.agent, eq(schema.agent.id, schema.channelAgent.agentId))
      .innerJoin(channel, eq(channel.id, schema.channelAgent.channelId))
      .where(
        and(
          eq(schema.agent.workspaceId, workspace.id),
          eq(channel.type, "text"),
          sql`${channel.archivedAt} is null`
        )
      )
      .orderBy(asc(schema.channelAgent.createdAt)),
    listAccessibleChannelIds(c.var.user.id, workspace.id),
  ])
  // Each agent once, with the first chat it is in that the caller can see.
  const agents = new Map<string, (typeof placed)[number]>()
  for (const row of placed) {
    if (accessible.has(row.channelId) && !agents.has(row.id)) {
      agents.set(row.id, row)
    }
  }
  const events = CONNECTOR_EVENTS[descriptor.id].filter(
    (event) => !listened.has(event.key)
  )
  const picks = await suggestListeners(
    {
      workspaceId: workspace.id,
      connector: {
        name: descriptor.label,
        description: descriptor.description,
      },
      events: events.map((event) => ({ key: event.key, label: event.label })),
      agents: [...agents.values()],
    },
    (usage) => {
      void recordUsage(usage).catch((err) =>
        logger.warn({ err }, "Listener suggestion usage recording failed")
      )
    }
  )
  return c.json(
    {
      suggestions: Object.entries(picks).flatMap(([event, agentId]) => {
        const agent = agents.get(agentId)
        return agent ? [{ event, agentId, channelId: agent.channelId }] : []
      }),
    },
    HttpStatusCodes.OK
  )
}

// What arrived for one listener and what became of it. Kept out of the way
// in the app: a place to look when someone wonders what is going on.
export const listenerActivity: AppRouteHandler<ListenerActivityRoute> = async (
  c
) => {
  const workspace = c.var.workspace
  const { connectionId, listenerId } = c.req.valid("param")
  const [trigger] = await db
    .select({
      id: connectorTrigger.id,
      channelId: connectorTrigger.channelId,
    })
    .from(connectorTrigger)
    .innerJoin(
      integrationConnection,
      eq(integrationConnection.id, connectorTrigger.connectionId)
    )
    .where(
      and(
        eq(connectorTrigger.id, listenerId),
        eq(connectorTrigger.connectionId, connectionId),
        eq(integrationConnection.workspaceId, workspace.id),
        // Channel webhooks are read under webhook:manage, as in
        // listenerConnection.
        ne(integrationConnection.provider, "webhook")
      )
    )
    .limit(1)
  if (
    !trigger ||
    !(await userCanAccessChannel(trigger.channelId, c.var.user.id))
  ) {
    return c.json(
      { success: false, message: "Listener not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const deliveries = await db
    .select({
      id: schema.triggerDelivery.id,
      createdAt: schema.triggerDelivery.createdAt,
      outcome: schema.triggerDelivery.outcome,
      posted: schema.triggerDelivery.posted,
      subject: schema.triggerDelivery.subject,
    })
    .from(schema.triggerDelivery)
    .where(eq(schema.triggerDelivery.triggerId, trigger.id))
    .orderBy(desc(schema.triggerDelivery.createdAt))
    .limit(30)
  return c.json(
    {
      deliveries: deliveries.map((row) => ({
        id: row.id,
        at: row.createdAt.toISOString(),
        outcome: row.outcome,
        posted: row.posted,
        subject: row.subject,
      })),
    },
    HttpStatusCodes.OK
  )
}

export const disconnectIntegration: AppRouteHandler<
  DisconnectIntegrationRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { connectionId } = c.req.valid("param")

  const connection = await db
    .select({
      provider: integrationConnection.provider,
      externalId: integrationConnection.externalId,
      webhookId: integrationConnection.webhookId,
      site: integrationConnection.site,
      providerWorkspaceId: integrationConnection.providerWorkspaceId,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.id, connectionId),
        eq(integrationConnection.workspaceId, workspace.id)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  // Channel webhooks are managed under webhook:manage, not connector:manage.
  if (!connection || connection.provider === "webhook") {
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }

  // The token is needed to clean up the provider-side webhook, and it's only
  // readable while the connection row still exists — grab it pre-delete.
  const attioToken =
    connection.provider === "attio" && connection.webhookId
      ? await getAttioAccessToken(connection.externalId).catch(() => null)
      : null
  const granolaKey =
    connection.provider === "granola" && connection.webhookId
      ? await getGranolaApiKey(connection.externalId).catch(() => null)
      : null
  const posthogWebhook =
    connection.provider === "posthog" && connection.webhookId
      ? await posthogWebhookTarget(connection)
      : null
  const betterstackToken =
    connection.provider === "betterstack" && connection.webhookId
      ? await getBetterstackApiToken(connection.externalId).catch(() => null)
      : null
  // Railway's rules are removed while the token still exists, and the
  // connection is deleted under the same webhook lock.
  const railway =
    connection.provider === "railway"
      ? await disconnectRailway({
          id: connectionId,
          externalId: connection.externalId,
          workspaceId: workspace.id,
        }).catch((err) => {
          logger.warn({ err }, "Railway webhook cleanup failed")
          return null
        })
      : null
  if (connection.provider === "railway" && !railway) {
    return c.json(
      { success: false, message: "Couldn't disconnect Railway. Try again." },
      HttpStatusCodes.INTERNAL_SERVER_ERROR
    )
  }
  const railwayWarning =
    connection.provider === "railway"
      ? (railway?.warning ??
        (railway
          ? undefined
          : "Lor couldn't remove its webhooks from Railway. Remove them in each project's Settings → Webhooks."))
      : undefined

  const deleted = railway
    ? railway.deleted
    : await db
        .delete(integrationConnection)
        .where(
          and(
            eq(integrationConnection.id, connectionId),
            eq(integrationConnection.workspaceId, workspace.id)
          )
        )
        .returning({
          id: integrationConnection.id,
          provider: integrationConnection.provider,
          externalId: integrationConnection.externalId,
        })
        .then((rows) => rows[0])

  if (!deleted) {
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }

  if (deleted.provider === "github") {
    await invalidateGithubRepoCache(deleted.externalId)
  }
  if (deleted.provider === "attio" && attioToken && connection.webhookId) {
    // Best effort — a leftover webhook just degrades on Attio's side.
    void deleteAttioWebhook(attioToken, connection.webhookId)
  }
  if (deleted.provider === "granola" && granolaKey && connection.webhookId) {
    // Best effort — Granola disables an endpoint that keeps failing.
    void deleteGranolaWebhook(granolaKey, connection.webhookId)
  }
  if (deleted.provider === "posthog" && posthogWebhook) {
    // Best effort — a leftover destination only reaches a receiver that
    // answers 404 once the connection is gone.
    void deletePosthogWebhook(posthogWebhook.target, posthogWebhook.id)
  }
  if (
    deleted.provider === "betterstack" &&
    betterstackToken &&
    connection.webhookId
  ) {
    void deleteBetterstackWebhooks(betterstackToken, connection.webhookId)
  }
  return c.json(
    {
      success: true as const,
      ...(railwayWarning ? { warning: railwayWarning } : {}),
    },
    HttpStatusCodes.OK
  )
}

export const updateIntegrationTools: AppRouteHandler<
  UpdateIntegrationToolsRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const { connectionId } = c.req.valid("param")
  const { enabledTools } = c.req.valid("json")
  const scope = and(
    eq(integrationConnection.id, connectionId),
    eq(integrationConnection.workspaceId, c.var.workspace.id),
    eq(integrationConnection.status, "active")
  )
  const connection = await db
    .select({ provider: integrationConnection.provider })
    .from(integrationConnection)
    .where(scope)
    .limit(1)
    .then((rows) => rows[0])
  if (!connection)
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  const catalog = CONNECTOR_TOOLS[connection.provider]
  const allowed = new Set(catalog.map((tool) => tool.name))
  if (catalog.length === 0 || enabledTools.some((name) => !allowed.has(name))) {
    return c.json(
      { success: false, message: "Unknown tool for this connector" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  const updated = await db
    .update(integrationConnection)
    .set({ enabledTools: [...new Set(enabledTools)] })
    .where(scope)
    .returning({ id: integrationConnection.id })
  if (updated.length === 0)
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

// GitHub only: whether agents push, open and merge pull requests and comment
// as Lor's own app when no person's account is used (LOR-201).
export const updateIntegrationAgentAccess: AppRouteHandler<
  UpdateIntegrationAgentAccessRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const { connectionId } = c.req.valid("param")
  const { enabled } = c.req.valid("json")
  // The switch is the workspace's: every GitHub connection it has follows.
  const github = and(
    eq(integrationConnection.workspaceId, c.var.workspace.id),
    eq(integrationConnection.provider, "github"),
    eq(integrationConnection.status, "active")
  )
  const [connection] = await db
    .select({ id: integrationConnection.id })
    .from(integrationConnection)
    .where(and(github, eq(integrationConnection.id, connectionId)))
    .limit(1)
  if (!connection)
    return c.json(
      { success: false, message: "Connection not found" },
      HttpStatusCodes.NOT_FOUND
    )
  await db
    .update(integrationConnection)
    .set({ agentAccess: enabled })
    .where(github)
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

export const connectBetterstack: AppRouteHandler<
  ConnectBetterstackRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  if (!env.INTEGRATION_ENCRYPTION_KEY)
    return c.json(
      {
        success: false,
        message: "Better Stack isn't available on this server",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  const { apiToken } = c.req.valid("json")
  const result = await verifyBetterstackToken(apiToken).catch(() => null)
  if (!result)
    return c.json(
      {
        success: false,
        message:
          "Couldn't verify Better Stack access. Use an API token with access to the products you want to investigate, not an ingestion token or DSN.",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  const inUse = () =>
    c.json(
      {
        success: false,
        message: "This Better Stack token is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  // Checked before Better Stack is touched: another workspace's webhook
  // shares this token's URL.
  const elsewhere = await db
    .select({ id: integrationConnection.id })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.provider, "betterstack"),
        eq(integrationConnection.externalId, result.externalId),
        ne(integrationConnection.workspaceId, c.var.workspace.id),
        ne(integrationConnection.status, "revoked")
      )
    )
    .limit(1)
    .then((rows) => rows.length > 0)
  if (elsewhere) return inUse()

  // This workspace's current connection: its webhooks are replaced by the
  // ones registered now, and read here while its token is still stored.
  const prior = await db
    .select({
      externalId: integrationConnection.externalId,
      webhookId: integrationConnection.webhookId,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.workspaceId, c.var.workspace.id),
        eq(integrationConnection.provider, "betterstack"),
        eq(integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  const same = prior?.externalId === result.externalId
  const priorToken =
    prior?.webhookId && !same
      ? await getBetterstackApiToken(prior.externalId).catch(() => null)
      : apiToken

  // Lor's incident webhook. A token that can't add one still connects, for
  // the investigation tools.
  let webhook: { id: string; secret: string } | null = null
  let warning: string | undefined
  const base = publicApiBase()
  if (base) {
    const secret = newBetterstackWebhookSecret()
    const made = await registerBetterstackWebhooks(apiToken, {
      url: betterstackWebhookUrl(result.externalId, base),
      secret: secret.plain,
    })
    if (made.ok) {
      webhook = { id: made.webhookId, secret: secret.encrypted }
      if (made.missing.length > 0) {
        warning = `Better Stack connected. Lor couldn't add its incident webhook for these teams, so their incidents won't arrive: ${made.missing.join(", ")}. Reconnect to try again.`
      }
    } else warning = BETTERSTACK_NO_EVENTS_WARNINGS[made.reason]
  }
  // The same token's working webhook stays when a new one wasn't registered.
  const kept = !webhook && same && Boolean(prior?.webhookId)

  // Saved only while the workspace's binding is still the one read above,
  // under the connect lock: an overlapping connect that revoked it (and wiped
  // its webhook) must not have this one save over the result.
  const workspaceId = c.var.workspace.id
  const saved = await db
    .transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${workspaceId}:betterstack`}, 0))`
      )
      const current = await tx
        .select({
          externalId: integrationConnection.externalId,
          webhookId: integrationConnection.webhookId,
        })
        .from(integrationConnection)
        .where(
          and(
            eq(integrationConnection.workspaceId, workspaceId),
            eq(integrationConnection.provider, "betterstack"),
            eq(integrationConnection.status, "active")
          )
        )
        .limit(1)
        .then((rows) => rows[0])
      if (
        current?.externalId !== prior?.externalId ||
        current?.webhookId !== prior?.webhookId
      ) {
        return "changed" as const
      }
      const ok = await replaceActiveConnection({
        workspaceId,
        provider: "betterstack",
        connectedById: c.var.user.id,
        externalId: result.externalId,
        reclaimRevoked: true,
        clearOnRevoke: { apiKey: null, webhookId: null, webhookSecret: null },
        values: {
          accountLogin: result.accountLabel,
          apiKey: result.apiKey,
          ...(kept
            ? {}
            : {
                webhookId: webhook?.id ?? null,
                webhookSecret: webhook?.secret ?? null,
              }),
        },
        tx,
      })
      return ok ? ("saved" as const) : ("in_use" as const)
    })
    .catch((err) => {
      logger.error({ err }, "Better Stack connection not saved")
      return "failed" as const
    })
  if (saved !== "saved") {
    if (webhook) void deleteBetterstackWebhooks(apiToken, webhook.id)
    if (saved === "in_use") return inUse()
    return saved === "changed"
      ? c.json(
          {
            success: false,
            message:
              "Better Stack was connected again while this was in progress. Reconnect to try again.",
          },
          HttpStatusCodes.CONFLICT
        )
      : c.json(
          {
            success: false,
            message: "Couldn't connect Better Stack. Try again.",
          },
          HttpStatusCodes.INTERNAL_SERVER_ERROR
        )
  }
  if (prior?.webhookId && priorToken && !kept) {
    void deleteBetterstackWebhooks(priorToken, prior.webhookId)
  }
  return c.json(
    {
      success: true as const,
      accountLogin: result.accountLabel,
      events: webhook !== null || kept,
      ...(warning && !kept ? { warning } : {}),
    },
    HttpStatusCodes.OK
  )
}

export const connectGranola: AppRouteHandler<ConnectGranolaRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  if (!env.INTEGRATION_ENCRYPTION_KEY)
    return c.json(
      { success: false, message: "Granola isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  const { apiKey } = c.req.valid("json")
  const targetUrlFor = granolaWebhookTargetUrl()
  // Checked before any endpoint is touched: the webhook URL is the key's
  // fingerprint, so another workspace's endpoint shares it.
  const ownedElsewhere = (externalId: string) =>
    db
      .select({ id: integrationConnection.id })
      .from(integrationConnection)
      .where(
        and(
          eq(integrationConnection.provider, "granola"),
          eq(integrationConnection.externalId, externalId),
          ne(integrationConnection.workspaceId, c.var.workspace.id),
          ne(integrationConnection.status, "revoked")
        )
      )
      .limit(1)
      .then((rows) => rows.length > 0)
  const result = await connectGranolaKey(
    apiKey,
    targetUrlFor,
    ownedElsewhere
  ).catch((err) => {
    logger.error({ err }, "Granola connection failed")
    return "webhook_failed" as const
  })
  if (typeof result === "string")
    return c.json(
      { success: false, message: GRANOLA_CONNECT_ERRORS[result] },
      result === "key_in_use"
        ? HttpStatusCodes.CONFLICT
        : HttpStatusCodes.BAD_REQUEST
    )

  // The outgoing connection's webhook is removed once the new one is saved.
  const outgoing = await db
    .select({
      externalId: integrationConnection.externalId,
      webhookId: integrationConnection.webhookId,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.workspaceId, c.var.workspace.id),
        eq(integrationConnection.provider, "granola"),
        eq(integrationConnection.status, "active"),
        ne(integrationConnection.externalId, result.externalId)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  const outgoingKey = outgoing?.webhookId
    ? await getGranolaApiKey(outgoing.externalId).catch(() => null)
    : null

  const ok = await replaceActiveConnection({
    workspaceId: c.var.workspace.id,
    provider: "granola",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: { apiKey: null, webhookId: null, webhookSecret: null },
    values: {
      accountLogin: result.accountLabel,
      apiKey: result.apiKey,
      webhookId: result.webhookId,
      webhookSecret: result.webhookSecret,
    },
  })
  if (!ok) {
    if (result.webhookId) void deleteGranolaWebhook(apiKey, result.webhookId)
    return c.json(
      { success: false, message: GRANOLA_CONNECT_ERRORS.key_in_use },
      HttpStatusCodes.CONFLICT
    )
  }
  for (const id of result.staleWebhookIds) {
    void deleteGranolaWebhook(apiKey, id)
  }
  if (outgoing?.webhookId && outgoingKey) {
    void deleteGranolaWebhook(outgoingKey, outgoing.webhookId)
  }
  return c.json(
    {
      success: true as const,
      accountLogin: result.accountLabel,
      events: result.webhookId !== null,
    },
    HttpStatusCodes.OK
  )
}

const isPosthogRegion = (value: string | null): value is PosthogRegion =>
  value === "us" || value === "eu"

// What deleting a connection's PostHog webhook destination needs. Read while
// the connection still has its tokens.
async function posthogWebhookTarget(connection: {
  externalId: string
  webhookId: string | null
  site: string | null
  providerWorkspaceId: string | null
}) {
  if (
    !(
      connection.webhookId &&
      connection.providerWorkspaceId &&
      isPosthogRegion(connection.site)
    )
  ) {
    return null
  }
  const token = await getPosthogAccessToken(connection.externalId).catch(
    () => null
  )
  if (!token) return null
  return {
    id: connection.webhookId,
    target: {
      region: connection.site,
      projectId: connection.providerWorkspaceId,
      token,
    },
  }
}

// PostHog's authorize URL is minted on click: Lor registers its OAuth client
// with PostHog first (dynamic registration), which is a network call.
export const startPosthogConnect: AppRouteHandler<
  StartPosthogConnectRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  await assertWorkspaceActive(workspace.id)
  if (!env.INTEGRATION_ENCRYPTION_KEY) {
    return c.json(
      { success: false, message: "PostHog isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  const redirectUri = posthogRedirectUri()
  const clientId = await registerPosthogClient(redirectUri)
  if (!clientId) {
    return c.json(
      {
        success: false,
        message: "PostHog didn't answer. Try again in a minute.",
      },
      HttpStatusCodes.INTERNAL_SERVER_ERROR
    )
  }
  const state = signOAuthState(workspace.slug, c.var.user.id)
  try {
    await recordPosthogOAuthClient(state, clientId)
  } catch (err) {
    logger.error({ err }, "PostHog connect could not be started")
    return c.json(
      { success: false, message: "Couldn't start connecting PostHog" },
      HttpStatusCodes.INTERNAL_SERVER_ERROR
    )
  }
  return c.json(
    { url: posthogAuthorizeUrl({ clientId, state, redirectUri }) },
    HttpStatusCodes.OK
  )
}

export const connectPosthog: AppRouteHandler<ConnectPosthogRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { code, state } = c.req.valid("json")

  const expired = () =>
    c.json(
      { success: false, message: "Invalid or expired connection request" },
      HttpStatusCodes.BAD_REQUEST
    )
  if (verifyOAuthState(state, c.var.user.id) !== workspace.slug) {
    return expired()
  }
  const clientId = await takePosthogOAuthClient(state).catch((err) => {
    logger.error({ err }, "PostHog connect state unreadable")
    return null
  })
  if (!clientId) return expired()

  const result = await exchangePosthogCode({
    code,
    state,
    clientId,
    redirectUri: posthogRedirectUri(),
    workspaceId: workspace.id,
  }).catch((err) => {
    logger.error({ err }, "PostHog connection failed")
    return "exchange_failed" as const
  })
  if (typeof result === "string") {
    return c.json(
      { success: false, message: POSTHOG_CONNECT_ERRORS[result] },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // This workspace's current connection: its webhook is kept on a reconnect
  // to the same project, and removed when the project changes.
  const prior = await db
    .select({
      externalId: integrationConnection.externalId,
      webhookId: integrationConnection.webhookId,
      webhookSecret: integrationConnection.webhookSecret,
      site: integrationConnection.site,
      providerWorkspaceId: integrationConnection.providerWorkspaceId,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.workspaceId, workspace.id),
        eq(integrationConnection.provider, "posthog"),
        eq(integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  const same = prior?.externalId === result.externalId ? prior : null
  // Read before the swap wipes the outgoing connection's tokens.
  const outgoing = prior && !same ? await posthogWebhookTarget(prior) : null

  const target = {
    region: result.region,
    projectId: result.projectId,
    token: result.plainAccessToken,
  }
  let webhook: { id: string; secret: string } | null = null
  // A destination this connect made, to take back if the save fails.
  let created: string | null = null
  let warning: string | undefined
  if (same?.webhookId && same.webhookSecret) {
    const active = await posthogWebhookActive(target, same.webhookId)
    if (active !== false) {
      webhook = { id: same.webhookId, secret: same.webhookSecret }
      if (active === null) {
        warning =
          "PostHog connected. Lor kept the existing alert webhook, but couldn't verify its status. Reconnect later to check it."
      }
    }
  }
  if (!webhook) {
    const base = publicApiBase()
    if (!base) {
      warning =
        "PostHog connected, without events: PostHog can't reach this server."
    } else if (!result.canRegisterWebhook) {
      warning =
        "PostHog connected read-only, so Lor couldn't set up its alert webhook. Reconnect with write access to hear events."
    } else {
      const secret = newPosthogWebhookSecret()
      const made = await createPosthogWebhook(target, {
        url: posthogWebhookUrl(result.externalId, base),
        secret: secret.plain,
      })
      if (made.ok) {
        webhook = { id: made.id, secret: secret.encrypted }
        created = made.id
      } else {
        warning =
          made.status === 402 || made.status === 403
            ? "PostHog connected, without events: PostHog didn't let Lor add a webhook destination to this project. Check that the project's plan includes destinations and that you can create them."
            : "PostHog connected, without events: PostHog didn't register Lor's alert webhook. Reconnect to try again."
      }
    }
  }

  // A failed replacement must not discard the previous webhook or its secret.
  if (!webhook && same?.webhookId && same.webhookSecret) {
    return c.json(
      {
        success: false,
        message:
          "Couldn't restore PostHog's alert webhook. Your previous connection was kept. Reconnect to try again.",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // Saved only while the workspace's binding is still the one read above,
  // under the connect lock: an overlapping reconnect that switched project
  // (and deleted this webhook) must not have it written back.
  const saved = await db
    .transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${workspace.id}:posthog`}, 0))`
      )
      const current = await tx
        .select({
          externalId: integrationConnection.externalId,
          webhookId: integrationConnection.webhookId,
        })
        .from(integrationConnection)
        .where(
          and(
            eq(integrationConnection.workspaceId, workspace.id),
            eq(integrationConnection.provider, "posthog"),
            eq(integrationConnection.status, "active")
          )
        )
        .limit(1)
        .then((rows) => rows[0])
      if (
        current?.externalId !== prior?.externalId ||
        current?.webhookId !== prior?.webhookId
      ) {
        return "changed" as const
      }
      const ok = await replaceActiveConnection({
        workspaceId: workspace.id,
        provider: "posthog",
        connectedById: c.var.user.id,
        externalId: result.externalId,
        reclaimRevoked: true,
        clearOnRevoke: { ...OAUTH_TOKEN_WIPE, appKey: null },
        values: {
          accountLogin: result.accountLabel,
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          tokenExpiresAt: result.tokenExpiresAt,
          scope: result.scope,
          // The registered OAuth client id; token refreshes send it.
          appKey: result.clientId,
          site: result.region,
          providerWorkspaceId: String(result.projectId),
          webhookId: webhook?.id ?? null,
          webhookSecret: webhook?.secret ?? null,
        },
        tx,
      })
      return ok ? ("saved" as const) : ("failed" as const)
    })
    .catch((err) => {
      logger.error({ err }, "PostHog connection not saved")
      return "failed" as const
    })
  if (saved !== "saved") {
    if (created) void deletePosthogWebhook(target, created)
    return saved === "changed"
      ? c.json(
          {
            success: false,
            message:
              "PostHog was connected again while this was in progress. Reconnect to try again.",
          },
          HttpStatusCodes.CONFLICT
        )
      : c.json(
          { success: false, message: "Couldn't connect PostHog. Try again." },
          HttpStatusCodes.INTERNAL_SERVER_ERROR
        )
  }
  // The same project's earlier destination, when it had to be replaced.
  if (created && same?.webhookId) {
    void deletePosthogWebhook(target, same.webhookId)
  }
  if (outgoing) void deletePosthogWebhook(outgoing.target, outgoing.id)

  return c.json(
    {
      success: true as const,
      accountLogin: result.accountLabel,
      events: webhook !== null,
      ...(warning ? { warning } : {}),
    },
    HttpStatusCodes.OK
  )
}

export const connectCircleback: AppRouteHandler<
  ConnectCirclebackRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  if (!env.INTEGRATION_ENCRYPTION_KEY)
    return c.json(
      { success: false, message: "Circleback isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  const { apiKey } = c.req.valid("json")
  const result = await verifyCirclebackKey(apiKey).catch(() => null)
  if (!result)
    return c.json(
      {
        success: false,
        message:
          "Circleback didn't accept this API key. Check that it was copied whole and hasn't been revoked.",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  // A new key keeps nothing of the old connection's webhook: its secret
  // belongs to an automation step that still points at the old URL.
  const ok = await replaceActiveConnection({
    workspaceId: c.var.workspace.id,
    provider: "circleback",
    connectedById: c.var.user.id,
    externalId: result.externalId,
    reclaimRevoked: true,
    clearOnRevoke: { apiKey: null, webhookSecret: null },
    values: { accountLogin: result.accountLabel, apiKey: result.apiKey },
  })
  if (!ok)
    return c.json(
      {
        success: false,
        message: "This Circleback key is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  return c.json(
    { success: true as const, accountLogin: result.accountLabel },
    HttpStatusCodes.OK
  )
}

export const setCirclebackWebhookSecret: AppRouteHandler<
  SetCirclebackWebhookSecretRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key)
    return c.json(
      { success: false, message: "Circleback isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  const { secret } = c.req.valid("json")
  const updated = await db
    .update(integrationConnection)
    .set({ webhookSecret: encryptSecret(secret, key) })
    .where(
      and(
        eq(integrationConnection.workspaceId, c.var.workspace.id),
        eq(integrationConnection.provider, "circleback"),
        eq(integrationConnection.status, "active")
      )
    )
    .returning({ id: integrationConnection.id })
  if (updated.length === 0)
    return c.json(
      { success: false, message: "Circleback isn't connected" },
      HttpStatusCodes.NOT_FOUND
    )
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

type RailwayRegistration = {
  id: string
  projectId: string
  projectName: string | null
  ruleId: string | null
  includePreview: boolean
  removingSince: Date | null
}

async function railwayRegistrations(
  connectionId: string,
  tx: Tx | typeof db = db
): Promise<RailwayRegistration[]> {
  return tx
    .select({
      id: railwayWebhook.id,
      projectId: railwayWebhook.projectId,
      projectName: railwayWebhook.projectName,
      ruleId: railwayWebhook.ruleId,
      includePreview: railwayWebhook.includePreview,
      removingSince: railwayWebhook.removingSince,
    })
    .from(railwayWebhook)
    .where(eq(railwayWebhook.connectionId, connectionId))
}

// Thrown under the lock when rows about to be removed have no committed
// removing_since yet: the lock is let go, the intent committed, and the
// locked step runs again.
class RailwayRemovalIntentNeeded extends Error {
  constructor(readonly rowIds: string[]) {
    super("Railway webhook removal intent not committed")
  }
}

// Every change to a connection's project webhooks (turning one on or off,
// reconnecting, disconnecting) runs under this lock, so two requests can't
// both create a rule or report a state that the other overwrote. The lock
// holder only uses its own transaction client.
async function withRailwayWebhookLock<T>(
  workspaceId: string,
  fn: (tx: Tx) => Promise<T>
): Promise<T> {
  for (;;) {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`${workspaceId}:railway`}, 0))`
        )
        return fn(tx)
      })
    } catch (err) {
      if (!(err instanceof RailwayRemovalIntentNeeded)) throw err
      // Committed on its own, before Railway is asked: a later rollback
      // cannot revive a rule Railway has already deleted.
      await db
        .update(railwayWebhook)
        .set({ removingSince: new Date() })
        .where(
          and(
            inArray(railwayWebhook.id, err.rowIds),
            isNull(railwayWebhook.removingSince)
          )
        )
    }
  }
}

type RemoveRule = (ruleId: string) => Promise<void>

const removeWithToken =
  (token: string): RemoveRule =>
  async (ruleId) => {
    const failed = await deleteRailwayWebhooksWithToken(token, [ruleId])
    if (failed.length > 0) throw new Error("Railway kept the webhook")
  }

// Removes each registration: Railway's rule first, the row only once Railway
// confirmed. A rule Railway didn't confirm removing keeps its row, marked
// removing_since (the receiver ignores it), and is returned. Call it before
// any other write in the locked step: it may restart that step.
async function removeRailwayRegistrations(
  tx: Tx,
  rows: RailwayRegistration[],
  removers: RemoveRule[]
): Promise<RailwayRegistration[]> {
  const unmarked = rows.filter((row) => row.removingSince === null)
  if (unmarked.length > 0) {
    throw new RailwayRemovalIntentNeeded(unmarked.map((row) => row.id))
  }
  const failed: RailwayRegistration[] = []
  for (const row of rows) {
    let removed = row.ruleId === null
    for (const remove of removers) {
      if (removed || !row.ruleId) break
      removed = await remove(row.ruleId).then(
        () => true,
        (err) => {
          logger.warn(
            { err, projectId: row.projectId },
            "Railway webhook removal failed"
          )
          return false
        }
      )
    }
    if (removed) {
      await tx.delete(railwayWebhook).where(eq(railwayWebhook.id, row.id))
    } else {
      failed.push(row)
    }
  }
  return failed
}

function leftoverWarning(rows: RailwayRegistration[]): string | undefined {
  if (rows.length === 0) return undefined
  const names = rows.map((row) => row.projectName ?? row.projectId).join(", ")
  return `Railway didn't confirm removing Lor's webhook from ${names}. Lor ignores its events; remove it in each project's Settings → Webhooks.`
}

// Cleanup uses the credentials read under the workspace lock without
// checking out another client or rotating tokens inside that transaction.
function railwayCleanupToken(stored: string | null): string | null {
  if (!stored || !env.INTEGRATION_ENCRYPTION_KEY) return null
  try {
    return decryptSecret(stored, env.INTEGRATION_ENCRYPTION_KEY)
  } catch {
    return null
  }
}

export const connectRailway: AppRouteHandler<ConnectRailwayRoute> = async (
  c
) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const workspace = c.var.workspace
  const { code, state } = c.req.valid("json")

  if (verifyOAuthState(state, c.var.user.id) !== workspace.slug) {
    return c.json(
      { success: false, message: "Invalid or expired connection request" },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const result = await exchangeRailwayCode({
    code,
    state,
    redirectUri: railwayRedirectUri(),
    workspaceId: workspace.id,
  }).catch((err) => {
    logger.error({ err }, "Railway connection failed")
    return null
  })
  if (!result) {
    return c.json(
      {
        success: false,
        message:
          "Couldn't connect Railway. Check that the Railway OAuth app's redirect URI matches this server, then try again.",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  // Commit rotating credentials before holding the workspace lock. A later
  // cleanup failure must not roll a successful refresh back to a spent token.
  const beforeLock = await activeRailwayConnection(workspace.id)
  if (beforeLock) {
    await getRailwayAccessToken(beforeLock.externalId).catch(() => null)
  }
  // Read only when the same account reconnects, outside the lock; undefined
  // until then. The lock rechecks the active row each time.
  let shared:
    | Awaited<ReturnType<typeof listRailwayProjectsWithToken>>
    | null
    | undefined
  const leftovers: RailwayRegistration[] = []
  let ok: boolean | undefined
  while (ok === undefined) {
    const attempt = await withRailwayWebhookLock(workspace.id, async (tx) => {
      const rows = await tx
        .select({
          id: integrationConnection.id,
          externalId: integrationConnection.externalId,
          accessToken: integrationConnection.accessToken,
          webhookSecret: integrationConnection.webhookSecret,
        })
        .from(integrationConnection)
        .where(
          and(
            eq(integrationConnection.workspaceId, workspace.id),
            eq(integrationConnection.provider, "railway"),
            eq(integrationConnection.status, "active")
          )
        )
      const same = rows.find((row) => row.externalId === result.externalId)
      const outgoing = rows.find((row) => row.externalId !== result.externalId)
      if (same && shared === undefined) return { needsProjects: true } as const

      // Same account: projects the person stopped sharing lose their webhook.
      // Removed with the old token while it is still stored (the new one may not
      // reach those projects), falling back to the new one. An incomplete list
      // removes nothing: the receiver still hears only tracked projects.
      // Another account: the old account's rules go, with its token, before the
      // swap wipes it.
      let removers: RemoveRule[] = []
      let removeIf: ((row: RailwayRegistration) => boolean) | null = null
      if (same) {
        if (shared && !shared.truncated) {
          const sharedIds = new Set(shared.projects.map((p) => p.id))
          const oldToken = railwayCleanupToken(same.accessToken)
          removers = [
            ...(oldToken ? [removeWithToken(oldToken)] : []),
            removeWithToken(result.plainAccessToken),
          ]
          removeIf = (row) => !sharedIds.has(row.projectId)
        }
      } else if (outgoing) {
        const outgoingToken = railwayCleanupToken(outgoing.accessToken)
        removers = outgoingToken ? [removeWithToken(outgoingToken)] : []
        removeIf = () => true
      }

      // A reconnect keeps the webhook secret its Railway rules already send.
      const replace = () =>
        replaceActiveConnection({
          workspaceId: workspace.id,
          provider: "railway",
          connectedById: c.var.user.id,
          externalId: result.externalId,
          reclaimRevoked: true,
          clearOnRevoke: OAUTH_TOKEN_WIPE,
          values: {
            accountLogin: result.accountLabel,
            accessToken: result.accessToken,
            refreshToken: result.refreshToken,
            tokenExpiresAt: result.tokenExpiresAt,
            scope: result.scope,
            webhookSecret: result.webhookSecret,
          },
          preserveWebhookSecret: true,
          tx,
        })
      const prior = same ?? outgoing
      const failed =
        prior && removeIf
          ? await removeRailwayRegistrations(
              tx,
              (await railwayRegistrations(prior.id, tx)).filter(removeIf),
              removers
            )
          : []
      return { ok: await replace(), failed }
    })
    if ("needsProjects" in attempt) {
      shared = await listRailwayProjectsWithToken(
        result.plainAccessToken
      ).catch((err) => {
        logger.warn({ err }, "Railway projects unreadable at reconnect")
        return null
      })
      continue
    }
    leftovers.push(...attempt.failed)
    ok = attempt.ok
  }
  if (!ok) {
    return c.json(
      {
        success: false,
        message: "This Railway account is connected to another workspace",
      },
      HttpStatusCodes.CONFLICT
    )
  }

  const warning = leftoverWarning(leftovers)
  return c.json(
    {
      success: true as const,
      accountLogin: result.accountLabel,
      ...(warning ? { warning } : {}),
    },
    HttpStatusCodes.OK
  )
}

// Disconnect: Railway's rules are removed while the token still exists,
// then the connection (its rows cascade) is deleted under the same lock, so a
// concurrent "turn on" can't add a rule in between.
async function disconnectRailway(connection: {
  id: string
  externalId: string
  workspaceId: string
}) {
  const token = await getRailwayAccessToken(connection.externalId).catch(
    () => null
  )
  return withRailwayWebhookLock(connection.workspaceId, async (tx) => {
    const leftovers = await removeRailwayRegistrations(
      tx,
      await railwayRegistrations(connection.id, tx),
      token ? [removeWithToken(token)] : []
    )
    const deleted = await tx
      .delete(integrationConnection)
      .where(
        and(
          eq(integrationConnection.id, connection.id),
          eq(integrationConnection.workspaceId, connection.workspaceId)
        )
      )
      .returning({
        id: integrationConnection.id,
        provider: integrationConnection.provider,
        externalId: integrationConnection.externalId,
      })
      .then((rows) => rows[0])
    return { deleted, warning: leftoverWarning(leftovers) }
  })
}

async function activeRailwayConnection(workspaceId: string) {
  return db
    .select({
      id: integrationConnection.id,
      externalId: integrationConnection.externalId,
      webhookSecret: integrationConnection.webhookSecret,
      webhookReceivedAt: integrationConnection.webhookReceivedAt,
    })
    .from(integrationConnection)
    .where(
      and(
        eq(integrationConnection.workspaceId, workspaceId),
        eq(integrationConnection.provider, "railway"),
        eq(integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0] ?? null)
}

// After a failed "turn on": if the save didn't land (no row has the rule),
// take the rule back off Railway; if the database can't tell, keep it.
// "clean": removed, or saved after all. "left": not saved and Railway kept it.
async function compensateRailwayRule(
  ruleId: string,
  removers: RemoveRule[]
): Promise<"clean" | "unknown" | "left"> {
  const saved = await db
    .select({ id: railwayWebhook.id })
    .from(railwayWebhook)
    .where(eq(railwayWebhook.ruleId, ruleId))
    .limit(1)
    .then((rows) => rows.length > 0)
    .catch(() => null)
  if (saved === null) {
    logger.error({ ruleId }, "Railway webhook save outcome unknown; rule kept")
    return "unknown"
  }
  if (saved) return "clean"
  for (const remove of removers) {
    const removed = await remove(ruleId).then(
      () => true,
      () => false
    )
    if (removed) return "clean"
  }
  logger.error(
    { ruleId },
    "Railway webhook left registered after a failed save"
  )
  return "left"
}

const railwayErrorMessage = (err: unknown) =>
  err instanceof Error ? err.message : "Railway request failed"

const railwayWebhookState = (row: RailwayRegistration) => ({
  includePreview: row.includePreview,
  manual: row.ruleId === null,
  removing: row.removingSince !== null,
})

export const listRailwayProjects: AppRouteHandler<
  ListRailwayProjectsRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const connection = await activeRailwayConnection(c.var.workspace.id)
  if (!connection || connection.id !== c.req.valid("query").connectionId) {
    return c.json(
      { success: false, message: "Railway isn't connected" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  // Retry removals Railway didn't confirm earlier.
  const pending = (await railwayRegistrations(connection.id)).filter(
    (row) => row.removingSince !== null
  )
  if (pending.length > 0) {
    await withRailwaySettingsLock(
      c.var.workspace.id,
      connection.id,
      async (tx, active, currentToken) =>
        active
          ? removeRailwayRegistrations(
              tx,
              (await railwayRegistrations(connection.id, tx)).filter(
                (row) => row.removingSince !== null
              ),
              currentToken ? [removeWithToken(currentToken)] : []
            )
          : []
    ).catch((err) =>
      logger.warn({ err }, "Railway webhook removal retry failed")
    )
  }
  const [listed, registrations] = await Promise.all([
    fetchRailwayProjects(connection.externalId).then(
      (list) => ({ ...list, error: null }),
      (err) => ({
        projects: [],
        truncated: false,
        error: railwayErrorMessage(err),
      })
    ),
    railwayRegistrations(connection.id),
  ])
  const byProject = new Map(registrations.map((row) => [row.projectId, row]))
  const projects = listed.projects.map((project) => {
    const row = byProject.get(project.id)
    return {
      id: project.id,
      name: project.name,
      workspaceName: project.workspaceName,
      webhook: row ? railwayWebhookState(row) : null,
    }
  })
  // A project no longer listed still shows while it is tracked, so it can be
  // turned off.
  const listedIds = new Set(listed.projects.map((project) => project.id))
  for (const row of registrations) {
    if (listedIds.has(row.projectId)) continue
    projects.push({
      id: row.projectId,
      name: row.projectName ?? row.projectId,
      workspaceName: "",
      webhook: railwayWebhookState(row),
    })
  }
  if (
    (await activeRailwayConnection(c.var.workspace.id))?.id !== connection.id
  ) {
    return c.json(
      {
        success: false,
        message: "Railway connection changed; reload settings",
      },
      HttpStatusCodes.NOT_FOUND
    )
  }
  return c.json(
    {
      projects,
      truncated: listed.truncated,
      error: listed.error,
      webhook: {
        url: railwayWebhookUrl(connection.id),
        headerName: RAILWAY_WEBHOOK_HEADER,
        autoRegister: publicApiBase() !== null,
        receivedAt: connection.webhookReceivedAt?.toISOString() ?? null,
      },
    },
    HttpStatusCodes.OK
  )
}

async function withRailwaySettingsLock<T>(
  workspaceId: string,
  connectionId: string,
  fn: (
    tx: Tx,
    connection: { externalId: string; webhookSecret: string } | null,
    token: string | null
  ) => Promise<T>
): Promise<T> {
  let failedRefresh: string | null | undefined
  for (;;) {
    const result = await withRailwayWebhookLock(workspaceId, async (tx) => {
      const row = await tx
        .select({
          externalId: integrationConnection.externalId,
          webhookSecret: integrationConnection.webhookSecret,
          accessToken: integrationConnection.accessToken,
          tokenExpiresAt: integrationConnection.tokenExpiresAt,
        })
        .from(integrationConnection)
        .where(
          and(
            eq(integrationConnection.id, connectionId),
            eq(integrationConnection.workspaceId, workspaceId),
            eq(integrationConnection.provider, "railway"),
            eq(integrationConnection.status, "active")
          )
        )
        .limit(1)
        .then((rows) => rows[0])
      if (!row?.webhookSecret)
        return { kind: "result" as const, value: await fn(tx, null, null) }
      const fresh =
        row.tokenExpiresAt && row.tokenExpiresAt.getTime() > Date.now() + 60_000
      if (!fresh && failedRefresh !== row.accessToken) {
        return { kind: "refresh" as const, refresh: row }
      }
      return {
        kind: "result" as const,
        value: await fn(
          tx,
          { externalId: row.externalId, webhookSecret: row.webhookSecret },
          fresh ? railwayCleanupToken(row.accessToken) : null
        ),
      }
    })
    if (result.kind === "result") return result.value
    const refreshed = await getRailwayAccessToken(
      result.refresh.externalId
    ).catch(() => null)
    if (!refreshed) failedRefresh = result.refresh.accessToken
  }
}

type WebhookChange =
  | {
      ok: true
      webhook: ReturnType<typeof railwayWebhookState> | null
      warning?: string
    }
  | { ok: false; status: 400 | 404; message: string }

export const setRailwayProjectWebhook: AppRouteHandler<
  SetRailwayProjectWebhookRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const { projectId } = c.req.valid("param")
  const { enabled, includePreview, manual, connectionId } = c.req.valid("json")
  const connection = await activeRailwayConnection(c.var.workspace.id)
  if (!connection || connection.id !== connectionId) {
    return c.json(
      { success: false, message: "Railway isn't connected" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  let compensationToken: string | null = null
  // A rule created in Railway before the save's outcome is known; checked
  // against the database after a failure before it is deleted.
  let createdRuleId: string | null = null

  let change: WebhookChange
  try {
    change = await withRailwaySettingsLock(
      c.var.workspace.id,
      connectionId,
      async (tx, active, token): Promise<WebhookChange> => {
        if (!active)
          return {
            ok: false,
            status: 404,
            message: "Railway connection changed; reload settings",
          }
        const webhookSecret = active.webhookSecret
        compensationToken = token
        const removeRule: RemoveRule = token
          ? removeWithToken(token)
          : async () => {
              throw new Error("Reconnect Railway before changing its webhooks")
            }
        const existing =
          (await railwayRegistrations(connection.id, tx)).find(
            (row) => row.projectId === projectId
          ) ?? null

        if (!enabled) {
          if (!existing) return { ok: true, webhook: null }
          const failed = await removeRailwayRegistrations(
            tx,
            [existing],
            [removeRule]
          )
          if (failed.length > 0) {
            return {
              ok: true,
              webhook: railwayWebhookState({
                ...existing,
                removingSince: existing.removingSince ?? new Date(),
              }),
              warning:
                "Railway didn't confirm removing the webhook. Lor ignores this project's events and will try again.",
            }
          }
          // Lor only removes webhooks it made.
          return existing.ruleId === null
            ? {
                ok: true,
                webhook: null,
                warning:
                  "Lor stopped listening to this project. Delete the webhook you made by hand in Railway's project Settings → Webhooks.",
              }
            : { ok: true, webhook: null }
        }

        // Turned back on while an earlier removal is unconfirmed: finish it
        // first, then register afresh.
        if (existing?.removingSince) {
          const failed = await removeRailwayRegistrations(
            tx,
            [existing],
            [removeRule]
          )
          if (failed.length > 0) {
            return {
              ok: false,
              status: 400,
              message:
                "Railway still hasn't confirmed removing this project's old webhook. Try again in a minute.",
            }
          }
        } else if (existing) {
          if (existing.ruleId) {
            if (!compensationToken) {
              return {
                ok: false,
                status: 400,
                message: "Reconnect Railway before changing its webhooks",
              }
            }
            await updateRailwayWebhook(
              connection.externalId,
              existing.ruleId,
              includePreview,
              compensationToken ?? undefined
            )
          }
          await tx
            .update(railwayWebhook)
            .set({ includePreview })
            .where(eq(railwayWebhook.id, existing.id))
          return {
            ok: true,
            webhook: railwayWebhookState({ ...existing, includePreview }),
          }
        }

        if (!compensationToken) {
          return {
            ok: false,
            status: 400,
            message: "Reconnect Railway before changing its webhooks",
          }
        }
        const listed = await listRailwayProjectsWithToken(compensationToken)
        const project = listed.projects.find((p) => p.id === projectId)
        if (!project) {
          return {
            ok: false,
            status: 404,
            message: listed.truncated
              ? "Railway didn't list that project among the ones Lor could read. Try again, or reconnect Railway and share fewer projects."
              : "Railway didn't return that project. Reconnect Railway and share it on the consent screen.",
          }
        }
        const base = publicApiBase()
        // Railway can't reach this server: track the project for a webhook
        // set up by hand.
        const ruleId =
          base && !manual
            ? await createRailwayWebhook(
                connection.externalId,
                {
                  workspaceId: project.workspaceId,
                  projectId,
                  url: railwayWebhookUrl(connection.id, base),
                  secret: decryptRailwayWebhookSecret(webhookSecret),
                  includePreview,
                },
                compensationToken
              )
            : null
        createdRuleId = ruleId
        await tx.insert(railwayWebhook).values({
          connectionId: connection.id,
          railwayWorkspaceId: project.workspaceId,
          projectId,
          projectName: project.name,
          ruleId,
          includePreview,
        })
        return {
          ok: true,
          webhook: { includePreview, manual: ruleId === null, removing: false },
        }
      }
    )
  } catch (err) {
    logger.warn({ err, projectId }, "Railway webhook change failed")
    const compensated = createdRuleId
      ? await compensateRailwayRule(createdRuleId, [
          ...(compensationToken ? [removeWithToken(compensationToken)] : []),
        ])
      : "clean"
    const leftover = compensated === "left"
    const unknown = err instanceof RailwayApiError && err.unknownOutcome
    return c.json(
      {
        success: false,
        message: leftover
          ? `Lor couldn't save the webhook (${railwayErrorMessage(err)}), and Railway may still have the one it created. Check the project's Settings → Webhooks in Railway and remove Lor's webhook there before trying again.`
          : unknown || compensated === "unknown"
            ? `Railway didn't confirm the change (${railwayErrorMessage(err)}). Check the project's Settings → Webhooks in Railway before trying again.`
            : `Railway didn't accept the change: ${railwayErrorMessage(err)}`,
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  if (!change.ok) {
    return c.json(
      { success: false, message: change.message },
      change.status === 404
        ? HttpStatusCodes.NOT_FOUND
        : HttpStatusCodes.BAD_REQUEST
    )
  }
  return c.json(
    {
      success: true as const,
      webhook: change.webhook,
      ...(change.warning ? { warning: change.warning } : {}),
    },
    HttpStatusCodes.OK
  )
}

export const getRailwayWebhookSecret: AppRouteHandler<
  GetRailwayWebhookSecretRoute
> = async (c) => {
  assertWorkspaceAuthority(c.var.authority, { connector: ["manage"] })
  const connection = await activeRailwayConnection(c.var.workspace.id)
  if (!connection?.webhookSecret) {
    return c.json(
      { success: false, message: "Railway isn't connected" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  let secret: string
  try {
    secret = decryptRailwayWebhookSecret(connection.webhookSecret)
  } catch {
    return c.json(
      { success: false, message: "Railway isn't available on this server" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  return c.json(
    { headerName: RAILWAY_WEBHOOK_HEADER, secret },
    HttpStatusCodes.OK
  )
}
