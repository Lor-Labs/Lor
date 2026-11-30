// Workspace AI providers (BYOK). IDs match Pi's provider catalog names, so a
// saved provider's models come from Lor's catalog (`catalogModels` in @repo/lor).
export const KEY_PROVIDERS = [
  "anthropic",
  "openai",
  "azure",
  "google-vertex",
  "amazon-bedrock",
] as const
export type KeyProvider = (typeof KEY_PROVIDERS)[number]
// Plain API keys: what Claude Code and Codex reach through Lor's AI Gateway
// route, and each one's first own-key provider.
export type DirectKeyProvider = Extract<KeyProvider, "anthropic" | "openai">

// The saved AI providers a coding agent can run on (LOR-190): Claude Code on
// an Anthropic key or AWS Bedrock, Codex on an OpenAI key or Azure OpenAI.
// The first of each is its plain API key.
export const HARNESS_KEY_PROVIDERS = {
  claude_code: ["anthropic", "amazon-bedrock"],
  codex: ["openai", "azure"],
} as const satisfies Record<string, readonly KeyProvider[]>
export type KeyHarness = keyof typeof HARNESS_KEY_PROVIDERS
export const isKeyHarness = (harness: string): harness is KeyHarness =>
  Object.hasOwn(HARNESS_KEY_PROVIDERS, harness)
export type HarnessKeyProvider =
  (typeof HARNESS_KEY_PROVIDERS)[KeyHarness][number]
export const HARNESS_KEY_PROVIDER_IDS = [
  ...HARNESS_KEY_PROVIDERS.claude_code,
  ...HARNESS_KEY_PROVIDERS.codex,
] as const

// What pays a coding agent's API-billed turns, as an agent's Runs settings
// and a run's pinned route store it: Lor credits, the coding agent's plain
// API key ("byok", the name from when it was the only one), or another saved
// provider by its ID.
export const HARNESS_API_BILLING = {
  claude_code: ["lor", "byok", "amazon-bedrock"],
  codex: ["lor", "byok", "azure"],
} as const
export type ClaudeApiBilling = (typeof HARNESS_API_BILLING.claude_code)[number]
export type CodexApiBilling = (typeof HARNESS_API_BILLING.codex)[number]
export type HarnessApiBilling = ClaudeApiBilling | CodexApiBilling

const PROVIDER_BILLING: Record<HarnessKeyProvider, HarnessApiBilling> = {
  anthropic: "byok",
  openai: "byok",
  "amazon-bedrock": "amazon-bedrock",
  azure: "azure",
}

// The API billing choice that spends a saved provider.
export const harnessProviderBilling = (provider: HarnessKeyProvider) =>
  PROVIDER_BILLING[provider]

const harnessProviders = (harness: KeyHarness): readonly HarnessKeyProvider[] =>
  HARNESS_KEY_PROVIDERS[harness]

// The saved provider an API billing choice spends; null: Lor credits, or a
// choice that isn't this coding agent's.
export function harnessBillingProvider(
  harness: KeyHarness,
  billing: HarnessApiBilling | null | undefined
): HarnessKeyProvider | null {
  if (!billing || billing === "lor") return null
  return (
    harnessProviders(harness).find(
      (provider) => PROVIDER_BILLING[provider] === billing
    ) ?? null
  )
}

export const KEY_PROVIDER_NAMES: Record<KeyProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  azure: "Azure OpenAI",
  "google-vertex": "Google Vertex AI",
  "amazon-bedrock": "AWS Bedrock",
}
// Who pays for a key-paid model, as the composer and settings label it.
export const KEY_PROVIDER_PAYERS: Record<KeyProvider, string> = {
  anthropic: "Anthropic key",
  openai: "OpenAI key",
  azure: "Azure OpenAI",
  "google-vertex": "Google Vertex AI",
  "amazon-bedrock": "AWS Bedrock",
}

export const LOR_CREDITS_PAYER = "Lor credits"

// Who pays for a Lor-agent model, as model pickers' section headers and
// closed triggers say it (LOR-182): "Your Google Vertex AI" or "Lor credits".
export const modelPayerLabel = (keyProvider: KeyProvider | null) =>
  keyProvider ? `Your ${KEY_PROVIDER_PAYERS[keyProvider]}` : LOR_CREDITS_PAYER

// Lor-agent models grouped by payer: the workspace's own keys first, then
// Lor credits.
export function groupModelsByPayer<
  T extends { keyProvider: KeyProvider | null },
>(models: T[]) {
  const payers = [...new Set(models.map((model) => model.keyProvider))].sort(
    (a, b) => Number(a === null) - Number(b === null)
  )
  return payers.map((keyProvider) => ({
    keyProvider,
    label: modelPayerLabel(keyProvider),
    models: models.filter((model) => model.keyProvider === keyProvider),
  }))
}

// Who pays for a model in a session's picker. In a Claude Code or Codex
// session the split that matters is the sender's own plan against the
// team's provider (LOR-190): "Your Claude plan", "Team AWS Bedrock". Lor's
// own agent: the workspace's key or Lor credits.
export function sessionPayerLabel(
  harness: string,
  keyProvider: KeyProvider | null
) {
  if (!isKeyHarness(harness)) return modelPayerLabel(keyProvider)
  if (keyProvider) return `Team ${KEY_PROVIDER_PAYERS[keyProvider]}`
  return harness === "claude_code" ? "Your Claude plan" : "Your ChatGPT plan"
}

// A session picker's models grouped by payer. Lor's agent: the workspace's
// keys, then Lor credits, each labelled. A coding agent: the sender's own
// plan, then each workspace provider, labelled once a provider pays for any.
export function groupSessionModels<
  T extends { keyProvider: KeyProvider | null },
