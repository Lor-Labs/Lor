import { randomUUID } from "node:crypto"
import { posix } from "node:path"
import { shellQuote } from "@ai-sdk/harness/utils"
import { env } from "@repo/env/server"
import {
  PREVIEW_TOKEN_PARAM,
  type PreviewAccess,
  previewLabel,
  previewOrigin,
  previewToken,
  sessionIdOfSpriteName,
  sessionSpriteName,
} from "@repo/utils/preview-relay"
import type {
  Experimental_SandboxProcess as SandboxProcess,
  Experimental_SandboxSession as SandboxSession,
} from "ai"
import { logger } from "../logger"
import { guardSandbox } from "./beta-compute"
import {
  SANDBOX_PROCESS_ENV,
  WORKSPACE_MOUNT,
  whileSandboxStarts,
} from "./blaxel"
import type { SandboxUsageBucket } from "./blaxel-usage"

// Fly Sprites 2 for code sessions (reference/sprites-code-sessions.md).
// A session's Sprite is a fork of the current workbench
// (currentWorkbench, sandbox-image/sprites/build-workbench.ts) and
// suspends when idle with its memory kept. It is used as Fly means it to be:
// commands on exec sessions, long-lived processes (the harness bridge, dev
// servers, the terminal) as services, and a keep-awake lease while a turn
// works, since an idle connection does not keep a Sprite awake.

const API = "https://api.sprites.dev"
const API_BETA = "2026-12-01"
const RUN_TIMEOUT_SEC = 1800
// Fly's limit for one exec over HTTP (timeout_ms 600000, measured
// 2026-12-11); a WebSocket exec has none.
const EXEC_MAX_SEC = 600
// Commands carry this marker in their command line, so fencing finds an
// earlier attempt's exec sessions by label.
const MARKER = "lor-cmd"
// Exec stdin takes at most 10 MiB; a bigger file goes through Fly's file
// API to a staging path and a copy.
const STDIN_WRITE_BYTES = 8 * 1024 * 1024
// A crashed worker's lease runs out on its own. A Sprite has one lease and
// a new one replaces it, so the preview relay's shorter one for a viewer
// can stand in for a turn's: renewed every minute, the turn's comes back.
const LEASE_MS = 5 * 60_000
const LEASE_RENEW_MS = 60_000

export function spritesConfigured(): boolean {
  return Boolean(env.SPRITES_TOKEN)
}

// New code sessions go to Sprites.
export function spritesForCode(): boolean {
  return env.LOR_CODE_SANDBOX_PROVIDER === "sprites" && spritesConfigured()
}

export class SpritesRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string
  ) {
    super(
      `Sprites request failed (${status}${code ? ` ${code}` : ""}): ${message}`
    )
    this.name = "SpritesRequestError"
  }
}

export function spritesStatus(err: unknown): number | undefined {
  return err instanceof SpritesRequestError ? err.status : undefined
}

const headers = () => ({
  Authorization: `Bearer ${env.SPRITES_TOKEN ?? ""}`,
  "Sprites-Api-Beta": API_BETA,
})

// Fly's errors: `{error: {code, message}}`, or `{error, code, message}`.
function errorOf(status: number, body: unknown): SpritesRequestError {
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined
  const inner = field(body, "error")
  const code = [field(inner, "code"), field(body, "code")].find(
    (value) => typeof value === "string"
  )
  const message = [field(inner, "message"), inner, field(body, "message")].find(
    (value) => typeof value === "string"
  )
  return new SpritesRequestError(
    status,
    typeof code === "string" ? code.slice(0, 80) : null,
    typeof message === "string" ? message.slice(0, 300) : "no message"
  )
}

async function api(
  method: string,
  path: string,
  options: {
    json?: unknown
    body?: Uint8Array
    query?: URLSearchParams
    signal?: AbortSignal
  } = {}
): Promise<Response> {
  const url = `${API}${path}${options.query ? `?${options.query}` : ""}`
  const res = await fetch(url, {
    method,
    headers: {
      ...headers(),
      ...(options.json !== undefined
        ? { "Content-Type": "application/json" }
        : options.body
          ? { "Content-Type": "application/octet-stream" }
          : {}),
    },
    ...(options.json !== undefined
      ? { body: JSON.stringify(options.json) }
      : options.body
        ? // A copy typed on an ArrayBuffer, as fetch's body requires.
          { body: new Uint8Array(options.body) }
        : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {}
    throw errorOf(res.status, body)
  }
  return res
}

// NDJSON streams (exec, fork, sprite updates). An `error` event arrives with
// HTTP 200 and fails the stream.
async function* events(res: Response): AsyncGenerator<Record<string, unknown>> {
  if (!res.body) return
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true })
    for (;;) {
      const newline = buffer.indexOf("\n")
      if (newline < 0) break
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      const event = JSON.parse(line) as Record<string, unknown>
      if (event.type === "error") throw errorOf(200, event)
      yield event
    }
  }
  const rest = buffer.trim()
  if (rest) {
    const event = JSON.parse(rest) as Record<string, unknown>
    if (event.type === "error") throw errorOf(200, event)
    yield event
  }
}

async function drain(res: Response): Promise<Record<string, unknown> | null> {
  let last: Record<string, unknown> | null = null
  for await (const event of events(res)) last = event
  return last
}

// Lor names a session's sandbox `ses-<uuid>`; on Fly it is shorter, to fit
// its service hostnames (sessionSpriteName).
function flyName(name: string): string {
  const session = /^ses-([0-9a-f-]{36})$/.exec(name)?.[1]
  return session ? sessionSpriteName(session) : name
}

const sprite = (name: string) =>
  `/v1/sprites/${encodeURIComponent(flyName(name))}`

export type SpritesSandbox = { name: string }

// The Sprite's status (`running`, `warm`, `suspended`, `cold`, `error`,
// `deleting`), or null when there is none. Never wakes it.
export async function spritesSandboxStatus(
  name: string
): Promise<string | null> {
  if (!spritesConfigured()) return null
  try {
    const res = await api("GET", sprite(name))
    const body = (await res.json()) as { status?: string }
    return body.status ?? "unknown"
  } catch (err) {
    if (spritesStatus(err) === 404) return null
    throw err
  }
}

export async function findSpritesSandbox(
  name: string
): Promise<SpritesSandbox | null> {
  const status = await spritesSandboxStatus(name)
  return status && status !== "deleting" ? { name } : null
}

export type Workbench = { source: string; checkpoint: string }

