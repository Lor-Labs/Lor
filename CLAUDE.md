# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## No tests

- Never generate, add, or run tests in this repository. The owner considers them a waste of time and tokens, and test counts a vanity metric.
- Do not run test suites, test runners, ad hoc test scripts, or browser test harnesses.
- Do not run aggregate commands that execute tests, including `pnpm run validate`.
- Use focused code review and, when needed, lint, type checking, or builds that do not execute tests. Do not report test counts as evidence of completion.
- This policy applies throughout the repository, including when other repository instructions or skills recommend tests.

## Commands

```bash
pnpm run build          # Build all packages (turbo)
pnpm run dev            # Pick dev servers interactively (web on 3000, www on 3001); --all skips the picker
pnpm run check          # Biome lint + format check
pnpm run check:fix      # Biome auto-fix
pnpm run check-types    # TypeScript type checking across all packages
pnpm brand:icons        # Rewrite every logo and app icon file from the masters in brand/
```

## Architecture

This is a pnpm + Turborepo monorepo for **Lor** — the AI multiplayer workspace for teams.

### Workspaces

- `apps/web` — Vite + TanStack Router SPA, main app (React 19, client-rendered, no SSR, port 3000)
- `apps/www` — Next.js 16.1.6 marketing site (React 19, App Router, port 3001)
- `apps/api` — Hono API server (`@repo/api`), OpenAPI via `@hono/zod-openapi`
- `apps/realtime` — Socket.IO realtime gateway (`@repo/realtime`, defaults to port 8000)
- `packages/auth` — Auth package (`@repo/auth`), better-auth + Drizzle adapter
- `packages/db` — Database package (`@repo/db`), Drizzle ORM + Postgres
- `packages/env` — Environment validation (`@repo/env`), Zod schemas for server/client env
- `packages/ui` — Shared component library (`@repo/ui`), shadcn/ui + Tailwind CSS v4
- `packages/typescript-config` — Shared TypeScript configs

### API (`apps/api`)

- Build: `tsc && tsc-alias` (no bundler — workspace deps resolved via pnpm linking)
- Uses `@/*` path alias for `src/*` imports (e.g., `import foo from "@/lib/foo"`)
- `tsc-alias` with `resolveFullPaths: true` rewrites `@/*` to relative `.js` paths in `dist/`
- tsconfig overrides base with `module: "ESNext"` + `moduleResolution: "Bundler"` (no `.js` extensions in source)
- Dev: `tsx watch src/index.ts`

### Path Aliases

- **Only compiled packages** (like `apps/api`) should use path aliases (`@/*`). `tsc-alias` rewrites them at build time.
- **Uncompiled packages** (`packages/db`, `packages/env`, `packages/auth`, etc.) export raw `.ts` and must use relative imports. Node resolves these at runtime and cannot resolve path aliases.

### CSS/Tailwind (Single Source of Truth in `packages/ui`)

All CSS lives in `packages/ui`. Apps do NOT have their own `globals.css`.

- `packages/ui/src/styles/globals.css` — The one CSS file: `@import "tailwindcss"`, `@source` directives, `@import "tw-animate-css"`, `@custom-variant`, `@theme inline`, `:root`/`.dark` variables, `@layer base`
- `packages/ui/postcss.config.mjs` — Shared PostCSS config
- Apps import CSS in layout: `import "@repo/ui/globals.css"`
- Apps re-export PostCSS: `export { default } from "@repo/ui/postcss.config"`
- `@source` paths are relative to the CSS file location in `packages/ui/src/styles/`

### shadcn/ui

- `components.json` lives in `packages/ui` (style: new-york, base color: stone)
- Add components: `cd packages/ui && pnpm dlx shadcn@latest add <component>`
- Import: `import { Button } from "@repo/ui/components/button"`
- The UI package tsconfig has `"paths": { "@repo/ui/*": ["./src/*"] }` so the shadcn CLI resolves aliases correctly

### Biome (replaces ESLint + Prettier)

