import { createHmac, randomUUID } from "node:crypto"
import { SandboxInstance, VolumeInstance } from "@blaxel/core"
import { env } from "@repo/env/server"
import {
  blaxelConfigured,
  isSandboxGatewayError,
  isWorkloadUnavailable,
  whileSandboxStarts,
} from "../sandbox/blaxel"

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
export function computerMachinesConfigured(): boolean {
  return blaxelConfigured() && Boolean(env.LOR_AGENT_COMPUTER_IMAGE)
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
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`
const WAIT_START_MS = 50
const WAIT_MAX_MS = 1_000
const INLINE_MAX_CHARS = 16_000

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
  const sandbox = await sandboxOf(name)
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
          answered = await sandbox.process.exec({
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
          })
        } catch (err) {
          // Waited in the request past its timeout: Blaxel killed it.
          if (
            waitInRequest &&
            (hasCode(err, [422]) || /status 422/.test(String(err)))
          ) {
            answered = { status: "killed" }
            return
          }
          if (!isSandboxGatewayError(err)) throw err
          // Maybe dispatched: started only if Blaxel knows the name.
          const started = await sandbox.process.get(processName).then(
            () => true,
            () => false
          )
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
      const proc = await sandbox.process.get(processName)
      status = proc.status
      exitCode = proc.exitCode
      if (status !== "running") break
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
    const [stdout, stderr]: [string, string] =
      inline ??
      (await Promise.all([
        sandbox.process.logs(processName, "stdout").catch(() => ""),
        sandbox.process.logs(processName, "stderr").catch(() => ""),
      ]))
    const done = status === "completed" || status === "failed"
    return {
      output:
        stdout && stderr
          ? `${stdout.replace(/\n?$/, "\n")}${stderr}`
          : stdout || stderr,
      stdout,
      exitCode: done && typeof exitCode === "number" ? exitCode : -1,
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
