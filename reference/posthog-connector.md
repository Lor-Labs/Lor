# PostHog connector

Built 2026-12-03 for LOR-193, uncommitted. An official `posthog` connector:
agents read a PostHog project (analytics, errors, flags, experiments, replays,
surveys and more), can change flags, errors, insights and dashboards when a
manager turns that on, and hear when an error issue or an insight alert fires.
Tools come from PostHog's hosted MCP server, like Better Stack; listeners
follow `agents-and-chats.md` (decisions 40 to 43), like Granola.

Nothing here was run against a real PostHog account. What was checked is at
the end.

## Vendor facts (read 2026-12-03)

Sources are PostHog's own repository (`PostHog/posthog`) and live discovery
documents, not only its docs pages.

- **MCP server** `https://mcp.posthog.com/mcp` (`services/mcp/README.md`,
  `schema/*.json`):
  - 1,379 tools in about 70 product areas; 723 are marked read-only, 180
    destructive, 451 sit behind PostHog feature flags, 24 spend PostHog AI
    credits.
  - `?tools=a,b` lists only those tools. `?mode=tools` lists one MCP tool per
    PostHog tool; `?mode=cli` (the default for most clients) lists a single
    `exec` tool that takes commands: `search`, `info`, `schema`, `call`.
  - `?split_writes=true` in cli mode lists `exec-read` and `exec-write` in its
    place. `exec-read` refuses a `call` to any tool not marked read-only, on
    PostHog's side.
  - `?project_id=` pins the session's project; `?resources=none` lists no MCP
    resources. Every parameter also has an `x-posthog-*` header.
  - Limits: 480 requests a minute and 4,800 an hour per credential, counting
    session setup and tool listing.
- **OAuth** (`posthog/api/oauth/`, `services/oauth-proxy/README.md`):
  - `https://oauth.posthog.com` is one set of endpoints for both cloud
    regions. It registers a client in both and routes each grant by the region
    the person signs in to. PostHog asks new integrations to use it.
  - Dynamic client registration (RFC 7591) is open: `POST /oauth/register/`
    with `redirect_uris`, `client_name`, `token_endpoint_auth_method: "none"`.
    Redirect URIs must be HTTPS, or HTTP on loopback. A client name can't
    start with "posthog".
  - PKCE `S256`. Access tokens last 1 hour. Refresh tokens rotate, last 30
    days, and have a 2-minute grace; reusing one after that revokes the grant.
  - `/authorize` never fails on scopes: it drops what it won't grant and the
    token response reports what it granted. The consent screen can grant
    read-only.
  - `required_access_level=project` makes the person pick projects on the
    consent screen. The token response carries `scoped_teams` (project ids),
    `posthog_region` and `posthog_base_url`.
- **Alert webhooks** (`nodejs/src/cdp/templates/_destinations/webhook`,
  `frontend/.../sub-templates.ts`):
  - A destination is a "function": `POST /api/projects/{id}/hog_functions/`
    with `type: "internal_destination"`, `template_id: "template-webhook"`,
    `filters` and `inputs`. Deleting is `PATCH … { deleted: true }`.
  - Internal events: `$error_tracking_issue_created`, `…_reopened`,
    `…_spiking`, `$insight_alert_firing` (fired on the firing transition only,
    never on recovery). Others exist (`$experiment_metric_significant`,
    `$logs_alert_firing`) and are not wired.
  - The template's inputs include `secret_headers` (sent as entered, stored
    encrypted) and optional signing (Standard Webhooks, or
    `X-Hub-Signature-256`). It throws on a response of 400 or more.
  - The template is marked `free: false`. Whether a free PostHog project may
    create one is not known.

## Decisions

1. **Tools in three parts** (Jacob, 2026-12-03): named reads a manager can
   pick from, "Read anything" as a backstop that reaches every read-only
   PostHog tool, and writes kept separate.
2. **Defaults:** 22 named reads and "Read anything" on; 5 named reads off
   because each carries a 6 to 15 KB query reference into every turn (trends,
   funnel, retention, logs, LLM traces); all 10 writes off.
