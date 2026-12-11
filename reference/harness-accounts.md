# Harness accounts and autonomous billing

Implemented 2026-11-22. Requires the schema update before deployment.

Changed 2026-11-24 (`agents-and-chats.md`, decisions 7 and 16): the
autonomous settings are each agent's own (`agent_harness_settings`), edited in
the agent's dialog under Runs. The workspace's Autonomous runs section and
`workspace_harness_settings` are gone, and a person with no plan of their own
now falls to the agent's settings.

Changed 2026-11-27 (`agents-and-chats.md`, decision 54): subscriptions pay
only for coding sessions. An agent's own turns, memory pass and write-back
run on its model (Lor credits or a provider key); a person's plan no longer
pays for the agent's turns they ask for, only for coding sessions they ask
for. The agent's Runs tab sets what the coding sessions it starts with
nobody asking run on, and their default; the agent can pick another coding
agent, model and the other session settings per session. Where this doc
says a direct channel request or channel inference uses a subscription, read
"a coding session". Runs that pinned a subscription before keep it to finish.

Changed 2026-11-28: one resolver picks every new code session's harness and
payer, and a new code session never runs on Pi (see "Code session payer").

Changed 2026-11-30 (LOR-190): Claude Code also runs on the workspace's AWS
Bedrock and Codex on its Azure OpenAI, from an agent's Runs tab or from a
session's model pick (see "Cloud providers for coding agents"). Built, not
tried against a live provider. No schema change.

## Code session payer

`resolveCodeSessionPayer` (`packages/lor/src/code-session-payer.ts`) decides
the harness and payer of each new code session and of an agent's follow-ups
in one, in this order:

1. **The requester's own plan, once they allowed this agent** (decision 62,
   2026-12-09, built, not run live, needs `db:push`): an agent spends a
   person's plan only with a row for the two of them in `agent_plan_access`,
   on the plan it names. Without one this step is skipped, and when step 2
   finds nothing the resolver throws `PlanConsentNeededError`: the worker
   posts the plan access card in the chat (`askPlan`, `Embed.planAccess`),
   `start_session` returns that it is waiting, and the person's Allow
   (`POST /v1/personal-accounts/plan-access/answer`) saves the row and wakes
   the agent to start again. After a "not now", until the person asks again (12 hours at most), it goes on to step
   3. A session a person starts themselves (no agent) is not gated. For a
   direct request only: the person's
   preferred agent (Settings → Linked accounts), then the other coding agent,
   using the first one they linked an account for, in their account order and
   fallback. A personal preference of "Lor · API billing" (`pi`) or no linked
   account moves on. A plan at its usage limit refuses; the work never moves
   to another plan or payer.
2. **The agent's Runs policy.** Its subscription accounts when an admin chose
   subscription billing, else the saved AI provider the agent bills that
   coding agent to (its API key, AWS Bedrock for Claude Code, Azure OpenAI
   for Codex), when that provider exists and the coding agent can use it.
3. **Lor credits.** The real Claude Code or Codex harness with inference
   through the AI Gateway (`apiBilling: "lor"`), when `checkCredits` allows.
