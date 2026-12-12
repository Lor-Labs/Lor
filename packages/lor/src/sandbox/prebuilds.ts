import { createHash } from "node:crypto"
import { shellQuote } from "@ai-sdk/harness/utils"
import { and, db, eq, inArray, lt, or, schema, sql } from "@repo/db"
import { env } from "@repo/env/server"
import type { PrebuildJobData } from "@repo/realtime-types/queues"
import { repoInstallCommand } from "../dev-env/repo-setup"
import { activeGithubInstallation } from "../github"
import { logger } from "../logger"
import { getInstallationToken } from "../providers/github"
import { WORKSPACE_MOUNT } from "./blaxel"
import {
  checkpointAndStop,
  createSpritesSandbox,
  currentWorkbench,
  deleteSpritesSandbox,
  listPrebuildSprites,
  spritesConfigured,
  spritesSandboxSession,
  workbenchRef,
} from "./sprites"

// Prebuilds for code sessions on Fly Sprites (reference/sprites-code-sessions.md,
// "Prebuilds"): a Sprite forked from the workbench with one branch of a repo
// cloned into PREBUILD_DIR and its install run, then checkpointed. A new
// session forks it, moves the clone into its own folder and fetches its
// branch on top. Only a cache: whatever goes wrong, the session clones as it
// would without one.

export const PREBUILD_DIR = `${WORKSPACE_MOUNT}/.lor-prebuild`
const CHECKPOINT = "prebuild"
const STALE_MS = 7 * 86_400_000
const UNUSED_MS = 30 * 86_400_000
const MAX_FAILURES = 3
const BUILD_STUCK_MS = 2 * 3_600_000
// A build Sprite not yet in a row (a build still running, or one that
// died) is left alone this long before cleanup deletes it.
const ORPHAN_MS = 2 * 3_600_000

// What decides whether installed packages still fit: the lockfiles at the
// repo's root and its run setup.
const SETUP_FILES = [
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "requirements.txt",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "go.sum",
  "Cargo.lock",
  "composer.lock",
  ".lor/environment.json",
]

// Prints the setup hash of the repo in the current folder.
export const SETUP_HASH_COMMAND = `for f in ${SETUP_FILES.join(" ")}; do [ -f "$f" ] && { printf '%s\\n' "$f"; cat "$f"; }; done | sha256sum | cut -c1-16`

// Prints the repo's default branch, asked of GitHub with the token in
// GIT_TOKEN, in the same command as the fetch that needs it anyway.
export function defaultBranchCommand(repoFullName: string): string {
  return `git ls-remote --symref "https://x-access-token:$GIT_TOKEN@github.com/${repoFullName}.git" HEAD 2>/dev/null | sed -n 's#^ref: refs/heads/\\(.*\\)\\tHEAD$#\\1#p'`
}

// Prebuilds are only used when made from the current workbench.
async function currentWorkbenchRef(): Promise<string> {
  const current = await currentWorkbench()
  return current ? workbenchRef(current) : ""
}

type Wanted = (job: PrebuildJobData) => void
let wanted: Wanted | null = null

// The worker queues builds (apps/worker); without it none are queued.
export function onPrebuildWanted(queue: Wanted): void {
  wanted = queue
}

export type PrebuildSource = {
  id: string
  branch: string
  source: string
  checkpoint: string
  setupHash: string | null
}

// The prebuild a new session forks: its base branch's, else the repo's
// default branch's. Only one made from the current workbench.
export async function findPrebuild(input: {
  workspaceId: string
  repoFullName: string
  branch: string
}): Promise<PrebuildSource | null> {
  if (!spritesConfigured()) return null
  const p = schema.repoPrebuild
  const rows = await db
    .select()
    .from(p)
    .where(
      and(
        eq(p.workspaceId, input.workspaceId),
        eq(p.repoFullName, input.repoFullName.toLowerCase()),
        or(eq(p.branch, input.branch), eq(p.isDefault, true)),
        eq(p.state, "ready"),
        eq(p.workbench, await currentWorkbenchRef())
      )
    )
  const row =
    rows.find((r) => r.branch === input.branch) ?? rows.find((r) => r.isDefault)
  if (!row?.spriteName || !row.checkpointId) return null
  return {
    id: row.id,
    branch: row.branch,
    source: row.spriteName,
    checkpoint: row.checkpointId,
    setupHash: row.setupHash,
  }
}

