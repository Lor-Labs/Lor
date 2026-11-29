import { pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core"
import { message } from "./messages"
import { user } from "./users"

// An agent's question a person waved off with its X (LOR-180): no longer
// "waiting on you" for them, on any device.
export const questionDismissal = pgTable(
  "question_dismissal",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    dismissedAt: timestamp("dismissed_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("questionDismissal_user_message_uidx").on(
      table.userId,
      table.messageId
    ),
  ]
)
