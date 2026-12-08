import { and, db, eq, schema } from "@repo/db"
import { env } from "@repo/env/server"
import { decryptSecret, encryptSecret } from "@repo/utils/crypto"

// A person's own GitHub account: its user token, kept fresh, for what is done
// as the person (commit identity, push, pull requests, comments). Shared by
// the API (the Changes panel) and the worker (agents acting for a person who
// opted in, LOR-201). The link flow itself is in the API's github-account.ts.

export const GITHUB_API = "https://api.github.com"
export const GITHUB_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "lor",
}

type TokenResponse = {
  access_token?: string
  expires_in?: number
  refresh_token?: string
  refresh_token_expires_in?: number
  error?: string
}

// Expiry fields are absent when the App doesn't expire user tokens.
function encryptedTokens(body: TokenResponse, key: string) {
  if (!body.access_token) {
    throw new Error(`GitHub token request failed: ${body.error ?? "no token"}`)
  }
  const now = Date.now()
  return {
    accessToken: encryptSecret(body.access_token, key),
    accessTokenExpiresAt: body.expires_in
      ? new Date(now + body.expires_in * 1000)
      : null,
    refreshToken: body.refresh_token
      ? encryptSecret(body.refresh_token, key)
      : null,
    refreshTokenExpiresAt: body.refresh_token_expires_in
      ? new Date(now + body.refresh_token_expires_in * 1000)
      : null,
    plainAccessToken: body.access_token,
  }
}

const TOKEN_REQUEST_TIMEOUT_MS = 15_000

export async function requestGithubToken(params: Record<string, string>) {
  const { GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET } = env
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!(GITHUB_APP_CLIENT_ID && GITHUB_APP_CLIENT_SECRET && key)) {
    throw new Error("GitHub accounts aren't configured")
  }
  // A refresh runs inside githubAccountToken's row lock.
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: GITHUB_APP_CLIENT_ID,
      client_secret: GITHUB_APP_CLIENT_SECRET,
      ...params,
    }),
    signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`GitHub token request failed: ${res.status}`)
  return encryptedTokens((await res.json()) as TokenResponse, key)
}

export function refreshGithubToken(refreshToken: string) {
  return requestGithubToken({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  })
}

// Refresh a little early so a push never starts on a token about to expire.
const REFRESH_MARGIN_MS = 5 * 60 * 1000

export type GithubAccountToken =
  | {
      status: "ok"
      token: string
      login: string
      // The account the token is for and its opt-in, from the same locked
      // row: an agent's action checks them against what it read earlier.
      externalId: string
      agentAccess: boolean
    }
  | { status: "missing" }
  // The refresh token expired or was revoked: the person links GitHub again.
  | { status: "expired" }

// The person's current access token, refreshed when it is about to expire.
// The row lock lets one refresh run at a time: GitHub rotates the refresh
// token on use, so a second, parallel refresh would fail.
export async function githubAccountToken(
  userId: string
): Promise<GithubAccountToken> {
  const key = env.INTEGRATION_ENCRYPTION_KEY
  if (!key) return { status: "missing" }
  return db.transaction(async (tx) => {
    const [account] = await tx
      .select()
      .from(schema.personalAccount)
      .where(
        and(
          eq(schema.personalAccount.userId, userId),
          eq(schema.personalAccount.provider, "github")
        )
      )
      .limit(1)
      .for("update")
    if (!account) return { status: "missing" as const }
    const now = Date.now()
    if (
      !account.accessTokenExpiresAt ||
      account.accessTokenExpiresAt.getTime() > now + REFRESH_MARGIN_MS
    ) {
      return {
        status: "ok" as const,
        token: decryptSecret(account.accessToken, key),
        login: account.login,
        externalId: account.externalId,
        agentAccess: account.agentAccess,
      }
    }
    if (
      !account.refreshToken ||
      (account.refreshTokenExpiresAt &&
        account.refreshTokenExpiresAt.getTime() <= now)
    ) {
      return { status: "expired" as const }
    }
    const refreshed = await refreshGithubToken(
      decryptSecret(account.refreshToken, key)
    ).catch(() => null)
    if (!refreshed) return { status: "expired" as const }
    const { plainAccessToken, ...tokens } = refreshed
    await tx
      .update(schema.personalAccount)
      .set(tokens)
      .where(eq(schema.personalAccount.id, account.id))
    return {
      status: "ok" as const,
      token: plainAccessToken,
      login: account.login,
      externalId: account.externalId,
      agentAccess: account.agentAccess,
    }
  })
}

export type LinkedGithubAccount = {
  externalId: string
  login: string
  name: string | null
  email: string | null
  agentAccess: boolean
}

export function linkedGithubAccount(
  userId: string
): Promise<LinkedGithubAccount | null> {
  return db
    .select({
      externalId: schema.personalAccount.externalId,
      login: schema.personalAccount.login,
      name: schema.personalAccount.name,
      email: schema.personalAccount.email,
      agentAccess: schema.personalAccount.agentAccess,
    })
    .from(schema.personalAccount)
    .where(
      and(
        eq(schema.personalAccount.userId, userId),
        eq(schema.personalAccount.provider, "github")
      )
    )
    .limit(1)
    .then((rows) => rows[0] ?? null)
}

// Commits show as the person on GitHub through their email; the noreply
// address when GitHub didn't share one.
export function commitIdentity(account: {
  externalId: string
  login: string
  name: string | null
  email: string | null
}) {
  return {
    name: account.name || account.login,
    email:
      account.email ??
      `${account.externalId}+${account.login}@users.noreply.github.com`,
  }
}
