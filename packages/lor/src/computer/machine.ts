import { createHmac, randomUUID } from "node:crypto"
import { getSandbox, SandboxInstance, VolumeInstance } from "@blaxel/core"
import { env } from "@repo/env/server"
import {
  blaxelConfigured,
  isSandboxGatewayError,
  isWorkloadUnavailable,
  whileSandboxStarts,
} from "../sandbox/blaxel"
import { sandboxUsageConfigured } from "../sandbox/blaxel-usage"

// The machine behind an agent's computer (reference/agent-computer.md): a
// Blaxel sandbox from LOR_AGENT_COMPUTER_IMAGE (packages/lor/computer-image)
// with a volume of its own as /root. Blaxel puts an unused sandbox on standby
// with its memory and wakes it in under 25 ms on the next request, so there
// is no stop or start to call. One unused for LOR_AGENT_COMPUTER_ASLEEP_TTL
// is deleted by Blaxel; its volume stays, and the next use makes a new
// sandbox on it.

export const COMPUTER_HOME = "/root"
// websockify in the image: every screen's VNC, by name.
const VNC_PORT = 6080
const VNC_PREVIEW = "vnc"
// The most one command may run, as on Orgo before.
export const MACHINE_COMMAND_MAX_SEC = 300
// BL_ACCOUNT_ID too: without Blaxel's billing a computer's time is never
// charged, and the blocked sweep's billing read misses it.
export function computerMachinesConfigured(): boolean {
  return (
    blaxelConfigured() &&
    sandboxUsageConfigured() &&
    Boolean(env.LOR_AGENT_COMPUTER_IMAGE)
  )
}

// The sandbox and its volume share the name; Blaxel's billing reports the
// computer's active seconds under it (./usage.ts).
export const machineNameOf = (computerId: string) => `agc-${computerId}`

// The machine's sandbox, or its volume, is gone.
export class MachineGoneError extends Error {
  constructor(name: string) {
    super(`The computer's machine ${name} is gone`)
    this.name = "MachineGoneError"
  }
}

// The SDK throws either a response error (`status`) or Blaxel's JSON body
// (`code`), depending on the call.
function hasCode(err: unknown, codes: ReadonlyArray<unknown>): boolean {
  if (typeof err !== "object" || err === null) return false
  const status = "status" in err ? err.status : undefined
  const code = "code" in err ? err.code : undefined
  return codes.includes(status) || codes.includes(code)
}

const isNotFound = (err: unknown) =>
  !isWorkloadUnavailable(err) && hasCode(err, [404, "404"])

// Being deleted or failed: as good as gone, and made again on the next use.
const UNUSABLE = new Set(["DELETING", "TERMINATED", "FAILED"])

// Looked up once a minute at most: every click is a command.
const CACHE_MS = 60_000
const cached = new Map<string, { at: number; sandbox: SandboxInstance }>()

async function sandboxOrNull(name: string): Promise<SandboxInstance | null> {
  const hit = cached.get(name)
  if (hit && hit.at > Date.now() - CACHE_MS) return hit.sandbox
  const sandbox = await SandboxInstance.get(name).catch((err: unknown) => {
    if (isNotFound(err)) return null
    throw err
  })
  if (!sandbox || UNUSABLE.has(sandbox.status ?? "")) {
    cached.delete(name)
    return null
  }
  if (cached.size > 2_000) cached.clear()
  cached.set(name, { at: Date.now(), sandbox })
  return sandbox
}

async function sandboxOf(name: string): Promise<SandboxInstance> {
  const sandbox = await sandboxOrNull(name)
  if (!sandbox) throw new MachineGoneError(name)
  return sandbox
}

// "sandbox": running or on standby. "volume": the sandbox was deleted after
// days unused, its files are kept. "gone": nothing is left.
export async function machineState(
  name: string
): Promise<"sandbox" | "volume" | "gone"> {
  cached.delete(name)
  if (await sandboxOrNull(name)) return "sandbox"
  const volume = await VolumeInstance.get(name).catch((err: unknown) => {
    if (isNotFound(err)) return null
    throw err
  })
  return volume ? "volume" : "gone"
}