// A prebuild Fly refused to fork (its checkpoint at its fork limit, or
// gone): built again on the next session.
export async function forgetPrebuild(id: string): Promise<void> {
  await db
    .update(schema.repoPrebuild)
    .set({ state: "pending" })
    .where(eq(schema.repoPrebuild.id, id))
}

// A session started from `baseBranch`: counts it, marks the prebuild it
// forked as used, and queues a build when the branch should have one and
// none fits: the default branch on its first session, any other on its
// second; out of date when the setup hash or the workbench changed, or a
// week old.
export async function notePrebuildSession(input: {
  workspaceId: string
  repoFullName: string
  baseBranch: string
  defaultBranch: string | null
  setupHash: string | null
  usedId: string | null
}): Promise<void> {
  if (!spritesConfigured()) return
  const p = schema.repoPrebuild
  const repo = input.repoFullName.toLowerCase()
  const isDefault = input.defaultBranch === input.baseBranch
  const [row] = await db
    .insert(p)
    .values({
      workspaceId: input.workspaceId,
      repoFullName: repo,
      branch: input.baseBranch,
      isDefault,
      sessions: 1,
    })
    .onConflictDoUpdate({
      target: [p.workspaceId, p.repoFullName, p.branch],
      set: {
        sessions: sql`${p.sessions} + 1`,
        lastUsedAt: new Date(),
        ...(input.defaultBranch ? { isDefault } : {}),
      },
    })
    .returning()
  if (input.usedId && input.usedId !== row?.id) {
    await db
      .update(p)
      .set({ lastUsedAt: new Date() })
      .where(eq(p.id, input.usedId))
  }
  if (!row) return
  const wantsOne = row.isDefault || row.sessions >= 2
  const fits =
    row.state === "ready" &&
    row.workbench === (await currentWorkbenchRef()) &&
    (input.setupHash === null || row.setupHash === input.setupHash) &&
    (row.builtAt?.getTime() ?? 0) > Date.now() - STALE_MS
  const givenUp =
    row.failures >= MAX_FAILURES &&
    (input.setupHash === null || row.failedHash === input.setupHash)
  const building =
    row.state === "building" &&
    (row.buildingAt?.getTime() ?? 0) > Date.now() - BUILD_STUCK_MS
  if (!wantsOne || fits || givenUp || building) return
  wanted?.({
    workspaceId: input.workspaceId,
    repoFullName: repo,
    branch: input.baseBranch,
    setupHash: input.setupHash,
  })
}

