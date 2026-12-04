// Creates or updates the Postgres roles the DBHub MCP server connects as
// (reference/dbhub.md): lor_mcp_read (SELECT, read-only transactions) and
// lor_mcp_write (adds INSERT, UPDATE, DELETE; no schema changes). Neither can
// read the tables holding tokens, credentials or ciphertext. Idempotent:
// re-run after a db:push that adds tables. Run as the database owner:
//   pnpm db:mcp-roles [--url <owner url>] [--write-tables a,b] [--host h:port] [--rotate]
import { randomBytes } from "node:crypto"
import { parseArgs } from "node:util"
import postgres from "postgres"

const READ_ROLE = "lor_mcp_read"
const WRITE_ROLE = "lor_mcp_write"

// Tables holding tokens, credentials, ciphertext or join codes: never granted.
const SECRET_TABLES = new Set([
  "account",
  "session",
  "verification",
  "two_factor",
  "integration_connection",
  "personal_account",
  "mcp_server",
  "mcp_server_oauth_attempt",
  "custom_tool",
  "workspace_inference_key",
  "environment_variable",
  "push_token",
  "session_preview_link",
  "workspace_invite",
  "channel_discord_link",
  "discord_agent_webhook",
])

// A column named like a secret in a table missing from SECRET_TABLES stops the
// script, so a new secret table is never granted by a routine re-run.
const SECRET_COLUMN =
  /(^|_)(token|secrets?|password|passwd|api_?key|private_key|credentials?|ciphertext|backup_codes|encrypted)(_|$)/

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

const ident = (name: string) => `public."${name.replaceAll('"', '""')}"`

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
  const columns = await tx<{ table: string; column: string }[]>`
      select table_name as table, column_name as column
      from information_schema.columns
      where table_schema = 'public'
    `
  const unlisted = columns.filter(
    ({ table, column }) =>
      !SECRET_TABLES.has(table) &&
      !column.endsWith("_expires_at") &&
      SECRET_COLUMN.test(column)
  )
  if (unlisted.length > 0) {
    throw new Error(
      `These columns look like secrets but their tables are not withheld:\n${unlisted
        .map(({ table, column }) => `  ${table}.${column}`)
        .join(
          "\n"
        )}\nAdd each table to SECRET_TABLES in packages/db/src/scripts/mcp-roles.ts, or narrow SECRET_COLUMN if it is not a secret.`
    )
  }

  const readable = relations
    .filter(({ name }) => !SECRET_TABLES.has(name))
    .map(({ name }) => name)
  const baseTables = new Set(
    relations
      .filter(
        ({ name, kind }) =>
          !SECRET_TABLES.has(name) && (kind === "r" || kind === "p")
      )
      .map(({ name }) => name)
  )
  const requested = values["write-tables"]
    ?.split(",")
    .map((name) => name.trim())
    .filter(Boolean)
  const notWritable = requested?.filter((name) => !baseTables.has(name)) ?? []
  if (notWritable.length > 0) {
    throw new Error(
      `Not a table this script can grant writes on: ${notWritable.join(", ")}`
    )
  }
  const writable = requested ?? [...baseTables]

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
  await tx.unsafe(
    `grant connect on database "${database.replaceAll('"', '""')}" to ${roles}`
  )
  await tx.unsafe(`grant usage on schema public to ${roles}`)
  await tx.unsafe(`revoke all on all tables in schema public from ${roles}`)
  await tx.unsafe(`revoke all on all sequences in schema public from ${roles}`)
  for (const name of readable) {
    await tx.unsafe(`grant select on ${ident(name)} to ${roles}`)
  }
  for (const name of writable) {
    await tx.unsafe(
      `grant insert, update, delete on ${ident(name)} to ${WRITE_ROLE}`
    )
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

  return {
    readable: readable.length,
    writable: writable.length,
    withheld: relations
      .filter(({ name }) => SECRET_TABLES.has(name))
      .map(({ name }) => name),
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
    `${READ_ROLE}: read on ${result.readable} tables and views.\n${WRITE_ROLE}: read on the same, write on ${result.writable} tables.\nWithheld from both: ${result.withheld.join(", ") || "none"}.`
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
    console.log(
      "\nNew passwords, shown once. The URLs reuse the owner URL's host; use the address DBHub reaches the database at (--host)."
    )
    for (const [role, password] of entries) {
      const url = new URL(ownerUrl)
      url.username = role
      url.password = password
      if (values.host) url.host = values.host
      const name = role === READ_ROLE ? "DBHUB_READ_URL" : "DBHUB_WRITE_URL"
      console.log(`  ${name}=${url.toString()}`)
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await tx.end()
}