4. **Refusal.** An error that says what to set up (Linked accounts, the
   agent's Runs, AI providers or credits). `start_session` returns it for the
   agent to pass on verbatim.

Loops, connector events, check-ins and Act sessions have no requester and start
at step 2. A Discord place never reaches step 3 (2026-12-09, Jacob; it was
step 1 or a refusal before): a linked person's own plan, else the agent's own
Runs accounts, so an agent that was given an account starts sessions there
with nobody asking (an alert, a check-in) or for a person with no plan; with
neither, a refusal (`noCredits`). Not run against a live Discord server.
`start_session` without a repo lists each coding agent with who would pay, marks
the one the resolver would pick as the default, and returns `unavailable` when
nothing can pay. Its `runsOn` names the harness and payer it started on.

Pi is not a code-session harness (decision 34): `CODE_SESSION_HARNESSES` in
`packages/utils/src/features.ts`. `createSession` refuses a new code session on
any other harness (forks keep their source's). Realtime's `codeStartFor`
refuses it from clients, and the agent Runs API no longer accepts `pi` as
a default. A saved `pi` default reads as "no preference". Existing Pi sessions,
chat-mode Act sessions and voice-channel Loop sessions keep running on Pi.

Requester attribution (`channelRequestUserId`): a channel turn's trigger
from a person who mentioned the agent, replied to it, posted top-level, or
whom the inbox classifier read as meant for it (`agent_inbox.inferred`) is the
requester, whether or not they linked a plan. Thread chatter the agent only
overhears, bots and automation are not.

## Cloud providers for coding agents

LOR-190, 2026-11-30. Scope decided by Jacob: AWS Bedrock for Claude Code and
Azure OpenAI for Codex. Not built: Claude on Azure (Microsoft Foundry),
Vertex AI, Bedrock for Codex, and an OpenCode harness (LOR-196, backlog).

`HARNESS_KEY_PROVIDERS` (`packages/utils/src/inference.ts`) lists what each
coding agent can run on: Claude Code on `anthropic` or `amazon-bedrock`, Codex
on `openai` or `azure`. Two things choose one:

- **An agent's Runs tab.** `agent_harness_settings.claude_api_billing` and
  `codex_api_billing` hold `lor`, `byok` (the plain API key) or the provider's
  ID (`amazon-bedrock`, `azure`). They are plain text columns, so the new
  values need no `db:push`. The run's pinned route carries the same value
  (`HarnessAccountRoute.apiBilling`). Each coding agent has three payer
  cards: Lor credits, the workspace's own AI provider, an agent subscription.
  The provider card (`ProviderPayer` in `agent-runs.tsx`) offers only saved
  providers that can run the coding agent (`keyProviders` in the AI accounts
  response): it is that provider's card when one is set up, has a switch
  when several are, and opens AI providers when none is.
- **A session's model pick.** The composer lists each usable saved provider's
  models after the person's own plan's (`agentModelCatalog`), with IDs like
  `key:amazon-bedrock/us.anthropic.claude-opus-5-5`. The pick decides the
  payer: realtime lets such a message start or drive a session with no linked
  plan (`harnessKeyPickPays`), and the worker routes the turn to the
  workspace's provider instead of the sender's plan (`harnessKeyPick` in
  `lor-respond.ts`). A person with no linked plan is offered only these
  models. A pinned route (a retry, a paused turn, a session an agent started)
  still wins over the pick. The picker groups models by who pays, "Your
  Claude plan" then "Team AWS Bedrock" (`sessionPayerLabel`), and keeps each
  provider's list short (`harnessKeyOptions` in `model-catalog.ts`): a Claude
  provider lists each line's two newest versions once (the alias, not its
  dated snapshot; on Bedrock the region's nearest geography), an OpenAI key
  the models Codex itself lists, Azure its deployments. A provider still
  runs any model it has when the turn names it.

How each runs (`harnessApiFunding` and `harnessApiConnection` in
`packages/lor/src/byok.ts`):

- **Claude Code on Bedrock.** `CLAUDE_CODE_USE_BEDROCK=1`, `AWS_REGION` and
  `AWS_BEARER_TOKEN_BEDROCK` set to the placeholder; the sandbox proxy fills
  the Bedrock API key in on `bedrock-runtime.<region>.amazonaws.com`. Only a
  Bedrock API key works: an IAM access key signs requests in-process, which
  the proxy cannot do, so that setup is refused with a message
  (`harnessKeyProblem`). Models are the region's Claude inference profiles.
  Other Claude Code routes blank the Bedrock switch, because a turn after a
  paused one runs in the paused turn's bridge process and inherits its env.
- **Codex on Azure OpenAI.** The adapter's custom Responses provider with the
  resource's `/openai/v1` base URL and the deployment's name as the model.
  Only deployments of Responses API models are offered.

A provider with no model its coding agent can run (an Azure OpenAI with no
deployment of a Responses API model) counts as unusable, like Bedrock on an
IAM access key (`harnessKeyUnusable` in `byok.ts`): the Runs tab does not
offer it and refuses to save it, and the code session payer skips it for the
next payer. The key is read as it is now, so a later edit is covered.

A key-paid turn is billed like Lor's own agent on a workspace key: the
platform fee on the pinned catalog model's list price, from the shared pool.

Owed before relying on it: a live turn on each provider (the proxy filling
the key in on AWS and Azure hosts, Bedrock's event stream through the proxy,
Codex with a deployment name it has no built-in metadata for), and a switch
of payer mid-session in both directions.

## Settings

- **Settings → Linked accounts** connects multiple named Claude Code and Codex
  accounts. Personal accounts belong to the person across their workspaces.
  A workspace picker selects which workspace's preferences are being edited. Drag each
  provider's accounts into priority order; the first is the default and the
  rest are tried in that order when automatic fallback is on. Keyboard users
  can pick up a handle with Space, move with arrow keys and drop with Space.
  Each member has independent orders, fallback and preferred-agent settings
  in each workspace. Disconnecting an account removes it everywhere.
- The personal preferred agent applies to direct channel requests. Automatic
  selection uses a linked Claude Code account first, then Codex if Claude is
  not linked, and API billing if neither is linked. It does not switch
  providers after a usage limit. Coding sessions retain their own harness.
- **An agent's dialog → Runs** requires `billing:manage` to edit, except the
  model, which takes `channel:update`. It selects what the agent runs on for
  its own turns and the sessions it starts (Lor, Claude Code or Codex), its
  model, and separate Claude Code/Codex billing choices. API billing defaults
  to Lor credits; workspace providers (API keys, AWS Bedrock, Azure OpenAI)
  are configured in AI providers, and a model one of them pays for can be the
  agent's model.
- Accounts connected for agents belong to one workspace, and each agent picks
  its own. Linking one does not enable it: an admin explicitly selects
  subscription billing on an agent. Provider terms still apply; a connected
  subscription does not establish permission to automate it.

## Routing

A person's direct channel requests and Claude Code or Codex session turns use
that person's ordered account pool. A person with no account linked has no
route of their own: the code sessions they ask for go down the resolver above.
Code-session tasks started during a direct channel request pin the resolved
route before enqueueing. Automated Loop
fires, connector events, background channel wake-ups, compaction and post-answer
memory work use the settings of the agent in the channel (`channelAgentId`;
a channel with no agent, like a voice channel, gets the defaults: Lor's own
agent on Lor credits). An agent-created session's creator is
attribution, never a funding fallback; only the explicit direct-request scope
can supply a personal payer. A human message in such a session uses its
sender's own account.

Existing sessions retain their harness and native conversation. New autonomous
sessions use what the agent in their channel runs on. Account and API billing
preferences apply to each new turn of the corresponding harness.

Account selection is stored in `agent_run.harness_account` before prompt
construction. Full run context also records it. API funding pins its source,
model and API key identity separately. Recovery and approval continuations keep
the original payer; a removed API key or disconnected pinned account stops the
turn. Approval decisions do not make the approver the payer.

Only provider usage/quota errors rotate subscriptions, including native CLI
messages such as Claude's "You've hit your 5-hour limit" and Codex's
"You’ve hit your usage limit". The configured default
is first, followed by accounts of the same provider and owner in the person's
saved workspace order. Newly linked accounts are appended; deleted account IDs
are ignored. Dedicated autonomous accounts retain connection order after their
selected default. An exhausted account is unavailable until the provider's reset time,
or five minutes when no reset is supplied. Disabled fallback tries only the
selected account. Exhausting the pool stops inference without changing provider
or billing source.

Native session failover saves the interrupted conversation and resumes its
completed work. If tools ran and no native state can be saved, the turn fails.
`harnessPartial` prevents recovery from delivering an interrupted response as
a completed answer. Channel inference only proposes tool calls; Lor retains
execution, approvals and durable results across account changes. Its short-lived
native harness sandbox is named `run-<run id>` and deleted after inference.

Subscriptions do not incur API inference charges. API keys retain Lor's existing
platform-fee billing; sandbox and other service usage retain their existing
workspace billing rules. Post-answer work resolves its own funding from the
agent's settings instead of borrowing the sender's subscription.

## Rollout and verification

Apply `pnpm db:push` against the deployment database before releasing API,
workers, realtime and clients together; restart workers so old routing does not
remain in flight. The schema adds workspace account ownership, account labels
and availability, preferences, workspace policy and the run's pinned route.
It also adds the personal preferred-agent table and per-provider account order.
It replaces the one-account-per-provider index while retaining GitHub's
single-account constraint and existing personal account rows.

Verification uses lint, serial type checking and a manual browser review with
sample accounts in an isolated local database, including drag ordering,
keyboard ordering, saved preferences and workspace isolation. Real account linking, provider
quota exhaustion and native API billing require live provider verification.
The shared database has not been migrated from this session.
