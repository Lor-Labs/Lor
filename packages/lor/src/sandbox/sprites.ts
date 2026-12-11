import { randomUUID } from "node:crypto"
import { posix } from "node:path"
import { shellQuote } from "@ai-sdk/harness/utils"
import { env } from "@repo/env/server"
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

// Fly Sprites 2 for code sessions (reference/planned/sprites-code-sessions.md).
// A session's Sprite is a fork of the workbench checkpoint
// (LOR_SPRITES_WORKBENCH, sandbox-image/sprites/build-workbench.ts), named
// like its Blaxel sandbox would be, and suspends when idle with its memory
// kept. Measured 2026-12-11:
// - An exec session ends 20 to 50 s after its client disconnects, so a
//   command runs on one held stream, and anything that must outlive its
//   request (the harness bridge) runs in a systemd unit of its own, which
//   survives disconnects and suspend.
// - An open but idle connection does not keep a Sprite awake: a turn holds a
//   keep-awake lease while its sandbox is open (holdAwake), or a long model
//   wait would suspend it and drop the bridge's connection.
// - Fly's file write resets a file's mode to 0644; writes go through exec
//   stdin and `cat >`, which keeps it.

const API = "https://api.sprites.dev"
const API_BETA = "2026-12-01"
const RUN_TIMEOUT_SEC = 1800
// Fly's limit for one exec (timeout_ms 600000, measured 2026-12-11).
const EXEC_MAX_SEC = 600
// Commands carry this marker in their command line, so fencing finds an
// earlier attempt's exec sessions by label.
const MARKER = "lor-cmd"
const PROCS = "/tmp/lor-procs"
// Exec stdin takes at most 10 MiB; a bigger file goes through Fly's file
// API to a staging path and a copy.
const STDIN_WRITE_BYTES = 8 * 1024 * 1024
// A crashed worker's lease runs out on its own; renewed well before.
const LEASE_MS = 15 * 60_000
const LEASE_RENEW_MS = 5 * 60_000