- 2-space indentation, double quotes, no semicolons, LF line endings
- `check` and `check:fix` are root-level Turbo tasks (`//#check`)
- `noExplicitAny: "error"`, `noNonNullAssertion: "error"`
- Run `pnpm run check:fix` after adding shadcn components (they need import reordering)

### Package Exports (`@repo/ui`)

```
./globals.css    → ./src/styles/globals.css
./postcss.config → ./postcss.config.mjs
./components/*   → ./src/components/*.tsx
./lib/*          → ./src/lib/*.ts
./hooks/*        → ./src/hooks/*.ts
```

If you add/edit routes in the API, use `pnpm run check` and
`pnpm run check-types`. The type-check task builds upstream dependencies
before checking dependents. Do not run `pnpm run validate`, which executes tests.

### Reference docs (`reference/`)

`reference/README.md` indexes every design, runbook and as-built doc with its
status. The root holds what exists (as-built docs, in-flight runbooks, how-tos).
`reference/planned/` holds designs not yet started — verify against code before
relying on them. `reference/archive/` holds superseded or finished one-off
plans. Code comments cite `reference/<file>` paths, so a root doc moves only
with a link sweep.

### Adding an integration/connector

When adding a new integration (Linear, Notion, Datadog, …), follow the runbook at `reference/adding-a-connector.md`. Connectors are declared in the `@repo/connectors` registry (typed, exhaustive over the DB enums) — adding an enum value cascades compile errors that walk you through wiring the descriptor, provider, tools, capabilities, and icon. The runbook flags which steps are compiler-enforced vs. still hand-edited. Shared tool selections, MCP read-only labels, and the Better Stack connector are documented in `reference/connector-tools.md`.

**Events agents can listen to.** What agents (their own listeners, decision
60 in `reference/agents-and-chats.md`) and people (the connector's page) can
hear is one list: `CONNECTOR_EVENTS` in `packages/connectors/src/registry.ts`,
with its keys in `ConnectorEventKey` (`types.ts`). `list_listeners` reads it,
so an event exists for them only when it is listed there and its webhook
handler calls `dispatchConnectorEvent` with that key. Whenever you add a
connector, add or change a webhook handler, or start receiving a new webhook
type, ask what an agent might be waiting on from that service (something
finished, failed, was answered, changed state or owner) and add it as an
event in the same change: a webhook that arrives without one can't be heard
by anyone. Write the event's text so it names the thing in plain words (repo
and number, issue key, service, person): a listener's `about` is checked by
Jev against that text, not against ids. Say which events you added, and which
you left out and why, when you report the work.

### Self-configuration roadmap (custom roles → approvals → change proposals)

The next-phase product vision (Lor proposes changes to its own configuration;
Playbooks come later) lives at `reference/planned/self-configuration.md`. Custom
roles/permissions work (LOR-57/LOR-82) is executed step-by-step from
`reference/custom-roles.md` — locked decisions and status checkboxes live
there; update them as steps land.

### Loops (scheduled Lor runs)

Loops work is executed phase-by-phase from the runbook at `reference/loops.md` — locked architecture decisions, per-phase file lists, and status checkboxes live there. Update its checkboxes and deviations log as phases land.

### Private beta pricing