// Builds a prebuild (the `prebuild` worker job). Always from the workbench,
// never the last prebuild: Fly allows forks 8 deep, and leftovers don't
// pile up. The one it replaces goes once this one is ready (a fork keeps
// its files when its source is deleted, measured 2026-12-11).
export async function buildPrebuild(job: PrebuildJobData): Promise<void> {
  if (!spritesConfigured()) return
  const p = schema.repoPrebuild
  const where = and(
    eq(p.workspaceId, job.workspaceId),
    eq(p.repoFullName, job.repoFullName),
    eq(p.branch, job.branch)
  )
  const [row] = await db.select().from(p).where(where)
  if (!row) return
  await db
    .update(p)
    .set({ state: "building", buildingAt: new Date() })
    .where(eq(p.id, row.id))
  const name = `pb-${createHash("sha256")
    .update(`${job.workspaceId}/${job.repoFullName}/${job.branch}`)
    .digest("hex")
    .slice(0, 10)}-${Date.now().toString(36)}`
  let made = false
  let workbench: string | null = null
  try {
    const repoName = job.repoFullName.split("/")[1]
    const installationId = await activeGithubInstallation(job.workspaceId)
    const token =
      installationId && repoName
        ? await getInstallationToken(installationId, {
            repositories: [repoName],
            permissions: { contents: "read" },
          })
        : null
    if (!token) throw new Error("couldn't authenticate with GitHub")
    const origin = await currentWorkbench()
    if (!origin) throw new Error("no Sprites workbench is marked current")
    const box = await createSpritesSandbox(
      name,
      env.LOR_CODE_SANDBOX_MEMORY_MB,
      undefined,
      origin
    )
    workbench = workbenchRef(origin)
    made = true
    const session = spritesSandboxSession(box)
    const q = shellQuote
    const clone = await session.run({
      command: [
        `git clone --quiet --depth 1 --single-branch --branch ${q(job.branch)} "https://x-access-token:$GIT_TOKEN@github.com/${job.repoFullName}.git" ${q(PREBUILD_DIR)}`,
        `git -C ${q(PREBUILD_DIR)} remote set-url origin ${q(`https://github.com/${job.repoFullName}.git`)}`,
      ].join(" && "),
      env: { GIT_TOKEN: token },
    })
    if (clone.exitCode !== 0) {
      throw new Error(
        `git clone failed: ${clone.stderr.split(token).join("***").trim().slice(-300)}`
      )
    }
    const install = await repoInstallCommand(session, PREBUILD_DIR)
    if (install) {
      const installed = await session.run({
        command: `bash -c ${q(install)}`,
        workingDirectory: PREBUILD_DIR,
      })
      if (installed.exitCode !== 0) {
        throw new Error(
          `install failed (exit ${installed.exitCode}): ${(installed.stderr || installed.stdout).trim().slice(-300)}`
        )
      }
    }
    // An install may rewrite tracked files (a lockfile): the clone goes back
    // to the commit. Env files it made, and temp files, stay out.
    const facts = await session.run({
      command: [
        "git checkout --quiet -- . 2>/dev/null",
        "find . -name '.env*' -type f -not -path '*/node_modules/*' -print0 | while IFS= read -r -d '' f; do git ls-files --error-unmatch \"$f\" >/dev/null 2>&1 || rm -f \"$f\"; done",
        'rm -rf "$TMPDIR"/* 2>/dev/null',
        `printf '%s %s' "$(git rev-parse HEAD)" "$(${SETUP_HASH_COMMAND})"`,
      ].join("\n"),
      workingDirectory: PREBUILD_DIR,
    })
    const [commitSha = "", setupHash = ""] = facts.stdout.trim().split(" ")
    await checkpointAndStop(name, CHECKPOINT)
    await db
      .update(p)
      .set({
        state: "ready",
        spriteName: name,
        checkpointId: CHECKPOINT,
        workbench,
        commitSha: commitSha || null,
        setupHash: setupHash || null,
        builtAt: new Date(),
        failures: 0,
        failedHash: null,
        error: null,
      })
      .where(eq(p.id, row.id))
    logger.info(
      { prebuild: name, repo: job.repoFullName, branch: job.branch },
      "Sandbox: prebuild ready"
    )
    if (row.spriteName && row.spriteName !== name)
      await deleteSpritesSandbox(row.spriteName).catch((err: unknown) =>
        logger.warn(
          { err, prebuild: row.spriteName },
          "Old prebuild delete failed"
        )
      )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.warn(
      { err, repo: job.repoFullName, branch: job.branch },
      "Sandbox: prebuild failed"
    )
    // The last good prebuild, if any, stays in use.
    await db
      .update(p)
      .set({
        state: row.spriteName && row.state === "ready" ? "ready" : "failed",
        failures: job.setupHash === row.failedHash ? row.failures + 1 : 1,
        failedHash: job.setupHash,
        error: message.slice(0, 500),
      })
      .where(eq(p.id, row.id))
    if (made) await deleteSpritesSandbox(name).catch(() => {})
    throw err
  }
}

// Prebuilds unused for 30 days go, rows and Sprites, and so do prebuild
// Sprites no row names (a workspace deleted, a build that died). From the
// worker's hourly sandbox job.
export async function deleteUnusedPrebuilds(): Promise<number> {
  if (!spritesConfigured()) return 0
  const p = schema.repoPrebuild
  const unused = await db
    .delete(p)
    .where(lt(p.lastUsedAt, new Date(Date.now() - UNUSED_MS)))
    .returning({ spriteName: p.spriteName })
  const sprites = await listPrebuildSprites()
  const names = sprites.map((s) => s.name)
  const kept = names.length
    ? new Set(
        (
          await db
            .select({ spriteName: p.spriteName })
            .from(p)
            .where(inArray(p.spriteName, names))
        ).map((r) => r.spriteName)
      )
    : new Set<string | null>()
  const gone = new Set(unused.map((r) => r.spriteName).filter(Boolean))
  let deleted = 0
  for (const box of sprites) {
    const orphan =
      !kept.has(box.name) && box.createdAtMs < Date.now() - ORPHAN_MS
    if (!gone.has(box.name) && !orphan) continue
    await deleteSpritesSandbox(box.name)
      .then(() => {
        deleted += 1
      })
      .catch((err: unknown) =>
        logger.error({ err, prebuild: box.name }, "Prebuild delete failed")
      )
  }
  return deleted
}
