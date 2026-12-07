# DBHub: MCP access to Lor's own database

Status 2026-12-05: written (`deploy/dbhub/`, `pnpm db:mcp-roles`, the
`dbhub` Compose profile), not deployed or run.

Lor's agents read, and with approval write, Lor's own Postgres through
[DBHub](https://github.com/bytebase/dbhub) (MIT, Bytebase), connected as an
ordinary workspace MCP server. This is for the team running a Lor deployment,
ours or a self-hosted one; it is not a connector. Customers who want the same
for their own databases run their own MCP server and add it under MCP
connections.

- Image `bytebase/dbhub:2.1.0` plus `deploy/dbhub/dbhub.toml`, run as `node`.
  Streamable HTTP at `POST /mcp`; a bearer token on every request except
  `GET /healthz` (its web workbench at `/` needs it too). The image refuses to
  start unless `DBHUB_AUTH_TOKEN` holds at least one token (commas separate
  tokens, so `,` alone counts as none), because DBHub turns auth off otherwise.
- Two sources, so DBHub suffixes every tool with its source id:
  `execute_sql_lor`, `search_objects_lor`, `explain_sql_lor` (role
  `lor_mcp_read`, DBHub read-only mode) and `execute_sql_lor_write` (role
  `lor_mcp_write`). 200 rows per result, 30 s per statement.
- Guards, strongest first: the roles (no secret columns, no writes to login,
  credential or control tables, no schema changes, the read role in read-only
  transactions), Lor's approval gate on `execute_sql_lor_write`, DBHub's
  read-only mode, the timeout and row cap.

## 1. Roles: `pnpm db:mcp-roles`

`packages/db/src/scripts/mcp-roles.ts`, run with the database owner's URL
(`--url`, else `DATABASE_URL`). Idempotent; re-run after a `db:push` that adds
tables or columns. Every grant is column by column, never table-wide, so a new
table or column stays unreadable (and `SELECT *` on a table that gained one
fails) until the script has checked it. Columns come from `pg_attribute`, which
covers materialized views.

- Reads, both roles (decided 2026-12-04: hide secret columns, not whole tables):
  - every table and view in `public` in full, except:
  - `VISIBLE_COLUMNS`: 14 tables holding tokens, credentials, ciphertext or join
    codes (`account`, `session`, `two_factor`, `integration_connection`,
    `personal_account`, `mcp_server`, `custom_tool`, `workspace_inference_key`,
    `environment_variable`, `push_token`, `session_preview_link`,
    `workspace_invite`, `channel_discord_link`, `discord_agent_webhook`) grant
    only their listed columns. A column added later stays hidden until listed.
    `SELECT *` on them fails with "permission denied"; queries name columns.
    `mcp_server.headers` and `custom_tool.headers`, `url_template` and
    `body_template` are hidden too: they can hold a pasted token instead of a
    `{{secrets.*}}` reference.
  - `BLOCKED_TABLES`: `verification` (better-auth keeps password reset tokens in
    `identifier` as well as `value`) and `mcp_server_oauth_attempt`, not
    readable at all.
- `lor_mcp_read` runs in read-only transactions.
- `lor_mcp_write` also gets INSERT, UPDATE and DELETE on every table outside
  `WRITE_PROTECTED`, or only those in `--write-tables a,b`:
  - `WRITE_PROTECTED` is the 16 tables above plus `approval_policy`,
    `approval`, `agent_profile`, `workspace_member`, `workspace_role`, `user`,
    `invitation` and `channel_member`: a `session` row is a login, a changed
    `user.email` takes the account by password reset, and approval, profile,
    role or membership rows would let the write tool lift its own gate, approve
    its own requests, widen agents' tools or promote someone.
  - `WRITE_PROTECTED_COLUMNS` are never inserted or updated: `workspace`
    `owner_id`, `join_domain`, `promo_granted_at`; `channel` `owner_id`,
    `audience`; `agent_profile_id` on `agent` and `agent_session`.
  - No DELETE on tables whose `ON DELETE CASCADE` chains reach a protected
    table (cascades run with the owner's rights): today `agent`,
    `agent_session`, `channel`, `environment`, `environment_file`,
    `environment_repo`, `message`, `plan` and `workspace`.
  - No CREATE, ALTER, DROP or TRUNCATE: schema changes stay with `db:push`.
- Both: 30 s `statement_timeout`, 5 connections. The script stops if a role has
  superuser-like attributes, and if any column it would make readable is named
  like a secret (`token`, `secret`, `password`, `api_key`, `app_key`,
  `encrypted`, …), so a re-run never grants a new secret column or table.
- A role it creates gets a random hex password, printed once as
  `DBHUB_READ_PASSWORD` / `DBHUB_WRITE_PASSWORD` (Compose), with the matching
  `DBHUB_READ_URL` / `DBHUB_WRITE_URL` for other hosts (`--host h:port` swaps
  in the address DBHub reaches the database at). Later runs keep passwords; `--rotate` sets new
  ones. Works without superuser (CREATEROLE and table ownership suffice), so
  managed Postgres works too.

Customer chat content (`message`, `agent_step`, `harness_log`, …) stays
readable and writable (messages without DELETE); what Lor reads lands in
sessions and memory.

## 2a. Railway (Lor's own deployment)

1. Run the script against production with the `Postgres` service's
   `DATABASE_PUBLIC_URL`: `pnpm db:mcp-roles --url "<DATABASE_PUBLIC_URL>"`.
2. In the `lor.chat` project, production: New service → GitHub repo
   `Lor-Labs/Lor`, Root Directory `deploy/dbhub`, watch paths
   `deploy/dbhub/**`, healthcheck path `/healthz`. It deploys from the
   service's branch, so the files must be on it.
3. Variables:
   - `DBHUB_READ_URL` =
     `postgresql://lor_mcp_read:<password>@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.PGDATABASE}}`
   - `DBHUB_WRITE_URL` = the same with `lor_mcp_write` and its password
   - `DBHUB_AUTH_TOKEN` = `openssl rand -hex 32` (comma-separate two tokens to
     rotate without downtime)
   - `DBHUB_ALLOWED_HOSTS` = `${{RAILWAY_PUBLIC_DOMAIN}},healthcheck.railway.app`
     (DBHub answers 403 to any other hostname; Railway's healthcheck uses
     `healthcheck.railway.app`)
   - `PORT` = `8080`
4. Generate a public domain on port 8080.

Kept always on: Lor connects to each granted MCP server at the start of every
response with an 8 s limit, and a slept Railway service's first request can
return 502, so Serverless would drop the tools from the first turn after idle.

## 2b. Docker Compose (self-hosted)

1. `DATABASE_URL=postgresql://lor:<POSTGRES_PASSWORD>@localhost:5432/lor pnpm db:mcp-roles`
2. Put the two passwords, a token and your public hostname in `.env`
   (`DBHUB_READ_PASSWORD`, `DBHUB_WRITE_PASSWORD`, `DBHUB_AUTH_TOKEN`,
   `DBHUB_ALLOWED_HOSTS`; see `.env.example`).
3. `docker compose --profile dbhub up -d dbhub` serves it on `127.0.0.1:8090`.
4. Lor only connects to MCP servers on a public `https://` hostname (no IP
   literals, `localhost` or `.internal`; `customToolUrlIssue`,
   `mcp-guarded-fetch.ts`), even when DBHub runs beside it. Put a reverse proxy
   (Caddy, nginx) or a tunnel with TLS in front of port 8090.

## 3. Lor

1. Add an MCP server through a workspace change: URL `https://<host>/mcp`,
   header `Authorization: Bearer {{secrets.DBHUB_AUTH_TOKEN}}` (the approver
   types the token on the card), and a description that goes into Lor's
   prompt, e.g. "Lor's own Postgres. Secret columns are hidden: on account,
   session, integration_connection, mcp_server, custom_tool and the other
   credential tables, name the columns instead of SELECT *; verification is
   not readable. Writes go through execute_sql_lor_write and need approval;
   login, credential, approval, profile and role tables cannot be changed."
2. After it connects (Workspace settings → Tools → MCP servers → Review
   tools), enable the four tools and grant them only to the agent profiles
   that need them; `execute_sql_lor_write` can stay ungranted until wanted.
3. Workspace settings → Approvals: gate `execute_sql_lor_write`
   (`mcp_tool:<server_id>:execute_sql_lor_write`) and pick the approvers. New
   tools never inherit a rule, so it must be checked explicitly. The approver
   reads raw SQL; for recurring writes, add DBHub custom tools (a fixed
   statement with typed parameters, each its own MCP tool) and gate those.

Renaming a source renames its tools, and Lor treats a renamed tool as new:
the server's enabled tools and approval rules must be redone.

Rotation: add the new token beside the old one in `DBHUB_AUTH_TOKEN`, update the
MCP server's secret, then remove the old one; role passwords with `--rotate`.
To shut it off: remove the service, then `DROP ROLE lor_mcp_read, lor_mcp_write`
(after `DROP OWNED BY` each, which removes their grants).
