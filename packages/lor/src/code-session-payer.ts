import { checkCredits } from "@repo/billing"
import { workspaceInferenceKeyRef } from "@repo/db/queries/inference"
import {
  getHarnessSettings,
  getPersonalHarnessSettings,
  HarnessAccountUnavailableError,
  hasPersonalAccount,
  planAccessFor,
  resolveHarnessAccount,
} from "@repo/db/queries/personal-accounts"
import type { HarnessAccountRoute } from "@repo/db/schema"
import {
  CODE_SESSION_HARNESSES,
  type CodeSessionHarness,
  HARNESS_LABELS,
  isCodeSessionHarness,
  isHarnessEnabled,
} from "@repo/utils/features"
import {
  harnessBillingProvider,
  KEY_PROVIDER_PAYERS,
} from "@repo/utils/inference"
import { harnessKeyUnusable } from "./byok"

// Who pays for a new code session and on which harness
// (reference/harness-accounts.md, "Code session payer"): the requester's own
// Claude Code or Codex plan once they allowed this agent to use it (decision
// 62), else the agent's Runs policy (its subscription accounts or a saved AI
// provider: an API key, AWS Bedrock for Claude Code, Azure OpenAI for
// Codex), else the requester is asked for their plan, else Lor credits
// through the AI Gateway, else a refusal. Never Pi.

export type CodeSessionPayer =
  | "requester"
  | "agent_subscription"
  | "workspace_key"
  | "lor_credits"

export type CodeSessionRoute = {
  harness: CodeSessionHarness
  route: HarnessAccountRoute
  payer: CodeSessionPayer
}

export const CODE_SESSIONS_UNCONFIGURED =
  "Code sessions aren't set up in this workspace, so none can start. Link a Claude Code or Codex account in Settings → Linked accounts, or ask an admin to set what this agent's code sessions run on (its settings → Runs: a subscription, a provider from Workspace settings → AI providers, or Lor credits)."

const CREDITS_EMPTY =
  "No code session can start: nobody's linked plan or workspace AI provider can pay for it, and the workspace is out of Lor credits. Link a Claude Code or Codex account in Settings → Linked accounts, set up a provider in Workspace settings → AI providers, or top up credits in Billing."

const PERSONAL_ONLY =
  "This code session must run on the asker's own plan, and they have no Claude Code or Codex account linked. Tell them to link one in Lor's Settings → Linked accounts, then ask again."

const NO_ACCOUNT_HERE =
  "No code session can start from here: it runs on the asker's own Claude Code or Codex plan, or on an account of this agent's own, and neither is set up. A person links a plan in Lor's Settings → Linked accounts (from Discord, after /lor connect-account) and asks again; an admin gives this agent an account in its settings → Runs."

const PERSONAL_OPTED_OUT =
  "This code session must run on the asker's own plan, and their Settings → Linked accounts say requests in this workspace use Lor's API billing instead. Tell them to pick Claude Code, Codex or Automatic there, then ask again."

export class CodeSessionUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CodeSessionUnavailableError"
  }
}

export type PlanProvider = "claude" | "chatgpt"

// The person who asked has a plan this session could run on and has not
// allowed this agent to use it (decision 62): they are asked, not charged.
export class PlanConsentNeededError extends Error {
  constructor(
    readonly userId: string,
    // Their linked plans it could run on, their preferred one first.
    readonly providers: PlanProvider[]
  ) {
    super(
      "The person who asked hasn't allowed this agent to use their own plan."
    )
    this.name = "PlanConsentNeededError"
  }
}

// What an agent reads while a person is asked for their plan.
export type PlanAsked = { waitingFor: string; note: string }

export const PLAN_NAMES: Record<PlanProvider, string> = {
  claude: "Claude Code",
  chatgpt: "Codex",
}

// The card's line, as the agent's: why it asks.
export const PLAN_ACCESS_CARD_TEXT =
  "I'd run this code session on your own plan, and you haven't said I can use it yet."

// What the agent reads once the card is up.
export function planAccessAsked(name: string, again: boolean): PlanAsked {
  return {
    waitingFor: name,
    note: `${name} hasn't allowed you to run code sessions on their own plan yet. ${again ? "The card asking them is already in the chat" : "A card asking them is now in the chat, with a line saying why"}: don't repeat what it says. Say in a short sentence that you'll start as soon as they allow it, then stop. When they allow it you're woken: call this again with the same task then. If they say not now, leave it until they ask again.`,
  }
}