// Makes the machine, or a new sandbox on the volume it already has. Asking
// again with the same name returns what the first ask made.
export async function createMachine(input: {
  name: string
  memoryGb: number
}): Promise<void> {
  if (!env.LOR_AGENT_COMPUTER_IMAGE) {
    throw new Error("No computer image is configured")
  }
  cached.delete(input.name)
  await VolumeInstance.createIfNotExists({
    name: input.name,
    size: env.LOR_AGENT_COMPUTER_DISK_GB * 1024,
    region: env.BL_REGION,
  })
  await SandboxInstance.createIfNotExists({
    name: input.name,
    image: env.LOR_AGENT_COMPUTER_IMAGE,
    memory: input.memoryGb * 1024,
    region: env.BL_REGION,
    volumes: [{ name: input.name, mountPath: COMPUTER_HOME, readOnly: false }],
    lifecycle: {
      expirationPolicies: [
        {
          action: "delete",
          type: "ttl-idle",
          value: env.LOR_AGENT_COMPUTER_ASLEEP_TTL,
        },
      ],
    },
    labels: { lor: "agent-computer" },
  })
}

// The sandbox and its volume, with the files and logins on it.
export async function deleteMachine(name: string): Promise<void> {
  cached.delete(name)
  await SandboxInstance.delete(name).catch((err: unknown) => {
    if (!isNotFound(err)) throw err
  })
  // A volume is released a moment after its sandbox is deleted.
  for (let attempt = 0; ; attempt++) {
    try {
      await VolumeInstance.delete(name)
      return
    } catch (err) {
      if (isNotFound(err)) return
      if (attempt >= 5) throw err
      await new Promise((resolve) => setTimeout(resolve, 3_000))
    }
  }
}