export function spritesConfigured(): boolean {
  return Boolean(env.SPRITES_TOKEN && env.LOR_SPRITES_WORKBENCH)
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

const sprite = (name: string) => `/v1/sprites/${encodeURIComponent(name)}`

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

function workbench(): { source: string; checkpoint: string } {
  const value = env.LOR_SPRITES_WORKBENCH ?? ""
  const split = value.indexOf(":")
  return { source: value.slice(0, split), checkpoint: value.slice(split + 1) }
}

// Fly limits forks to 30 a minute per source and answers 429 past it; a
// busy host answers 503 storage_busy. Neither made the Sprite.
const retryFork = (err: unknown) =>
  err instanceof SpritesRequestError && [429, 503].includes(err.status)

// A fork of the workbench, sized before its first start (a size set then
// applies at that boot). A name already taken is another create of the same
// session that got there first (a restore and a turn at once).
export async function createSpritesSandbox(
  name: string,
  memoryMb: number,
  abortSignal?: AbortSignal
): Promise<SpritesSandbox> {
  const { source, checkpoint } = workbench()
  try {
    await whileSandboxStarts(
      async () =>
        drain(
          await api("POST", `${sprite(source)}/fork`, {
            json: { id: checkpoint, new_sprite_name: name },
            ...(abortSignal ? { signal: abortSignal } : {}),
          })
        ),
      { retry: retryFork, ...(abortSignal ? { abortSignal } : {}) }
    )
  } catch (err) {
    if (spritesStatus(err) !== 409 || !(await findSpritesSandbox(name)))
      throw err
    return { name }
  }
  await drain(
    await api("PUT", sprite(name), {
      json: { config: { max_ram_gb: Math.max(1, Math.ceil(memoryMb / 1024)) } },
    })
  )
  logger.info(
    { sandbox: name, workbench: env.LOR_SPRITES_WORKBENCH },
    "Sandbox: session sandbox created on Sprites"
  )
  return { name }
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
  for (const key of bridgeUrls.keys()) {
    if (key.startsWith(`${name}:`)) bridgeUrls.delete(key)
  }
  logger.info({ sandbox: name }, "Sandbox: Sprites session sandbox deleted")
  return true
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
  const lease = awakeLeases.get(name)
  if (lease) {
    lease.holders += 1
  } else {
    void renewLease(name)
    const timer = setInterval(() => void renewLease(name), LEASE_RENEW_MS)
    timer.unref?.()
    awakeLeases.set(name, { holders: 1, timer })
  }
  let released = false
  return () => {
    if (released) return
    released = true
    const current = awakeLeases.get(name)
    if (!current) return
    current.holders -= 1
    if (current.holders > 0) return
    clearInterval(current.timer)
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
    const label = new RegExp(`${MARKER} (\\S+)`).exec(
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

function execScript(label: string, command: string, cwd?: string): string {
  return [
    `: ${MARKER} ${label}`,
    'mkdir -p "$TMPDIR" 2>/dev/null',
    `cd ${shellQuote(cwd ?? WORKSPACE_MOUNT)} || exit 1`,
    command,
  ].join("\n")
}

// Root, as on Blaxel and Boat (HOME=/root holds the harness bootstrap). Env
// goes in the request body, never the command line Fly lists. Exec starts a
// suspended or stopped Sprite.
async function startExec(
  sandbox: SpritesSandbox,
  input: ExecInput & { label: string },
  signal: AbortSignal
): Promise<Response> {
  return api("POST", `${sprite(sandbox.name)}/exec`, {
    json: {
      argv: ["bash", "-c", execScript(input.label, input.command, input.cwd)],
      user: "root",
      env: { ...SANDBOX_PROCESS_ENV, HOME: "/root", ...input.env },
      timeout_ms:
        Math.min(input.timeoutSec ?? EXEC_MAX_SEC, EXEC_MAX_SEC) * 1000,
      // Output is read from the stream; the final event repeats it otherwise.
      max_output_bytes: 1,
    },
    signal,
  })
}

type ExecResult = { exitCode: number; stdout: string; stderr: string }

// Fly ended the exec at its time limit, or the stream dropped: the command
// itself may still be running.
class ExecCutError extends Error {
  constructor(readonly label: string) {
    super(`Sandbox command ${label} lost its stream`)
    this.name = "ExecCutError"
  }
}

// One exec on one held stream, for Lor's own short commands (at most
// EXEC_MAX_SEC). `onOutput` sees each chunk as it comes.
async function execDirect(
  sandbox: SpritesSandbox,
  input: ExecInput & {
    onOutput?: (stream: "stdout" | "stderr", text: string) => void
  }
): Promise<ExecResult> {
  input.abortSignal?.throwIfAborted()
  const label = input.label ?? `run-${randomUUID().slice(0, 8)}`
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  input.abortSignal?.addEventListener("abort", onAbort, { once: true })
  let streaming = false
  try {
    const res = await startExec(sandbox, { ...input, label }, controller.signal)
    streaming = true
    let stdout = ""
    let stderr = ""
    for await (const event of events(res)) {
      if (event.type === "stdout" || event.type === "stderr") {
        const text = String(event.data ?? "")
        if (event.type === "stdout") stdout += text
        else stderr += text
        input.onOutput?.(event.type, text)
      } else if (event.type === "exec") {
        input.abortSignal?.throwIfAborted()
        const code = event.exit_status
        return {
          exitCode: typeof code === "number" ? code : -1,
          stdout,
          stderr,
        }
      }
    }
    throw new ExecCutError(label)
  } catch (err) {
    input.abortSignal?.throwIfAborted()
    if (err instanceof SpritesRequestError && err.code === "exec_timeout")
      throw new ExecCutError(label)
    // A failed read after the response began: the connection dropped.
    if (streaming && !(err instanceof SpritesRequestError))
      throw new ExecCutError(label)
    throw err
  } finally {
    input.abortSignal?.removeEventListener("abort", onAbort)
  }
}

// One exec with the file as its stdin (binary form, length-prefixed frames:
// a stream byte, a 4-byte length, the bytes; stream 3 carries the exit code).
async function writeThroughStdin(
  sandbox: SpritesSandbox,
  path: string,
  bytes: Uint8Array
): Promise<void> {
  const query = new URLSearchParams()
  const script = `mkdir -p ${shellQuote(posix.dirname(path))} && cat > ${shellQuote(path)}`
  for (const arg of ["bash", "-c", script]) query.append("cmd", arg)
  query.set("stdin", "true")
  query.set("user", "root")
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

// Commands and long-lived processes run in a transient systemd unit,
// `lor-<label>`: an exec is capped at 10 minutes and ends soon after its
// client goes, a unit survives both and suspend. Output goes to files under
// PROCS and ExecStopPost writes the exit status. Env values reach the unit
// by name from systemd-run's own env (the request body), so none is on a
// command line.
function unitStartScript(
  input: ExecInput & { label: string },
  runtimeMaxSec: number | null
): string {
  const files = `${PROCS}/${input.label}`
  const vars = { ...SANDBOX_PROCESS_ENV, HOME: "/root", ...input.env }
  const setenv = Object.keys(vars)
    .filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map((key) => `--setenv=${key}`)
    .join(" ")
  const properties = [
    "TimeoutStopSec=10",
    `StandardOutput=file:${files}.out`,
    `StandardError=file:${files}.err`,
    `ExecStopPost=/bin/sh -c 'echo "$\${EXIT_STATUS}" > ${files}.exit'`,
    ...(runtimeMaxSec ? [`RuntimeMaxSec=${runtimeMaxSec}`] : []),
  ]
    .map((property) => `-p ${shellQuote(property)}`)
    .join(" ")
  const script = execScript(input.label, input.command, input.cwd)
  return [
    `mkdir -p ${PROCS} && rm -f ${files}.out ${files}.err ${files}.exit`,
    `systemd-run --quiet --collect --unit=lor-${input.label} ${properties} ${setenv} /bin/bash -c ${shellQuote(script)} || exit ${UNIT_NOT_STARTED}`,
  ].join("\n")
}

// Prints the unit's output from byte offsets (LOR_OUT_AT, LOR_ERR_AT) until
// its process ends, then exits with its status: a signal reads as 128 + its
// number, as a shell reports it. A unit that never started exits
// UNIT_NOT_STARTED.
function followScript(label: string): string {
  const files = `${PROCS}/${label}`
  return [
    `f=${files}`,
    `[ -e "$f.out" ] || exit ${UNIT_NOT_STARTED}`,
    `pid=$(systemctl show -p MainPID --value lor-${label} 2>/dev/null)`,
    "o=$(( LOR_OUT_AT + 1 )); e=$(( LOR_ERR_AT + 1 ))",
    'if [ -n "$pid" ] && [ "$pid" -gt 0 ] 2>/dev/null; then',
    '  tail -c +"$o" --pid="$pid" -F "$f.out" 2>/dev/null & a=$!',
    '  tail -c +"$e" --pid="$pid" -F "$f.err" 1>&2 2>/dev/null & b=$!',
    '  wait "$a" "$b"',
    "else",
    '  tail -c +"$o" "$f.out" 2>/dev/null; tail -c +"$e" "$f.err" 1>&2 2>/dev/null',
    "fi",
    // ExecStopPost writes the status just after the process ends.
    'i=0; while [ ! -s "$f.exit" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done',
    's=$(cat "$f.exit" 2>/dev/null)',
    'case "$s" in [0-9]*) exit "$s" ;; HUP) exit 129 ;; INT) exit 130 ;; KILL) exit 137 ;; TERM) exit 143 ;; *) exit 255 ;; esac',
  ].join("\n")
}

const UNIT_NOT_STARTED = 254

// Runs a command in a unit and follows it to the end. When Fly ends the
// follow at its 10-minute limit, or the stream drops, a new follow picks up
// from the bytes already read.
export async function spritesExec(
  sandbox: SpritesSandbox,
  input: ExecInput
): Promise<ExecResult> {
  input.abortSignal?.throwIfAborted()
  const label = input.label ?? `run-${randomUUID().slice(0, 8)}`
  const timeoutSec = input.timeoutSec ?? RUN_TIMEOUT_SEC
  const deadline = Date.now() + (timeoutSec + 60) * 1000
  const onAbort = () => void stopUnit(sandbox, label)
  input.abortSignal?.addEventListener("abort", onAbort, { once: true })
  let stdout = ""
  let stderr = ""
  let outAt = 0
  let errAt = 0
  let started = false
  try {
    for (;;) {
      try {
        const result = await execDirect(sandbox, {
          label,
          command: started
            ? followScript(label)
            : `${unitStartScript({ ...input, label }, timeoutSec)}\n${followScript(label)}`,
          ...(started
            ? { env: { LOR_OUT_AT: String(outAt), LOR_ERR_AT: String(errAt) } }
            : input.env
              ? { env: input.env }
              : {}),
          // A follow runs anywhere: the command may have removed its folder.
          ...(input.cwd && !started ? { cwd: input.cwd } : {}),
          timeoutSec: EXEC_MAX_SEC,
          ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
          onOutput: (stream, text) => {
            if (stream === "stdout") {
              stdout += text
              outAt += Buffer.byteLength(text)
            } else {
              stderr += text
              errAt += Buffer.byteLength(text)
            }
          },
        })
        if (result.exitCode === UNIT_NOT_STARTED && !stdout && !stderr) {
          throw new Error(
            started
              ? `Sandbox command ${label} state is unknown`
              : `Sandbox command ${label} did not start`
          )
        }
        return { exitCode: result.exitCode, stdout, stderr }
      } catch (err) {
        if (!(err instanceof ExecCutError)) throw err
        started = true
        if (Date.now() > deadline) {
          await stopUnit(sandbox, label)
          throw new Error(`Sandbox command ${label} did not finish in time`)
        }
      }
    }
  } finally {
    input.abortSignal?.removeEventListener("abort", onAbort)
  }
}

async function startUnit(
  sandbox: SpritesSandbox,
  input: ExecInput & { label: string },
  runtimeMaxSec: number | null
): Promise<void> {
  const started = await execDirect(sandbox, {
    ...input,
    label: `unit-${input.label}`,
    command: unitStartScript(input, runtimeMaxSec),
    timeoutSec: 60,
  })
  if (started.exitCode !== 0) {
    throw new Error(
      `Starting lor-${input.label} failed (exit ${started.exitCode}): ${started.stderr.trim().slice(-300)}`
    )
  }
}

// One of the unit's output files as a stream, followed until its process
// ends, or until `ended` says to stop reading (a bridge that printed
// bridge-ready). Picks up from the bytes read when a follow is cut.
function unitOutput(
  sandbox: SpritesSandbox,
  label: string,
  kind: "out" | "err",
  ended: (text: string) => boolean
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const tailLabel = `tail-${kind}-${label}`
  const controller = new AbortController()
  const file = `${PROCS}/${label}.${kind}`
  const pump = async (stream: ReadableStreamDefaultController<Uint8Array>) => {
    let seen = ""
    let at = 0
    try {
      for (;;) {
        try {
          await execDirect(sandbox, {
            label: tailLabel,
            command: `pid=$(systemctl show -p MainPID --value lor-${label} 2>/dev/null); o=$(( LOR_AT + 1 )); if [ -n "$pid" ] && [ "$pid" -gt 0 ] 2>/dev/null; then exec tail -c +"$o" --pid="$pid" -F ${file} 2>/dev/null; else tail -c +"$o" ${file} 2>/dev/null; fi`,
            env: { LOR_AT: String(at) },
            timeoutSec: EXEC_MAX_SEC,
            abortSignal: controller.signal,
            onOutput: (_stream, text) => {
              if (controller.signal.aborted) return
              seen += text
              at += Buffer.byteLength(text)
              stream.enqueue(encoder.encode(text))
              if (ended(seen)) controller.abort()
            },
          })
          break
        } catch (err) {
          if (!(err instanceof ExecCutError)) throw err
        }
      }
      stream.close()
    } catch (err) {
      if (controller.signal.aborted) stream.close()
      else stream.error(err)
    } finally {
      // An aborted fetch leaves the tail running for up to 30 s.
      if (controller.signal.aborted)
        void killMarked(sandbox, (marked) => marked === tailLabel).catch(
          () => {}
        )
    }
  }
  return new ReadableStream<Uint8Array>({
    start(stream) {
      void pump(stream)
    },
    cancel() {
      controller.abort()
    },
  })
}

// Waits for the unit's exit status, a follow at a time. A unit that is gone
// with none written (a cold start ended it) reads as -1.
async function waitForUnit(
  sandbox: SpritesSandbox,
  label: string
): Promise<number> {
  for (let tries = 0; tries < 12; tries++) {
    try {
      const result = await execDirect(sandbox, {
        label: `wait-${label}`,
        command: [
          `f=${PROCS}/${label}.exit`,
          'while [ ! -s "$f" ]; do',
          `  if ! systemctl is-active --quiet lor-${label}; then sleep 1; [ -s "$f" ] || { echo lost; exit 0; }; fi`,
          "  sleep 0.2",
          "done",
          'cat "$f"',
        ].join("\n"),
        timeoutSec: EXEC_MAX_SEC,
      })
      const status = Number.parseInt(result.stdout.trim(), 10)
      return Number.isNaN(status) ? -1 : status
    } catch (err) {
      if (!(err instanceof ExecCutError)) throw err
    }
  }
  return -1
}

async function stopUnit(sandbox: SpritesSandbox, label: string) {
  await execDirect(sandbox, {
    label: "unit-stop",
    command: `systemctl stop lor-${label} 2>/dev/null; true`,
    timeoutSec: 30,
  }).catch(() => {})
}

// Stops what an earlier attempt left (run-, spawn-, and bridge- unless
// kept), as process fencing does on Blaxel. Returns whether a kept bridge
// still runs.
export async function stopSpritesLeftovers(
  sandbox: SpritesSandbox,
  keepBridges: boolean
): Promise<boolean> {
  const units = keepBridges ? "run|spawn" : "run|spawn|bridge"
  const result = await execDirect(sandbox, {
    label: "fence",
    command: [
      "systemctl list-units --plain --no-legend --state=active,activating 'lor-*' | awk '{print $1}' | while read -r u; do",
      `  case "$u" in lor-run-*|lor-spawn-*${keepBridges ? "" : "|lor-bridge-*"}) systemctl stop "$u" ;; esac`,
      "done",
      "systemctl list-units --plain --no-legend --state=active,activating 'lor-bridge-*' | grep -q . && echo bridge || true",
    ].join("\n"),
    timeoutSec: 60,
  }).catch((err: unknown) => {
    logger.warn(
      { err, sandbox: sandbox.name },
      "Sandbox: Sprites fencing failed"
    )
    return null
  })
  // Their follows end with the units; tails of stopped units go too.
  await killMarked(sandbox, (label) =>
    new RegExp(`^(run-|(tail-(out|err)|wait)-(${units})-)`).test(label)
  ).catch(() => 0)
  return keepBridges && (result?.stdout.includes("bridge") ?? false)
}

// Stops every running bridge unit; returns how many there were.
export async function stopSpritesBridges(
  sandbox: SpritesSandbox
): Promise<number> {
  const result = await execDirect(sandbox, {
    label: "bridges-stop",
    command:
      "n=0; for u in $(systemctl list-units --plain --no-legend --state=active,activating 'lor-bridge-*' | awk '{print $1}'); do systemctl stop \"$u\"; n=$((n+1)); done; echo $n",
    timeoutSec: 60,
  })
  return Number.parseInt(result.stdout.trim(), 10) || 0
}

// The harness bridge's WebSocket, through the Sprite's own URL for a service
// whose endpoint is the bridge's port (no process: the adapter starts the
// bridge). The org token goes in the header, from the worker only.
const bridgeUrls = new Map<string, string>()

export async function spritesBridgeEndpoint(
  sandbox: SpritesSandbox,
  port: number
): Promise<{ url: string; headers: Record<string, string> }> {
  const service = port === 8790 ? "bridge" : `bridge-${port}`
  const key = `${sandbox.name}:${service}`
  let url = bridgeUrls.get(key) ?? null
  if (!url) {
    const path = `${sprite(sandbox.name)}/services/${service}`
    const read = async (): Promise<string | null> => {
      const res = await api("GET", path).catch((err: unknown) => {
        if (spritesStatus(err) === 404) return null
        throw err
      })
      if (!res) return null
      const body = (await res.json()) as {
        data?: { public_url?: string; endpoint?: { port?: number } | null }
      }
      return body.data?.endpoint?.port === port
        ? (body.data.public_url ?? null)
        : null
    }
    // The workbench defines `bridge`; a moved port's service is made here.
    url = await read()
    if (!url) {
      await api("PUT", path, {
        json: { endpoint: { port, protocol: "http" } },
      }).then((res) => res.text())
      url = await read()
    }
    if (!url)
      throw new Error(`The bridge service on ${sandbox.name} has no URL`)
    bridgeUrls.set(key, url)
  }
  return {
    url: url.replace(/^http/, "ws"),
    headers: { Authorization: `Bearer ${env.SPRITES_TOKEN ?? ""}` },
  }
}

const HARNESS_BRIDGE_SCRIPT = /\.harness-bootstrap\/([a-z-]+)\/bridge\.mjs/

export function spritesSandboxSession(
  sandbox: SpritesSandbox,
  options: { bridgeEnv?: (bridge: string) => Record<string, string> } = {}
): SandboxSession & { defaultWorkingDirectory: string } {
  const access = () => guardSandbox(sandbox.name)

  // Printed as base64 by one root command: exec output is text.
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
    const label = `${bridge ? "bridge" : "spawn"}-${randomUUID().slice(0, 8)}`
    // A bridge outlives its turn while it waits on an approval: no time
    // limit (release-parked-bridge stops it). Other spawns get a run's.
    await startUnit(
      sandbox,
      {
        label,
        command,
        cwd: workingDirectory ?? WORKSPACE_MOUNT,
        env: {
          ...(bridge ? (options.bridgeEnv?.(bridge) ?? {}) : {}),
          ...vars,
        },
        ...(abortSignal ? { abortSignal } : {}),
      },
      bridge ? null : RUN_TIMEOUT_SEC
    )
    const kill = () => stopUnit(sandbox, label)
    abortSignal?.addEventListener("abort", () => void kill(), { once: true })
    if (abortSignal?.aborted) void kill()
    // Once a bridge printed bridge-ready both streams end, so nothing reads
    // from the Sprite while the bridge waits (its lease or traffic keeps it
    // awake during a turn; a parked one can suspend and carry on later).
    let bridgeReady = false
    const readyIn = (text: string) => {
      if (bridge && text.includes('"bridge-ready"')) bridgeReady = true
      return bridgeReady
    }
    let finished: Promise<number> | null = null
    const handle: SandboxProcess = {
      stdout: unitOutput(sandbox, label, "out", readyIn),
      stderr: unitOutput(sandbox, label, "err", () => bridgeReady),
      wait() {
        finished ??= waitForUnit(sandbox, label)
        return finished.then((exitCode) => {
          abortSignal?.throwIfAborted()
          return { exitCode }
        })
      },
      kill,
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