export const PAYER_LABELS: Record<CodeSessionPayer, string> = {
  requester: "the plan of the person who asked",
  agent_subscription: "the agent's own subscription",
  workspace_key: "the workspace's API key",
  lor_credits: "Lor credits",
}

// Who pays a route, as an agent is told it: a workspace key by its
// provider's name ("the workspace's AWS Bedrock").
export function payerLabel(route: CodeSessionRoute) {
  const provider =
    route.payer === "workspace_key"
      ? harnessBillingProvider(route.harness, route.route.apiBilling)
      : null
  return provider
    ? `the workspace's ${KEY_PROVIDER_PAYERS[provider]}`
    : PAYER_LABELS[route.payer]
}

const providerOf = (harness: CodeSessionHarness) =>
  harness === "claude_code" ? ("claude" as const) : ("chatgpt" as const)

// The wanted harness alone, else the preferred one first, then the rest.
function harnessOrder(
  wanted: CodeSessionHarness | undefined,
  preferred: string | null | undefined
): CodeSessionHarness[] {
  const enabled = CODE_SESSION_HARNESSES.filter(isHarnessEnabled)
  if (wanted) return enabled.includes(wanted) ? [wanted] : []
  return isCodeSessionHarness(preferred) && enabled.includes(preferred)
    ? [preferred, ...enabled.filter((h) => h !== preferred)]
    : enabled
}

// The person's linked plans this session could run on, their preferred
// coding agent's first.
async function requesterPlans(
  workspaceId: string,
  userId: string,
  wanted: CodeSessionHarness | undefined
): Promise<PlanProvider[] | "opted_out"> {
  const personal = await getPersonalHarnessSettings(workspaceId, userId)
  if (personal.defaultHarness === "pi") return "opted_out"
  const plans: PlanProvider[] = []
  for (const harness of harnessOrder(wanted, personal.defaultHarness)) {
    const provider = providerOf(harness)
    if (await hasPersonalAccount(userId, provider)) plans.push(provider)
  }
  return plans
}

async function requesterRoute(
  workspaceId: string,
  userId: string,
  wanted: CodeSessionHarness | undefined,
  // The one plan they allowed this agent to use.
  only: PlanProvider | null
): Promise<CodeSessionRoute | "opted_out" | null> {
  const personal = await getPersonalHarnessSettings(workspaceId, userId)
  // "pi" in personal settings: the person chose not to spend their plan,
  // even when a coding agent is picked explicitly.
  if (personal.defaultHarness === "pi") return "opted_out"
  for (const harness of harnessOrder(wanted, personal.defaultHarness)) {
    const provider = providerOf(harness)
    if (only && provider !== only) continue
    if (!(await hasPersonalAccount(userId, provider))) continue
    // A plan at its usage limit throws: the work never moves to another
    // plan or payer (Jacob, 11-27).
    const route = await resolveHarnessAccount(
      { workspaceId, userId, agentId: null },
      provider
    )
    return { harness, route, payer: "requester" }
  }
  return null
}

