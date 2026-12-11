import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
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
import { user } from "./users"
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

// One of a computer's screens and whose desktop apps are on it. `display` is
// its X display number (99 for Orgo's boot screen, which is Chrome's alone).
export type ComputerScreen = {
  id: string
  display: number
  // The chat's channel id, or the agent conversation's id for work outside
  // a chat. Null: free.
  chatKey: string | null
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
    // When each chat last used the browser (ISO time by ComputerScreen's
    // chatKey): a chat idle past the limit has its tab group closed.
    browserUsedAt: jsonb("browser_used_at")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    // The idle stop counts from here.
    lastUsedAt: timestamp("last_used_at").defaultNow().notNull(),
    // Its last use before the newest one. A use is noted before its command
    // runs, so when that command finds the machine stopped from Orgo's
    // side, this is where its billed time ends, not the failed attempt.
    usedBeforeAt: timestamp("used_before_at"),
    startedAt: timestamp("started_at"),
    stoppedAt: timestamp("stopped_at"),
    // When its last backup was taken: the nightly run skips a computer not
    // used since.
    backedUpAt: timestamp("backed_up_at"),
    // A new machine that replaces a lost one: the backup (computer_backup.id)
    // still to be put on it before its first use.
    restoreBackupId: uuid("restore_backup_id"),
    // A computer moving off Orgo: its Orgo machine, kept (stopped) until the
    // backup taken from it is restored here, then deleted and cleared.
    orgoMachineId: text("orgo_machine_id"),
    // The person driving it from the live view, and their last input: the
    // agent's screen actions wait meanwhile, and control lapses when they
    // go quiet (COMPUTER_CONTROL_IDLE_MS).
    controllerId: uuid("controller_id").references(() => user.id, {
      onDelete: "set null",
    }),
    controlAt: timestamp("control_at"),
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

// One stretch of a computer running, from usable to stopped: what its time
// is charged from (10 credits an hour at 8 GB, like a sandbox), since Orgo
// has no usage report. No foreign key on the computer: its row can be gone
// (a deleted agent, a replaced machine) before the hour is charged.
export const computerUsage = pgTable(
  "computer_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    computerId: uuid("computer_id").notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    memoryGb: integer("memory_gb").notNull(),
    // Who ran it then: Orgo's stretches are charged from here (`cmp-`),
    // Blaxel's from its billing (`agc-`).
    provider: text("provider").notNull().default("orgo"),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    // Null while it runs.
    stoppedAt: timestamp("stopped_at"),
  },
  (table) => [
    // At most one open stretch per computer.
    uniqueIndex("computer_usage_open_unique")
      .on(table.computerId)
      .where(sql`stopped_at is null`),
    index("computer_usage_startedAt_idx").on(table.startedAt),
  ]
)

// One nightly backup of a computer: an archive of its home folder and what
// was installed on it, in the private backup bucket. No foreign key: a lost
// machine's backups move to the row of the machine that replaces it, and the
// stored archive has to be deleted before the row is.
export const computerBackup = pgTable(
  "computer_backup",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    computerId: uuid("computer_id").notNull(),
    // The archive's key in LOR_COMPUTER_BACKUP_BUCKET.
    key: text("key").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    // False from before the upload until the bucket confirms the archive:
    // an upload cut short still has a row, so its archive (and the logins
    // in it) is found and deleted. Never restored from while false.
    ready: boolean("ready").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("computer_backup_computerId_idx").on(
      table.computerId,
      table.createdAt
    ),
  ]
)

export type ComputerBackup = typeof computerBackup.$inferSelect