3. **No deletes** and no settings, bulk, merge or flagged tools in the
   catalog. `exec-write` is never bound.
4. **One PostHog project per connection**, chosen on PostHog's consent
   screen. A grant that covers none or several is refused with a message.
5. **No app registration and no new env vars:** each connect registers its
   own public OAuth client and keeps the client id with the connection.
   Branding is the registration's `client_name` and `logo_uri`
   (`APP_BASE_URL/lor-icon.png`, shown on PostHog's consent screen; dropped
   unless HTTPS). The "Unverified application" banner stays: only PostHog
   staff set `is_verified`, and no registered app avoids it.
6. **Scopes:** every product read scope, the five write scopes the write
   tools need, and `hog_function:write` for the webhook. Never billing, access
   control, members, provider keys, approvals or integrations.
7. **Four events**, delivered by one webhook destination Lor creates at
   connect. Raw product events are not built in: volume is unbounded and there
   are no wake caps (decision 43); a PostHog destination can already post to a
   Lor custom webhook.
8. **The webhook is authenticated by a secret header**, like Railway.
   PostHog's signing option is not used: its format was read from source, not
   seen on a real delivery.

## As built

**Env:** none new. Needs `INTEGRATION_ENCRYPTION_KEY`; without it the
connector shows as Unavailable. Events also need `NEXT_PUBLIC_API_URL` to be
public HTTPS.

**Connect** (`startPosthogConnect`, `connectPosthog` in
`integrations/handlers.ts`):
- The Connect button calls `POST …/integrations/posthog/connect-url`. The
  server registers an OAuth client, signs the state, keeps the client id in
  Redis under the state's hash for 15 minutes (`lib/posthog-connect.ts`) and
  returns the authorize URL. The connector list carries no `connectUrl` for
  PostHog; the web treats it as available when the encryption key is set.
- PostHog redirects to `/integrations/posthog/callback` (web), which posts
  the code to `POST …/integrations/posthog/connect`.
- The handler verifies the state, takes the client id (once), exchanges the
  code with the PKCE verifier (an HMAC of the state, as Railway does), reads
  the single project from `scoped_teams` and the region from the response,
  and reads the project's name.
- Stored on `integration_connection`: tokens (encrypted), `app_key` = the
  OAuth client id (encrypted), `site` = `us` or `eu`,
  `provider_workspace_id` = the project id, `account_login` = the project
  name, `webhook_id` = the function id, `webhook_secret` (encrypted).
- `external_id` is `<region>-<projectId>-<lorWorkspaceId>`, so one PostHog
  project can be connected to several Lor workspaces.
- **Reconnect, same project:** the webhook is kept if PostHog says it is
  still there and on. An inconclusive lookup keeps the existing binding with
  a warning. A confirmed missing or disabled destination is replaced, and the
  old one removed only after the replacement is saved. If replacement fails,
  the reconnect fails and leaves the previous connection intact. The tool
  selection is kept.
- **Another project:** the old project's webhook is removed with the old
  token, read before the swap wipes it.
- **Overlapping connects:** the save takes the workspace's connect lock and
  checks that the active binding (project and webhook id) is still the one
  read at the start. If another connect or a disconnect changed it, the
  callback drops the destination it made and answers 409, so it never
  writes back a webhook the other one deleted.
- **Disconnect** removes the webhook, best effort. It does not revoke the
  grant at PostHog.

**Token refresh** (`getPosthogAccessToken`,
`packages/lor/src/providers/posthog.ts`):
- Refreshes a minute before expiry, or earlier when the caller asks for a
  minimum remaining validity (MCP sessions ask for 20 minutes), under a
  per-connection advisory lock. Writes are conditioned on the refresh token
  that was read, so a reconnect meanwhile is never overwritten.
