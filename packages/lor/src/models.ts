import { createGateway } from "@ai-sdk/gateway"
import { LOR_EMBED_DIMENSIONS } from "@repo/db/constants"
import { env } from "@repo/env/server"
import { type LanguageModel, wrapLanguageModel } from "ai"
import { providerToolLimitsMiddleware } from "./provider-tool-limits"

function parseList(value: string): string[] {
  return value
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean)
}

function createTransport(options: { baseURL?: string; apiKey: string }) {
  return createGateway({
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    apiKey: options.apiKey,
  })
}

if (env.LOR_EMBED_DIMENSIONS !== LOR_EMBED_DIMENSIONS) {
  throw new Error(
    `LOR_EMBED_DIMENSIONS=${env.LOR_EMBED_DIMENSIONS} does not match the compiled database schema (${LOR_EMBED_DIMENSIONS}); change the schema and re-embed before changing dimensions`
  )
}

// The one resolved configuration boundary for every Lor model role and
// transport concern. Keep it private so credentials cannot be imported or
// accidentally logged by consumers.
const modelConfig = {
  gateway: {
    baseURL: env.AI_GATEWAY_BASE_URL,
    apiKey: env.AI_GATEWAY_API_KEY,
  },
  main: {
    id: env.LOR_MODEL,
    fallbacks: parseList(env.LOR_MODEL_FALLBACKS),
    providerOrder: parseList(env.LOR_MODEL_PROVIDER_ORDER),
  },
  small: {
    id: env.LOR_SMALL_MODEL,
    fallbacks: parseList(env.LOR_SMALL_MODEL_FALLBACKS),
  },
  embedding: {
    id: env.LOR_EMBED_MODEL,
    dimensions: LOR_EMBED_DIMENSIONS,
  },
  rerank: {
    id: env.LOR_RERANK_MODEL,
    enabled: env.LOR_RERANK_ENABLED,
    minScore: env.LOR_RERANK_MIN_SCORE,
  },
} as const

const gatewayTransport = createTransport(modelConfig.gateway)

// Backwards-compatible ids for logging and consumers that display the
// requested model. Calls use the resolved model objects below.
export const LOR_MODEL = modelConfig.main.id
export const LOR_FALLBACK_MODELS = modelConfig.main.fallbacks
export const LOR_SMALL_MODEL = modelConfig.small.id
export const LOR_SMALL_FALLBACK_MODELS = modelConfig.small.fallbacks
export const LOR_EMBED_MODEL = modelConfig.embedding.id
export const LOR_EMBED_DIM = modelConfig.embedding.dimensions

export const lorModel = gatewayTransport.languageModel(LOR_MODEL)
export const lorSmallModel = gatewayTransport.languageModel(LOR_SMALL_MODEL)
// For eval scripts that compare models on one task; production code uses
// the role models above.
export const lorGatewayModel = (id: string) =>
  gatewayTransport.languageModel(id)

// Notification hooks swallow errors. Guard the transport so every retry and
// subsequent step rechecks permission before sending a provider request.
// Every tool-bearing call passes here, so per-provider tool fixes (Gemini
// $ref loops, no Anthropic or OpenAI strict tools) apply here too.
export function withInferenceGuard(
  model: LanguageModel,
  assertCanInfer?: () => Promise<void>
): LanguageModel {
  const base = typeof model === "string" ? lorGatewayModel(model) : model
  if (!assertCanInfer)
    return wrapLanguageModel({
      model: base,
      middleware: providerToolLimitsMiddleware,
    })
  return wrapLanguageModel({
    model: base,
    middleware: [
      {
        specificationVersion: "v4",
        async wrapGenerate({ doGenerate }) {
          await assertCanInfer()
          return doGenerate()
        },
        async wrapStream({ doStream }) {
          await assertCanInfer()
          return doStream()
        },
      },
      providerToolLimitsMiddleware,
    ],
  })
}
export const lorEmbeddingModel =
  gatewayTransport.textEmbeddingModel(LOR_EMBED_MODEL)

export const LOR_RERANK_MODEL = modelConfig.rerank.id
export const LOR_RERANK_ENABLED = modelConfig.rerank.enabled
export const LOR_RERANK_MIN_SCORE = modelConfig.rerank.minScore
export const lorRerankModel = gatewayTransport.rerankingModel(LOR_RERANK_MODEL)

// Pin the decision model: a version change requires classifier calibration.
export const LOR_SANDBOX_CLASSIFIER_MODEL = "typesafe-ai/jev-1.13.0"
export const lorSandboxClassifierModel = gatewayTransport.decisionModel(
  LOR_SANDBOX_CLASSIFIER_MODEL
)

// Is a chat message that names no agent meant for one? (inbox-address.ts).
// Pinned like the sandbox classifier: its threshold was sampled on this
// version.
export const LOR_INBOX_CLASSIFIER_MODEL = "typesafe-ai/jev-1.13.0"
export const lorInboxClassifierModel = gatewayTransport.decisionModel(
  LOR_INBOX_CLASSIFIER_MODEL
)

export const mainGatewayOptions = {
  caching: "auto" as const,
  models: LOR_FALLBACK_MODELS,
  order: modelConfig.main.providerOrder,
}

export const smallGatewayOptions = {
  models: LOR_SMALL_FALLBACK_MODELS,
}

// Explicit credentials for the Pi harness. Without a record, Pi reads every
// *_API_KEY in the worker environment (reference/planned/pi-harness-runbook.md §4.9).
export function piGatewayAuth(): Record<string, string> {
  return {
    AI_GATEWAY_API_KEY: modelConfig.gateway.apiKey,
    ...(modelConfig.gateway.baseURL
      ? { AI_GATEWAY_BASE_URL: modelConfig.gateway.baseURL }
      : {}),
  }
}
