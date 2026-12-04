// Creates or updates the Postgres roles the DBHub MCP server connects as
// (reference/dbhub.md): lor_mcp_read (SELECT, read-only transactions) and
// lor_mcp_write (adds INSERT, UPDATE, DELETE; no schema changes). Secret
// columns are never readable and login, credential and control tables never
// writable. Idempotent: re-run after a db:push that adds tables or columns.
// Run as the database owner:
//   pnpm db:mcp-roles [--url <owner url>] [--write-tables a,b] [--host h:port] [--rotate]
import { randomBytes } from "node:crypto"
import { parseArgs } from "node:util"
import postgres from "postgres"

const READ_ROLE = "lor_mcp_read"
const WRITE_ROLE = "lor_mcp_write"

// Nothing worth reading once the secrets are hidden. verification: better-auth
// keeps password reset tokens in identifier as well as value.
const BLOCKED_TABLES = new Set(["verification", "mcp_server_oauth_attempt"])

// Tables holding tokens, credentials, ciphertext or join codes: only these
// columns are readable, so a column added later stays hidden until listed here.
// SELECT * on them fails; queries name their columns.
const VISIBLE_COLUMNS: Record<string, string[]> = {
  account: [
    "id",
    "account_id",
    "provider_id",
    "user_id",
    "access_token_expires_at",
    "refresh_token_expires_at",
    "scope",
    "created_at",
    "updated_at",
  ],
  session: [
    "id",
    "expires_at",
    "created_at",
    "updated_at",
    "ip_address",
    "user_agent",
    "user_id",
    "active_workspace_id",
    "impersonated_by",
  ],
  two_factor: ["id", "user_id"],
  integration_connection: [
    "id",
    "created_at",
    "updated_at",
    "workspace_id",
    "provider",
    "external_id",
    "provider_workspace_id",
    "account_login",
    "enabled_tools",
    "token_expires_at",
    "scope",
    "site",
    "webhook_id",
    "webhook_received_at",
    "avatar_url",
    "created_by",
    "status",
  ],
  personal_account: [
    "id",
    "created_at",
    "updated_at",
    "user_id",
    "workspace_id",
    "label",
    "unavailable_until",
    "provider",
    "external_id",
    "login",
    "name",
    "email",
    "avatar_url",
    "access_token_expires_at",
    "refresh_token_expires_at",
    "models",
  ],
  // headers can hold a pasted token instead of a {{secrets.*}} reference, and
  // a custom tool's URL and body templates can too.
  mcp_server: [
    "id",
    "created_at",
    "updated_at",
    "workspace_id",
    "created_by",
    "name",
    "description",
    "url",
    "auth_mode",
    "oauth_status",
    "oauth_authorized_by",
    "oauth_authorized_at",
    "enabled_tools",
    "tool_metadata",
  ],
  custom_tool: [
    "id",
    "created_at",
    "updated_at",
    "workspace_id",
    "created_by",
    "name",
    "description",
    "args_schema",
    "method",
  ],
  workspace_inference_key: [
    "workspace_id",
    "provider",
    "key_id",
    "last_four",
    "config",
    "created_by_id",
    "created_at",
  ],
  environment_variable: [
    "id",
    "environment_file_id",
    "key",
    "delivery",
    "hosts",
  ],
  push_token: ["id", "user_id", "platform", "created_at", "updated_at"],
  session_preview_link: [
    "id",
    "created_at",
    "updated_at",
    "session_id",
    "access",
    "expires_at",
    "created_by_id",
  ],
  workspace_invite: [
    "id",
    "workspace_id",
    "inviter_id",
    "channel_id",
    "max_uses",
    "uses",
    "expires_at",
    "created_at",
  ],
  channel_discord_link: [
    "channel_id",
    "workspace_id",
    "guild_id",
    "guild_name",
    "discord_channel_id",
    "discord_channel_name",
    "webhook_id",
    "webhook_creature",
    "agent_role_id",
    "agent_role_name",
    "linked_by_id",
    "created_at",
  ],
  discord_agent_webhook: [
    "channel_id",
    "agent_id",
    "webhook_id",
    "webhook_creature",
    "created_at",
  ],
}

// The write role reads these but never changes them: a session row is a login,
// and approval, profile, role or membership rows would let the write tool lift
// its own approval gate, widen agents' tools or promote someone. user holds
// role, is_bot and email (a changed email takes the account by password reset).
const WRITE_PROTECTED = new Set([
  ...BLOCKED_TABLES,
  ...Object.keys(VISIBLE_COLUMNS),
  "approval_policy",
  "approval",
  "agent_profile",
  "workspace_member",
  "workspace_role",
  "user",
  "invitation",
  "channel_member",
])

// Authorization columns in tables the write role may otherwise change:
// ownership, who may join or see, and which tool profile an agent runs with.
const WRITE_PROTECTED_COLUMNS: Record<string, string[]> = {
  workspace: ["owner_id", "join_domain", "promo_granted_at"],
  channel: ["owner_id", "audience"],
  agent: ["agent_profile_id"],
  agent_session: ["agent_profile_id"],
}