// The workbench new code sessions fork: the `lor-workbench-*` Sprite Fly
// labels `lor-current`, with its checkpoint in a `lor-checkpoint:<id>` label.
// build-workbench.ts moves the label when a build is done, so a new
// workbench needs no deploy, and moving it back rolls one back (decided
// 2026-12-11). LOR_SPRITES_WORKBENCH, when set, pins one instead.
export const CURRENT_LABEL = "lor-current"
export const CHECKPOINT_LABEL = "lor-checkpoint:"
const WORKBENCH_PREFIX = "lor-workbench-"
const WORKBENCH_CACHE_MS = 5 * 60_000
let cachedWorkbench: { value: Workbench | null; at: number } | null = null

export async function currentWorkbench(): Promise<Workbench | null> {
  const pinned = env.LOR_SPRITES_WORKBENCH
  if (pinned) {
    const split = pinned.indexOf(":")
    return {
      source: pinned.slice(0, split),
      checkpoint: pinned.slice(split + 1),
    }
  }
  if (cachedWorkbench && Date.now() - cachedWorkbench.at < WORKBENCH_CACHE_MS)
    return cachedWorkbench.value
  const query = new URLSearchParams({
    prefix: WORKBENCH_PREFIX,
    max_results: "500",
  })
  const page = (await (await api("GET", "/v1/sprites", { query })).json()) as {
    sprites?: { name: string; labels?: string[] }[]
  }
  const current = (page.sprites ?? []).find((box) =>
    box.labels?.includes(CURRENT_LABEL)
  )
  const checkpoint = current?.labels
    ?.find((label) => label.startsWith(CHECKPOINT_LABEL))
    ?.slice(CHECKPOINT_LABEL.length)
  const value = current
    ? { source: current.name, checkpoint: checkpoint || "ready" }
    : null
  cachedWorkbench = { value, at: Date.now() }
  return value
}

export const workbenchRef = (workbench: Workbench) =>
  `${workbench.source}:${workbench.checkpoint}`

// Fly limits forks to 30 a minute per source and answers 429 past it; a
// busy host answers 503 storage_busy. Neither made the Sprite.
const retryFork = (err: unknown) =>
  err instanceof SpritesRequestError && [429, 503].includes(err.status)

// A fork of the workbench, sized before its first start (a size set then
// applies at that boot). A name already taken is another create of the same
// session that got there first (a restore and a turn at once): `forked` is
// false, as it may not come from `from`.
export async function createSpritesSandbox(
  name: string,
  memoryMb: number,
  abortSignal?: AbortSignal,
  from?: Workbench
): Promise<SpritesSandbox & { forked: boolean }> {
  const origin = from ?? (await currentWorkbench())
  if (!origin) throw new Error("No Sprites workbench is marked current")
  const { source, checkpoint } = origin
  const size = async () =>
    drain(
      await api("PUT", sprite(name), {
        json: {
          config: { max_ram_gb: Math.max(1, Math.ceil(memoryMb / 1024)) },
        },
      })
    )
  try {
    await whileSandboxStarts(
      async () =>
        drain(
          await api("POST", `${sprite(source)}/fork`, {
            json: { id: checkpoint, new_sprite_name: flyName(name) },
            ...(abortSignal ? { signal: abortSignal } : {}),
          })
        ),
      { retry: retryFork, ...(abortSignal ? { abortSignal } : {}) }
    )
  } catch (err) {
    if (spritesStatus(err) !== 409 || !(await findSpritesSandbox(name)))
      throw err
    // The other create may have failed to size it; the same size again is
    // harmless.
    await size()
    return { name, forked: false }
  }
  try {
    await size()
  } catch (err) {
    // This create made the fork: an unsized one is removed, not attached.
    await deleteSpritesSandbox(name).catch((cleanup: unknown) =>
      logger.warn(
        { err: cleanup, sandbox: name },
        "Unsized Sprite delete failed"
      )
    )
    throw err
  }
  logger.info(
    {
      sandbox: name,
      from: workbenchRef(origin),
    },
    "Sandbox: session sandbox created on Sprites"
  )
  return { name, forked: true }
}

// A prebuild's checkpoint, then a cold stop: only its files are kept.
export async function checkpointAndStop(
  name: string,
  checkpoint: string
): Promise<void> {
  await drain(
    await api("POST", `${sprite(name)}/checkpoint`, {
      json: { id: checkpoint, comment: "Lor prebuild" },
    })
  )
  await drain(
    await api("POST", `${sprite(name)}/stop`, { json: { cold: true } })
  )
}

// Prebuild Sprites (`pb-…`) and when each was made, for cleanup.
export async function listPrebuildSprites(): Promise<
  { name: string; createdAtMs: number }[]
> {
  if (!spritesConfigured()) return []
  const found: { name: string; createdAtMs: number }[] = []
  let token: string | null = null
  do {
    const query = new URLSearchParams({ prefix: "pb-", max_results: "500" })
    if (token) query.set("continuation_token", token)
    const page = (await (
      await api("GET", "/v1/sprites", { query })
    ).json()) as {
      sprites?: { name: string; created_at_ms?: number }[]
      next_continuation_token?: string | null
    }
    for (const box of page.sprites ?? [])
      found.push({ name: box.name, createdAtMs: box.created_at_ms ?? 0 })
    token = page.next_continuation_token ?? null
  } while (token)
  return found
}

export async function deleteSpritesSandbox(name: string): Promise<boolean> {
  if (!spritesConfigured()) return false
  try {
    await api("DELETE", sprite(name))
  } catch (err) {
    if (spritesStatus(err) === 404) return false
    throw err
  }
  const lease = awakeLeases.get(name)
  if (lease) clearInterval(lease.timer)
  awakeLeases.delete(name)
  for (const key of endpointUrls.keys()) {
    if (key.startsWith(`${name}:`)) endpointUrls.delete(key)
  }
  logger.info({ sandbox: name }, "Sandbox: Sprites session sandbox deleted")
  return true
}

async function spriteAwake(name: string): Promise<boolean> {
  try {
    const box = (await (await api("GET", sprite(name))).json()) as {
      status?: string
    }
    return box.status === "running"
  } catch (err) {
    if (spritesStatus(err) === 404) return false
    // Unsure: keep it for the next sweep.
    return true
  }
}

// Session Sprites (sessionSpriteName): `s` and 25 base36 characters.
const SESSION_SPRITE = /^s[0-9a-z]{25}$/

