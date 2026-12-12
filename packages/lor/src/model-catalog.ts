import type { Api, Model } from "@earendil-works/pi-ai"
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models"
import { assertHostedHarness } from "@repo/db/queries/beta-access"
import { workspaceInferenceKeys } from "@repo/db/queries/inference"
import {
  hasPersonalAccount,
  resolveHarnessAccount,
} from "@repo/db/queries/personal-accounts"
import type { HarnessAccountRoute } from "@repo/db/schema"
import { assertHarnessEnabled } from "@repo/utils/features"
import {
  HARNESS_KEY_PROVIDERS,
  harnessBillingProvider,
  harnessKeyProblem,
  type InferenceKeyConfig,
  type KeyHarness,
  type KeyProvider,
  keyModelId,
} from "@repo/utils/inference"
import {
  bedrockGeoRank,
  CLAUDE_API_DEFAULT_MODEL,
  harnessKeyDefaultModel,
  harnessKeyModels,
  keyModels as savedKeyModels,
} from "./byok"
import { chatgptModels } from "./chatgpt-account"
import { claudeModels, startingClaudeModels } from "./claude-account"
import { harnessModels } from "./harness-models"
import { catalogModels, loadModelCatalog } from "./live-models"
import { LOR_FALLBACK_MODELS, LOR_MODEL } from "./models"
import { isClaudeEffort } from "./session-core/claude-runtime"
import {
  CODEX_DEFAULT_MODEL,
  isCodexEffort,
} from "./session-core/codex-runtime"

// What a session's composer offers for its harness: each model the harness
// can run, the effort levels that model takes and whether it has fast mode.
// Read from the harness's own catalog, so no per-model list is kept here.

export type AgentModelOption = {
  // What a message sends as its model.
  id: string
  name: string
  // The harness's own line about the model (Claude Code has one).
  description: string | null
  // The exact model an alias ("opus") runs, when the harness says.
  resolvedModel: string | null
  // The vendor, to group a long list ("anthropic", "openai"); null in a
  // harness with one vendor.
  provider: string | null
  // The workspace's own AI provider that pays for this model; null: Lor
  // credits, or the person's subscription.
  keyProvider: KeyProvider | null
  // Effort levels the model takes, lowest first; empty: none to pick.
  efforts: string[]
  // Fast mode is for subscription harnesses only.
  fast: boolean
}

export type AgentModelCatalog = {
  models: AgentModelOption[]
  defaultModel: string
  // Used when the model takes it; null: the harness's own default.
  defaultEffort: string | null
}

export type CatalogHarness = "pi" | "claude_code" | "codex"

const GATEWAY_PROVIDER = "vercel-ai-gateway"

// Pi's catalog types image-output (Nano Banana: "gemini-3.1-flash-lite-image"),
// realtime-audio and similar models as chat, but they can't run an agent
// turn, so model pickers leave them out.
const NON_TEXT_MODEL =
  /(^|[-./])(image|imagen|realtime|audio|tts|transcribe|embed|embedding)([-.]|$)/i

export const isTextChatModel = (id: string) => !NON_TEXT_MODEL.test(id)

// A model Lor can run on its own credits: what a channel's agent may pick.
// Includes models the live Gateway refresh found. Batch-only models can't
// answer live.
export async function isLorCreditModel(id: string): Promise<boolean> {
  await loadModelCatalog()
  return (
    !id.endsWith("-batch") &&
    isTextChatModel(id) &&
    catalogModels(GATEWAY_PROVIDER).some((model) => model.id === id)
  )
}

const piEfforts = (levels: string[]) => (levels.length > 1 ? levels : [])

const azureDeployment = (config: InferenceKeyConfig, model: string) =>
  config.provider === "azure"
    ? `Deployment ${config.deployments.find((item) => item.model === model)?.deployment ?? model}`
    : null

