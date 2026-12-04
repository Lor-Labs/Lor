import { sql } from "drizzle-orm"
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { agent } from "./agents"
import { workspace } from "./workspaces"

export const computerStatusEnum = pgEnum("computer_status", [
  // Being created or started; a use waits on the agent's lock meanwhile.
  "starting",
  "running",
  // The idle sweep is stopping it; a use waits, then starts it again.
  "stopping",
  // Its disk is kept, its open apps are not; the next use starts it.
  "stopped",
])

// One of a computer's screens and the agent conversation whose desktop apps
// are on it. `display` is its X display number (99 for Orgo's boot screen).
export type ComputerScreen = {
  id: string
  display: number
  conversationId: string | null
  usedAt: string | null
}

// An agent's own computer (reference/agent-computer.md, LOR-175): a cloud
// machine with a desktop that keeps its files, installed apps and browser
// logins. Its own row, so a computer can be handed to another agent later;
// one agent at a time uses it.
export const computer = pgTable(
  "computer",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    // Neither cascades: the row outlives its agent and workspace until the
    // worker has deleted the machine it names (an agent-less row is the cue).
    workspaceId: uuid("workspace_id").references(() => workspace.id, {
      onDelete: "set null",
    }),
    agentId: uuid("agent_id").references(() => agent.id, {
      onDelete: "set null",
    }),
    provider: text("provider").notNull().default("orgo"),
    // The provider's id for the machine; null until it is created.
    providerComputerId: text("provider_computer_id"),
    status: computerStatusEnum("status").notNull().default("starting"),
    // Which version of Lor's setup the machine has (COMPUTER_SETUP_VERSION).
    setupVersion: integer("setup_version").notNull().default(0),
    memoryGb: integer("memory_gb").notNull(),
    screens: jsonb("screens").$type<ComputerScreen[]>().notNull().default([]),
    // When each conversation last used the browser (ISO time by conversation
    // id): a conversation idle past the limit has its tab group closed.
    browserUsedAt: jsonb("browser_used_at")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    // The idle stop counts from here.
    lastUsedAt: timestamp("last_used_at").defaultNow().notNull(),
    startedAt: timestamp("started_at"),
    stoppedAt: timestamp("stopped_at"),
  },
  (table) => [
    uniqueIndex("computer_agentId_unique").on(table.agentId),
    // What the idle sweep reads: a start or stop that failed halfway leaves
    // the row "starting" or "stopping" with its machine possibly running.
    index("computer_not_stopped_idx")
      .on(table.lastUsedAt)
      .where(sql`status <> 'stopped'`),
  ]
)

export type Computer = typeof computer.$inferSelect