- `invalid_grant` drops the stored refresh token; the tools then stop until a
  reconnect. A refresh with no answer keeps the token and is retried on the
  next call (safe inside PostHog's 2-minute grace).

**Tools** (`packages/lor/src/posthog.ts`, catalog `POSTHOG_TOOLS` in
`packages/connectors/src/tools.ts`):
- Each response opens up to two MCP sessions with the same access token:
  - **Named tools:** `?mode=tools&tools=<selected upstream names>`.
  - **Read anything** (`explore_posthog`): `?mode=cli&split_writes=true`,
    binding only `exec-read`.
  - Both pin `project_id` and send `resources=none`.
- Only catalog tools are bound, under Lor's names. A selected tool PostHog no
  longer lists is logged ("PostHog MCP did not list every selected tool") and
  left out.
- PostHog's descriptions refer to its own tool names. At bind time the names
  of bound tools are rewritten to Lor's; names of tools that aren't bound are
  left, since `explore_posthog` calls them by PostHog's name.
- The prompt line (`posthogPromptLine`) is built from the tools actually
  bound.
- Writes are in `SIDE_EFFECT_TOOLS`. Touch specs are all `null`: PostHog items
  are not tracked as touched items yet.

| Lor tool | PostHog tool | Default |
|---|---|---|
| `explore_posthog` | `exec-read` (cli mode) | on |
| `query_posthog` | `execute-sql` | on |
| `read_posthog_schema` | `read-data-schema` | on |
| `list_posthog_insights` | `insights-list` | on |
| `fetch_posthog_insight` | `insight-get` | on |
| `run_posthog_insight` | `insight-query` | on |
| `list_posthog_dashboards` | `dashboards-get-all` | on |
| `fetch_posthog_dashboard` | `dashboard-get` | on |
| `get_posthog_web_overview` | `query-web-overview` | on |
| `list_posthog_errors` | `query-error-tracking-issues-list` | on |
| `fetch_posthog_error` | `query-error-tracking-issue` | on |
| `list_posthog_error_events` | `query-error-tracking-issue-events` | on |
| `list_posthog_flags` | `feature-flag-get-all` | on |
| `fetch_posthog_flag` | `feature-flag-get-definition` | on |
| `list_posthog_experiments` | `experiment-list` | on |
| `get_posthog_experiment_results` | `experiment-results-get` | on |
| `list_posthog_recordings` | `query-session-recordings-list` | on |
| `fetch_posthog_recording` | `session-recording-get` | on |
| `list_posthog_persons` | `persons-list` | on |
| `fetch_posthog_person` | `persons-retrieve` | on |
| `list_posthog_surveys` | `surveys-get-all` | on |
| `get_posthog_survey_stats` | `survey-stats` | on |
| `list_posthog_survey_responses` | `surveys-responses-list` | on |
| `query_posthog_trends` | `query-trends` | off |
| `query_posthog_funnel` | `query-funnel` | off |
| `query_posthog_retention` | `query-retention` | off |
| `query_posthog_logs` | `query-logs` | off |
| `list_posthog_llm_traces` | `query-llm-traces-list` | off |
| `create_posthog_insight` | `insight-create` | off |
| `create_posthog_dashboard` | `dashboard-create` | off |
| `create_posthog_annotation` | `annotation-create` | off |
| `update_posthog_error` | `error-tracking-issues-partial-update` | off |
| `assign_posthog_error` | `error-tracking-issues-assign-partial-update` | off |
| `create_posthog_flag` | `create-feature-flag` | off |
| `update_posthog_flag` | `update-feature-flag` | off |
| `enable_posthog_flag` | `feature-flag-enable` | off |
| `disable_posthog_flag` | `feature-flag-disable` | off |
| `set_posthog_flag_rollout` | `feature-flag-set-release-condition-rollout` | off |

**Webhook** (`createPosthogWebhook`):
- One function per connection, named "Lor alerts", filtered to the four
  internal events, posting `{ event, project }` to
  `/v1/integrations/posthog/webhook/<externalId>` with the secret in
  `X-Lor-Webhook-Secret`.
- Not created when the API isn't public HTTPS, when the grant lacks
  `hog_function:write` (a read-only consent), or when PostHog refuses. The
  connection still works; the callback shows why in a warning, and the
  connector page's Events section says the webhook isn't set up
  (`eventsNote` on the integration status).

**Receiver** (`apps/api/src/routes/v1/integrations/posthog/index.ts`):
1. Finds the active connection by external id; 404 without one.
2. Checks the secret header in constant time.
3. Records `webhook_received_at`.
4. Maps the PostHog event to a Lor event; unknown events are acknowledged
   and dropped. No listener means the event is off.
5. Claims the event's `uuid` in Redis for a day, so a retried delivery isn't
   heard twice. If Redis is down it delivers anyway.
6. Dispatches to listeners with the dispatcher's `retry` input, as the
   Railway route does: card, delivery and inbox note ids derive from the
   event, and the listeners that have it and the cards posted are kept in
   Redis for a day. A dispatch that throws, or leaves any listener without
   the event, releases the claim and answers 503 so PostHog retries; the
   retry reaches only the listeners still missing it.

| Lor event | PostHog event | Card title | Link |
|---|---|---|---|
| New error | `$error_tracking_issue_created` | `name: description` | the issue, by fingerprint |
| Error reopened | `$error_tracking_issue_reopened` | same | same |
| Error spiking | `$error_tracking_issue_spiking` | same | same |
| Insight alert fired | `$insight_alert_firing` | `alert_name · insight_name` | the insight's alert |

Links are built from the connection's stored region and project, not from
the payload. The agent's copy of the event has the named fields first, then
the raw properties, clipped at 6,000 characters. Act sessions are one per
error fingerprint or per alert.

## Setup and rollout

1. `pnpm db:push` (adds `posthog` to `integration_provider`), or:
   `ALTER TYPE integration_provider ADD VALUE IF NOT EXISTS 'posthog' BEFORE 'webhook';`
2. Deploy API, worker and web together. No env vars.
3. Workspace settings → Connectors → PostHog → Connect. Sign in, choose one
   project, allow access.
4. To let agents change PostHog, turn on the write tools on the connector
   page and set approval rules for them.

## Checked, and not

Checked by reading PostHog's source and live discovery documents: the OAuth
endpoints and registration contract, token lifetimes and rotation, the token
response fields, the MCP parameters, every upstream tool name in the catalog
(none behind a feature flag on 2026-12-03), the webhook template's inputs and
the alert event names and properties. Lint and type checks pass. No tests
were written or run.

Seen live in a local run on 2026-12-03 (test account, shared dev database):
the connector page lists the 38 tools and four events; Connect registered an
OAuth client with PostHog and landed on its region picker; a callback with a
bad state is refused with a toast. The webhook receiver answered 500 there
because the shared database has no `posthog` enum value until `db:push`.

Not checked, because nobody signed in to PostHog:
- The rest of the connect flow, including that PostHog's proxy forwards
  `required_access_level`.
- That `exec-read` is listed and refuses writes for this kind of client.
- That the function is created with these inputs, and on a free project.
- The alert payloads on a real delivery, and PostHog's retry behaviour.

First live run: connect a test project, ask an agent a question that needs
SQL and one that needs `explore_posthog`, add a listener for "New error" and
throw an exception in an app that reports to the project.

## Known gaps

- **30 days idle:** a connection nobody uses for 30 days loses its refresh
  token and needs a reconnect. Events keep arriving meanwhile.
- **Long turns:** MCP sessions hold one access token, good for at least 20
  minutes. A turn that outlives it gets auth errors from PostHog tools.
- **Upstream renames:** PostHog renames tools without notice. A renamed tool
  drops out and is logged; `explore_posthog` still reaches it.
- **No per-area read limit while SQL is on:** `query_posthog` reads people
  and event data whatever other reads are off.
- Not built: touched items, composer attachments, ingestion into search,
  more events (experiment significance, logs alerts), agents creating their
  own insight alerts.