// Lor's own agent: each AI provider the workspace set up lists the native
// models it can run (Azure its deployments, Bedrock its region's); then
// every chat model in Lor's AI Gateway
// catalog (Pi's, plus the live Gateway list) on Lor credits. A model can appear on
// both, so the person picks who pays. Lor's main model and its fallbacks
// lead the Gateway list. Its "-fast" models are fast mode, which Lor's agent
// doesn't offer.
function lorCatalog(keys: InferenceKeyConfig[]): AgentModelCatalog {
  const pinned = [LOR_MODEL, ...LOR_FALLBACK_MODELS]
  const rank = (id: string) => {
    const at = pinned.indexOf(id)
    return at === -1 ? pinned.length : at
  }
  const keyModels = keys.flatMap((config) =>
    savedKeyModels(config)
      .filter((model) => isTextChatModel(model.id))
      .map((model) => ({
        id: keyModelId(config.provider, model.id),
        name: model.name,
        description: azureDeployment(config, model.id),
        resolvedModel: null,
        provider: config.provider,
        keyProvider: config.provider,
        efforts: piEfforts(getSupportedThinkingLevels(model)),
        fast: false,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  )
  const lorModels = catalogModels(GATEWAY_PROVIDER)
    .filter((model) => !model.id.endsWith("-fast") && isTextChatModel(model.id))
    .map((model) => ({
      id: model.id,
      name: model.name,
      description: null,
      resolvedModel: null,
      provider: model.id.split("/")[0] ?? null,
      keyProvider: null,
      efforts: piEfforts(getSupportedThinkingLevels(model)),
      fast: false,
    }))
    .sort(
      (a, b) =>
        rank(a.id) - rank(b.id) ||
        (a.provider ?? "").localeCompare(b.provider ?? "") ||
        a.name.localeCompare(b.name)
    )
  return {
    models: [...keyModels, ...lorModels],
    defaultModel: LOR_MODEL,
    defaultEffort: "high",
  }
}

// With no Claude account connected, or Anthropic unreachable: Claude Code's
// model aliases, with no effort or fast choice.
const CLAUDE_CODE_ALIASES = [
  ["opus", "Opus"],
  ["sonnet", "Sonnet"],
  ["haiku", "Haiku"],
  ["fable", "Fable"],
] as const

// Until any Codex turn reports its own model/list, the models Codex sessions
// offered.
const CODEX_MODELS = [
  ["gpt-6.3-astra", "GPT-6.3 Astra"],
  ["gpt-6.2-sol", "GPT-6.2 Sol"],
  ["gpt-6.2-astra", "GPT-6.2 Astra"],
  ["gpt-6.1-sol", "GPT-6.1 Sol"],
  ["gpt-6-luna", "GPT-6 Luna"],
] as const

function namedOnly(
  list: readonly (readonly [string, string])[]
): AgentModelOption[] {
  return list.map(([id, name]) => ({
    id,
    name,
    description: null,
    resolvedModel: null,
    provider: null,
    keyProvider: null,
    efforts: [],
    fast: false,
  }))
}

// The picker's order for Claude's model lines, by the name's first word
// ("Opus (1M context)" is Opus); other names ("Default") after them.
const CLAUDE_LINE_ORDER = ["fable", "opus", "sonnet", "haiku"]
const claudeLine = (name: string) => name.split(" ")[0]?.toLowerCase() ?? ""
const claudeLineRank = (name: string) => {
  const at = CLAUDE_LINE_ORDER.indexOf(claudeLine(name))
  return at === -1 ? CLAUDE_LINE_ORDER.length : at
}

// Claude Code: the list the person's own Claude Code reported on their last
// turn, with its effort levels and fast mode per model; before a first turn,
// the starting list from Anthropic. Opus is the default in both.
async function claudeCodeCatalog(
  // Null: a workspace account an agent uses.
  userId: string | null,
  accountId?: string,
  workspaceId?: string
): Promise<AgentModelCatalog> {
  const reported =
    (await claudeModels(userId, accountId, workspaceId)) ??
    (userId ? await startingClaudeModels(userId, accountId) : null)
  const models = (
    reported
      ? reported.map((model) => ({
          id: model.value,
          name: model.displayName,
          description: model.description ?? null,
          resolvedModel: model.resolvedModel ?? null,
          provider: null,
          keyProvider: null,
          efforts: model.supportedEffortLevels,
          fast: model.supportsFastMode,
        }))
      : namedOnly(CLAUDE_CODE_ALIASES)
  ).sort((a, b) => claudeLineRank(a.name) - claudeLineRank(b.name))
  const opus =
    models.find((model) => model.id === "opus") ??
    models.find((model) => claudeLine(model.name) === "opus")
  return {
    models,
    defaultModel: opus?.id ?? models[0]?.id ?? "opus",
    defaultEffort: null,
  }
}

// Codex: the list the person's own Codex gave on their last turn (their
// ChatGPT plan decides it), or anyone's before that, with the efforts the
// adapter can pass. "Default" effort leaves it to Codex's own per model.
async function codexCatalog(
  userId: string | null,
  accountId?: string,
  workspaceId?: string
): Promise<AgentModelCatalog> {
  const served =
    (await chatgptModels(userId, accountId, workspaceId)) ??
    (await harnessModels("codex")) ??
    []
  const models =
    served.length > 0
      ? served.map((model) => ({
          id: model.value,
          name: model.displayName,
          description: model.description ?? null,
          resolvedModel: null,
          provider: null,
          keyProvider: null,
          efforts: model.supportedEffortLevels.filter(isCodexEffort),
          fast: false,
        }))
      : namedOnly(CODEX_MODELS)
  const defaultModel = [
    served.find((model) => model.isDefault)?.value,
    CODEX_DEFAULT_MODEL,
  ].find((id) => id && models.some((model) => model.id === id))
  return {
    models,
    defaultModel: defaultModel ?? models[0]?.id ?? CODEX_DEFAULT_MODEL,
    defaultEffort: null,
  }
}

// How many versions of each Claude line a coding agent's picker offers.
const CLAUDE_VERSIONS_OFFERED = 2

// "Claude Opus 5.5 (US)" and "AU Anthropic Claude Opus 4.6" are "Opus 5.5"
// and "Opus 4.6": the picker's group already names the provider.
const claudeName = (name: string) =>
  name.replace(/^.*\bClaude\s+/, "").replace(/\s*\([^)]*\)\s*$/, "")

type OfferedModel = { model: Model<Api>; name: string }

// A Claude provider's models as a coding agent's picker lists them, short
// like Claude Code's own list: each line's newest versions, once each (the
// alias, not its dated snapshot; on Bedrock the region's nearest geography),
// Fable to Haiku. The provider still runs every model it has.
function offeredClaudeModels(config: InferenceKeyConfig): OfferedModel[] {
  const rank = (id: string) =>
    config.provider === "amazon-bedrock" ? bedrockGeoRank(config.region, id) : 0
  const byName = new Map<string, OfferedModel>()
  for (const model of harnessKeyModels(config)) {
    const name = claudeName(model.name)
    const kept = byName.get(name)?.model.id
    if (
      !kept ||
      rank(model.id) < rank(kept) ||
      (rank(model.id) === rank(kept) && model.id.length < kept.length)
    )
      byName.set(name, { model, name })
  }
  const versions = new Map<string, number>()
  return [...byName.values()]
    .sort(
      (a, b) =>
        claudeLineRank(a.name) - claudeLineRank(b.name) ||
        b.name.localeCompare(a.name, undefined, { numeric: true })
    )
    .filter(({ name }) => {
      const count = (versions.get(claudeLine(name)) ?? 0) + 1
      versions.set(claudeLine(name), count)
      return count <= CLAUDE_VERSIONS_OFFERED
    })
}

type CodexOwnModel = { value: string; displayName: string }

// An OpenAI key runs every Responses model; the picker offers the ones Codex
// itself lists, by Codex's names. Azure offers its deployments.
function offeredCodexModels(
  config: InferenceKeyConfig,
  own: readonly CodexOwnModel[]
): OfferedModel[] {
  const runnable = harnessKeyModels(config)
  const all = runnable.map((model) => ({ model, name: model.name }))
  if (config.provider !== "openai") return all
  const listed = own.flatMap(({ value, displayName }) => {
    const model = runnable.find((item) => item.id === value)
    return model ? [{ model, name: displayName }] : []
  })
  return listed.length > 0 ? listed : all
}

// A coding agent's models on the workspace's own AI providers (LOR-190):
// Claude Code on an Anthropic key or AWS Bedrock, Codex on an OpenAI key or
// Azure OpenAI. Picking one makes the workspace's provider pay for the turn
// instead of the sender's plan. Efforts are the ones both the model and the
// coding agent name. Null: no saved provider can run it.
export function harnessKeyOptions(
  harness: KeyHarness,
  saved: InferenceKeyConfig[],
  codexOwn: readonly CodexOwnModel[]
): AgentModelCatalog | null {
  const providers: readonly KeyProvider[] = HARNESS_KEY_PROVIDERS[harness]
  const configs = saved
    .filter(
      (config) =>
        providers.includes(config.provider) && !harnessKeyProblem(config)
    )
    .sort(
      (a, b) => providers.indexOf(a.provider) - providers.indexOf(b.provider)
    )
  const takesEffort = harness === "claude_code" ? isClaudeEffort : isCodexEffort
  const models = configs.flatMap((config) =>
    (harness === "claude_code"
      ? offeredClaudeModels(config)
      : offeredCodexModels(config, codexOwn)
    )
      .filter(({ model }) => isTextChatModel(model.id))
      .map(({ model, name }) => ({
        id: keyModelId(config.provider, model.id),
        name,
        description: azureDeployment(config, model.id),
        // The provider's own ID, shown beside the short name.
        resolvedModel: model.id,
        provider: config.provider,
        keyProvider: config.provider,
        efforts: getSupportedThinkingLevels(model).filter((level) =>
          takesEffort(level)
        ),
        fast: false,
      }))
  )
  const fallback =
    harness === "claude_code" ? CLAUDE_API_DEFAULT_MODEL : CODEX_DEFAULT_MODEL
  const defaultModel = configs
    .map((config) => {
      const model = harnessKeyDefaultModel(config, fallback)
      return model ? keyModelId(config.provider, model) : null
    })
    .find((id) => id && models.some((model) => model.id === id))
  const first = defaultModel ?? models[0]?.id
  return first ? { models, defaultModel: first, defaultEffort: null } : null
}

async function harnessKeyCatalog(
  harness: KeyHarness,
  workspaceId: string,
  // Only this provider's models, for a route already pinned to it.
  only?: KeyProvider
) {
  const [keys, own] = await Promise.all([
    workspaceInferenceKeys(workspaceId),
    harness === "codex" ? harnessModels("codex") : null,
  ])
  return harnessKeyOptions(
    harness,
    keys
      .map((key) => key.config)
      .filter((config) => !only || config.provider === only),
    own?.length
      ? own
      : CODEX_MODELS.map(([value, displayName]) => ({ value, displayName }))
  )
}

// A session's composer: the person's own plan's models, then the models the
// workspace's providers pay for. With no plan linked, only the latter, so
// the default is one that can run.
export async function agentModelCatalog(
  harness: CatalogHarness,
  userId: string,
  workspaceId: string
): Promise<AgentModelCatalog> {
  assertHarnessEnabled(harness)
  assertHostedHarness(harness)
  if (harness === "claude_code" || harness === "codex") {
    const provider = harness === "claude_code" ? "claude" : "chatgpt"
    const [route, linked, keyed] = await Promise.all([
      resolveHarnessAccount({ workspaceId, userId }, provider).catch(
        () => null
      ),
      hasPersonalAccount(userId, provider),
      harnessKeyCatalog(harness, workspaceId),
    ])
    if (keyed && !linked) return keyed
    const own = await (harness === "claude_code"
      ? claudeCodeCatalog(userId, route?.accountId ?? undefined)
      : codexCatalog(userId, route?.accountId ?? undefined))
    return keyed ? { ...own, models: [...own.models, ...keyed.models] } : own
  }
  const [keys] = await Promise.all([
    workspaceInferenceKeys(workspaceId),
    loadModelCatalog(),
  ])
  return lorCatalog(keys.map((key) => key.config))
}

// What a session an agent starts can run, for whoever pays: the asker's own
// plan, the agent's workspace accounts, a saved AI provider's models, or Lor
// credits (Claude Code's aliases and Codex's list). Lor's own agent: Lor's
// models and the workspace's keys.
export async function sessionModelCatalog(
  harness: CatalogHarness,
  route: HarnessAccountRoute | undefined,
  workspaceId: string
): Promise<AgentModelCatalog> {
  if (harness === "pi") {
    const [keys] = await Promise.all([
      workspaceInferenceKeys(workspaceId),
      loadModelCatalog(),
    ])
    return lorCatalog(keys.map((key) => key.config))
  }
  // A route pinned to a saved provider runs that provider's models only.
  const keyProvider =
    route?.source === "api"
      ? harnessBillingProvider(harness, route.apiBilling)
      : null
  const keyed = keyProvider
    ? await harnessKeyCatalog(harness, workspaceId, keyProvider)
    : null
  if (keyed) return keyed
  const accountId =
    route?.source === "subscription"
      ? (route.accountId ?? undefined)
      : undefined
  const userId = route?.userId ?? null
  return harness === "claude_code"
    ? claudeCodeCatalog(userId, accountId, workspaceId)
    : codexCatalog(userId, accountId, workspaceId)
}