The LOR-115 runbook is `reference/beta-pricing-runbook.md`. Admission, Autumn
credit grants/top-ups, native Anthropic/OpenAI workspace BYOK, sandbox metering
and expiry enforcement are implemented but not deployed. Keep
`LOR_HOSTED_BETA=false` until schema/configuration, internal-workspace
exemptions and provider shutdown/checkout verification are complete. Blaxel
process cleanup and preview revocation are not a hard vendor spending cap. The
offer is 25 teams, five members, 30 days and 3,000 credits ($30) shared by AI
and sandbox time (browser time will use the same pool; no separate grants). Sandbox time costs 1.25 credits per GB-hour (code sandbox 10
an hour, chat sandbox 5), read from Blaxel's Billing API and charged per closed
hour to an Autumn credit system (no Lor-side usage table).
Subscribing ($20/seat, for life for beta teams) ends beta mode.
Autumn owns free/purchased credit balances; Stripe handles explicit top-ups of
any whole-dollar amount ($5 minimum, no maximum, $1 = 100 credits).
Live Gateway prices replace seeded rates; every request is priced at the most
expensive listed route for the served model ($3/$0.30/$15 per Mtok when the
Gateway lists none), and beta adds no extra multiplier. Each request's cost
is settled once. An unsupported model pick quietly runs on Lor's default model. BYOK
is one encrypted credential per provider (Anthropic and OpenAI API keys; Azure
OpenAI endpoint, key and deployments; Google Vertex AI service account and
region; AWS Bedrock region with an IAM access key or Bedrock API key), managed
in Workspace settings → AI providers (2026-11-25, moved out of Billing; needs
`db:push` for `workspace_inference_key.config`). The composer lists each
provider's models in its own group beside Lor's, and the pick decides the payer (no
pick: Lor credits). Payer, key identity and the per-message model are pinned across retries;
BYOK AI pays only a platform fee from the pool: the provider's list price
times `CREDIT_CONVERSION_RATE - 1` (1.05 → 5%); its sandbox time draws on the
pool too, so key-paid runs stop when the pool is empty.
Hosted beta permits Lor's own agent, Claude Code on the person's own Claude
subscription (2026-10-29: beta teams bring their own Claude Code sub) and Codex
on their own ChatGPT plan (2026-11-09); those turns never draw on the shared
pool, and saved content remains readable after expiry. Enforced in `assertHostedHarness` (`packages/db/src/queries/beta-access.ts`).
Claude Code also runs on the workspace's AWS Bedrock (a Bedrock API key only)
and Codex on its Azure OpenAI, from an agent's Runs tab or a session's model
pick, which decides the payer (LOR-190, built 2026-11-30, live QA owed, no
`db:push`: `reference/harness-accounts.md`).
`pnpm beta` manages policy/campaign records; `open`/`pause` change enrollment only.
A purchase never starts a seat subscription or changes trial dates.

### Launch feature flags

`packages/utils/src/features.ts` is the shared launch configuration. DMs and
voice channels are hidden by default. Re-enable each independently and rebuild
web/desktop, mobile, and the marketing site; redeploy API/auth and notification
senders for search, workspace templates, and push visibility. Existing code and
data are retained. DM and voice are product visibility flags, not API authorization: their
endpoints remain accessible to authorized clients.