// Any readable column named like a secret stops the script, so a new secret
// column or table is never granted by a routine re-run.
const SECRET_COLUMN =
  /(^|_)(token|secrets?|password|passwd|(api|app)_?key|private_key|credentials?|ciphertext|backup_codes|encrypted)(_|$)/

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    "write-tables": { type: "string" },
    host: { type: "string" },
    rotate: { type: "boolean", default: false },
  },
})

const ownerUrl = values.url ?? process.env.DATABASE_URL
if (!ownerUrl) {
  console.error(
    "Pass --url or set DATABASE_URL to the database owner's connection string."
  )
  process.exit(1)
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`

// One connection, so a plain BEGIN/COMMIT is safe (sql.begin's handle is not
// callable in postgres.js's types).
const tx = postgres(ownerUrl, { max: 1, onnotice: () => {} })

async function apply() {
  const [{ name: database } = { name: "" }] = await tx<{ name: string }[]>`
    select current_database() as name
  `
  const relations = await tx<{ name: string; kind: string }[]>`
    select c.relname as name, c.relkind::text as kind
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
    order by c.relname
  `
  // pg_attribute, not information_schema.columns, which leaves out
  // materialized views.
  const columnRows = await tx<{ table: string; column: string }[]>`
    select c.relname as table, a.attname as column
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and a.attnum > 0
      and not a.attisdropped
    order by c.relname, a.attnum
  `
  const columnsOf = new Map<string, string[]>()
  for (const { table, column } of columnRows) {
    columnsOf.set(table, [...(columnsOf.get(table) ?? []), column])
  }

  // Granted column by column, never table-wide, so a column a later db:push
  // adds stays unreadable until this script has checked it.
  const readable = new Map<string, string[]>()
  for (const { name } of relations) {
    if (BLOCKED_TABLES.has(name)) continue
    const cols = columnsOf.get(name) ?? []
    const listed = VISIBLE_COLUMNS[name]
    readable.set(name, listed ? cols.filter((c) => listed.includes(c)) : cols)
  }

  const secretLooking = [...readable].flatMap(([table, cols]) =>
    cols
      .filter((c) => !c.endsWith("_expires_at") && SECRET_COLUMN.test(c))
      .map((c) => `  ${table}.${c}`)
  )
  if (secretLooking.length > 0) {
    throw new Error(
      `These columns would be readable but look like secrets:\n${secretLooking.join("\n")}\nIn packages/db/src/scripts/mcp-roles.ts, list the table's safe columns in VISIBLE_COLUMNS or add it to BLOCKED_TABLES, or narrow SECRET_COLUMN if it is not a secret.`
    )
  }

  const changeable = new Set(
    relations
      .filter(
        ({ name, kind }) =>
          !WRITE_PROTECTED.has(name) && (kind === "r" || kind === "p")
      )
      .map(({ name }) => name)
  )
  const requested = values["write-tables"]
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean)
  const refused = requested?.filter((name) => !changeable.has(name)) ?? []
  if (refused.length > 0) {
    throw new Error(
      `Not a table the write role may change: ${refused.join(", ")}`
    )
  }
  const writable = requested ?? [...changeable]

  // ON DELETE CASCADE runs with the table owner's rights, so deleting a row
  // whose cascades reach a protected table (environment_file into
  // environment_variable, user into account), or one --write-tables left out,
  // would change it after all.
  const writableSet = new Set(writable)
  const cascades = await tx<{ parent: string; child: string }[]>`
    select p.relname as parent, c.relname as child
    from pg_constraint k
    join pg_class p on p.oid = k.confrelid
    join pg_class c on c.oid = k.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where k.contype = 'f' and k.confdeltype = 'c' and n.nspname = 'public'
  `
  const cascadesTo = new Map<string, string[]>()
  for (const { parent, child } of cascades) {
    cascadesTo.set(parent, [...(cascadesTo.get(parent) ?? []), child])
  }
  const seen = new Set<string>()
  const reachesProtected = (table: string): boolean => {
    if (seen.has(table)) return false
    seen.add(table)
    return (cascadesTo.get(table) ?? []).some(
      (child) =>
        WRITE_PROTECTED.has(child) ||
        !writableSet.has(child) ||
        reachesProtected(child)
    )
  }
  const noDelete = writable.filter((table) => {
    seen.clear()
    return reachesProtected(table)
  })

  const passwords: Record<string, string> = {}
  for (const role of [READ_ROLE, WRITE_ROLE]) {
    const [existing] = await tx`select 1 from pg_roles where rolname = ${role}`
    if (!existing || values.rotate) {
      // Hex needs no quoting here or in a connection URL.
      const password = randomBytes(24).toString("hex")
      await tx.unsafe(
        `${existing ? "alter" : "create"} role ${role} login password '${password}'`
      )
      passwords[role] = password
    }
    await tx.unsafe(`alter role ${role} connection limit 5`)
    await tx.unsafe(`alter role ${role} set statement_timeout = '30s'`)
    await tx.unsafe(
      `alter role ${role} set idle_in_transaction_session_timeout = '60s'`
    )
  }
  await tx.unsafe(
    `alter role ${READ_ROLE} set default_transaction_read_only = on`
  )

  // Attributes are checked rather than set: changing them needs a superuser,
  // which managed Postgres (RDS, Supabase, Neon) does not hand out.
  const elevated = await tx<{ name: string }[]>`
    select rolname as name from pg_roles
    where rolname in (${READ_ROLE}, ${WRITE_ROLE})
      and (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
  `
  if (elevated.length > 0) {
    throw new Error(
      `${elevated.map(({ name }) => name).join(", ")} has superuser, createrole, createdb, replication or bypassrls; drop the role and run this again.`
    )
  }

  const roles = `${READ_ROLE}, ${WRITE_ROLE}`
  await tx.unsafe(`grant connect on database ${quote(database)} to ${roles}`)
  await tx.unsafe(`grant usage on schema public to ${roles}`)
  // Revoking on a table also revokes its column grants.
  await tx.unsafe(`revoke all on all tables in schema public from ${roles}`)
  await tx.unsafe(`revoke all on all sequences in schema public from ${roles}`)
  for (const [table, cols] of readable) {
    if (cols.length === 0) continue
    await tx.unsafe(
      `grant select (${cols.map(quote).join(", ")}) on public.${quote(table)} to ${roles}`
    )
  }
  for (const table of writable) {
    const fixed = WRITE_PROTECTED_COLUMNS[table] ?? []
    const cols = (columnsOf.get(table) ?? [])
      .filter((c) => !fixed.includes(c))
      .map(quote)
      .join(", ")
    if (cols) {
      await tx.unsafe(
        `grant insert (${cols}), update (${cols}) on public.${quote(table)} to ${WRITE_ROLE}`
      )
    }
    if (!noDelete.includes(table)) {
      await tx.unsafe(`grant delete on public.${quote(table)} to ${WRITE_ROLE}`)
    }
  }
  if (writable.length > 0) {
    await tx.unsafe(
      `grant usage on all sequences in schema public to ${WRITE_ROLE}`
    )
  }

  // Postgres 14 and older let every role create tables in public.
  const canCreate = await tx<{ name: string }[]>`
    select rolname as name from pg_roles
    where rolname in (${READ_ROLE}, ${WRITE_ROLE})
      and has_schema_privilege(rolname, 'public', 'CREATE')
  `

  const existing = new Set(relations.map(({ name }) => name))
  return {
    whole: [...readable.keys()].filter((t) => !VISIBLE_COLUMNS[t]).length,
    partial: Object.keys(VISIBLE_COLUMNS).filter((t) => existing.has(t)),
    blocked: [...BLOCKED_TABLES].filter((t) => existing.has(t)),
    writable: writable.length,
    noDelete: noDelete.length,
    protected: [...WRITE_PROTECTED].filter((t) => existing.has(t)),
    passwords,
    canCreate: canCreate.map(({ name }) => name),
  }
}

