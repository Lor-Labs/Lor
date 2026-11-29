import type { Api, Model } from "@earendil-works/pi-ai"
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all"
import type { KeyProvider } from "@repo/utils/inference"
import { logger } from "./logger"

// Lor's model catalog. Lor-credit models are the AI Gateway's own live list
// (GET /v1/models, public), cached in memory and refreshed every 6 hours in
// each process: a model the Gateway adds is offered, one it drops is not.
// Pi's bundled catalog is the fallback when the Gateway can't be reached,
// and supplies call settings for Pi sessions (thinking maps, compat). Own-key
// providers list Pi's models, plus the Gateway's Gemini models for Vertex AI.
// Every model list and model check (pickers, isLorCreditModel, keyModels,
// the Pi runtime) reads it here, not getBuiltinModels.

export type CatalogProvider = "vercel-ai-gateway" | KeyProvider

const GATEWAY_PROVIDER = "vercel-ai-gateway"
const MODELS_URL = "https://ai-gateway.vercel.sh/v1/models"
const REFRESH_MS = 6 * 60 * 60 * 1000
const RETRY_MS = 5 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000
const MTOK = 1_000_000

// One entry of the Gateway's /v1/models list, as far as Lor reads it.
type GatewayRecord = {
  id: string
  name: string
  type?: string
  context_window?: number
  max_tokens?: number
  tags?: string[]
  modalities?: { input?: string[]; output?: string[] }
  pricing?: {
    input?: string
    output?: string
    input_cache_read?: string
    input_cache_write?: string
  }
}

const builtin = (provider: CatalogProvider): Model<Api>[] =>
  getBuiltinModels(provider)

const usd = (value: string | undefined) => {
  const n = Number(value)
  return value !== undefined && Number.isFinite(n) && n >= 0 ? n * MTOK : null
}

// Chat models that can call tools. Drops image, video, embedding, speech,
// realtime and reranking models, and batch-only ones that can't answer live.
function isChatRecord(record: GatewayRecord) {
  return (
    record.type === "language" &&
    !record.id.endsWith("-batch") &&
    (record.tags ?? []).includes("tool-use") &&
    (record.modalities?.output ?? ["text"]).includes("text")
  )
}

// A Pi catalog entry to copy transport settings from (api, baseUrl, compat,
// image limits): the newest one with image input, so Pi's format tracks the
// installed version.
function template(provider: CatalogProvider, match?: (id: string) => boolean) {
  const models = builtin(provider).filter(
    (model) => model.input.includes("image") && (!match || match(model.id))
  )
  return models.at(-1) ?? builtin(provider).at(-1) ?? null
}

function fromRecord(
  record: GatewayRecord,
  base: Model<Api>,
  id: string,
  maxTokens?: number
): Model<Api> | null {
  const input = usd(record.pricing?.input)
  const output = usd(record.pricing?.output)
  if (input === null || output === null || !record.context_window) return null
  const vision = (record.modalities?.input ?? []).includes("image")
  const { inputLimits, ...rest } = base
  return {
    ...rest,
    ...(vision && inputLimits ? { inputLimits } : {}),
    id,
    name: record.name,
    reasoning: (record.tags ?? []).includes("reasoning"),
    input: vision ? ["text", "image"] : ["text"],
    cost: {
      input,
      output,
      cacheRead: usd(record.pricing?.input_cache_read) ?? 0,
      cacheWrite: usd(record.pricing?.input_cache_write) ?? 0,
    },
    contextWindow: record.context_window,
    maxTokens: maxTokens ?? record.max_tokens ?? base.maxTokens,
  }
}

// Gateway models for Lor credits, and Gemini models for a workspace's own
// Vertex AI key (Vertex serves Gemini under the Gateway's id without
// "google/"; its output cap stays Pi's).
function convert(records: GatewayRecord[]) {
  const piGateway = new Map(
    builtin(GATEWAY_PROVIDER).map((model) => [model.id, model])
  )
  const gatewayBase = template(GATEWAY_PROVIDER)
  const vertexBase = template("google-vertex", (id) => id.startsWith("gemini"))
  const chat = records.filter(isChatRecord)
  const gateway = gatewayBase
    ? chat.flatMap((record) => {
        const model =
          piGateway.get(record.id) ?? fromRecord(record, gatewayBase, record.id)
        return model ? [model] : []
      })
    : []
  const vertex = vertexBase
    ? chat
        .filter((record) => record.id.startsWith("google/gemini"))
        .filter((record) => !record.id.endsWith("-fast"))
        .flatMap((record) => {
          const model = fromRecord(
            record,
            vertexBase,
            record.id.slice("google/".length),
            vertexBase.maxTokens
          )
          return model ? [model] : []
        })
    : []
  return { gateway, vertex }
}

let live: ReturnType<typeof convert> = { gateway: [], vertex: [] }
let loadedOnce = false
let expiresAt = 0
let loading: Promise<void> | null = null

async function refresh(): Promise<void> {
  try {
    const res = await fetch(MODELS_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as { data?: unknown }
    const records = (Array.isArray(body.data) ? body.data : []).filter(
      (item): item is GatewayRecord =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as GatewayRecord).id === "string" &&
        typeof (item as GatewayRecord).name === "string"
    )
    const converted = convert(records)
    // An empty list means the response changed shape, not that the Gateway
    // serves nothing: keep the last list.
    if (converted.gateway.length === 0)
      throw new Error("No chat models in the AI Gateway list")
    live = converted
    loadedOnce = true
    expiresAt = Date.now() + REFRESH_MS
  } catch (err) {
    // The last list (or the static catalog) keeps serving until a retry.
    expiresAt = Date.now() + RETRY_MS
    logger.warn({ err }, "AI Gateway model list failed to load")
  }
}

function refreshIfStale(): Promise<void> | null {
  if (Date.now() < expiresAt) return null
  loading ??= refresh().finally(() => {
    loading = null
  })
  return loading
}

// Waits for the first live load (bounded by the fetch timeout); later
// refreshes run in the background. Call before checking a picked model.
export async function loadModelCatalog(): Promise<void> {
  const pending = refreshIfStale()
  if (!loadedOnce && pending) await pending
}

function merge(...lists: Model<Api>[][]): Model<Api>[] {
  const seen = new Set<string>()
  return lists.flat().filter((model) => {
    if (seen.has(model.id)) return false
    seen.add(model.id)
    return true
  })
}

// The chat models a provider offers now. Sync: reads the last loaded list
// and starts a refresh when it is stale.
export function catalogModels(provider: CatalogProvider): Model<Api>[] {
  void refreshIfStale()
  if (provider === GATEWAY_PROVIDER)
    return loadedOnce ? live.gateway : builtin(provider)
  if (provider === "google-vertex") return merge(builtin(provider), live.vertex)
  return builtin(provider)
}

// One model's settings, falling back to Pi's catalog for a model no longer
// offered (a configured fallback model, a turn already under way).
export function catalogModel(provider: CatalogProvider, id: string) {
  const find = (models: Model<Api>[]) => models.find((model) => model.id === id)
  return find(catalogModels(provider)) ?? find(builtin(provider))
}

// Whether the Gateway offers the model, so a pick runs on it rather than on
// Lor's default model.
export async function inGatewayCatalog(id: string): Promise<boolean> {
  await loadModelCatalog()
  return catalogModels(GATEWAY_PROVIDER).some((model) => model.id === id)
}
