import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import {
  access,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock"
import { createAnthropic } from "@ai-sdk/anthropic"
import { createAzure } from "@ai-sdk/azure"
import { createVertex } from "@ai-sdk/google-vertex"
import { createOpenAI } from "@ai-sdk/openai"
import {
  loadWorkspaceInferenceKey,
  workspaceInferenceKeyRef,
} from "@repo/db/queries/inference"
import { env } from "@repo/env/server"
import {
  BEDROCK_NEEDS_API_KEY,
  HARNESS_KEY_PROVIDERS,
  type HarnessApiBilling,
  harnessBillingProvider,
  harnessKeyPick,
  harnessKeyProblem,
  type InferenceCredential,
  type InferenceFunding,
  type InferenceKeyConfig,
  KEY_PROVIDER_NAMES,
  KEY_PROVIDERS,
  type KeyHarness,
  type KeyProvider,
  parseKeyModelId,
} from "@repo/utils/inference"
import { catalogModels, loadModelCatalog } from "./live-models"
import { LOR_MODEL } from "./models"

export function isByokModel(provider: KeyProvider, model: string) {
  return catalogModels(provider).some((item) => item.id === model)
}

// Bedrock cross-region inference profiles prefix the model ID with their
// geography ("us.", "eu.", "global."). Newer models only run through one.
const BEDROCK_GEO = /^(us-gov|us|eu|apac|au|jp|in|ca|global)\./

function bedrockGeos(region: string) {
  if (region.startsWith("us-gov-")) return ["us-gov"]
  if (region.startsWith("us-")) return ["us", "global"]
  if (region.startsWith("eu-")) return ["eu", "global"]
  if (region.startsWith("ca-")) return ["ca", "global"]
  if (region === "ap-northeast-1" || region === "ap-northeast-3")
    return ["jp", "apac", "global"]
  if (region === "ap-southeast-2" || region === "ap-southeast-4")
    return ["au", "apac", "global"]
  if (region === "ap-south-1" || region === "ap-south-2")
    return ["in", "apac", "global"]
  if (region.startsWith("ap-")) return ["apac", "global"]
  return ["global"]
}

// How near a Bedrock model's geography is to a region (0: nearest, as
// Claude Code picks its own prefix), so a picker lists each model once.
export function bedrockGeoRank(region: string, id: string) {
  const geos = bedrockGeos(region)
  const at = geos.indexOf(BEDROCK_GEO.exec(id)?.[1] ?? "")
  return at === -1 ? geos.length : at
}

// Bedrock models a region can call: its geography's inference profiles, plus
// base model IDs that have no profile there (on-demand in-region models).
function bedrockRegionModels(region: string) {
  const geos = bedrockGeos(region)
  const models = catalogModels("amazon-bedrock")
  const geoOf = (id: string) => BEDROCK_GEO.exec(id)?.[1]
  const profiled = new Set(
    models
      .filter((model) => geos.includes(geoOf(model.id) ?? ""))
      .map((model) => model.id.replace(BEDROCK_GEO, ""))
  )
  return models.filter((model) => {
    const geo = geoOf(model.id)
    return geo ? geos.includes(geo) : !profiled.has(model.id)
  })
}

// The catalog models a saved provider runs: Azure only the models it has
// deployments for, Bedrock the ones its region serves, the rest everything.
export function keyModels(config: InferenceKeyConfig) {
  if (config.provider === "azure") {
    const deployed = new Set(config.deployments.map((item) => item.model))
    return catalogModels("azure").filter((model) => deployed.has(model.id))
  }
  if (config.provider === "amazon-bedrock")
    return bedrockRegionModels(config.region)
  return catalogModels(config.provider)
}

// The models a saved provider runs for a coding agent (LOR-190): Claude Code
// only Bedrock's Claude models, Codex only the Azure deployments served over
// the Responses API, the one wire format Codex speaks.
export function harnessKeyModels(config: InferenceKeyConfig) {
  const models = keyModels(config)
  if (config.provider === "amazon-bedrock")
    return models.filter((model) =>
      model.id.replace(BEDROCK_GEO, "").startsWith("anthropic.claude-")
    )
  if (config.provider === "azure")
    return models.filter((model) => model.api === "azure-openai-responses")
  return models
}

// Why a saved provider can't pay for a coding agent, null when it can: the
// key's own problem, or no model that coding agent runs (an Azure OpenAI
// with no deployment of a Responses API model). One rule for the Runs tab,
// saving it and the code session payer, read from the key as it is now, so a
// later edit of the key is covered.
export function harnessKeyUnusable(config: InferenceKeyConfig): string | null {
  const problem = harnessKeyProblem(config)
  if (problem || harnessKeyModels(config).length > 0) return problem
  return config.provider === "azure"
    ? "Codex needs an Azure OpenAI deployment of a Responses API model, and this workspace's Azure OpenAI has none. Add one in Workspace settings → AI providers."
    : `The workspace's ${KEY_PROVIDER_NAMES[config.provider]} has no model this coding agent can run. Check Workspace settings → AI providers.`
}

// Whether a session's model pick runs on a saved provider instead of the
// sender's own Claude or ChatGPT plan (LOR-190): a "key:…" pick for a
// provider that coding agent can use, set up so it can pay, and running the
// picked model, as harnessApiFunding will require.
export async function harnessKeyPickPays(
  workspaceId: string,
  harness: string,
  pick: string | null | undefined
) {
  const picked = harnessKeyPick(harness, pick)
  if (!picked) return false
  const key = await workspaceInferenceKeyRef(workspaceId, picked.provider)
  return Boolean(
    key &&
      !harnessKeyUnusable(key.config) &&
      harnessKeyModels(key.config).some((model) => model.id === picked.model)
  )
}

// What a coding agent runs on a saved provider when the turn picked no model
// of its own: the coding agent's default model in the provider's own form,
// else Bedrock's newest Opus in the region's nearest geography, or Azure's
// first deployment. A plain API key always runs the default.
export function harnessKeyDefaultModel(
  config: InferenceKeyConfig,
  defaultModel: string
): string | null {
  const models = harnessKeyModels(config)
  if (config.provider === "amazon-bedrock") {
    const rank = (id: string) => bedrockGeoRank(config.region, id)
    // "us.anthropic.claude-opus-4-6-v1" is "claude-opus-4-6": Bedrock adds a
    // geography, a date and a version.
    const name = (id: string) =>
      id
        .replace(BEDROCK_GEO, "")
        .replace(/^anthropic\./, "")
        .replace(/(-\d{8})?(-v\d+(:\d+)?)?$/, "")
    const nearest = [...models].sort((a, b) => rank(a.id) - rank(b.id))
    const opus = nearest.filter((model) => name(model.id).includes("opus"))
    return (
      nearest.find((model) => name(model.id) === defaultModel)?.id ??
      opus.filter((model) => rank(model.id) === rank(opus[0]?.id ?? "")).at(-1)
        ?.id ??
      nearest[0]?.id ??
      null
    )
  }
  if (config.provider !== "azure") return defaultModel
  return models.some((model) => model.id === defaultModel)
    ? defaultModel
    : (config.deployments.find((item) =>
        models.some((model) => model.id === item.model)
      )?.model ?? null)
}

// The workspace provider that pays for a "key:<provider>/<model>" composer
// pick, or null when the pick is Lor-paid or its provider or model is gone.
export async function keyFunding(
  workspaceId: string,
  pick: string | undefined
): Promise<Extract<InferenceFunding, { source: "byok" }> | null> {
  const picked = pick ? parseKeyModelId(pick) : null
  if (!picked) return null
  // Only Vertex AI adds models from the live Gateway list.
  const [key] = await Promise.all([
    workspaceInferenceKeyRef(workspaceId, picked.provider),
    picked.provider === "google-vertex" ? loadModelCatalog() : null,
  ])
  if (!key || !keyModels(key.config).some((m) => m.id === picked.model))
    return null
  return { source: "byok", keyId: key.keyId, ...picked }
}

// The provider's list price (USD per million tokens) for a
// "<provider>/<model>" step, from Lor's catalog. Prices the own-key fee.
export function byokPrice(model: string) {
  const slash = model.indexOf("/")
  const provider = KEY_PROVIDERS.find((item) => item === model.slice(0, slash))
  if (!provider) return null
  const id = model.slice(slash + 1)
  const cost = catalogModels(provider).find((item) => item.id === id)?.cost
  if (!cost) return null
  return {
    inputUsdPerMtok: cost.input,
    cachedInputUsdPerMtok: cost.cacheRead || cost.input,
    outputUsdPerMtok: cost.output,
  }
}

export const azureBaseUrl = (endpoint: string) => `${endpoint}/openai/v1`

// Pi reads a Vertex service account key only from a file
// (GOOGLE_APPLICATION_CREDENTIALS). Each key is written once to a private
// temp dir on the worker host, never the sandbox; a workspace's older keys
// are deleted when a new one is written, and the dir on exit.
let vertexDir: Promise<string> | null = null
function vertexKeyDir() {
  vertexDir ??= mkdtemp(join(tmpdir(), "lor-vertex-")).then(
    (dir) => {
      process.once("exit", () => rmSync(dir, { recursive: true, force: true }))
      return dir
    },
    (err: unknown) => {
      // Not cached, so the next run tries again.
      vertexDir = null
      throw err
    }
  )
  return vertexDir
}

async function vertexKeyFile(
  workspaceId: string,
  keyId: string,
  credential: Extract<InferenceCredential, { provider: "google-vertex" }>
) {
  const dir = await vertexKeyDir()
  const name = `${workspaceId}-${keyId}.json`
  const path = join(dir, name)
  if (
    await access(path).then(
      () => true,
      () => false
    )
  )
    return path
  const staging = join(dir, `${randomUUID()}.tmp`)
  await writeFile(
    staging,
    JSON.stringify({
      type: "service_account",
      project_id: credential.project,
      private_key_id: credential.privateKeyId ?? undefined,
      private_key: credential.privateKey,
      client_email: credential.clientEmail,
      token_uri: "https://oauth2.googleapis.com/token",
    }),
    { mode: 0o600 }
  )
  await rename(staging, path)
  for (const file of await readdir(dir)) {
    if (file.startsWith(`${workspaceId}-`) && file !== name)
      await rm(join(dir, file), { force: true })
  }
  return path
}

// The env Pi's provider reads its credentials from. Kept in the worker's
// in-memory Pi transport, never in tool context or sandbox files.
async function piAuth(
  workspaceId: string,
  keyId: string,
  credential: InferenceCredential
): Promise<Record<string, string>> {
  switch (credential.provider) {
    case "anthropic":
      return { ANTHROPIC_API_KEY: credential.apiKey }
    case "openai":
      return { OPENAI_API_KEY: credential.apiKey }
    case "azure":
      return {
        AZURE_OPENAI_API_KEY: credential.apiKey,
        AZURE_OPENAI_BASE_URL: azureBaseUrl(credential.endpoint),
        AZURE_OPENAI_DEPLOYMENT_NAME_MAP: credential.deployments
          .map((item) => `${item.model}=${item.deployment}`)
          .join(","),
      }
    case "google-vertex":
      return {
        GOOGLE_CLOUD_PROJECT: credential.project,
        GOOGLE_CLOUD_LOCATION: credential.location,
        GOOGLE_APPLICATION_CREDENTIALS: await vertexKeyFile(
          workspaceId,
          keyId,
          credential
        ),
      }
    case "amazon-bedrock":
      if (credential.auth.method === "api_key")
        return {
          AWS_REGION: credential.region,
          AWS_BEARER_TOKEN_BEDROCK: credential.auth.apiKey,
        }
      // Pi reads a value the scoped env leaves unset from the worker's own
      // env: its bearer token would replace the workspace's IAM keys, and its
      // session token would be signed in with them.
      for (const name of ["AWS_BEARER_TOKEN_BEDROCK", "AWS_SESSION_TOKEN"])
        if (process.env[name])
          throw new Error(
            `${name} is set on this worker, so a workspace's Bedrock IAM keys can't be used safely. Unset it.`
          )
      return {
        AWS_REGION: credential.region,
        AWS_ACCESS_KEY_ID: credential.auth.accessKeyId,
        AWS_SECRET_ACCESS_KEY: credential.auth.secretAccessKey,
      }
  }
}

// piAuth is built only for a Pi turn: its env guard and the Vertex key file
// don't apply to the AI SDK models (nativeLanguageModel).
export async function nativeInference(
  workspaceId: string,
  funding: Extract<InferenceFunding, { source: "byok" }>
) {
  const credential = await loadWorkspaceInferenceKey(workspaceId, funding)
  return {
    provider: funding.provider,
    model: funding.model,
    piAuth: () => piAuth(workspaceId, funding.keyId, credential),
    credential,
  }
}

// A missing or unusable workspace key or model setting; the message tells the
// person what to update.
export class InferenceConfigError extends Error {}

// LOR_MODEL is provider-neutral (DeepSeek by default), so Claude Code API
// turns use it only when it is a Claude model.
export const CLAUDE_API_DEFAULT_MODEL = LOR_MODEL.startsWith("anthropic/")
  ? LOR_MODEL.slice("anthropic/".length)
  : "claude-opus-5-5"

// Who pays an API-billed Claude Code or Codex turn and the model it runs:
// Lor credits through the AI Gateway, or the saved provider the billing
// names. A "key:…" pick for that provider is the model; one it can't run is
// refused rather than swapped, and any other pick runs the default.
export async function harnessApiFunding(
  workspaceId: string,
  harness: KeyHarness,
  billing: HarnessApiBilling,
  pick: string | undefined,
  defaultModel: string
): Promise<InferenceFunding> {
  const direct = HARNESS_KEY_PROVIDERS[harness][0]
  const provider = harnessBillingProvider(harness, billing)
  const bare = pick?.replace(/^(?:key:)?(?:anthropic|openai)\//, "")
  if (!provider) {
    const model = bare && isByokModel(direct, bare) ? bare : defaultModel
    return { source: "lor", model: `${direct}/${model}` }
  }
  const name = KEY_PROVIDER_NAMES[provider]
  const key = await workspaceInferenceKeyRef(workspaceId, provider)
  if (!key)
    throw new InferenceConfigError(
      `The workspace's ${name}${provider === direct ? " API key" : ""} is missing. Update Workspace settings → AI providers.`
    )
  const problem = harnessKeyUnusable(key.config)
  if (problem) throw new InferenceConfigError(problem)
  const models = harnessKeyModels(key.config)
  const picked = pick ? parseKeyModelId(pick) : null
  const wanted = picked
    ? picked.provider === provider
      ? picked.model
      : null
    : bare
  const model =
    wanted && models.some((item) => item.id === wanted)
      ? wanted
      : picked?.provider === provider
        ? null
        : harnessKeyDefaultModel(key.config, defaultModel)
  if (!model)
    throw new InferenceConfigError(
      picked?.provider === provider
        ? `The picked model isn't available on the workspace's ${name}. Pick another model, or check Workspace settings → AI providers.`
        : `The workspace's ${name} has no model this coding agent can run. Check Workspace settings → AI providers.`
    )
  return { source: "byok", keyId: key.keyId, provider, model }
}

// The AI SDK model for turns outside Pi (channel agents, post-answer work).
export function nativeLanguageModel(
  native: Awaited<ReturnType<typeof nativeInference>>
) {
  const credential = native.credential
  switch (credential.provider) {
    case "anthropic":
      return createAnthropic({ apiKey: credential.apiKey }).languageModel(
        native.model
      )
    case "openai":
      return createOpenAI({ apiKey: credential.apiKey }).responses(native.model)
    case "azure": {
      const deployment =
        credential.deployments.find((item) => item.model === native.model)
          ?.deployment ?? native.model
      return createAzure({
        baseURL: azureBaseUrl(credential.endpoint),
        apiKey: credential.apiKey,
      }).responses(deployment)
    }
    case "google-vertex":
      return createVertex({
        project: credential.project,
        location: credential.location,
        googleAuthOptions: {
          credentials: {
            client_email: credential.clientEmail,
            private_key: credential.privateKey,
          },
        },
      })(native.model)
    case "amazon-bedrock": {
      const auth = credential.auth
      return createAmazonBedrock(
        auth.method === "api_key"
          ? { region: credential.region, apiKey: auth.apiKey }
          : {
              region: credential.region,
              // Empty, not unset: unset falls back to the worker's own
              // AWS_BEARER_TOKEN_BEDROCK, which would win over SigV4.
              apiKey: "",
              // Not the access key fields: those fall back to the worker's
              // own AWS_* env (a session token) when unset.
              credentialProvider: async () => ({
                accessKeyId: auth.accessKeyId,
                secretAccessKey: auth.secretAccessKey,
              }),
            }
      )(native.model)
    }
  }
}

// How an API-billed Claude Code or Codex turn reaches its model. `token` is
// what the sandbox proxy fills in for the CLI's placeholder on `baseUrl`'s
// host; `model` is what the CLI is told to run.
export type HarnessApiConnection = {
  token: string
  // Lor's AI Gateway route (Lor credits).
  gateway: boolean
  baseUrl: string
  model?: string
  // Claude Code on AWS Bedrock, signed in with a Bedrock API key.
  bedrock?: { region: string }
}

export function harnessApiConnection(
  harness: KeyHarness,
  funding: InferenceFunding | undefined,
  native: Awaited<ReturnType<typeof nativeInference>> | null
): HarnessApiConnection {
  const claude = harness === "claude_code"
  if (!native)
    return {
      token: env.AI_GATEWAY_API_KEY,
      gateway: true,
      baseUrl: `${(env.AI_GATEWAY_BASE_URL ?? "https://ai-gateway.vercel.sh/v1").replace(/\/v1\/?$/, "").replace(/\/$/, "")}/${claude ? "claude-code" : "codex/v1"}`,
      model: funding?.model,
    }
  const credential = native.credential
  const own = { gateway: false, model: native.model }
  if (claude && credential.provider === "anthropic")
    return {
      ...own,
      token: credential.apiKey,
      baseUrl: "https://api.anthropic.com",
    }
  if (claude && credential.provider === "amazon-bedrock") {
    if (credential.auth.method !== "api_key")
      throw new InferenceConfigError(BEDROCK_NEEDS_API_KEY)
    return {
      ...own,
      token: credential.auth.apiKey,
      baseUrl: `https://bedrock-runtime.${credential.region}.amazonaws.com`,
      bedrock: { region: credential.region },
    }
  }
  if (!claude && credential.provider === "openai")
    return {
      ...own,
      token: credential.apiKey,
      baseUrl: "https://api.openai.com/v1",
    }
  if (!claude && credential.provider === "azure")
    return {
      gateway: false,
      token: credential.apiKey,
      baseUrl: azureBaseUrl(credential.endpoint),
      // Azure takes the deployment's name as the request's model.
      model:
        credential.deployments.find((item) => item.model === native.model)
          ?.deployment ?? native.model,
    }
  throw new InferenceConfigError(
    `${claude ? "Claude Code" : "Codex"} can't run on ${KEY_PROVIDER_NAMES[credential.provider]}. Pick another payer in the agent's settings → Runs.`
  )
}