// Deletes code session Sprites unused for LOR_CODE_SANDBOX_TTL. Fly keeps no
// last-use time on a Sprite, but its usage records any awake time (a turn,
// the terminal, a preview), so a Sprite with none since the cutoff is idle.
// A running one is never deleted. Its work comes back on the next turn only
// from a checkpoint, so without Code Storage nothing is deleted.
export async function deleteIdleSpritesSandboxes(): Promise<number> {
  if (!spritesConfigured()) return 0
  // Lazy: code-checkpoints imports the sandbox modules.
  const { checkpointsEnabled } = await import("../code-checkpoints")
  if (!checkpointsEnabled()) {
    logger.warn("Idle Sprites kept: Code Storage is off, so no checkpoints")
    return 0
  }
  const ttl = env.LOR_CODE_SANDBOX_TTL
  const unit = ttl.endsWith("d") ? 86_400_000 : 3_600_000
  const cutoff = Date.now() - Number(ttl.slice(0, -1)) * unit
  const usage = (await (
    await api("GET", "/v1/usage", {
      query: new URLSearchParams({
        start: new Date(cutoff).toISOString(),
        group_by: "sprite",
      }),
    })
  ).json()) as {
    usage?: {
      sprite_ref?: string
      cpu_time_sec?: number
      reserved_memory_byte_sec?: number
    }[]
  }
  const used = new Set(
    (usage.usage ?? [])
      .filter(
        (u) =>
          (u.cpu_time_sec ?? 0) > 0 || (u.reserved_memory_byte_sec ?? 0) > 0
      )
      .map((u) => u.sprite_ref?.split("/").pop() ?? "")
  )
  let deleted = 0
  let token: string | null = null
  do {
    const query = new URLSearchParams({ prefix: "s", max_results: "500" })
    if (token) query.set("continuation_token", token)
    const page = (await (
      await api("GET", "/v1/sprites", { query })
    ).json()) as {
      sprites?: { name: string; status?: string; created_at_ms?: number }[]
      next_continuation_token?: string | null
    }
    for (const box of page.sprites ?? []) {
      if (!SESSION_SPRITE.test(box.name) || used.has(box.name)) continue
      if (box.status === "running" || (box.created_at_ms ?? 0) > cutoff)
        continue
      // Fly has no conditional delete: look again right before, so one woken
      // since the usage read (a turn, a viewer) is kept.
      if (awakeLeases.has(box.name) || (await spriteAwake(box.name))) continue
      await api("DELETE", `/v1/sprites/${box.name}`)
        .then(() => {
          deleted += 1
          logger.info({ sprite: box.name }, "Sandbox: idle Sprite deleted")
        })
        .catch((err: unknown) => {
          logger.error({ err, sprite: box.name }, "Idle Sprite delete failed")
        })
    }
    token = page.next_continuation_token ?? null
  } while (token)
  return deleted
}

// Fly's rates (Sprites 2 pricing, 2026-12-10), for the cost kept beside a
// charge; what a team is charged comes from the GB-seconds.
const CPU_USD_PER_HOUR = 0.0385
const MEMORY_USD_PER_GB_HOUR = 0.021875

// Each code session Sprite's closed hours from Fly's usage, in the shape
// Blaxel's billing gives (GB-seconds of memory, which Fly bills on what is
// used, nothing asleep), so chargeSandboxUsage prices both alike
// (reference/sprites-code-sessions.md, "Charging"). Named `ses-<session id>`
// to find the workspace, and tagged `sprites` for its charge keys.
export async function spritesSandboxUsage(
  start: Date,
  end: Date
): Promise<(SandboxUsageBucket & { provider: string })[]> {
  if (!spritesConfigured()) return []
  const buckets: (SandboxUsageBucket & { provider: string })[] = []
  // Fly rejects an end in the future (400 invalid_time_range), which the
  // 5-minute blocked sweep asks for (the current hour): read up to now.
  const until = Math.min(end.getTime(), Math.floor(Date.now() / 1000) * 1000)
  for (let hour = start.getTime(); hour < until; hour += 3_600_000) {
    const query = new URLSearchParams({
      start: new Date(hour).toISOString(),
      end: new Date(Math.min(hour + 3_600_000, until)).toISOString(),
      group_by: "sprite",
    })
    const body = (await (await api("GET", "/v1/usage", { query })).json()) as {
      usage?: {
        sprite_ref?: string
        cpu_time_sec?: number
        reserved_memory_byte_sec?: number
      }[]
    }
    for (const u of body.usage ?? []) {
      const sessionId = sessionIdOfSpriteName(
        u.sprite_ref?.split("/").pop() ?? ""
      )
      const usageGbs = (u.reserved_memory_byte_sec ?? 0) / 2 ** 30
      if (!sessionId || usageGbs <= 0) continue
      buckets.push({
        sandboxName: `ses-${sessionId}`,
        hourStart: new Date(hour),
        usageGbs,
        costUsd:
          ((u.cpu_time_sec ?? 0) * CPU_USD_PER_HOUR +
            usageGbs * MEMORY_USD_PER_GB_HOUR) /
          3600,
        provider: "sprites",
      })
    }
  }
  return buckets
}

// A team that may no longer run sandboxes (out of credits, expired): its
// Sprite is put to sleep, memory kept, and its lease dropped. Its runs are
// stopped by the caller.
export async function stopSpritesSandbox(name: string): Promise<void> {
  if (!spritesConfigured() || !(await findSpritesSandbox(name))) return
  await api("DELETE", `${sprite(name)}/keep-awake`).catch(() => {})
  await drain(await api("POST", `${sprite(name)}/suspend`, { json: {} }))
}

// Keep-awake leases, one per Sprite however many opens hold it (a turn and
// its harness model in the same worker). Fly allows an hour at most.
const awakeLeases = new Map<
  string,
  { holders: number; timer: ReturnType<typeof setInterval> }
>()

function renewLease(name: string) {
  return api("POST", `${sprite(name)}/keep-awake`, {
    json: { duration_ms: LEASE_MS },
  }).catch((err: unknown) => {
    logger.warn({ err, sandbox: name }, "Sprites keep-awake failed")
  })
}

export function holdAwake(name: string): () => void {
  let lease = awakeLeases.get(name)
  if (lease) {
    lease.holders += 1
  } else {
    void renewLease(name)
    const timer = setInterval(() => void renewLease(name), LEASE_RENEW_MS)
    timer.unref?.()
    lease = { holders: 1, timer }
    awakeLeases.set(name, lease)
  }
  const held = lease
  let released = false
  return () => {
    if (released) return
    released = true
    // A lease replaced since (the Sprite deleted and made again) isn't ours.
    if (awakeLeases.get(name) !== held) return
    held.holders -= 1
    if (held.holders > 0) return
    clearInterval(held.timer)
    awakeLeases.delete(name)
    void api("DELETE", `${sprite(name)}/keep-awake`)
      // An open that took the lease again meanwhile must not lose it.
      .then(() => {
        if (awakeLeases.has(name)) void renewLease(name)
      })
      .catch((err: unknown) => {
        if (spritesStatus(err) !== 404)
          logger.warn(
            { err, sandbox: name },
            "Sprites keep-awake release failed"
          )
      })
  }
}