`selfSignups` is off by default; `claudeCodeHarness` and `codexHarness` are on.
Hosted beta allows `pi`, `claude_code` and `codex` (each person's own plan).
These flags are enforced on the server. Self signup requires a valid, pending signed email
invitation matching the new account; public invite links do not bypass the gate.
Existing users can sign in. Harness flags independently gate session creation,
forks, message routing and worker execution; disabled sessions remain readable
and messages go only to people. Claude account linking is disabled while its
harness is off (disconnect remains available). After approval, enable each flag
here, rebuild web/desktop and mobile, and redeploy API/auth, realtime and worker
consumers together. Drain/restart workers during rollout to stop pre-deployment
runs; these static flags do not interrupt an already-running process.

### Voice channels and memory

The guiding feature spec lives in `reference/voice-channels.md`: voice channels
and conversation memory first, live voice interaction with Lor later. Its
"Voice channel model" section holds the locked product decisions. Voice work is
executed phase-by-phase from the runbook at `reference/voice-channels-runbook.md`
— locked implementation decisions, per-phase file lists, and status checkboxes
live there. Update its checkboxes and deviations log as phases land. Private
questions to Lor are deferred (`reference/planned/private-lor-questions.md`). Broader
priorities live in `reference/product-direction.md`.

### Shared harness sessions and code channels

The target runtime and Pi-first migration plan live in
`reference/planned/harness-sessions.md`: one session model for chat/cowork/code,
Lor-owned memory/permissions/approvals/budgets, native runtime persistence and
completed-turn checkpoints. Postgres owns native Pi state and common durable
activity history for every harness; private Git holds
workspace revisions joined by immutable checkpoint references. Official harnesses
retain their supported native payloads. Code sessions are a mode of the same
session (`Chat | Code` at the start, one repo each), not a separate channel
type. Code workspace collaboration,
fork/handoff/rewind, deferred Lor CLI local/cloud handoff, Yjs and the independent code index live in
`reference/planned/code-channels.md`. Everything after phase 1, code sessions
included, is design only, not built. The
phase-1 implementation runbook is `reference/planned/pi-harness-runbook.md`.
Runtime decided 2026-10-20: Vercel `HarnessAgent` + `@ai-sdk/harness-pi` (Pi
Durable rejected for phase 1), Pi's native compactor and the adapter's remote
tools, with the adapter defaults Lor must override listed in the runbook. Phase 1
saves native Pi state to Postgres per completed turn; spend is the only run
limit (no step/tool/token ceilings; workspace balance with auto top-up is the target).
Every Lor agent run, including voice, Loop and Act runs, gets its session's
isolated sandbox on the first run, reused across turns with standby; until
phase 2 checkpoints, a lost sandbox continues empty with a notice. Session
sandboxes get 4 GB RAM and a 2 GB disk (code sessions 8 GB and 8 GB, since
2026-10-27) and are deleted after 7 days idle or 10 minutes after archive
(Blaxel's ephemeral-volume quota); further cost optimization is deferred. The legacy
`streamText` engine is deleted in phase 1 (no users yet), with no flag or
import. Keep its
internal session core separate from Lor policy/UI; SDK publication is deferred.
It covers only the main Lor loop's Pi conversion and shared foundation;
built 2026-10-22 (as built: `reference/agent-harness.md`), with `db:push`,
live QA and both evals still owed. A Claude Code turn stays open while its background
subagents, commands and monitors are due to report back (LOR-137, built
2026-11-29, live QA owed: `reference/planned/code-sessions-runbook.md` 7h).
Lor reads code with `clone_repo` in its
session sandbox; the coding child agent is deleted and Lor never commits or
opens PRs on its own (an agent does for a person who opted in: decision 58,
below). Update its slices and gates as
they land. Official provider adapters, Git checkpoints and fork/rewind remain
in later phases.

### Attachment search + reranking

Attachment indexing (screenshots, documents) and the Lor reranker are executed
step-by-step from the runbook at `reference/attachment-search.md` — locked
decisions, per-step file lists, and status checkboxes live there. Update its
checkboxes and deviations log as steps land.

### Onboarding (first run for small startups)

The onboarding redesign is executed step-by-step from the runbook at
`reference/onboarding.md`: opaque workspace keys in the `slug` column, the
startup channel template, company prefill, the setup checklist, domain join,
and per-user hints. Locked decisions, per-step file lists, and status
checkboxes live there. Update its checkboxes and deviations log as steps land.

### Workspace model (human chat, Lor sessions)

The app's core model is locked in `reference/workspace-model.md`: channel chat
is people talking to people, Lor works in sessions next to the chat, and
subscriptions drive the sidebar and notifications. It is executed step-by-step
from `reference/workspace-model-runbook.md` on the `app-redesign-sessions`
branch: implementation decisions, hazards, per-step file lists, and status
checkboxes live there. Update its checkboxes and deviations log as steps land.
The `/prototype` route (`apps/web/src/components/prototype/`) is a flow
reference and is deleted after the last step.

Channel chat is changing under `reference/always-on-agents.md` (LOR-169): each
channel has one always-on agent that answers in the chat, and `@Lor` there
wakes it instead of starting a session. Where the two docs differ, that plan
wins. It has no launch flag and needs `db:push` before deploy. The agent's
turns run on Lor's own loop (`packages/lor/src/agent-loop.ts`), not Pi, and
open no sandbox: the session rules below do not apply to them.

Agents are coming off channels, step by step, under
`reference/agents-and-chats.md` (2026-11-24); where a step has landed that doc
wins. Step 1 is built: an agent is its own row (`agent`) with its name, face,
brief, model, facts and run settings (`agent_harness_settings`); which agents
are in a channel is `channel_agent` (up to `MAX_CHANNEL_AGENTS`, and a
channel can have none); only a mention or a reply wakes it. Step 2
is built: one memory per agent under every conversation
(`packages/lor/src/agent-memory.ts`): facts with no private scope, an archive
(`agent_fact.archived_at`), a journal (`agent_journal`) the memory pass writes
and every turn reads, `remember` and `recall`, and code sessions in the
agent's channel reading it. What an agent knows is shared with the whole
workspace, and a new private channel starts with no agent. Step 3's backend
is built: an agent has conversations (`agent_conversation`), one of its own
(its hidden 15-minute check-in, Loops, events), one per chat for everything
addressed to it there outside a thread, and one per thread or session
(decision 61, 2026-12-09, built, not run live, needs `db:push` for the
`channel` kind and its index; one per request before), each with its own
inbox, steps, context and queue (`conversation_id`), so a chat takes turns
and threads, sessions and other chats run beside it; `agent_run.channel_id`
is the channel a turn is about. It needs `db:push` with the workers stopped,
which first runs `agents-from-channels.ts`, `agent-facts-unscoped.ts` and
`agent-conversations.ts` in `packages/db/src/scripts/`. Decided 2026-11-25
(decisions 31 to 34): Lor is named group chats, a chat is a text channel
(`channel.kind = "chat"`), and a chat holds several agents. Several agents in
a chat is built, each posting as a bot user of its own (decision 37):
`agent.id` is also a `user.id` (`is_bot`, no account or membership, made by
`createAgent`), so a message's author says which agent wrote it and payloads
derive `agentId` from it. Each is mentioned by its own id (`<@agentId>`;
Lor's own mention means the chat's first agent), a message that names agents
wakes those and waits in the others' inboxes, and one that names nobody
waits in every agent's (`apps/realtime/src/services/agent-inbox.ts`) and
is judged at once by Jev (LOR-171, `packages/lor/src/inbox-address.ts`): an
agent it reads as meant for is woken now (`agent_inbox.inferred`) and may
stay quiet. It
needs `db:push` with the workers stopped, which first runs
`agent-bot-users.ts` (a user per agent, earlier agent posts re-authored).
The sidebar's chat list is built (decisions 33, 35 and 36): who is in a chat
is its own `channel_member` rows, each with that person's pin
(`packages/db/src/queries/chat-members.ts`, `apps/api/src/routes/v1/chats`,
`apps/web/src/components/sidebar/chat-panel`); `db:push` moves an earlier
`chat_member` table over (`chat-member-table.ts`) and, after the push, fills
chats nobody is in (`chat-members.ts`). A session a person starts is bare
and belongs to no chat (decision 56, 2026-11-29): it is kept in the
workspace's hidden sessions home (`channel.kind = "sessions"`,
`packages/db/src/queries/sessions-home.ts`), works with a tool profile
picked in New session (`agent_session.agent_profile_id`) and borrows no
agent's memory, on web and mobile; it needs `db:push`. Between Pinned and Recent the sidebar
lists those and the sessions a person started in a chat (`isOwnSession`,
LOR-177); the rest stay under their chat. All sessions
(`/$workspaceSlug/sessions`, LOR-205, web only) lists every session a person
can see, open or archived, with bulk archive
(`apps/web/src/components/session/all-sessions-view.tsx`). An agent joins a session
by mention or from its subscribers and answers there as itself (decision
57, `addSessionMessageToAgentInbox`, `wakeSessionAgents`). Listeners are built (decisions 40
to 42): an incoming connector event or webhook is heard by one or several
agents (`connector_trigger.agent_id`, each with a Jev `filter` and a
`notify` switch), set up on the connector's page with a suggested agent
(`apps/web/src/components/workspace/connector-events.tsx`), a custom
webhook is made from a chat or from the agent's page
(`channel-webhooks-tab.tsx`), there are no wake caps (decision 43), and
notifications reach the people in a chat (`buildMessageFanout`). New chat is built
(`apps/web/src/components/chat/new-chat-view.tsx`): a chat starts with the
people picked, not everyone. A chat's header and details panel are built
(`apps/web/src/components/sidebar/right-panel/chat-details-panel.tsx`,
people routes under `apps/api/src/routes/v1/chats`), and the sidebar's
search finds chats you are not in, which you join from the chat. Agents in a
chat talk in its agents' room with `message_agent` (decisions 39 and 44: name
agents to wake them, name nobody and Jev picks, or `agents` for all): saved in
`agent_message`, shown read-only in the agents' chat
(`apps/web/src/components/chat/agents-chat-view.tsx`), one quiet line in the
feed. A Loop belongs to its agent (`loop.agent_id`, filled once by
`loop-agents.ts` before the push) and reports in one chat: a fire wakes
that agent, taking it out of the chat pauses the Loop, and "Run by" in the
Loop's panel hands it to another agent. A Loop's chat is optional
(`loop.channel_id` null: the agent's own work across its chats), and an
agent makes and changes its own Loops with no approval (`create_loop`,
`update_loop`, `apps/worker/src/lib/agent-loops.ts`), shown by a card, a
`loop_updated` line and `loop.changed_by_id` (decisions 45 and 46). A Loop
is a scheduled wake (decisions 48 to 50): one with no chat runs in a turn
about no chat (`agent_run.channel_id` and `agent_inbox.channel_id` are
nullable), for an agent in no chat too; an agent sets one up without being
asked; and `create_loop` and `update_loop` are approval gate targets, off
by default (`AGENT_LOOP_GATE_TOOLS`). A chat's
group mentions are `@chat` and `@here`; `@everyone` and `@channel` are plain
text (decision 47). A person cannot hide a chat (removed 2026-11-30;
`db:push`, after the deploy, drops `channel_member.hidden_at` with
`chat-hide-removed.ts`); archiving is for
everyone, from the chat's settings, and stops its agents there
(`apps/api/src/lib/chat-archive.ts`, decision 52); unarchiving (Undo, or
from the chat once the sidebar's archive icon shows archived chats)
restarts its paused Loops. What an agent may use is its own tool profile
(`agent.agent_profile_id`, else the workspace default), wherever it works
and in the sessions it starts; chats have none (decision 53).
Subscriptions pay only for coding sessions: an agent's own turns run on its
model (Lor credits or a provider key), and the agent picks each session's
coding agent, model and settings (decision 54). An agent uses a person's
own plan only after they allowed that agent, once, from a card it posts
(decision 62, built 2026-12-09, live run owed; needs `db:push` for
`agent_plan_access` and the `plan_access_allowed` event type); its own Runs
accounts work wherever it is, a Discord channel included.
A Discord channel agents are in is a place: a
hidden chat (`channel.kind = "place"`, decision 51) set up from the Discord
connector, shown by the sidebar filter (`apps/api/src/lib/discord/places.ts`).
An agent's face is one of four in a colour of its own (decision 55,
LOR-179): Lor's little guy from the logo (the default), ghost, Clanker or
kraken (`creaturesOffered`, `agent.color`). It needs `db:push`, which then
runs `agent-faces.ts` (agents on a dropped creature become the little guy).
Agents act on GitHub as a person who opted in (decision 58, LOR-201, built
2026-12-04, live run owed): the person's own switch on their linked GitHub
account (`personal_account.agent_access`, Settings → Linked accounts; needs
`db:push`) lets a coding agent in its session, or the chat's agent for a
session it runs, commit and push the session's own branch, open and merge
its pull request and comment (`push_changes`, `open_pull_request`,
`merge_pull_request` (2026-12-11), `comment_github`:
`packages/lor/src/session-git.ts`, `apps/worker/src/lib/session-git.ts`),
with the person's token on the server and never in the sandbox. Without
it the worker asks the person with an Allow card in the chat
(`Embed.githubAccess`, `apps/api/src/lib/github-access-card.ts`); Allow
switches it on and wakes the agent to go on. A workspace can instead let
what isn't done under one person's own account go out as Lor's GitHub app
(the GitHub connector's "Agents can work on GitHub as Lor",
`integration_connection.agent_access`, `resolveLorActor`; needs
`db:push`). It goes out as the person the work is for (whoever asked, else
whoever the session was started for) when they allowed it, otherwise as
Lor's app (`actorFor`, simplified 2026-12-07). `share_preview` posts a
session's live preview in a chat as a card that plays the app live while
someone watches and shows its latest picture otherwise
(`Embed.preview`, `agent_session.preview_picture`,
`session-preview-card.tsx`; a picture and a link to Lor in Discord; needs
`db:push`). People-facing text says "preview", not "browser";
`?side=preview` opens a session on it.
An agent is a subscriber of the sessions it starts or joins (decision 59,
built 2026-12-07, live run owed; `db:push` runs
`agent-session-subscriptions.ts` once, which subscribes starting agents to
the sessions already open): what happens there and does
not name it (a person's message to the coding agent, its reply, review and
checks lines) waits unread for it (`addSessionInboxMessage`), Jev wakes it
when it should step in, and only a turn the agent itself sent still reports
to the chat (`reportHelperTurn`, `turnBrief`). This is how an agent follows
a session's pull request.
Agents make their own listeners (decision 60, built 2026-12-07, live run
owed; `db:push` for the `listener_updated` event type): `list_listeners`,
`create_listener`, `update_listener` and `remove_listener`
(`packages/lor/src/agent-listeners.ts`) set which connector events wake an
agent, each with a plain-language `about` Jev checks and a note to itself,
free unless gated (`AGENT_LISTENER_GATE_TOOLS`), shown by a line in the
chat and on the agent's Events tab. GitHub also sends listeners reviews,
failed checks and comments; a comment an agent posted as a person does not
wake that agent's own listeners (`agentCommentKey`). Better Stack sends them incidents (started,
acknowledged, resolved; built 2026-12-07, live run owed, no `db:push`):
connecting registers Lor's incident webhook, so a workspace connected
before reconnects once (`reference/connector-tools.md`, "Incident events").
Step 3 is built; what is left is
"What is left" in that doc's §9. The mock of the chat list is
`/prototype/chats`; `/prototype/agents` is the earlier design.

