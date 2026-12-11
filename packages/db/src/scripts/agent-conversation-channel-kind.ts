// Decision 61 adds the `channel` kind to agent conversations, and the push
// creates a unique index whose predicate names it. Postgres refuses a new
// enum value in the transaction that adds it, so it is added here first, in
// its own committed statement.
//
// scripts/push.mjs runs this before every `pnpm db:push`. A no-op once the
// value exists, and on a new database (the push creates the type with it).
// Take it out of push.mjs once every environment has pushed.
//
//   pnpm --filter @repo/db exec tsx src/scripts/agent-conversation-channel-kind.ts
import { sql } from "drizzle-orm"
import { closeDb, db } from "../index"

const [type] = await db.execute(
  sql`select 1 from pg_type where typname = 'agent_conversation_kind'`
)
if (type) {
  await db.execute(
    sql`alter type agent_conversation_kind add value if not exists 'channel' before 'request'`
  )
}
await closeDb()
