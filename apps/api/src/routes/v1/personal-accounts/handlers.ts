import {
  and,
  asc,
  db,
  desc,
  eq,
  inArray,
  isNotNull,
  schema,
  sql,
} from "@repo/db"
import type {
  GithubCommentedPayload,
  SessionPullRequestPayload,
  SessionPushedPayload,
} from "@repo/db/schema"
import { env } from "@repo/env/server"
import { isCreatureId } from "@repo/utils/bestiary"
import { decryptSecret } from "@repo/utils/crypto"
import { faceRef } from "@repo/utils/faces"
import { features } from "@repo/utils/features"
import { HTTPException } from "hono/http-exception"
import { answerGithubAccessCard } from "@/lib/github-access-card"
import {
  exchangeGithubCode,
  fetchGithubProfile,
  fillMissingGithubAvatar,
  githubAccountsAvailable,
  githubAuthorizeUrl,
  revokeGithubToken,
  verifyGithubAccountState,
} from "@/lib/github-account"
import {
  connectHarnessAccount,
  disconnectHarnessAccount,
  replaceClaudeToken,
} from "@/lib/harness-accounts"
import * as HttpStatusCodes from "@/lib/helpers/http/status-codes"
import { logger } from "@/lib/logger"
import { answerPlanAccessCard } from "@/lib/plan-access-card"
import type { AppRouteHandler } from "@/lib/types/app-types"
import type {
  AnswerGithubAccessRoute,
  AnswerPlanAccessRoute,
  ConnectChatgptAccountRoute,
  ConnectClaudeAccountRoute,
  ConnectGithubAccountRoute,
  DisconnectChatgptAccountRoute,
  DisconnectClaudeAccountRoute,
  DisconnectGithubAccountRoute,
  GetGithubAgentActivityRoute,
  GetPersonalAccountsRoute,
  ReplaceClaudeAccountRoute,
  StartGithubAccountConnectRoute,
  UpdateGithubAccountRoute,
} from "@/routes/v1/personal-accounts/routes"

const accountColumns = {
  login: schema.personalAccount.login,
  name: schema.personalAccount.name,
  email: schema.personalAccount.email,
  avatarUrl: schema.personalAccount.avatarUrl,
  agentAccess: schema.personalAccount.agentAccess,
}

const isGithubAccount = (userId: string) =>
  and(
    eq(schema.personalAccount.userId, userId),
    eq(schema.personalAccount.provider, "github")
  )

const isClaudeAccount = (userId: string) =>
  and(
    eq(schema.personalAccount.userId, userId),
    eq(schema.personalAccount.provider, "claude")
  )

// A reconnect replaces the token, so "connected" is the last update.
const claudeAccountColumns = {
  id: schema.personalAccount.id,
  label: schema.personalAccount.label,
  unavailableUntil: schema.personalAccount.unavailableUntil,
  login: schema.personalAccount.login,
  updatedAt: schema.personalAccount.updatedAt,
  accessTokenExpiresAt: schema.personalAccount.accessTokenExpiresAt,
}

const toClaudeAccount = (row: {
  id: string
  label: string | null
  unavailableUntil: Date | null
  login: string
  updatedAt: Date
  accessTokenExpiresAt: Date | null
}) => ({
  id: row.id,
  label: row.label,
  unavailableUntil: row.unavailableUntil?.toISOString() ?? null,
  tokenHint: row.login,
  connectedAt: row.updatedAt.toISOString(),
  expiresAt: row.accessTokenExpiresAt?.toISOString() ?? null,
})

const isChatgptAccount = (userId: string) =>
  and(
    eq(schema.personalAccount.userId, userId),
    eq(schema.personalAccount.provider, "chatgpt")
  )

// A refresh updates the tokens, not the connection: "connected" is when the
// row was made.
const chatgptAccountColumns = {
  id: schema.personalAccount.id,
  label: schema.personalAccount.label,
  unavailableUntil: schema.personalAccount.unavailableUntil,
  email: schema.personalAccount.email,
  name: schema.personalAccount.name,
  createdAt: schema.personalAccount.createdAt,
}

const toChatgptAccount = (row: {
  id: string
  label: string | null
  unavailableUntil: Date | null
  email: string | null
  name: string | null
  createdAt: Date
}) => ({
  id: row.id,
  label: row.label,
  unavailableUntil: row.unavailableUntil?.toISOString() ?? null,
  email: row.email,
  plan: row.name,
  connectedAt: row.createdAt.toISOString(),
})