export async function resolveCodeSessionPayer(args: {
  workspaceId: string
  // The agent whose Runs settings pay when nobody's plan does.
  agentId: string | null
  // A person who asked directly; null for Loops, events and check-ins,
  // which never spend a person's plan.
  requestUserId: string | null
  wanted?: CodeSessionHarness
  // Only the requester's own plan may pay (a session the agent joined).
  personalOnly?: boolean
  // Lor credits never pay (a Discord place): the requester's own plan or
  // the agent's own Runs accounts, else a refusal.
  noCredits?: boolean
  // An agent spends a person's plan only once they allowed that agent
  // (decision 62). "required" (the default): their plan pays only when
  // allowed, and when nothing of the agent's own can pay they are asked
  // (PlanConsentNeededError). "assumed": as if allowed, to list what a
  // session would run on. "declined": they said not now; never their plan.
  consent?: "required" | "assumed" | "declined"
}): Promise<CodeSessionRoute> {
  const { workspaceId, agentId, requestUserId, wanted } = args
  const consent = args.consent ?? "required"
  if (harnessOrder(wanted, null).length === 0)
    throw new CodeSessionUnavailableError(
      wanted
        ? `${HARNESS_LABELS[wanted]} is unavailable right now. Pick another coding agent.`
        : CODE_SESSIONS_UNCONFIGURED
    )

  let own: CodeSessionRoute | "opted_out" | null = null
  // Their plans to ask for, when they have not allowed this agent yet.
  let askFor: PlanProvider[] = []
  if (requestUserId && consent !== "declined") {
    // With no agent the session is the person's own: nothing to allow.
    const gated = agentId !== null && consent === "required"
    const allowed = gated ? await planAccessFor(requestUserId, agentId) : null
    if (!gated || allowed) {
      own = await requesterRoute(workspaceId, requestUserId, wanted, allowed)
      // The plan they allowed can't run the coding agent asked for: ask for
      // one of theirs that can (its Allow replaces the one remembered).
      if (own === null && allowed) {
        const plans = await requesterPlans(workspaceId, requestUserId, wanted)
        if (plans !== "opted_out")
          askFor = plans.filter((plan) => plan !== allowed)
      }
    } else {
      const plans = await requesterPlans(workspaceId, requestUserId, wanted)
      if (plans === "opted_out") own = "opted_out"
      else askFor = plans
    }
  }
  if (own && own !== "opted_out") return own
  if (args.personalOnly) {
    if (requestUserId && askFor.length > 0)
      throw new PlanConsentNeededError(requestUserId, askFor)
    throw new CodeSessionUnavailableError(
      own === "opted_out" ? PERSONAL_OPTED_OUT : PERSONAL_ONLY
    )
  }

  const settings = await getHarnessSettings({ agentId })
  const order = harnessOrder(wanted, settings.defaultHarness)
  const scope = { workspaceId, userId: null, agentId }
  for (const harness of order) {
    const provider = providerOf(harness)
    const claude = provider === "claude"
    const useSubscriptions = claude
      ? settings.claudeUseSubscriptions
      : settings.codexUseSubscriptions
    const billing = claude
      ? settings.claudeApiBilling
      : settings.codexApiBilling
    if (useSubscriptions && agentId) {
      try {
        const route = await resolveHarnessAccount(scope, provider)
        return { harness, route, payer: payerOfRoute(route) }
      } catch (err) {
        // Only "no account selected or connected" tries the next payer; a
        // usage limit or a DB failure must not move the session to credits.
        if (!(err instanceof HarnessAccountUnavailableError)) throw err
      }
    } else {
      // A saved provider that is gone, or that this coding agent can't use
      // (Bedrock on IAM access keys, an Azure OpenAI with no Responses API
      // deployment), moves on to the next payer.
      const keyProvider = harnessBillingProvider(harness, billing)
      const key = keyProvider
        ? await workspaceInferenceKeyRef(workspaceId, keyProvider)
        : null
      if (key && !harnessKeyUnusable(key.config))
        return {
          harness,
          route: {
            ...scope,
            provider,
            source: "api",
            accountId: null,
            apiBilling: billing,
          },
          payer: "workspace_key",
        }
    }
  }

  // Nothing of the agent's own can pay: the person who asked is asked for
  // their plan before Lor credits are spent.
  if (requestUserId && askFor.length > 0)
    throw new PlanConsentNeededError(requestUserId, askFor)
  if (args.noCredits) throw new CodeSessionUnavailableError(NO_ACCOUNT_HERE)
  const harness = order[0]
  if (!harness)
    throw new CodeSessionUnavailableError(CODE_SESSIONS_UNCONFIGURED)
  if (!(await checkCredits(workspaceId)).allowed)
    throw new CodeSessionUnavailableError(CREDITS_EMPTY)
  return {
    harness,
    route: {
      ...scope,
      provider: providerOf(harness),
      source: "api",
      accountId: null,
      apiBilling: "lor",
    },
    payer: "lor_credits",
  }
}

// What paid a route that was pinned before, for a session's follow-up.
export function payerOfRoute(route: HarnessAccountRoute): CodeSessionPayer {
  if (route.source === "subscription")
    return route.userId ? "requester" : "agent_subscription"
  return route.apiBilling && route.apiBilling !== "lor"
    ? "workspace_key"
    : "lor_credits"
}
