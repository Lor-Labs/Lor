import {
  boolean,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { integrationConnection } from "./integration-connections"

// A Railway project webhook (notification rule) Lor registered for a Railway
// connection, one per project a manager picked. The shared custom-header
// secret is the connection's `webhook_secret`. reference/railway-connector.md.
export const railwayWebhook = pgTable(
  "railway_webhook",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => integrationConnection.id, { onDelete: "cascade" }),
    railwayWorkspaceId: text("railway_workspace_id").notNull(),
    projectId: text("project_id").notNull(),
    projectName: text("project_name"),
    // Railway's notification rule id, deleted with the row.
    ruleId: text("rule_id").notNull(),
    // PR (ephemeral) environments send events too.
    includePreview: boolean("include_preview").notNull().default(false),
  },
  (table) => [
    uniqueIndex("railway_webhook_connection_project_uidx").on(
      table.connectionId,
      table.projectId
    ),
  ]
)

export type RailwayWebhook = typeof railwayWebhook.$inferSelect