// The shared account helpers throw 400 and 404 errors; these routes document
// `{ success: false, message }`, so return them in that shape.
class ClientError {
  constructor(
    readonly message: string,
    readonly notFound = false
  ) {}
}
const asClientError = (err: unknown) => {
  if (
    err instanceof HTTPException &&
    (err.status === 400 || err.status === 404)
  )
    return new ClientError(err.message, err.status === 404)
  throw err
}
const clientErrorBody = (err: ClientError) => ({
  success: false as const,
  message: err.message,
})

export const getPersonalAccounts: AppRouteHandler<
  GetPersonalAccountsRoute
> = async (c) => {
  c.header("Cache-Control", "no-store")
  const [account, claude, chatgpt] = await Promise.all([
    db
      .select(accountColumns)
      .from(schema.personalAccount)
      .where(isGithubAccount(c.var.user.id))
      .limit(1)
      .then((rows) => rows[0] ?? null),
    db
      .select(claudeAccountColumns)
      .from(schema.personalAccount)
      .where(isClaudeAccount(c.var.user.id))
      .orderBy(
        asc(schema.personalAccount.createdAt),
        asc(schema.personalAccount.id)
      ),
    db
      .select(chatgptAccountColumns)
      .from(schema.personalAccount)
      .where(isChatgptAccount(c.var.user.id))
      .orderBy(
        asc(schema.personalAccount.createdAt),
        asc(schema.personalAccount.id)
      ),
  ])
  await fillMissingGithubAvatar(c.var.user, account?.avatarUrl)
  return c.json(
    {
      github: { available: githubAccountsAvailable(), account },
      claude: {
        available:
          features.claudeCodeHarness && Boolean(env.INTEGRATION_ENCRYPTION_KEY),
        account: claude[0] ? toClaudeAccount(claude[0]) : null,
        accounts: claude.map(toClaudeAccount),
      },
      chatgpt: {
        available:
          features.codexHarness && Boolean(env.INTEGRATION_ENCRYPTION_KEY),
        account: chatgpt[0] ? toChatgptAccount(chatgpt[0]) : null,
        accounts: chatgpt.map(toChatgptAccount),
      },
    },
    HttpStatusCodes.OK
  )
}

export const connectClaudeAccount: AppRouteHandler<
  ConnectClaudeAccountRoute
> = async (c) => {
  const { token, label } = c.req.valid("json")
  const row = await connectHarnessAccount(
    { userId: c.var.user.id, workspaceId: "" },
    "claude",
    { credential: token, label }
  ).catch(asClientError)
  if (row instanceof ClientError)
    return c.json(clientErrorBody(row), HttpStatusCodes.BAD_REQUEST)
  return c.json({ account: toClaudeAccount(row) }, HttpStatusCodes.OK)
}

export const replaceClaudeAccount: AppRouteHandler<
  ReplaceClaudeAccountRoute
> = async (c) => {
  const row = await replaceClaudeToken(
    { userId: c.var.user.id, workspaceId: "" },
    c.req.valid("param").accountId,
    c.req.valid("json").token
  ).catch(asClientError)
  if (row instanceof ClientError)
    return row.notFound
      ? c.json(clientErrorBody(row), HttpStatusCodes.NOT_FOUND)
      : c.json(clientErrorBody(row), HttpStatusCodes.BAD_REQUEST)
  return c.json({ account: toClaudeAccount(row) }, HttpStatusCodes.OK)
}

export const disconnectClaudeAccount: AppRouteHandler<
  DisconnectClaudeAccountRoute
