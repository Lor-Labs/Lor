// Decision 59 (reference/agents-and-chats.md): an agent is a subscriber of
// the sessions it starts, and hears what people say there through that
// subscription, no longer through a report of every turn. Sessions agents
// started before have no such subscription, so each open one gets its
// starting agent here: the agent of the conversation that started it, or
// for a session from before conversations the first agent of its chat.
//
// scripts/push.mjs runs this before every `pnpm db:push`. It runs once per
// database, on the push that brings `agent_session.preview_picture` (the
// same release): it adds that column itself in the same transaction. Later
// an agent a person took off a session must stay off. A no-op once the
// column is there, and on a new database. Take it out of push.mjs once every
// environment has pushed.
//
//   pnpm --filter @repo/db exec tsx src/scripts/agent-session-subscriptions.ts
import { sql } from "drizzle-orm"
import { closeDb, db } from "../index"

const exists = async (table: string, column?: string) => {
  const rows = column
    ? await db.execute(
        sql`select 1 from information_schema.columns where table_schema = current_schema() and table_name = ${table} and column_name = ${column}`
      )
    : await db.execute(
        sql`select 1 from information_schema.tables where table_schema = current_schema() and table_name = ${table}`
      )
  return rows.length > 0
}

if (
  (await exists("agent_session", "conversation_id")) &&
  (await exists("agent_conversation")) &&
  (await exists("channel_agent")) &&
  (await exists("thread_subscription")) &&
  !(await exists("agent_session", "preview_picture"))
) {
  const added = await db.transaction(async (tx) => {
    await tx.execute(
      sql`alter table agent_session add column preview_picture jsonb`
    )
    return tx.execute(sql`
      insert into thread_subscription (thread_root_id, user_id)
      select s.thread_root_id, starter.agent_id
      from agent_session s
      cross join lateral (
        select coalesce(
          (select c.agent_id from agent_conversation c where c.id = s.conversation_id),
          (select ca.agent_id from channel_agent ca
            where ca.channel_id = s.channel_id
            order by ca.created_at limit 1)
        ) as agent_id
      ) starter
      where s.origin = 'agent'
        and s.archived_at is null
        and starter.agent_id is not null
      on conflict do nothing
      returning thread_root_id`)
  })
  console.log(
    `Agent session subscriptions: ${added.length} open session(s) now have their starting agent as a subscriber.`
  )
} else {
  console.log("Agent session subscriptions: nothing to do.")
}
await closeDb()