// Stops the exec sessions whose marker label matches, from this attempt or
// an earlier one. Best-effort.
async function killMarked(
  sandbox: SpritesSandbox,
  match: (label: string) => boolean
): Promise<number> {
  const res = await api("GET", `${sprite(sandbox.name)}/exec`)
  const { sessions } = (await res.json()) as {
    sessions?: { id: string; command?: string }[]
  }
  const marked = (sessions ?? []).filter((session) => {
    const label = new RegExp(`${MARKER} ([^\\s;]+)`).exec(
      session.command ?? ""
    )?.[1]
    return label !== undefined && match(label)
  })
  await Promise.all(
    marked.map((session) =>
      api("POST", `${sprite(sandbox.name)}/exec/${session.id}/kill`, {
        json: { signal: "TERM" },
      })
        .then(drain)
        .catch(() => {})
    )
  )
  return marked.length
}

type ExecInput = {
  command: string
  cwd?: string
  env?: Record<string, string>
  label?: string
  timeoutSec?: number
  abortSignal?: AbortSignal
}

type ExecResult = { exitCode: number; stdout: string; stderr: string }

// Lor works as the Sprite's own user, as Fly's runtime and services do:
// `sprite`, with passwordless sudo. Callers' HOME (Blaxel's /root) gives
// way to its home, which holds the harness bootstrap.
export const SPRITE_USER = "sprite"
export const SPRITE_HOME = "/home/sprite"

function processEnv(extra?: Record<string, string>): Record<string, string> {
  return { ...SANDBOX_PROCESS_ENV, ...extra, HOME: SPRITE_HOME }
}