### An agent's own computer

LOR-175, slice 1 built 2026-12-03, not deployed; decisions, what is built,
measurements and what is left are in `reference/agent-computer.md`. An agent
can have one computer of its own: a Blaxel sandbox from
`LOR_AGENT_COMPUTER_IMAGE` (`packages/lor/computer-image`, 4 GB) with a
volume of its own as `/root`, kept in the `computer` table and woken by a
tool call, never a turn (moved from Orgo 2026-12-09, run against Blaxel:
"On Blaxel, as built"). It goes to sleep 15 minutes after its last use:
Lor stops charging and Blaxel keeps it on standby with its memory, so the
next use is instant; unused for 3 days its sandbox is deleted and the next
use boots a new one on the volume (`packages/lor/src/computer/`). A new agent's is made
ahead by a worker job queued when the agent is created (`agent-computer`),
set up and left asleep, uncharged, so people can open it before the agent has
used it (2026-12-08; agents from before get theirs on first use). It is on unless the Computer
group is turned off in the agent's tool profile (2026-12-06; opt-in before) and
runs through two tools (`packages/lor/src/agent-computer-tool.ts`):
`use_computer` for shell commands and `computer_action` for websites and
desktop apps through the Cua driver on the machine. Each chat's tabs sit
in a Chrome tab group of its own, made by a small extension Lor puts on the
computer (2026-12-04), and its desktop apps on a screen of its own; the
first screen is Chrome's alone, and both belong to the chat, not to the
conversation (`chatKeyOf`, 2026-12-05). The worker's minute sweep puts idle
computers to sleep, closes idle conversations' tab groups and deletes a deleted
agent's computer. Its active seconds are charged like sandbox time, from
Blaxel's billing under `agc-<computer id>` (5 credits an hour at 4 GB;
`computer_usage` only names the workspace, none before first use), and
in hosted beta a team out of credits has it refused and stopped
(2026-12-04). Every night the worker backs up each computer used since its
last backup (home folder, apps, the list of packages) to a private bucket,
`LOR_COMPUTER_BACKUP_BUCKET`, keeping 7, and a computer whose machine is
gone is rebuilt from the newest on its next use (2026-12-05,
`packages/lor/src/computer/backup.ts`); with the bucket unset there are no
backups. It needs `db:push` (again for `computer.browser_used_at`,
`computer_usage`, `computer_backup`, five `computer` columns and
`computer_usage.provider`). People
watch and drive it from the chat's panel (2026-12-05): a picture of its
screen at the right of the agent's row opens it across the window, where
anyone in the chat can take control, which makes the agent wait, and
switch between the browser's screen and each chat's
(`apps/web/src/components/computer/`). The screen is VNC relayed by the
realtime server (`packages/lor/src/computer/rfb.ts`,
`apps/realtime/src/services/computer-view.ts`) from a private Blaxel
preview, so neither the VNC password nor the preview's token reaches a
browser; when Blaxel closes the stream the viewer reopens itself quietly
(the relay can't splice a new stream into a running decoder). Mobile
has the same view (2026-12-06, built, not yet run on a phone): the
picture in a chat's details opens it, noVNC runs in a page inside the app
fed from the app's socket, and touches and the phone's keyboard are sent
as mouse and keys (`apps/mobile/src/components/computer/`).

### Code sessions on Fly Sprites

LOR-210, slices 1 to 3 built 2026-12-11, not deployed; decisions, facts
measured against Fly, deploy steps and what is left are in
`reference/sprites-code-sessions.md`. With `LOR_CODE_SANDBOX_PROVIDER=sprites`
a new code session's sandbox is a fork of the current workbench (built by
`packages/lor/sandbox-image/sprites/build-workbench.ts`, which labels it
`lor-current` on Fly, so a new one needs no deploy; `LOR_SPRITES_WORKBENCH`
only pins one) on Fly Sprites 2
(`packages/lor/src/sandbox/sprites.ts`); chat sessions and agent computers
stay on Blaxel, and existing sandboxes stay where they are. Fly is used as it
is meant to be (Jacob, 2026-12-11): Lor works as the Sprite's own `sprite`
user, commands run on Fly's WebSocket exec held open for as long as they
run, and the harness bridge, dev servers, the terminal and the session
browser are Fly services, so a request to a sleeping box waits for them. A
Sprite suspends when idle with its memory, so a turn holds a keep-awake
lease until it closes its sandbox. People's browsers reach its ports
through Lor's preview relay (`apps/preview-relay`, `LOR_PREVIEW_RELAY_URL`),
which signs each port's host and adds Fly's org token. A Sprite unused for
`LOR_CODE_SANDBOX_TTL` (2 days) by Fly's usage records is deleted by the
worker's hourly sandbox job, and suspended Sprites don't count toward Fly's
plan limit. The same job charges each Sprite's closed hours from Fly's usage
(memory GB-seconds, as Blaxel's are charged; option A until a billing
overhaul). Fly bills memory used, so at today's per-GB-hour rate Sprites
time is charged below Fly's cost: keep the provider on `blaxel` in
production until the price is settled. A new code session forks its repo's
prebuild when there is one (`packages/lor/src/sandbox/prebuilds.ts`,
`repo_prebuild`, needs `db:push`): a Sprite with the branch cloned and its
install run, built by the worker's `prebuild` job after a session on the
repo's default branch, or the second on another branch. It's only a cache:
without one the session clones as before.

### Conventions

- DO NOT make extremely verbose comments for every tiny detail or every line of code changed. this bloats the codebase and makes it harder to read and maintain. THIS IS VERY IMPORTANT.
- When a comment IS warranted, keep it short and write it for search: use the plain domain terms a person (or AI) would grep or semantically search for when asking about that behavior, and state rationale/constraints that the code itself can't show. Comments exist to make code findable and to explain "why" to future AIs — not to narrate "what" the next line does.
- Default to use HugeIcons and not lucide icons