> = async (c) => {
  const result = await disconnectHarnessAccount(
    { userId: c.var.user.id, workspaceId: "" },
    "claude",
    c.req.valid("query").accountId
  ).catch(asClientError)
  if (result instanceof ClientError)
    return c.json(clientErrorBody(result), HttpStatusCodes.BAD_REQUEST)
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

export const connectChatgptAccount: AppRouteHandler<
  ConnectChatgptAccountRoute
> = async (c) => {
  const { authJson, label } = c.req.valid("json")
  const row = await connectHarnessAccount(
    { userId: c.var.user.id, workspaceId: "" },
    "chatgpt",
    { credential: authJson, label }
  ).catch(asClientError)
  if (row instanceof ClientError)
    return c.json(clientErrorBody(row), HttpStatusCodes.BAD_REQUEST)
  return c.json({ account: toChatgptAccount(row) }, HttpStatusCodes.OK)
}

export const disconnectChatgptAccount: AppRouteHandler<
  DisconnectChatgptAccountRoute
> = async (c) => {
  const result = await disconnectHarnessAccount(
    { userId: c.var.user.id, workspaceId: "" },
    "chatgpt",
    c.req.valid("query").accountId
  ).catch(asClientError)
  if (result instanceof ClientError)
    return c.json(clientErrorBody(result), HttpStatusCodes.BAD_REQUEST)
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

export const startGithubAccountConnect: AppRouteHandler<
  StartGithubAccountConnectRoute
> = async (c) => {
  const url = githubAuthorizeUrl(c.var.user.id)
  if (!url) {
    return c.json(
      { success: false, message: "GitHub accounts aren't available" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  return c.json({ url }, HttpStatusCodes.OK)
}

export const connectGithubAccount: AppRouteHandler<
  ConnectGithubAccountRoute
> = async (c) => {
  const { code, state } = c.req.valid("json")
  // Minted for this user, so a code can't be replayed into another account.
  const verified = verifyGithubAccountState(state, c.var.user.id)
  if (!verified) {
    return c.json(
      { success: false, message: "Invalid or expired connection request" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  const connected = await exchangeGithubCode(code)
    .then(async ({ plainAccessToken, ...tokens }) => ({
      tokens,
      profile: await fetchGithubProfile(plainAccessToken),
    }))
    .catch((err) => {
      logger.warn({ err }, "GitHub account connect failed")
      return null
    })
  if (!connected) {
    return c.json(
      { success: false, message: "Couldn't connect GitHub" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  const values = { ...connected.profile, ...connected.tokens }
  const [account] = await db
    .insert(schema.personalAccount)
    .values({ userId: c.var.user.id, provider: "github", ...values })
    .onConflictDoUpdate({
      target: [schema.personalAccount.userId, schema.personalAccount.provider],
      targetWhere: sql`${schema.personalAccount.provider} = 'github'`,
      set: {
        ...values,
        // The opt-in to agents acting as the person is for the GitHub account
        // it was given for: linking a different one starts with it off.
        // Decided from the row being replaced, so two links at once can't
        // carry one account's opt-in over to the other.
        agentAccess: sql`case when ${schema.personalAccount.externalId} = ${connected.profile.externalId} then ${schema.personalAccount.agentAccess} else false end`,
      },
    })
    .returning(accountColumns)
  if (!account) throw new Error("GitHub account upsert returned no row")
  await fillMissingGithubAvatar(c.var.user, account.avatarUrl)
  return c.json(
    { account, continueToWorkspaceSlug: verified.continueToWorkspaceSlug },
    HttpStatusCodes.OK
  )
}

export const disconnectGithubAccount: AppRouteHandler<
  DisconnectGithubAccountRoute
> = async (c) => {
  const [removed] = await db
    .delete(schema.personalAccount)
    .where(isGithubAccount(c.var.user.id))
    .returning({ accessToken: schema.personalAccount.accessToken })
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (removed && key) {
    // Inside the chain: a token that fails to decrypt must not fail the
    // disconnect, which already happened.
    void Promise.resolve()
      .then(() => revokeGithubToken(decryptSecret(removed.accessToken, key)))
      .catch((err) => logger.warn({ err }, "GitHub token revoke failed"))
  }
  return c.json({ success: true as const }, HttpStatusCodes.OK)
}

export const updateGithubAccount: AppRouteHandler<
  UpdateGithubAccountRoute
> = async (c) => {
  const { agentAccess } = c.req.valid("json")
  const [account] = await db
    .update(schema.personalAccount)
    .set({ agentAccess })
    .where(isGithubAccount(c.var.user.id))
    .returning(accountColumns)
  if (!account) {
    return c.json(
      { success: false as const, message: "Link your GitHub account first" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  return c.json({ account }, HttpStatusCodes.OK)
}

export const answerGithubAccess: AppRouteHandler<
  AnswerGithubAccessRoute
> = async (c) => {
  const { messageId, allow } = c.req.valid("json")
  const user = c.var.user
  const answer = await answerGithubAccessCard(
    { id: user.id, name: user.name, image: user.image ?? null },
    messageId,
    allow
  )
  switch (answer.status) {
    case "ok":
      return c.json({ state: answer.state }, HttpStatusCodes.OK)
    case "not_found":
      return c.json(
        { success: false as const, message: "That card is gone" },
        HttpStatusCodes.NOT_FOUND
      )
    case "not_yours":
      return c.json(
        {
          success: false as const,
          message: "Only the person it asks can answer it",
        },
        HttpStatusCodes.FORBIDDEN
      )
    case "not_linked":
      return c.json(
        { success: false as const, message: "Link your GitHub account first" },
        HttpStatusCodes.CONFLICT
      )
  }
}

type ActivityItem = {
  id: string
  kind: "pushed" | "opened" | "commented"
  at: string
  agentName: string
  face: string | null
  harness: "claude_code" | "codex" | null
  repoFullName: string
  branch: string | null
  commitCount: number | null
  number: number | null
  url: string | null
}

const ACTIVITY_LIMIT = 5
const HARNESS_BY_LABEL: Record<string, "claude_code" | "codex"> = {
  "Claude Code": "claude_code",
  Codex: "codex",
}

// The lines agents posted as this person (session_pushed, session_pr_opened,
// github_commented with an agentName), newest first.
export const getGithubAgentActivity: AppRouteHandler<
  GetGithubAgentActivityRoute
> = async (c) => {
  const rows = await db
    .select({
      id: schema.message.id,
      createdAt: schema.message.createdAt,
      eventType: schema.message.eventType,
      eventPayload: schema.message.eventPayload,
    })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.authorId, c.var.user.id),
        eq(schema.message.type, "event"),
        inArray(schema.message.eventType, [
          "session_pushed",
          "session_pr_opened",
          "github_commented",
        ]),
        isNotNull(sql`${schema.message.eventPayload}->>'agentName'`)
      )
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(ACTIVITY_LIMIT)
  const agentIds = [
    ...new Set(
      rows.flatMap((row) => {
        const id = (row.eventPayload as { agentId?: unknown } | null)?.agentId
        return typeof id === "string" ? [id] : []
      })
    ),
  ]
  const agents = agentIds.length
    ? await db
        .select({
          id: schema.agent.id,
          creature: schema.agent.creature,
          color: schema.agent.color,
        })
        .from(schema.agent)
        .where(inArray(schema.agent.id, agentIds))
    : []
  const faces = new Map(
    agents.map((agent) => [
      agent.id,
      faceRef(
        isCreatureId(agent.creature) ? agent.creature : "lor",
        agent.color
      ),
    ])
  )
  const items = rows.flatMap((row): ActivityItem[] => {
    const base = {
      id: row.id,
      at: row.createdAt.toISOString(),
    }
    const who = (payload: { agentName?: string; agentId?: string }) => ({
      agentName: payload.agentName ?? "An agent",
      face: payload.agentId ? (faces.get(payload.agentId) ?? null) : null,
      harness: payload.agentId
        ? null
        : (HARNESS_BY_LABEL[payload.agentName ?? ""] ?? null),
    })
    if (row.eventType === "session_pushed") {
      const payload = row.eventPayload as SessionPushedPayload
      return [
        {
          ...base,
          ...who(payload),
          kind: "pushed",
          repoFullName: payload.repoFullName,
          branch: payload.branch,
          commitCount: payload.commitCount,
          number: null,
          url: null,
        },
      ]
    }
    if (row.eventType === "session_pr_opened") {
      const payload = row.eventPayload as SessionPullRequestPayload
      return [
        {
          ...base,
          ...who(payload),
          kind: "opened",
          repoFullName: payload.repoFullName,
          branch: payload.headBranch,
          commitCount: null,
          number: payload.pullRequestNumber,
          url: payload.pullRequestUrl,
        },
      ]
    }
    if (row.eventType === "github_commented") {
      const payload = row.eventPayload as GithubCommentedPayload
      return [
        {
          ...base,
          ...who(payload),
          kind: "commented",
          repoFullName: payload.repoFullName,
          branch: null,
          commitCount: null,
          number: payload.number,
          url: payload.url,
        },
      ]
    }
    return []
  })
  return c.json({ items }, HttpStatusCodes.OK)
}

export const answerPlanAccess: AppRouteHandler<AnswerPlanAccessRoute> = async (
  c
) => {
  const { messageId, allow, provider } = c.req.valid("json")
  const user = c.var.user
  const answer = await answerPlanAccessCard(
    { id: user.id, name: user.name, image: user.image ?? null },
    messageId,
    allow,
    provider
  )
  switch (answer.status) {
    case "ok":
      return c.json({ state: answer.state }, HttpStatusCodes.OK)
    case "not_found":
      return c.json(
        { success: false as const, message: "That card is gone" },
        HttpStatusCodes.NOT_FOUND
      )
    case "not_yours":
      return c.json(
        {
          success: false as const,
          message: "Only the person it asks can answer it",
        },
        HttpStatusCodes.FORBIDDEN
      )
    case "not_linked":
      return c.json(
        { success: false as const, message: "Link that plan first" },
        HttpStatusCodes.CONFLICT
      )
    case "not_offered":
      return c.json(
        {
          success: false as const,
          message: "That card didn't offer that plan",
        },
        HttpStatusCodes.BAD_REQUEST
      )
  }
}