function exportLines(vars: Record<string, string>): string[] {
  return Object.entries(vars)
    .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`)
}

// The script a command runs: its env, then its folder, then itself.
function commandScript(input: ExecInput): string {
  return [
    ...exportLines(processEnv(input.env)),
    'mkdir -p "$TMPDIR" 2>/dev/null',
    `cd ${shellQuote(input.cwd ?? WORKSPACE_MOUNT)} || exit 1`,
    input.command,
  ].join("\n")
}

// Fly's exec over HTTP, for Lor's own short commands (at most 10 minutes).
// Env goes in the request body, never the command line Fly lists.
async function execDirect(
  sandbox: SpritesSandbox,
  input: ExecInput
): Promise<ExecResult> {
  input.abortSignal?.throwIfAborted()
  const label = input.label ?? `io-${randomUUID().slice(0, 8)}`
  const res = await api("POST", `${sprite(sandbox.name)}/exec`, {
    json: {
      argv: [
        "bash",
        "-c",
        [
          `: ${MARKER} ${label}`,
          `cd ${shellQuote(input.cwd ?? WORKSPACE_MOUNT)} || exit 1`,
          input.command,
        ].join("\n"),
      ],
      user: SPRITE_USER,
      env: processEnv(input.env),
      timeout_ms: Math.min(input.timeoutSec ?? 60, EXEC_MAX_SEC) * 1000,
      // Output is read from the stream; the final event repeats it otherwise.
      max_output_bytes: 1,
    },
    ...(input.abortSignal ? { signal: input.abortSignal } : {}),
  })
  let stdout = ""
  let stderr = ""
  for await (const event of events(res)) {
    if (event.type === "stdout") stdout += String(event.data ?? "")
    else if (event.type === "stderr") stderr += String(event.data ?? "")
    else if (event.type === "exec") {
      const code = event.exit_status
      return { exitCode: typeof code === "number" ? code : -1, stdout, stderr }
    }
  }
  throw new Error(`Sandbox command ${label} ended without an exit status`)
}

// A session's stream bytes: 1 stdout, 2 stderr, 3 exit (then its status);
// 0 stdin and 4 end of stdin from us.
const STDOUT = 1
const STDERR = 2
const EXIT = 3
// After a dropped connection a session keeps running 20 to 90 s, and a
// reattach gets its whole output again (measured 2026-12-11). Retries back
// off over about 30 s, and the count resets once a connection delivers.
const REATTACH_TRIES = 8
const reattachPauseMs = (tries: number) => Math.min(1000 * (tries + 1), 5000)

type ExecStream = {
  done: Promise<ExecResult>
  kill: () => Promise<void>
}

// A command on Fly's WebSocket exec, held open for as long as it runs: no
// 10-minute limit (an 11-minute command ran to the end), and the box stays
// awake while it runs. Its script, env included, goes in as stdin, so only
// its marker is on the command line Fly lists. When the connection drops,
// it reattaches and skips the output already read.
function execStream(
  sandbox: SpritesSandbox,
  input: ExecInput & {
    onOutput?: (stream: "stdout" | "stderr", text: string) => void
  }
): ExecStream {
  const label = input.label ?? `run-${randomUUID().slice(0, 8)}`
  const query = new URLSearchParams()
  for (const arg of ["bash", "-c", `: ${MARKER} ${label}; eval "$(cat)"`])
    query.append("cmd", arg)
  query.set("user", SPRITE_USER)
  const base = `${API.replace(/^http/, "ws")}${sprite(sandbox.name)}/exec`
  const script = new TextEncoder().encode(commandScript(input))
  const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() }
  const chunks: { stdout: Uint8Array[]; stderr: Uint8Array[] } = {
    stdout: [],
    stderr: [],
  }
  const read = { stdout: 0, stderr: 0 }
  let sessionId: string | null = null
  let socket: WebSocket | null = null
  let settled = false
  let reattach: ReturnType<typeof setTimeout> | null = null
  let cancel = () => {}

  const kill = async () => {
    if (!sessionId) {
      // Not started, or not yet named: stop any retry from sending it.
      cancel()
      await killMarked(sandbox, (marked) => marked === label).catch(() => 0)
      return
    }
    const path = `${sprite(sandbox.name)}/exec/${sessionId}/kill`
    await api("POST", path, { json: { signal: "TERM" } })
      .then(drain)
      .catch(() => {})
  }

  const done = new Promise<ExecResult>((resolve, reject) => {
    const finish = (error: unknown, result?: ExecResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (reattach) clearTimeout(reattach)
      input.abortSignal?.removeEventListener("abort", onAbort)
      socket?.close()
      if (result) resolve(result)
      else reject(error)
    }
    cancel = () => finish(new Error(`Sandbox command ${label} was killed`))
    const timer = setTimeout(
      () => {
        finish(new Error(`Sandbox command ${label} did not finish in time`))
        void kill()
      },
      (input.timeoutSec ?? RUN_TIMEOUT_SEC) * 1000
    )
    const onAbort = () => {
      finish(input.abortSignal?.reason ?? new Error("Aborted"))
      void kill()
    }
    if (input.abortSignal?.aborted) return onAbort()
    input.abortSignal?.addEventListener("abort", onAbort, { once: true })

    const take = (kind: "stdout" | "stderr", bytes: Uint8Array, at: number) => {
      // A reattach replays from the start: only bytes past those read count.
      const fresh = bytes.subarray(Math.max(0, read[kind] - at))
      if (fresh.length === 0) return
      read[kind] += fresh.length
      chunks[kind].push(fresh)
      input.onOutput?.(kind, decoders[kind].decode(fresh, { stream: true }))
    }

    const retry = (tries: number, why: string) => {
      if (tries >= REATTACH_TRIES) {
        finish(
          new Error(`Sandbox command ${label} lost its connection (${why})`)
        )
        return
      }
      reattach = setTimeout(() => connect(tries + 1), reattachPauseMs(tries))
    }

    // Script sent but no session id yet: find the session by its marker.
    const findSession = async () => {
      const res = await api("GET", `${sprite(sandbox.name)}/exec`)
      const { sessions } = (await res.json()) as {
        sessions?: { id: string; command?: string }[]
      }
      return (
        (sessions ?? []).find((session) =>
          (session.command ?? "").includes(`${MARKER} ${label};`)
        )?.id ?? null
      )
    }

    const locate = (tries: number, why: string) => {
      findSession()
        .then((id) => {
          if (settled) return
          if (!id)
            return finish(
              new Error(`Sandbox command ${label} lost its connection (${why})`)
            )
          sessionId = id
          connect(tries + 1)
        })
        .catch(() => {
          if (settled) return
          if (tries >= REATTACH_TRIES)
            return finish(
              new Error(`Sandbox command ${label} lost its connection (${why})`)
            )
          reattach = setTimeout(
            () => locate(tries + 1, why),
            reattachPauseMs(tries)
          )
        })
    }

    const connect = (tries: number) => {
      reattach = null
      if (settled) return
      let opened = false
      const url = sessionId ? `${base}?id=${sessionId}` : `${base}?${query}`
      // Node's WebSocket takes headers, which the DOM type doesn't list.
      const ws = new WebSocket(url, {
        headers: headers(),
      } as unknown as string[])
      socket = ws
      ws.binaryType = "arraybuffer"
      const seen = { stdout: 0, stderr: 0 }
      const before = read.stdout + read.stderr
      ws.onopen = () => {
        opened = true
        if (sessionId) return
        if (settled) return ws.close()
        const message = new Uint8Array(script.length + 1)
        message.set(script, 1)
        ws.send(message)
        ws.send(new Uint8Array([4]))
      }
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          const info = JSON.parse(event.data) as { session_id?: string }
          sessionId ??= info.session_id ?? null
          return
        }
        const bytes = new Uint8Array(event.data as ArrayBuffer)
        const kind = bytes[0]
        const body = bytes.subarray(1)
        if (kind === STDOUT || kind === STDERR) {
          const stream = kind === STDOUT ? "stdout" : "stderr"
          take(stream, body, seen[stream])
          seen[stream] += body.length
        } else if (kind === EXIT) {
          finish(null, {
            exitCode: body[0] ?? -1,
            stdout: Buffer.concat(chunks.stdout).toString("utf8"),
            stderr: Buffer.concat(chunks.stderr).toString("utf8"),
          })
        }
      }
      ws.onclose = (event) => {
        if (settled) return
        const why = `code ${event.code}${event.reason ? `: ${event.reason}` : ""}`
        // A connection that brought new output was healthy: count afresh.
        const next = read.stdout + read.stderr > before ? 0 : tries
        if (sessionId) return retry(next, why)
        // Never opened (a waking box, a failed handshake): the script was
        // never sent, so starting it again can't run it twice.
        if (!opened) return retry(next, why)
        // Sent before Fly named the session: reattach only if it is listed,
        // never start it a second time.
        locate(next, why)
      }
    }
    connect(0)
  })
  return { done, kill }
}

// Wakes the Sprite and checks it runs commands, over HTTP so a refusal
// (Fly's plan limit on Sprites running at once) keeps its status and code.
export async function spritesHealthy(
  sandbox: SpritesSandbox,
  abortSignal?: AbortSignal
): Promise<boolean> {
  const result = await execDirect(sandbox, {
    label: "health",
    command: "true",
    timeoutSec: 60,
    ...(abortSignal ? { abortSignal } : {}),
  })
  return result.exitCode === 0
}

export function spritesExec(
  sandbox: SpritesSandbox,
  input: ExecInput
): Promise<ExecResult> {
  input.abortSignal?.throwIfAborted()
  return execStream(sandbox, input).done
}

// One exec with the file as its stdin (binary form, length-prefixed frames:
// a stream byte, a 4-byte length, the bytes; stream 3 carries the exit code).
// `cat >` keeps an existing file's mode; Fly's file API resets it to 0644.
async function writeThroughStdin(
  sandbox: SpritesSandbox,
  path: string,
  bytes: Uint8Array,
  options: { private?: boolean } = {}
): Promise<void> {
  const query = new URLSearchParams()
  const script = `${options.private ? "umask 077; " : ""}mkdir -p ${shellQuote(posix.dirname(path))} && cat > ${shellQuote(path)}`
  for (const arg of ["bash", "-c", script]) query.append("cmd", arg)
  query.set("stdin", "true")
  query.set("user", SPRITE_USER)
  query.set("frames", "length")
  query.set("timeout_ms", "120000")
  const res = await api("POST", `${sprite(sandbox.name)}/exec`, {
    body: bytes,
    query,
  })
  const frames = new Uint8Array(await res.arrayBuffer())
  let stderr = ""
  for (let at = 0; at + 5 <= frames.length; ) {
    const stream = frames[at]
    const length = new DataView(
      frames.buffer,
      frames.byteOffset + at + 1,
      4
    ).getUint32(0)
    const payload = frames.subarray(at + 5, at + 5 + length)
    if (stream === 2) stderr += new TextDecoder().decode(payload)
    if (stream === 3) {
      if (payload[0] === 0) return
      throw new Error(`Writing ${path} failed: ${stderr.trim()}`)
    }
    at += 5 + length
  }
  throw new Error(`Writing ${path} ended without an exit status`)
}

async function writeFileBytes(
  sandbox: SpritesSandbox,
  path: string,
  bytes: Uint8Array
): Promise<void> {
  if (bytes.byteLength <= STDIN_WRITE_BYTES)
    return writeThroughStdin(sandbox, path, bytes)
  const staging = `/tmp/lor-io/${randomUUID()}`
  const query = new URLSearchParams({ path: staging, mode: "0600" })
  await api("PUT", `${sprite(sandbox.name)}/fs/write`, { body: bytes, query })
  const moved = await execDirect(sandbox, {
    label: "io-write",
    command: `mkdir -p ${shellQuote(posix.dirname(path))} && cat ${shellQuote(staging)} > ${shellQuote(path)}; code=$?; rm -f ${shellQuote(staging)}; exit $code`,
    timeoutSec: 120,
  })
  if (moved.exitCode !== 0)
    throw new Error(`Writing ${path} failed: ${moved.stderr.trim()}`)
}

// Fly services: processes the Sprite's runtime owns, started at boot and
// served at their port's URL, which wakes the box and waits for them.
type ServiceState = {
  description?: string | null
  endpoint?: { port?: number } | null
  public_url?: string
  runtime?: { running?: boolean; last_exit_status?: number | null }
}

const services = (sandbox: SpritesSandbox) => `${sprite(sandbox.name)}/services`

async function getService(
  sandbox: SpritesSandbox,
  name: string
): Promise<ServiceState | null> {
  try {
    const res = await api("GET", `${services(sandbox)}/${name}`)
    return ((await res.json()) as { data?: ServiceState }).data ?? null
  } catch (err) {
    if (spritesStatus(err) === 404) return null
    throw err
  }
}

async function listServices(
  sandbox: SpritesSandbox
): Promise<Record<string, ServiceState>> {
  const res = await api("GET", services(sandbox))
  return (
    ((await res.json()) as { data?: Record<string, ServiceState> }).data ?? {}
  )
}

async function putService(
  sandbox: SpritesSandbox,
  name: string,
  definition: Record<string, unknown>
): Promise<void> {
  await drain(
    await api("PUT", `${services(sandbox)}/${name}`, { json: definition })
  )
}

async function controlService(
  sandbox: SpritesSandbox,
  name: string,
  action: "start" | "stop" | "restart"
): Promise<void> {
  await drain(await api("POST", `${services(sandbox)}/${name}/${action}`))
}

// A port's service: `p-<port>`, short enough for Fly's one-label service
// hostnames. It names a process when Lor runs one there (ensureProcess with
// a port), so a request to a sleeping box waits for that process; otherwise
// only the port.
const portService = (port: number) => `p-${port}`

const endpointUrls = new Map<string, string>()

async function endpointUrl(
  sandbox: SpritesSandbox,
  service: string,
  port: number
): Promise<string> {
  const key = `${sandbox.name}:${service}`
  const known = endpointUrls.get(key)
  if (known) return known
  let state = await getService(sandbox, service)
  if (state?.endpoint?.port !== port) {
    await putService(sandbox, service, {
      endpoint: { port, protocol: "http" },
    })
    state = await getService(sandbox, service)
  }
  const url = state?.public_url
  if (!url)
    throw new Error(`The ${service} service on ${sandbox.name} has no URL`)
  endpointUrls.set(key, url)
  return url
}

// The harness bridge's WebSocket at the `bridge` service's URL, with the org
// token in a header, from Lor's servers only.
export async function spritesBridgeEndpoint(
  sandbox: SpritesSandbox,
  port: number
): Promise<{ url: string; headers: Record<string, string> }> {
  const url = await endpointUrl(sandbox, "bridge", port)
  return {
    url: url.replace(/^http/, "ws"),
    headers: { Authorization: `Bearer ${env.SPRITES_TOKEN ?? ""}` },
  }
}

// A port for people's browsers (previews, the terminal, the session
// browser): Lor's preview relay serves it at a host of its own, signed for
// this session and port, and adds the org token (apps/preview-relay).
export async function exposeSpritesPort(
  sandbox: SpritesSandbox,
  input: {
    sessionId: string
    port: number
    access: PreviewAccess
    expiresAt: Date
  }
): Promise<{
  url: string
  token?: { param: string; value: string; expiresAt: Date }
}> {
  const relay = env.LOR_PREVIEW_RELAY_URL
  if (!relay) throw new Error("LOR_PREVIEW_RELAY_URL is not set")
  await endpointUrl(sandbox, portService(input.port), input.port)
  const label = previewLabel(env.BETTER_AUTH_SECRET, input)
  const url = previewOrigin(relay, label)
  if (input.access === "public") return { url }
  return {
    url,
    token: {
      param: PREVIEW_TOKEN_PARAM,
      value: previewToken(env.BETTER_AUTH_SECRET, label, input.expiresAt),
      expiresAt: input.expiresAt,
    },
  }
}

// Named long-lived processes (sandbox-ports.ts: dev servers, the terminal,
// the session browser, preview proxies) are Fly services. The process's own
// name is the service's description (`lor:<name>`); the service is its
// port's when it has one. Not restarted on a crash, as on Blaxel; started
// again by a cold boot until stopped.
const PROCESS_TAG = "lor:"

function processService(name: string, port?: number): string {
  if (port) return portService(port)
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return `lor-${slug}`.slice(0, 40).replace(/-+$/, "")
}

async function findProcess(
  sandbox: SpritesSandbox,
  name: string
): Promise<[string, ServiceState] | null> {
  const all = await listServices(sandbox)
  return (
    Object.entries(all).find(
      ([, state]) => state.description === `${PROCESS_TAG}${name}`
    ) ?? null
  )
}

export async function ensureSpritesProcess(
  sandbox: SpritesSandbox,
  input: {
    name: string
    command: string
    cwd?: string
    env?: Record<string, string>
    port?: number
  },
  restart = false
): Promise<"running" | "started"> {
  const service = processService(input.name, input.port)
  // One service per process: a name that moved services leaves the old one.
  const elsewhere = await findProcess(sandbox, input.name)
  if (elsewhere && elsewhere[0] !== service)
    await stopSpritesProcess(sandbox, input.name)
  const current = await getService(sandbox, service)
  if (
    !restart &&
    current?.description === `${PROCESS_TAG}${input.name}` &&
    current.runtime?.running
  )
    return "running"
  await putService(sandbox, service, {
    description: `${PROCESS_TAG}${input.name}`,
    process: {
      argv: ["bash", "-c", `mkdir -p "$TMPDIR" 2>/dev/null\n${input.command}`],
      cwd: input.cwd ?? WORKSPACE_MOUNT,
      env: processEnv(input.env),
    },
    ...(input.port ? { endpoint: { port: input.port, protocol: "http" } } : {}),
    restart: "never",
    desired_state: "running",
  })
  // A definition that didn't change leaves a running process as it is.
  if (restart) await controlService(sandbox, service, "restart")
  else if (!(await getService(sandbox, service))?.runtime?.running)
    await controlService(sandbox, service, "start")
  return "started"
}

// Ends a named process, or a named run (runSpritesNamed) of the same name. A
// port's service goes back to just the port, so its URL stays.
export async function stopSpritesProcess(
  sandbox: SpritesSandbox,
  name: string
): Promise<void> {
  const found = await findProcess(sandbox, name)
  if (found) {
    const [service, state] = found
    await controlService(sandbox, service, "stop").catch(() => {})
    const port = state.endpoint?.port
    if (port) {
      await putService(sandbox, service, {
        endpoint: { port, protocol: "http" },
      })
    } else {
      await api("DELETE", `${services(sandbox)}/${service}`).catch(() => {})
    }
  }
  await killMarked(sandbox, (label) => label === namedLabel(name)).catch(
    () => 0
  )
}

// The service list has no running state, so each match is read on its own.
export async function listSpritesProcesses(
  sandbox: SpritesSandbox,
  prefix: string
): Promise<{ name: string; running: boolean }[]> {
  const all = await listServices(sandbox)
  const matches = Object.entries(all).flatMap(([service, state]) => {
    const name = state.description?.startsWith(PROCESS_TAG)
      ? state.description.slice(PROCESS_TAG.length)
      : ""
    return name !== "" && name.startsWith(prefix) ? [{ service, name }] : []
  })
  return Promise.all(
    matches.map(async ({ service, name }) => ({
      name,
      running: (await getService(sandbox, service))?.runtime?.running === true,
    }))
  )
}

const namedLabel = (name: string) =>
  `named-${name.replace(/[^A-Za-z0-9_.-]/g, "_")}`

// A command that may wait up to `timeoutSec`, named so stopSpritesProcess
// ends it early. A run of the same name still going is stopped first.
export async function runSpritesNamed(
  sandbox: SpritesSandbox,
  input: { name: string; command: string; timeoutSec: number }
): Promise<{ exitCode: number; stdout: string }> {
  const label = namedLabel(input.name)
  await killMarked(sandbox, (marked) => marked === label).catch(() => 0)
  const result = await spritesExec(sandbox, {
    label,
    command: input.command,
    timeoutSec: input.timeoutSec,
  })
  return { exitCode: result.exitCode, stdout: result.stdout }
}

// The harness bridge is the `bridge` service, Fly's pattern for an agent: a
// service runs it (it outlives the turn's connection while it waits on an
// approval) and the turn's lease keeps the box awake while it works. Its
// env, the turn's credential among it, goes in a file only its user can
// read, which the service removes once read, so none is in its definition.
// Fly's log for a service outlives its runs, so its output counts from a
// start line of its own.
const BRIDGE = "bridge"
const BRIDGE_PORT = 8790

async function startBridge(
  sandbox: SpritesSandbox,
  input: { command: string; cwd?: string; env?: Record<string, string> },
  id: string
): Promise<void> {
  const envFile = `${SPRITE_HOME}/.lor/bridge-${id}.env`
  await writeThroughStdin(
    sandbox,
    envFile,
    new TextEncoder().encode(
      `${exportLines(processEnv(input.env)).join("\n")}\n`
    ),
    { private: true }
  )
  try {
    await launchBridge(sandbox, input, id, envFile)
  } catch (err) {
    // Not launched: the credential file mustn't stay behind.
    await spritesExec(sandbox, {
      label: `rm-bridge-env-${id}`,
      command: `rm -f ${shellQuote(envFile)}`,
      timeoutSec: 30,
    }).catch(() => {})
    throw err
  }
}

async function launchBridge(
  sandbox: SpritesSandbox,
  input: { command: string; cwd?: string },
  id: string,
  envFile: string
): Promise<void> {
  const running = await getService(sandbox, BRIDGE)
  if (running?.runtime?.running) await controlService(sandbox, BRIDGE, "stop")
  await putService(sandbox, BRIDGE, {
    process: {
      shell: [
        `. ${envFile}`,
        `rm -f ${envFile}`,
        `echo lor-bridge-start ${id}`,
        'mkdir -p "$TMPDIR" 2>/dev/null',
        `cd ${shellQuote(input.cwd ?? WORKSPACE_MOUNT)} || exit 1`,
        `exec ${input.command}`,
      ].join("\n"),
    },
    endpoint: { port: BRIDGE_PORT, protocol: "http" },
    restart: "never",
    desired_state: "running",
  })
  if (!(await getService(sandbox, BRIDGE))?.runtime?.running)
    await controlService(sandbox, BRIDGE, "start")
}

// The bridge's stdout or stderr from its log, from its start line until
// `ready` (bridge-ready, seen on stdout) or the follow ends.
function bridgeOutput(
  sandbox: SpritesSandbox,
  id: string,
  kind: "stdout" | "stderr",
  ready: AbortController
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const controller = new AbortController()
  // The reader cancelled: the stream is closed already.
  let cancelled = false
  ready.signal.addEventListener("abort", () => controller.abort(), {
    once: true,
  })
  const pump = async (stream: ReadableStreamDefaultController<Uint8Array>) => {
    let started = false
    let seen = ""
    try {
      const query = new URLSearchParams({
        follow: "true",
        timeout_ms: String(RUN_TIMEOUT_SEC * 1000),
      })
      const res = await api("GET", `${services(sandbox)}/${BRIDGE}/logs`, {
        query,
        signal: controller.signal,
      })
      for await (const event of events(res)) {
        if (event.type !== "log") continue
        const text = String(event.data ?? "")
        if (!started) {
          started =
            event.stream === "stdout" && text.includes(`lor-bridge-start ${id}`)
          continue
        }
        if (event.stream !== kind || cancelled) continue
        seen += text
        stream.enqueue(encoder.encode(text))
        if (kind === "stdout" && seen.includes('"bridge-ready"')) {
          ready.abort()
          break
        }
      }
      if (!cancelled) stream.close()
    } catch (err) {
      if (cancelled) return
      if (controller.signal.aborted) stream.close()
      else stream.error(err)
    } finally {
      controller.abort()
    }
  }
  return new ReadableStream<Uint8Array>({
    start(stream) {
      void pump(stream)
    },
    cancel() {
      cancelled = true
      controller.abort()
    },
  })
}

async function waitForBridge(sandbox: SpritesSandbox): Promise<number> {
  const deadline = Date.now() + (RUN_TIMEOUT_SEC + 60) * 1000
  let delay = 200
  while (Date.now() < deadline) {
    const state = await getService(sandbox, BRIDGE)
    if (!state?.runtime?.running) return state?.runtime?.last_exit_status ?? -1
    await new Promise((resolve) => setTimeout(resolve, delay))
    delay = Math.min(delay * 2, 2000)
  }
  return -1
}

async function bridgeRunning(sandbox: SpritesSandbox): Promise<boolean> {
  return (await getService(sandbox, BRIDGE))?.runtime?.running === true
}

// Stops what an earlier attempt left (its commands, and its bridge unless
// kept), as process fencing does on Blaxel. Returns whether a kept bridge
// still runs. A command whose worker went ends by itself within about 30 s.
export async function stopSpritesLeftovers(
  sandbox: SpritesSandbox,
  keepBridges: boolean
): Promise<boolean> {
  await killMarked(sandbox, (label) => /^(run|spawn)-/.test(label)).catch(
    (err: unknown) => {
      logger.warn(
        { err, sandbox: sandbox.name },
        "Sandbox: Sprites fencing failed"
      )
      return 0
    }
  )
  const running = await bridgeRunning(sandbox).catch(() => false)
  if (!running) return false
  if (keepBridges) return true
  await controlService(sandbox, BRIDGE, "stop").catch(() => {})
  return false
}

// Stops a running bridge; returns how many there were.
export async function stopSpritesBridges(
  sandbox: SpritesSandbox
): Promise<number> {
  if (!(await bridgeRunning(sandbox))) return 0
  await controlService(sandbox, BRIDGE, "stop")
  return 1
}

const HARNESS_BRIDGE_SCRIPT = /\.harness-bootstrap\/([a-z-]+)\/bridge\.mjs/

function textStream(): {
  stream: ReadableStream<Uint8Array>
  push: (text: string) => void
  close: () => void
} {
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let closed = false
  return {
    stream: new ReadableStream<Uint8Array>({
      start(c) {
        controller = c
      },
    }),
    push: (text) => {
      if (!closed && text) controller?.enqueue(encoder.encode(text))
    },
    close: () => {
      if (closed) return
      closed = true
      controller?.close()
    },
  }
}

export function spritesSandboxSession(
  sandbox: SpritesSandbox,
  options: { bridgeEnv?: (bridge: string) => Record<string, string> } = {}
): SandboxSession & { defaultWorkingDirectory: string } {
  const access = () => guardSandbox(sandbox.name)

  // Printed as base64: exec output is text.
  const readBytes = async (path: string): Promise<Uint8Array | null> => {
    await access()
    const read = await execDirect(sandbox, {
      label: "io-read",
      command: `[ -f ${shellQuote(path)} ] || exit 3; base64 -w0 ${shellQuote(path)}`,
      timeoutSec: 120,
    })
    if (read.exitCode === 3) return null
    if (read.exitCode !== 0) {
      throw new Error(`Reading ${path} failed: ${read.stderr.trim()}`)
    }
    return new Uint8Array(Buffer.from(read.stdout, "base64"))
  }

  const writeBytes = async (path: string, bytes: Uint8Array): Promise<void> => {
    await access()
    await writeFileBytes(sandbox, path, bytes)
  }

  const run: SandboxSession["run"] = async ({
    command,
    workingDirectory,
    env: vars,
    abortSignal,
  }) => {
    await access()
    return spritesExec(sandbox, {
      command,
      cwd: workingDirectory ?? WORKSPACE_MOUNT,
      ...(vars ? { env: vars } : {}),
      ...(abortSignal ? { abortSignal } : {}),
    })
  }

  const spawn: SandboxSession["spawn"] = async ({
    command,
    workingDirectory,
    env: vars,
    abortSignal,
  }) => {
    abortSignal?.throwIfAborted()
    await access()
    const bridge = HARNESS_BRIDGE_SCRIPT.exec(command)?.[1] ?? null
    if (bridge) {
      const id = randomUUID().slice(0, 8)
      await startBridge(
        sandbox,
        {
          command,
          cwd: workingDirectory ?? WORKSPACE_MOUNT,
          env: { ...(options.bridgeEnv?.(bridge) ?? {}), ...vars },
        },
        id
      )
      const kill = () => controlService(sandbox, BRIDGE, "stop").catch(() => {})
      abortSignal?.addEventListener("abort", () => void kill(), { once: true })
      if (abortSignal?.aborted) void kill()
      // Once it printed bridge-ready both streams end, so nothing follows
      // its log while the bridge waits.
      const ready = new AbortController()
      let finished: Promise<number> | null = null
      const handle: SandboxProcess = {
        stdout: bridgeOutput(sandbox, id, "stdout", ready),
        stderr: bridgeOutput(sandbox, id, "stderr", ready),
        wait() {
          finished ??= waitForBridge(sandbox)
          return finished.then((exitCode) => {
            abortSignal?.throwIfAborted()
            return { exitCode }
          })
        },
        kill,
      }
      return handle
    }
    // Anything else spawned runs on a held exec stream, like a command.
    const stdout = textStream()
    const stderr = textStream()
    const exec = execStream(sandbox, {
      label: `spawn-${randomUUID().slice(0, 8)}`,
      command,
      cwd: workingDirectory ?? WORKSPACE_MOUNT,
      ...(vars ? { env: vars } : {}),
      ...(abortSignal ? { abortSignal } : {}),
      onOutput: (kind, text) =>
        (kind === "stdout" ? stdout : stderr).push(text),
    })
    const ended = exec.done.finally(() => {
      stdout.close()
      stderr.close()
    })
    ended.catch(() => {})
    const handle: SandboxProcess = {
      stdout: stdout.stream,
      stderr: stderr.stream,
      wait: () =>
        ended.then(
          (result) => ({ exitCode: result.exitCode }),
          (err: unknown) => {
            abortSignal?.throwIfAborted()
            throw err
          }
        ),
      kill: exec.kill,
    }
    return handle
  }

  return {
    description: `Lor's sandbox for this conversation: a Linux machine with Python and Node. Files under ${WORKSPACE_MOUNT} persist between turns. No credentials for Lor's services are present.`,
    defaultWorkingDirectory: WORKSPACE_MOUNT,
    run,
    spawn,
    readBinaryFile: ({ path }) => readBytes(path),
    readFile: async ({ path }) => {
      const bytes = await readBytes(path)
      if (!bytes) return null
      return new ReadableStream({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      })
    },
    readTextFile: async ({ path, encoding, startLine, endLine }) => {
      const bytes = await readBytes(path)
      if (!bytes) return null
      const text = new TextDecoder(encoding ?? "utf-8").decode(bytes)
      if (startLine === undefined && endLine === undefined) return text
      const lines = text.split("\n")
      return lines
        .slice((startLine ?? 1) - 1, endLine ?? lines.length)
        .join("\n")
    },
    writeBinaryFile: ({ path, content }) => writeBytes(path, content),
    writeTextFile: ({ path, content, encoding }) =>
      writeBytes(
        path,
        encoding && encoding !== "utf-8" && encoding !== "utf8"
          ? new Uint8Array(Buffer.from(content, encoding as BufferEncoding))
          : new TextEncoder().encode(content)
      ),
    writeFile: async ({ path, content }) =>
      writeBytes(
        path,
        new Uint8Array(await new Response(content).arrayBuffer())
      ),
  }
}