>(harness: string, models: T[]) {
  const groups = groupModelsByPayer(models)
  const coding = isKeyHarness(harness)
  const labelled = !coding || groups.some((group) => group.keyProvider)
  return (
    coding
      ? [...groups].sort(
          (a, b) =>
            Number(Boolean(a.keyProvider)) - Number(Boolean(b.keyProvider))
        )
      : groups
  ).map((group) => ({
    ...group,
    label: labelled ? sessionPayerLabel(harness, group.keyProvider) : null,
  }))
}

export type AzureDeployment = {
  // Pi's catalog ID for the model, e.g. "gpt-5".
  model: string
  // The deployment name in the Azure resource, sent as the request's model.
  deployment: string
}

export type BedrockAuthMethod = "access_key" | "api_key"

// A saved provider's full credential, encrypted at rest. Server only.
export type InferenceCredential =
  | { provider: "anthropic" | "openai"; apiKey: string }
  | {
      provider: "azure"
      endpoint: string
      apiKey: string
      deployments: AzureDeployment[]
    }
  | {
      provider: "google-vertex"
      project: string
      location: string
      clientEmail: string
      privateKey: string
      privateKeyId: string | null
    }
  | {
      provider: "amazon-bedrock"
      region: string
      auth:
        | { method: "access_key"; accessKeyId: string; secretAccessKey: string }
        | { method: "api_key"; apiKey: string }
    }

// The non-secret part of a saved credential, shown in settings and used to
// list the models it can run.
export type InferenceKeyConfig =
  | { provider: "anthropic" | "openai" }
  | { provider: "azure"; endpoint: string; deployments: AzureDeployment[] }
  | {
      provider: "google-vertex"
      project: string
      location: string
      clientEmail: string
    }
  | {
      provider: "amazon-bedrock"
      region: string
      authMethod: BedrockAuthMethod
      // The access key ID (not secret) when signing with IAM keys.
      accessKeyId: string | null
    }

export const BEDROCK_NEEDS_API_KEY =
  "Claude Code needs a Bedrock API key, and this workspace's AWS Bedrock uses an IAM access key. Switch it in Workspace settings → AI providers."

// Why a saved provider can't run a coding agent; null when it can. The
// sandbox proxy fills a key in as a request header, so Claude Code on Bedrock
// takes a Bedrock API key only: IAM access keys sign each request in-process.
export function harnessKeyProblem(config: InferenceKeyConfig): string | null {
  return config.provider === "amazon-bedrock" && config.authMethod !== "api_key"
    ? BEDROCK_NEEDS_API_KEY
    : null
}

export function inferenceKeyConfig(
  credential: InferenceCredential
): InferenceKeyConfig {
  switch (credential.provider) {
    case "anthropic":
    case "openai":
      return { provider: credential.provider }
    case "azure":
      return {
        provider: "azure",
        endpoint: credential.endpoint,
        deployments: credential.deployments,
      }
    case "google-vertex":
      return {
        provider: "google-vertex",
        project: credential.project,
        location: credential.location,
        clientEmail: credential.clientEmail,
      }
    case "amazon-bedrock":
      return {
        provider: "amazon-bedrock",
        region: credential.region,
        authMethod: credential.auth.method,
        accessKeyId:
          credential.auth.method === "access_key"
            ? credential.auth.accessKeyId
            : null,
      }
  }
}

// The last four characters of the key people recognize it by (an AWS access
// key ID, a service account's key ID), to tell keys apart.
export function inferenceKeyHint(credential: InferenceCredential) {
  const key =
    credential.provider === "google-vertex"
      ? (credential.privateKeyId ?? credential.clientEmail)
      : credential.provider === "amazon-bedrock"
        ? credential.auth.method === "access_key"
          ? credential.auth.accessKeyId
          : credential.auth.apiKey
        : credential.apiKey
  return key.slice(-4)
}

// Who pays for a Lor turn, pinned on its agent run across retries.
export type InferenceFunding =
  | { source: "lor"; model: string }
  | {
      source: "byok"
      keyId: string
      provider: KeyProvider
      // The provider's own model ID, e.g. "claude-sonnet-4-5".
      model: string
    }

// A composer pick paid by the workspace's own provider, e.g.
// "key:anthropic/claude-sonnet-4-5" or
// "key:amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0".
// Lor-paid picks are AI Gateway slugs.
export const keyModelId = (provider: KeyProvider, model: string) =>
  `key:${provider}/${model}`

export function parseKeyModelId(id: string) {
  const match = /^key:([a-z-]+)\/(.+)$/.exec(id)
  const provider = KEY_PROVIDERS.find((item) => item === match?.[1])
  return provider && match?.[2] ? { provider, model: match[2] } : null
}

// A session's model pick that a saved provider pays for on that coding agent
// ("key:amazon-bedrock/…" in a Claude Code session): the pick decides the
// payer, so the turn runs on the workspace's provider, not the sender's plan.
export function harnessKeyPick(
  harness: string,
  pick: string | null | undefined
) {
  const picked = pick ? parseKeyModelId(pick) : null
  if (!picked || !isKeyHarness(harness)) return null
  const provider = harnessProviders(harness).find(
    (item) => item === picked.provider
  )
  return provider
    ? { provider, model: picked.model, billing: PROVIDER_BILLING[provider] }
    : null
}

// What the composer sends for the model a funding runs.
export const fundedModelId = (funding: InferenceFunding) =>
  funding.source === "byok"
    ? keyModelId(funding.provider, funding.model)
    : funding.model

// The model a channel's always-on agent runs on until the channel picks one
// (reference/always-on-agents.md, decision 15).
export const CHANNEL_AGENT_DEFAULT_MODEL = "anthropic/claude-opus-5.5"
