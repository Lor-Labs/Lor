// LOR-204: a code session with an open pull request stays in the sidebar's
// Active view (`agent_session.open_pull_request_number`). Sessions from
// before are filled from their pull request lines: the newest
// session_pr_opened with no session_pr_merged for the same pull request. One
// closed without merging is listed until its session's review is next read
// from GitHub (getSessionReview corrects it) or the session is archived.
//
// scripts/push.mjs runs this before every `pnpm db:push`. It adds the column
// itself and fills it in the same run, so it happens once per database: a
// pull request the webhook later clears is never filled back in. A no-op once
// the column is there, and on a new database. Take it out of push.mjs once
// every environment has pushed.
//
//   pnpm --filter @repo/db exec tsx src/scripts/session-open-pull-requests.ts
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
  (await exists("agent_session")) &&
  (await exists("message")) &&
  !(await exists("agent_session", "open_pull_request_number"))
) {
  const filled = await db.transaction(async (tx) => {
    await tx.execute(
      sql`alter table agent_session add column open_pull_request_number integer`
    )
    return tx.execute(sql`
      update agent_session s
      set open_pull_request_number = (
        select (o.event_payload->>'pullRequestNumber')::int
        from message o
        where o.thread_root_id = s.thread_root_id
          and o.event_type = 'session_pr_opened'
          and not exists (
            select 1 from message m
            where m.thread_root_id = s.thread_root_id
              and m.event_type = 'session_pr_merged'
              and m.event_payload->>'pullRequestUrl' = o.event_payload->>'pullRequestUrl'
          )
        order by o.created_at desc
        limit 1
      )
      where s.archived_at is null
        and s.mode = 'code'
        and exists (
          select 1 from message o
          where o.thread_root_id = s.thread_root_id
            and o.event_type = 'session_pr_opened'
        )
      returning s.id`)
  })
  console.log(
    `Session pull requests: ${filled.length} code session(s) checked for an open pull request.`
  )
} else {
  console.log("Session pull requests: nothing to do.")
}
await closeDb()
