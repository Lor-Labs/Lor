# Railway connector

Built 2026-11-29, uncommitted. An official `railway` connector: agents read
Railway projects, services, deployments and logs, restart, redeploy or roll
back a service, and hear when a deployment crashes, fails or a resource alert
fires. Asked for by Jacob in #dev (he approved Login with Railway and
registering a Railway OAuth app). Listeners follow `agents-and-chats.md`
(decisions 40 to 43), like Granola and Circleback.

Nothing here was run against a real Railway account: no OAuth app exists yet.
What was checked is listed at the end.

## Vendor facts (read 2026-11-29)

- **OIDC discovery** (fetched live):
  `https://backboard.railway.com/oauth/.well-known/openid-configuration`.
  Authorize `/oauth/auth`, token `/oauth/token`, userinfo `/oauth/me`
  (`sub`, `email`, `name`, `picture`). PKCE `S256` only. Token auth
  `client_secret_basic`. Scopes offered: `openid email profile offline_access
  workspace:{admin,member,viewer} project:{admin,member,viewer} notifications
  ssh_keys`.
- **Tokens** ([docs](https://docs.railway.com/integrations/oauth/login-and-tokens)):
  access tokens last 1 hour. A refresh token needs `offline_access` and
  `prompt=consent`. Refresh tokens rotate (1-year life, at most 100 per
  authorization). Reusing a rotated one revokes the whole authorization.
- **GraphQL** `https://backboard.railway.com/graphql/v2`: introspection is
  open, and every query and mutation Lor sends was validated against the live
  schema. Auth and permission failures come back as HTTP 200 with
  `errors[].message: "Not Authorized"` and a per-error `traceId`.
- **Project webhooks** ([docs](https://docs.railway.com/observability/webhooks)):
  they are not signed. Up to 20 custom headers per webhook, with values that
  are encrypted and write-only. Retried up to 3 times; 2xx/3xx counts as
  delivered. Best effort and unordered. A URL that fails 100 times in 6 hours
  is paused for 24 hours. The payload's top-level `type` is the event (e.g.
  `Deployment.failed`); `details.status` is not reliable.
- **Webhook API:** `notificationRuleCreate(input: { workspaceId, projectId,
  eventTypes, ephemeralEnvironments, channelConfigs })` and its Update/Delete
  mutations. `channelConfigs` is an untyped JSON scalar. The shape `{ type:
  "webhook", url, headers }` comes from an open-source integration
  (superplane PR #5083) and Railway's skills doc (headers are a name-to-value
  map).
- **Event types** come from Railway's dashboard bundle (they are not in the
  docs): `Deployment.crashed`, `Deployment.oom_killed`, `Deployment.failed`,
  `Monitor.triggered` (CPU/RAM monitors, `details.measurement`), and
  `VolumeAlert.triggered` (`details.diskUsagePercent`).

## Decisions

1. **Scopes:** `openid email profile offline_access workspace:member
   project:member`, plus `prompt=consent` so a refresh token is always
   issued and the person picks workspaces/projects each time.
   - Member is the lowest role that can restart, redeploy, roll back and
     create project webhooks.
   - Admin was not requested, because the token is capped at the person's
     own role anyway.
   - `email profile` are required for `me.workspaces`.
   - Project scopes let someone share single projects, read through
     `externalWorkspaces`.
2. **PKCE without storage:** the verifier is an HMAC of the signed OAuth state
   (`BETTER_AUTH_SECRET`), so the callback recomputes it.
3. **One connection per Railway person per Lor workspace:** `externalId` is
   `<sub>:<lorWorkspaceId>`, so one person can connect several Lor workspaces.
4. **Write tools:** restart and redeploy are on by default. Rollback is off by
   default. All three are non-read-only, so approval gates and tool profiles
   apply as usual.
   - Each one refuses a database image or a service with a volume until the
     agent passes `confirmDatabase: true`, which the prompt allows only after
     the person confirmed.
5. **Project webhooks are opt-in per project** on the connector page. PR
   environments are off unless switched on per project.

## As built

**Env:** `RAILWAY_OAUTH_CLIENT_ID`, `RAILWAY_OAUTH_CLIENT_SECRET` (optional,
set together, need `INTEGRATION_ENCRYPTION_KEY`). Without them the connector
shows as Unavailable.

**Connect:**
- The flow is `connectUrlFor` → Railway consent →
  `/integrations/railway/callback` (web) → `POST
  /workspaces/{slug}/integrations/railway/connect`.
- The handler exchanges the code with Basic auth and the PKCE verifier,
  reads `/oauth/me`, and stores the tokens encrypted. It also generates a
  per-connection webhook secret, stored encrypted in `webhook_secret`.
- A reconnect keeps the secret its rules already send. Switching to another
  Railway account deletes the old account's rules with its token, read before
  the tokens are wiped.

**Token refresh:** `getRailwayAccessToken`
(`packages/lor/src/providers/railway.ts`):
- It refreshes a minute before expiry, under a per-connection advisory lock
  (`railway-refresh:<externalId>`), the same way as Linear. It re-reads the row
  under the lock and always stores the returned `refresh_token`.
- On "Not Authorized", `railwayGraphql` probes `me`. Only a failing probe
  forces one refresh-and-retry, so permission denials don't rotate the
  token.

**Tools** (`packages/lor/src/railway.ts`):

| Tool | GraphQL |
|---|---|
| `list_railway_projects` | `me.workspaces` + `externalWorkspaces`, then `projectsByIds` (environments, services) |
| `list_railway_services` | `project.environments.serviceInstances` with `latestDeployment` |
| `list_railway_deployments` | `deployments(input: { projectId, serviceId, environmentId, status: { in } })`, with commit/branch from `meta`, plus `canRollback` |
| `get_railway_logs` | `deploymentLogs` / `buildLogs` (limit, filter, start/end), `httpLogs` / `environmentLogs` (the CLI's anchored window); default 100 lines, max 500, output capped at 60k chars |
| `restart_railway_service` | `deploymentRestart` |
| `redeploy_railway_service` | `serviceInstanceRedeploy` |
| `rollback_railway_deployment` | `deploymentRollback`, after checking `canRollback` |

Also part of the tools wiring:
- The prompt line `RAILWAY_PROMPT_LINE` tells the agent to read before
  acting, never touch databases or volumes unconfirmed, prefer the least
  disruptive fix, and link Railway URLs.
- Tool trail labels and details are in `packages/lor/src/index.ts`.
- The touch kind `railway_service` is recorded by the write tools.
- Nothing is attachable from the composer.

**Project webhooks:** the "Project events" section on the connector page
(`railway-webhook-setup.tsx`, managers only):
- Lists projects, each with a switch (`PUT
  …/integrations/railway/projects/{projectId}/webhook`), plus a "PR
  environments" switch.
- Lor creates one notification rule per project with the five event types
  and an `X-Webhook-Secret` header, and saves it in `railway_webhook`. If
  Railway refuses headers as a map, the `[{ name, value }]` form is tried
  once.
- Disconnecting deletes the rules (best effort) and the rows cascade.
- When `NEXT_PUBLIC_API_URL` isn't public HTTPS, or a manager prefers it,
  "Set a webhook up by hand" shows the URL, the header name, and the header
  value on request (`GET …/railway/webhook-secret`).
- The status line shows when the last delivery arrived
  (`webhook_received_at`).

**Receiver** (`apps/api/src/routes/v1/integrations/railway/index.ts`,
`POST /v1/integrations/railway/webhook/{connectionId}`):
1. Compares `X-Webhook-Secret` in constant time and records
   `webhook_received_at`.
2. Classifies from `type` only:
   - `deployment_crashed` covers crashed and oom_killed.
   - `deployment_failed`.
   - `resource_alert` covers `Monitor.triggered` and
     `VolumeAlert.triggered`.
3. Skips PR environments unless the project's rule opted in.
4. Claims a Redis key so crash loops and retries collapse. The claim is
   released on a dispatch failure.
   - Crashes: per deployment, 15 minutes.
   - Failures: per deployment, 24 hours.
   - Alerts: per type, monitor or volume and environment, 30 minutes.
5. Dispatches with a Railway card (`railwayNotificationEmbed`: event, service
   · environment, project, commit on branch, severity, link to the deployment
   in the dashboard).
   - The listening agent gets the workspace, project, environment, service and
     deployment ids, so it can call the tools directly.
   - Act sessions group per service and environment.

**Logo:** Railway's monochrome mark from simple-icons (CC0),
`packages/ui/src/lib/railway-logo.ts`, used on web (`RailwayLogo`) and mobile
(`ConnectorIcon`). The chat card is the shared connector embed card, branded
through `siteName: "Railway"`.

## Railway OAuth app setup

1. A Railway workspace admin opens workspace **Settings → Developer → New
   OAuth App** and creates a **Web (Confidential)** app named "Lor".
2. Redirect URIs:
   - `https://<APP_BASE_URL host>/integrations/railway/callback` for
     production.
   - `http://localhost:3000/integrations/railway/callback` for local
     development.
3. Copy the client secret (it is shown once). Set `RAILWAY_OAUTH_CLIENT_ID`
   and `RAILWAY_OAUTH_CLIENT_SECRET` on the API and worker.
4. Scopes are requested on the authorize URL (`RAILWAY_SCOPES`); nothing to
   configure on the app.

## Rollout

- `pnpm db:push`:
  - adds `railway` to `integration_provider`;
  - adds `railway_service` to `touch_kind`;
  - creates `railway_webhook`.
  - No data moves.
- Deploy API, worker and web together. Mobile picks up the icon with the next
  `eas update`.
- Events need a public HTTPS `NEXT_PUBLIC_API_URL`.

## How it was checked

- `pnpm run check-types` (22 tasks) and `pnpm run check` (Biome) pass.
- Every GraphQL document in `packages/lor/src/railway.ts` and the provider
  was validated with `graphql-js` against Railway's live introspection.
- Railway's error shape (HTTP 200, `Not Authorized`, `traceId`) and the
  token endpoint's error for bad client credentials were seen live.
- Not run: the app against a database (the schema change needs `db:push`), the
  OAuth flow, any tool call, rule creation, or a real delivery.

## Not checked, and open

- **No OAuth app yet**, so the code exchange, `/oauth/me`, refresh rotation and
  every authenticated call are unverified.
- **The webhook header shape** inside `channelConfigs` (map vs. list) is
  inferred; the fallback covers one wrong guess.
- **Alert payloads:** field names for `Monitor.triggered` and
  `VolumeAlert.triggered` come from the dashboard bundle; the receiver keeps
  their plain `details` values either way.
- **Railway's Test Webhook** sends a sample payload, which would reach
  listeners as a real event (its ids are placeholders).
- **A refresh that succeeds at Railway but fails to save** loses the rotated
  token and needs a reconnect; the window is one database write.

## Test checklist for Jacob

1. Create the OAuth app (above), set the two env vars, run `pnpm db:push`, and
   deploy or restart the API.
2. Settings → Connectors → Railway → Connect. On Railway's screen, share a
   workspace or a project. You should land back on the connector page as
   Connected · your name.
3. In a session ask "what's running on Railway?" (projects, services) and
   "show the last errors in <service>" (`get_railway_logs` with
   `@level:error`).
4. Under **Project events**, switch a project on. In Railway's project
   Settings → Webhooks a webhook to `/v1/integrations/railway/webhook/…` with
   an `X-Webhook-Secret` header should appear.
5. Add a listener for **Deployment crashed** with an agent in a chat. Deploy
   something that exits non-zero: one card should post (not one per
   restart), and the agent should read the logs.
6. Ask the agent to restart the service. It should ask first if the service
   is a database. Add an approval gate on `restart_railway_service` to try
   approvals.
7. Switch the project off (the Railway webhook disappears), then disconnect
   (any remaining rules are removed).
