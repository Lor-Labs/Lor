// A person can no longer hide a chat (reference/agents-and-chats.md, "No
// Hide"), so `channel_member.hidden_at` is gone.
//
// scripts/push.mjs runs this before every `pnpm db:push`: it drops the
// column itself, so the push asks nothing about the rows that had one. A
// no-op once the column is gone, and on a new database. Take it out of
// push.mjs once every environment has pushed.
//
//   pnpm --filter @repo/db exec tsx src/scripts/chat-hide-removed.ts
import { sql } from "drizzle-orm"
import { closeDb, db } from "../index"

const [column] = await db.execute<{ found: number }>(sql`
  select count(*)::int as found from information_schema.columns
  where table_schema = current_schema()
    and table_name = 'channel_member' and column_name = 'hidden_at'`)

if (column?.found) {
  const [row] = await db.execute<{ count: number }>(
    sql`select count(*)::int as count from channel_member where hidden_at is not null`
  )
  await db.execute(sql`alter table channel_member drop column hidden_at`)
  console.log(
    `Chat hides removed: ${row?.count ?? 0} hidden chat(s) are back in their person's list.`
  )
} else {
  console.log("Chat hides removed: nothing to do.")
}
await closeDb()
