# Railway connector

Built 2026-11-29 (`786fb8e`); review fixes on top, uncommitted. An official
`railway` connector: agents read Railway projects, services, deployments and
logs, can restart, redeploy or roll back a service when a manager turns that
on, and hear when a deployment crashes, fails or a resource alert fires.
Asked for by Jacob in #dev (he approved Login with Railway and registering a
Railway OAuth app). Listeners follow `agents-and-chats.md` (decisions 40 to
43), like Granola and Circleback.

Nothing here was run against a real Railway account: no OAuth app exists yet.
What was checked is listed at the end.

## Vendor facts (read 2026-11-29)

- **OIDC discovery** (fetched live):
  `https://backboard.railway.com/oauth/.well-known/openid-configuration`.
  - Endpoints: authorize `/oauth/auth`, token `/oauth/token`, userinfo
    `/oauth/me` (`sub`, `email`, `name`, `picture`).
  - PKCE `S256` only; token auth `client_secret_basic`.
  - Scopes offered: `openid email profile offline_access
    workspace:{admin,member,viewer} project:{admin,member,viewer}
    notifications ssh_keys`.
- **Tokens** ([docs](https://docs.railway.com/integrations/oauth/login-and-tokens)):
  - Access tokens last 1 hour.
  - A refresh token needs `offline_access` and `prompt=consent`.
  - Refresh tokens rotate: 1-year life, at most 100 per authorization.
  - Reusing a rotated refresh token revokes the whole authorization.
- **GraphQL** `https://backboard.railway.com/graphql/v2`:
  - Introspection is open. Every query and mutation Lor sends was validated
    against the live schema.
  - Auth and permission failures come back as HTTP 200 with
    `errors[].message: "Not Authorized"` and a per-error `traceId`.
- **Project webhooks** ([docs](https://docs.railway.com/observability/webhooks)):
  - Not signed. Up to 20 custom headers per webhook; values are encrypted and
    write-only.
  - Retried up to 3 times; 2xx/3xx counts as delivered.
  - Best effort and unordered. A URL that fails 100 times in 6 hours is paused
    for 24 hours.
  - The top-level `type` is the event (e.g. `Deployment.failed`);
    `details.status` is not reliable.
- **Webhook API:** `notificationRuleCreate(input: { workspaceId, projectId,
  eventTypes, ephemeralEnvironments, channelConfigs })`, plus Update and
  Delete.
  - `channelConfigs` is an untyped JSON scalar:
    `[{ type: "webhook", url, headers }]`.
  - `headers` is a name-to-value map. This is confirmed by Railway's own
    dashboard (ProjectSettings chunk: `Object.fromEntries` on save,
    `Object.keys` on read).
- **Event types** come from Railway's dashboard bundle, not its docs:
  - `Deployment.crashed`, `Deployment.oom_killed`, `Deployment.failed`.
  - `Monitor.triggered`: CPU/RAM monitors, with `details.measurement`.
  - `VolumeAlert.triggered`: with `details.diskUsagePercent`.
- **Test Webhook** (also from the dashboard bundle) sends a sample payload,
  shaped like this:
  - `type`: the first event the form selected, or `Deployment.created`.
  - `severity`: `info`.
  - `resource`: workspace name `Sample Workspace`, the real project, and
    environment `{ id: "env-sample" }`.
  - No service, no deployment, and empty `details`.

## Decisions

1. **Scopes:** `openid email profile offline_access workspace:member
   project:member`, with `prompt=consent`.
   - `prompt=consent` means a refresh token is always issued and the person
     picks workspaces/projects each time.
   - Member is the lowest role that can restart, redeploy, roll back and
     create project webhooks.
   - `email profile` are required for `me.workspaces`.
   - Project scopes let someone share single projects, read through
     `externalWorkspaces`.
2. **PKCE without storage:** the verifier is an HMAC of the signed OAuth state
   (`BETTER_AUTH_SECRET`).
3. **One connection per Railway person per Lor workspace:** `externalId` is
   `<sub>:<lorWorkspaceId>`.
4. **All three write tools are off by default** (Jacob, review of `786fb8e`).
   - A manager turns them on per connection.
   - They are non-read-only, so approval gates apply.
   - Stateful writes require a recorded approval for the exact action and
     target. A successful write consumes it; a failed write retains it.
     `confirmDatabase` alone grants no authorization.
5. **Project webhooks are opt-in per project.** PR environments are off unless
   switched on per project.
6. **Railway's Test Webhook is a connectivity check** (Jacob, review). It
   updates "last event" and answers 200. It wakes no listener and sets no
   dedupe key.

## As built

**Env:** `RAILWAY_OAUTH_CLIENT_ID`, `RAILWAY_OAUTH_CLIENT_SECRET`.
- Optional, but set them together; they need `INTEGRATION_ENCRYPTION_KEY`.
- Without them the connector shows as Unavailable.

**Connect** (`connectRailway` in `integrations/handlers.ts`):
- The flow is `connectUrlFor` → Railway consent →
  `/integrations/railway/callback` (web) → `POST …/integrations/railway/connect`.
- The code is exchanged with Basic auth and the PKCE verifier.
- `/oauth/me` names the account.
- Tokens and a per-connection webhook secret are stored encrypted.
- **Reconnect, same account:**
  - The secret is kept.
  - The newly shared projects are listed with the new token. Projects no
    longer shared lose their Railway rule, removed with the old token while it
    is still stored, else with the new token.
  - If that list is incomplete, nothing is removed. The receiver still hears
    only tracked projects.
- **Another account:** the old account's rules are removed with its token
  before the swap wipes it.
- Rules Railway doesn't confirm removing are reported in a warning toast.

**Token refresh** (`getRailwayAccessToken`,
`packages/lor/src/providers/railway.ts`):
- Refreshes a minute before expiry, under a per-connection advisory lock
  (`railway-refresh:<externalId>`). The newest `refresh_token` is always
  stored. Every refresh write is conditioned on the refresh token read under
  the lock, so a reconnect that replaced the credentials meanwhile is never
  overwritten.
- Outcomes are classified:
  - A 4xx answer means Railway refused, and the old refresh token was not
    spent.
  - A timeout, 5xx or unreadable answer is **unknown**.
  - So is a successful refresh whose save failed.
- On an unknown outcome or `invalid_grant`, the stored refresh token is
  dropped (quarantined) instead of being resent. Calls then fail with "reconnect
  Railway". Lor never risks reusing a rotated token, which would revoke the
  authorization.
- **Auth retry:** on "Not Authorized" (or HTTP 401/403), `railwayGraphql`
  probes `me`.
  - It refreshes and retries once only when the probe confirms the token
    itself was refused.
  - A permission denial or an inconclusive probe keeps the original error.

**Tools** (`packages/lor/src/railway.ts`):

| Tool | GraphQL | Default |
|---|---|---|
| `list_railway_projects` | `me.workspaces` → `workspace.projects` (paged) + `externalWorkspaces`, then `projectsByIds` in batches of 50 | on |
| `list_railway_services` | `environments(projectId)` (paged), then `environment.serviceInstances` with `latestDeployment`; up to 100 services per call across environments, with a `nextCursor` (environment + service cursor) for the rest | on |
| `list_railway_deployments` | `deployments(input, first, after)`; returns `nextCursor` | on |
| `get_railway_logs` | `deploymentLogs` / `buildLogs` / `httpLogs` / `environmentLogs`; 100 lines default, 500 max, 60k chars | on |
| `restart_railway_service` | `deploymentRestart` | off |
| `redeploy_railway_service` | `serviceInstanceRedeploy` | off |
| `rollback_railway_deployment` | `deploymentRollback`, after checking `canRollback` | off |

- **Paging bounds:**
  - Projects: up to 10 pages of 100 per workspace, at most 50 workspaces.
  - Environments, services and volumes: up to 5 pages of 100.
  - Results past a bound say `truncated`.
  - `list_railway_projects` points at `list_railway_services` for a project
    whose environments or services were cut.
- **Logs:** `startDate` after `endDate`, or a `startDate` in the future with
  no `endDate`, is refused before calling Railway.
- **Stateful guard** (fails safe):
  - Confirmation is needed when a volume is mounted on the service. Volumes are
    paged; if Lor can't read them all, it also asks.
  - It is needed when the image, repo or service name looks like a database.
    The service's current source is checked, plus the *target* deployment's
    `meta.image` / `meta.repo` / `serviceManifest.source`, for restarts and
    rollbacks of other deployments.
  - It is also needed when the check itself fails.
  - The target and the running deployment are checked independently.
- **Write receipts:**
  - A mutation counts only when it returns `true`.
  - `false` is a failure.
  - A missing receipt, a timeout or a 5xx returns
    `{ error, outcome: "unknown" }`, telling the agent to check the deployment
    and never repeat automatically, as Attio does.
  - All three are in `SIDE_EFFECT_TOOLS`: a retried step replays them, and
    `export_tool_result` refuses them. An identical call made while one is
    running in the same run joins it instead of running again.

Also part of the tools wiring:
- The prompt line `RAILWAY_PROMPT_LINE` is in `packages/lor/src/index.ts`,
  along with the trail labels.
- Write tools record the touch kind `railway_service`.

**Project webhooks:** the "Project events" section on the connector page
(`railway-webhook-setup.tsx`, managers only):
- **Switching a project on** (`PUT …/projects/{projectId}/webhook`):
  - Creates a notification rule with the five event types and the
    `X-Webhook-Secret` header.
  - Saves it in `railway_webhook`.
  - If the save fails, the new rule is deleted again.
  - When `NEXT_PUBLIC_API_URL` isn't public HTTPS, the project is tracked with
    no rule (`rule_id` null, "Webhook set up by hand"). The manual setup shows
    the URL, the header name and, on request, its value.
  - When Railway refuses Lor's own rule (for example, the role is too low),
    the "by hand" panel lists untracked projects; marking one sends
    `manual: true`, which tracks it without creating a rule.
  - A rule created before a failed save is kept until the database says
    whether the save landed, then deleted only if no row has it (with a token
    taken before the change, so a disconnect in between doesn't block it). If
    Railway keeps it, the error tells the manager to remove it by hand.
  - Turning off a project whose webhook was made by hand warns that Lor
    doesn't remove it: delete it in Railway's Settings → Webhooks.
- **Switching a project off** removes Railway's rule first. The row goes only
  once Railway confirmed.
  - Otherwise the row stays with `removing_since` set: it is ignored by the
    receiver, shown as "Removing the webhook…", and retried when the section
    loads.
- **Disconnect** removes rules before deleting the connection. Any that
  Railway kept are named in a warning toast.
- **Serialized:** every change runs under a per-connection advisory lock
  (`railway-webhook:<connectionId>`) and returns the saved state. Turning a
  project on rechecks under the lock that the connection is still active and
  reads its secret there. Disconnect deletes the connection under the same
  lock, and a reconnect holds the prior connection's lock through cleanup and
  the credential swap.

**Receiver** (`apps/api/src/routes/v1/integrations/railway/index.ts`,
`POST /v1/integrations/railway/webhook/{connectionId}`):
1. Checks `X-Webhook-Secret` in constant time.
2. Validates the payload with Zod and records `webhook_received_at`.
3. Answers 200 without dispatching when any of these holds:
   - the type is unknown (an own-key `Map`, so array-valued types can't
     match);
   - it is a Test Webhook sample;
   - the payload lacks real (UUID) project and environment ids, or, for a
     deployment event, service and deployment ids;
   - the project isn't tracked for this connection, or is being removed;
   - it is a PR environment the project didn't opt into;
   - no listener is on.
4. Classifies from `type`: `deployment_crashed` (crashed, oom_killed),
   `deployment_failed`, `resource_alert` (Monitor, VolumeAlert).
5. **No dropped alerts:**
   - An in-flight Redis lock (120 s) holds one delivery per event. It carries a
     per-attempt token: it is renewed while dispatching and released only by
     its owner (compare-and-delete). `done` is checked again once the claim is
     taken, and a failed read of the retry state answers 503 instead of
     delivering again.
   - The listeners that already have the event are kept in a Redis set and
     skipped on Railway's retry, and the card posted to each chat is kept and
     reused (`retry` in `dispatchConnectorEvent`), so a retry never posts or
     pings twice. Saved cards are scoped to the Railway type, so an
     `oom_killed` retry never reuses a "crashed" card. On a retry, a listener
     that needs a card does no inbox or Act work until it has one, and its
     inbox note is keyed by a per-event id (Redis, until the event is done),
     so a retry reuses the note an earlier attempt added and still flushes it.
   - If any listener's card, delivery log, inbox or Act run failed
     (`DispatchOutcome.failed`, new in `connector-triggers.ts`), the lock is
     released and Railway gets a 503, so it retries.
   - The dedupe marker is set only once every listener has the event. A crash
     mid-delivery leaves no marker, and the lock expires.
6. **Dedupe windows:** crashes are per deployment for 15 minutes; failures per
   deployment for 24 hours; alerts per type, monitor or volume and environment
   for 30 minutes. Redis trouble delivers anyway.
7. **The card** (`railwayNotificationEmbed`) shows the event, service ·
   environment, project, commit on branch, severity, and a link to the
   deployment. The listening agent gets every id, so it can call the tools.

**Logo:** Railway's monochrome mark from simple-icons (CC0), on web and mobile.

## Railway OAuth app setup

1. A Railway workspace admin opens **Settings → Developer → New OAuth App**
   and creates a **Web (Confidential)** app named "Lor".
2. Add the redirect URIs:
   - `https://<APP_BASE_URL host>/integrations/railway/callback`
   - `http://localhost:3000/integrations/railway/callback` for local work.
3. Copy the client secret (it is shown once). Set `RAILWAY_OAUTH_CLIENT_ID`
   and `RAILWAY_OAUTH_CLIENT_SECRET` on the API and worker.
4. Scopes are requested on the authorize URL; nothing to configure.

## Rollout

- Run `pnpm db:push`. It:
  - adds `railway` to `integration_provider`;
  - adds `railway_service` to `touch_kind`;
  - creates `railway_webhook` (nullable `rule_id`, `removing_since`);
  - creates `bot_message_fanout` for durable per-recipient notification checkpoints;
  - adds `approval.executed_at` and `agent_run_queue.refund_attempt` for consumed
    write approvals and attempt-scoped steering recovery.
  - No data moves. Apply these schema changes before deploying the updated code.
- Deploy API, worker and web together. Mobile picks up the icon with the next
  `eas update`.
- Events need a public HTTPS `NEXT_PUBLIC_API_URL`.
- Write tools are off: turn them on in the connector's tools before asking an
  agent to restart anything.

## How it was checked

- `pnpm run check-types` and `pnpm run check` (Biome) pass.
- All 22 GraphQL documents were validated with `graphql-js` against Railway's
  live introspection.
- These were seen live:
  - Railway's error shape (HTTP 200, `Not Authorized`, `traceId`);
  - the token endpoint's error for bad client credentials;
  - the dashboard's header and Test Webhook code.
- Not run:
  - the app against a database (needs `db:push`);
  - the OAuth flow, any tool call, rule creation, or a real delivery.

## Not checked, and open

- **No OAuth app yet:** the code exchange, `/oauth/me`, refresh rotation and
  every authenticated call are unverified.
- **Alert payload fields** for `Monitor.triggered` and `VolumeAlert.triggered`
  come from the dashboard bundle. The receiver keeps their plain `details`
  values either way.
- **A create with an unknown outcome** (timeout) can leave a rule Lor never got
  an id for. The error tells the manager to check the project's Settings →
  Webhooks. If it did land, it is harmless: the receiver ignores untracked
  projects.
- **Disabling during an in-flight delivery** doesn't stop that delivery; the
  next event is ignored.
- **Quarantine needs a database:** if the database is down when a rotated token
  can't be saved, the quarantine write fails too (it is logged).

## Test checklist for Jacob

1. Create the OAuth app (above), set the two env vars, run `pnpm db:push`, and
   deploy or restart the API.
2. Settings → Connectors → Railway → Connect. Share a workspace or a project on
   Railway's screen. You should land back as Connected · your name.
3. In a session ask "what's running on Railway?" and "show the last errors in
   <service>" (`get_railway_logs` with `@level:error`).
4. Under **Project events**, switch a project on. Railway's project Settings →
   Webhooks should show a webhook to `/v1/integrations/railway/webhook/…` with
   an `X-Webhook-Secret` header.
5. Press **Test Webhook** in Railway. "Last event" updates, and no card posts.
6. Add a listener for **Deployment crashed**. Deploy something that exits
   non-zero: one card should post, not one per restart.
7. Turn on `restart_railway_service` in the connector's tools and ask the
   agent to restart. For a database it should ask first. Add an approval gate
   to try approvals.
8. Reconnect and un-share that project. Its Railway webhook should disappear.
   Then disconnect: any remaining webhooks are removed, or named in a toast.