export type MachineCommandResult = {
  // stdout, then stderr.
  output: string
  stdout: string
  exitCode: number
  // It finished, but its output could not be read.
  outputLost?: true
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`
const WAIT_START_MS = 50
const WAIT_MAX_MS = 1_000
const INLINE_MAX_CHARS = 16_000
// One request to the sandbox, a waited command's own run time apart.
const REQUEST_MS = 30_000
const LOGS_WAIT_MS = 20_000

const DISPATCH_CHECK_MS = 15_000

class MachineRequestTimeoutError extends Error {
  constructor() {
    super("The computer did not answer in time")
    this.name = "MachineRequestTimeoutError"
  }
}

// Never retried: running it again could run it twice.
export class MachineDispatchUnknownError extends Error {
  constructor() {
    super(
      "The computer didn't confirm whether this command started. Check what it would have done before running it again."
    )
    this.name = "MachineDispatchUnknownError"
  }
}

// The SDK takes no signal: each request is raced against the caller's cancel
// and a deadline. The request itself is left to finish or fail on its own.
function bounded<T>(
  request: Promise<T>,
  ms: number,
  abortSignal?: AbortSignal
): Promise<T> {
  request.catch(() => {})
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new MachineRequestTimeoutError()), ms)
    const onAbort = () => reject(abortSignal?.reason)
    if (abortSignal?.aborted) onAbort()
    abortSignal?.addEventListener("abort", onAbort, { once: true })
    request.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      abortSignal?.removeEventListener("abort", onAbort)
    })
  })
}

// Whether a command whose exec went unanswered reached the sandbox: true when
// Blaxel knows its name, false only when the sandbox answers that it has no
// such process. Anything else is "unknown", and the command is not rerun.
async function dispatched(
  sandbox: SandboxInstance,
  processName: string,
  abortSignal?: AbortSignal
): Promise<boolean | "unknown"> {
  const deadline = Date.now() + DISPATCH_CHECK_MS
  for (let delay = 500; ; delay = Math.min(delay * 2, 4_000)) {
    try {
      await bounded(
        sandbox.process.get(processName),
        Math.max(1_000, deadline - Date.now()),
        abortSignal
      )
      return true
    } catch (err) {
      abortSignal?.throwIfAborted()
      if (isNotFound(err)) return false
      if (Date.now() + delay > deadline) return "unknown"
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

// A finished command's output: retried within a deadline, never by running
// it again. Null: it could not be read.
async function processLogs(
  sandbox: SandboxInstance,
  processName: string,
  abortSignal?: AbortSignal
): Promise<[string, string] | null> {
  const deadline = Date.now() + LOGS_WAIT_MS
  for (let delay = 500; ; delay = Math.min(delay * 2, 4_000)) {
    try {
      return await bounded(
        Promise.all([
          sandbox.process.logs(processName, "stdout"),
          sandbox.process.logs(processName, "stderr"),
        ]),
        Math.max(1_000, deadline - Date.now()),
        abortSignal
      )
    } catch (err) {
      if (abortSignal?.aborted) throw err
      if (Date.now() + delay > deadline) return null
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

// One shell command as root. `display`: the screen whose DISPLAY it gets.
// Exit code -1: killed, usually by the timeout. A sandbox on standby wakes
// for it; one still booting is waited for. Started as a named process and
// waited on: Blaxel's waitForCompletion stops at 60 seconds.
export async function runOnMachine(
  name: string,
  input: {
    command: string
    timeoutSec: number
    display?: number
    env?: Record<string, string>
    abortSignal?: AbortSignal
  }
): Promise<MachineCommandResult> {
  const sandbox = await bounded(sandboxOf(name), REQUEST_MS, input.abortSignal)
  const timeout = Math.min(
    Math.max(1, input.timeoutSec),
    MACHINE_COMMAND_MAX_SEC
  )
  const processName = `lor-${randomUUID().slice(0, 12)}`
  // Short ones are answered in the same request: every round trip is felt
  // in a click.
  const waitInRequest = timeout <= 50
  let answered = null as {
    status?: string
    exitCode?: number
    stdout?: string
    stderr?: string
  } | null
  const signal = input.abortSignal ? { abortSignal: input.abortSignal } : {}
  const onAbort = () => {
    void sandbox.process.kill(processName).catch(() => {})
  }
  input.abortSignal?.addEventListener("abort", onAbort, { once: true })
  try {
    await whileSandboxStarts(
      async () => {
        try {
          answered = await bounded(
            sandbox.process.exec({
              name: processName,
              command: `bash -c ${shellQuote(input.command)}`,
              workingDir: COMPUTER_HOME,
              env: {
                HOME: COMPUTER_HOME,
                ...(input.display === undefined
                  ? {}
                  : { DISPLAY: `:${input.display}` }),
                ...input.env,
              },
              // No standby mid-command; Blaxel ends it at the timeout.
              keepAlive: true,
              timeout,
              ...(waitInRequest ? { waitForCompletion: true } : {}),
            }),
            waitInRequest ? timeout * 1000 + REQUEST_MS : REQUEST_MS,
            input.abortSignal
          )
        } catch (err) {
          // Waited in the request past its timeout: Blaxel killed it.
          if (
            waitInRequest &&
            (hasCode(err, [422]) || /status 422/.test(String(err)))
          ) {
            answered = { status: "killed" }
            return
          }
          if (
            !isSandboxGatewayError(err) &&
            !(err instanceof MachineRequestTimeoutError)
          ) {
            throw err
          }
          // Maybe dispatched: run again (whileSandboxStarts) only when it
          // surely did not start.
          const started = await dispatched(
            sandbox,
            processName,
            input.abortSignal
          )
          if (started === "unknown") throw new MachineDispatchUnknownError()
          if (!started) throw err
        }
      },
      {
        retry: (err) =>
          isWorkloadUnavailable(err) || isSandboxGatewayError(err),
        ...signal,
      }
    )
    if (input.abortSignal?.aborted) onAbort()
    const deadline = Date.now() + (timeout + 15) * 1000
    let delay = WAIT_START_MS
    let status = answered?.status
    let exitCode = answered?.exitCode
    while (status === undefined || status === "running") {
      input.abortSignal?.throwIfAborted()
      // Each read ends by the command's deadline; one that stalls counts as
      // no answer yet.
      const left = deadline - Date.now()
      if (left <= 0) {
        onAbort()
        status = "killed"
        break
      }
      const proc = await bounded(
        sandbox.process.get(processName),
        Math.min(REQUEST_MS, left),
        input.abortSignal
      ).catch((err: unknown) => {
        if (err instanceof MachineRequestTimeoutError) return null
        throw err
      })
      if (proc) {
        status = proc.status
        exitCode = proc.exitCode
        if (status !== "running") break
      }
      if (Date.now() > deadline) {
        onAbort()
        status = "killed"
        break
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, WAIT_MAX_MS)
    }
    // The summary can hold truncation notices: the full logs, apart, since
    // driver answers are JSON on stdout.
    // A short answer in the request's own summary is whole.
    const out = answered?.status === status ? answered?.stdout : undefined
    const err = answered?.status === status ? answered?.stderr : undefined
    const inline: [string, string] | null =
      typeof out === "string" &&
      typeof err === "string" &&
      out.length + err.length < INLINE_MAX_CHARS
        ? [out, err]
        : null
    const logs =
      inline ?? (await processLogs(sandbox, processName, input.abortSignal))
    const [stdout, stderr]: [string, string] = logs ?? ["", ""]
    const done = status === "completed" || status === "failed"
    input.abortSignal?.throwIfAborted()
    return {
      output: !logs
        ? "[the command finished, but its output could not be read]"
        : stdout && stderr
          ? `${stdout.replace(/\n?$/, "\n")}${stderr}`
          : stdout || stderr,
      stdout,
      exitCode: done && typeof exitCode === "number" ? exitCode : -1,
      ...(logs ? {} : { outputLost: true as const }),
    }
  } catch (err) {
    if (isNotFound(err)) {
      cached.delete(name)
      throw new MachineGoneError(name)
    }
    throw err
  } finally {
    input.abortSignal?.removeEventListener("abort", onAbort)
  }
}

// A blocked team's computer (stopBlockedComputers): Lor's commands, which keep
// it active, are killed and its screen's preview removed, so Blaxel puts it
// on standby. The desktop's own programs stay. Throws when that fails.
export async function haltMachineWork(name: string): Promise<void> {
  // The control-plane read does not wake one on standby.
  const response = await getSandbox({ path: { sandboxName: name } })
  if (response.error && response.response?.status !== 404) {
    throw new Error(
      `Blaxel did not say how the computer is: ${response.response?.status}`
    )
  }
  if (!response.data || response.data.state !== "RUNNING") return
  const sandbox = await sandboxOrNull(name)
  if (!sandbox) return
  for (const preview of await sandbox.previews.list()) {
    await sandbox.previews.delete(preview.name)
  }
  for (const proc of await sandbox.process.list()) {
    const processName = proc.name ?? ""
    if (proc.status !== "running" || !processName.startsWith("lor-")) continue
    await sandbox.process.kill(processName).catch(async (err: unknown) => {
      // Finished on its own in between.
      const now = await sandbox.process.get(processName)
      if (now.status === "running") throw err
    })
  }
}

// The machine went away under a call: worth one more try on a fresh look.
export const isMachineGone = (err: unknown) => err instanceof MachineGoneError

// The VNC password of every screen. Derived, not stored: the server can
// always tell it, and it never reaches a browser (./rfb.ts).
export const vncPasswordOf = (name: string) =>
  createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`computer-vnc:${name}`)
    .digest("base64url")
    // VNC authentication reads 8 characters at most.
    .slice(0, 8)

export type MachineView = { url: string; password: string }

const VIEW_TOKEN_MS = 2 * 60 * 60_000

// Where one screen streams as VNC over a WebSocket: a private preview of
// websockify, its token in the address. The boot screen when none is named.
export async function machineViewTarget(
  name: string,
  screenId?: string
): Promise<MachineView> {
  const sandbox = await sandboxOf(name)
  const preview = await sandbox.previews.createIfNotExists({
    metadata: { name: VNC_PREVIEW },
    spec: { port: VNC_PORT, public: false },
  })
  const base = (preview.spec as { url?: string }).url
  if (!base) throw new Error("The computer's screen has no address")
  const token = await preview.tokens.create(
    new Date(Date.now() + VIEW_TOKEN_MS)
  )
  const url = new URL(base.replace(/^http/, "ws"))
  url.pathname = `${url.pathname.replace(/\/$/, "")}/websockify`
  url.searchParams.set("token", screenId ?? "default")
  url.searchParams.set("bl_preview_token", token.value)
  return { url: url.toString(), password: vncPasswordOf(name) }
}

// A picture of a screen, small enough to come back as command output.
export async function machineScreenshot(
  name: string,
  display: number
): Promise<Buffer> {
  const result = await runOnMachine(name, {
    command: "import -window root -resize 640x jpeg:- | base64 -w0",
    timeoutSec: 20,
    display,
  })
  if (result.exitCode !== 0 || !result.stdout) {
    throw new Error(`The screenshot failed: ${result.output.slice(-200)}`)
  }
  return Buffer.from(result.stdout.trim(), "base64")
}