try {
  await tx`begin`
  const result = await apply().catch(async (err: unknown) => {
    await tx`rollback`
    throw err
  })
  await tx`commit`

  console.log(
    [
      `Both roles read ${result.whole} tables and views in full, and only the listed columns of ${result.partial.length}: ${result.partial.join(", ")}.`,
      `Not readable at all: ${result.blocked.join(", ") || "none"}.`,
      `${WRITE_ROLE} also writes ${result.writable} tables (no DELETE on ${result.noDelete} whose deletes cascade into protected ones, and never their authorization columns); it never changes ${result.protected.length} login, credential and control tables.`,
    ].join("\n")
  )
  if (result.canCreate.length > 0) {
    console.warn(
      `\nWarning: ${result.canCreate.join(", ")} can create tables in schema public. Run REVOKE CREATE ON SCHEMA public FROM PUBLIC if your app does not rely on it.`
    )
  }
  const entries = Object.entries(result.passwords)
  if (entries.length === 0) {
    console.log("\nPasswords unchanged (--rotate sets new ones).")
  } else {
    console.log("\nNew passwords, shown once (Docker Compose reads these):")
    for (const [role, password] of entries) {
      const name =
        role === READ_ROLE ? "DBHUB_READ_PASSWORD" : "DBHUB_WRITE_PASSWORD"
      console.log(`  ${name}=${password}`)
    }
    console.log(
      "\nOutside Compose (Railway), set the URLs instead. They reuse the owner URL's host; use the address DBHub reaches the database at (--host)."
    )
    for (const [role, password] of entries) {
      const url = new URL(ownerUrl)
      url.username = role
      url.password = password
      if (values.host) url.host = values.host
      const name = role === READ_ROLE ? "DBHUB_READ_URL" : "DBHUB_WRITE_URL"
      console.log(`  ${name}: ${url.toString()}`)
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await tx.end()
}
