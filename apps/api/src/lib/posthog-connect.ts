import { createHash } from "node:crypto"
import { getRedisClient } from "@/lib/redis"

// PostHog connect: the OAuth client Lor registers when a connect starts,
// kept until its callback exchanges the code. Keyed by the signed state, so
// only that flow's callback can take it, once.
const CLIENT_TTL_SECONDS = 15 * 60

const clientKey = (state: string) =>
  `posthog:oauth-client:${createHash("sha256").update(state).digest("hex")}`

export async function recordPosthogOAuthClient(
  state: string,
  clientId: string
) {
  const redis = await getRedisClient()
  await redis.set(clientKey(state), clientId, { EX: CLIENT_TTL_SECONDS })
}

export async function takePosthogOAuthClient(state: string) {
  const redis = await getRedisClient()
  return redis.getDel(clientKey(state))
}
