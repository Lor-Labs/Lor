import {
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { workspace } from "./workspaces"

// A code session's head start on Fly Sprites (reference/sprites-code-sessions.md,
// "Prebuilds"): a Sprite with one branch of a repo cloned and its install run,
// checkpointed, that new sessions on the repo fork. Only a cache: a session
// takes today's clone whenever there is none or it can't be used. One per
// workspace, repo and branch; a row also counts the sessions seen from a
// branch, which decides when one is built.
export type RepoPrebuildState = "pending" | "building" | "ready" | "failed"

export const repoPrebuild = pgTable(
  "repo_prebuild",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspace.id, { onDelete: "cascade" }),
    repoFullName: text("repo_full_name").notNull(),
    branch: text("branch").notNull(),
    // The repo's default branch, whose prebuild a session on a branch with
    // none of its own forks.
    isDefault: boolean("is_default").notNull().default(false),
    state: text("state")
      .$type<RepoPrebuildState>()
      .notNull()
      .default("pending"),
    // Sessions started from this branch; the default branch builds on its
    // first, any other on its second.
    sessions: integer("sessions").notNull().default(0),
    // The ready prebuild: its Sprite and Fly checkpoint, the workbench it was
    // forked from (LOR_SPRITES_WORKBENCH), the commit cloned and the hash of
    // its lockfiles and .lor/environment.json.
    spriteName: text("sprite_name"),
    checkpointId: text("checkpoint_id"),
    workbench: text("workbench"),
    commitSha: text("commit_sha"),
    setupHash: text("setup_hash"),
    builtAt: timestamp("built_at"),
    // When the build in progress started: one stuck past BUILD_STUCK_MS (its
    // worker went mid-build) is built again.
    buildingAt: timestamp("building_at"),
    // Builds that failed in a row, and the setup hash they failed on: three
    // on the same hash stop retries until it changes.
    failures: integer("failures").notNull().default(0),
    failedHash: text("failed_hash"),
    error: text("error"),
    lastUsedAt: timestamp("last_used_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("repo_prebuild_workspace_repo_branch_idx").on(
      table.workspaceId,
      table.repoFullName,
      table.branch
    ),
  ]
)
