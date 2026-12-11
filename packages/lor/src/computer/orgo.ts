import { setTimeout as sleep } from "node:timers/promises"
import { env } from "@repo/env/server"

// Orgo (orgo.ai): the provider of an agent's own computer
// (reference/agent-computer.md). Plain REST with the account's key. A
// computer is a Linux desktop billed by the hour: Stop keeps its disk and
// drops its memory, Start boots it again from that disk.

const API = "https://www.orgo.ai/api"
// Orgo answers a start, a stop or a long command within 300 seconds.
const REQUEST_TIMEOUT_MS = 330_000
// The most Orgo lets one shell command run.
export const ORGO_COMMAND_MAX_SEC = 300

// What Orgo charges for a running hour, by memory size (orgo.ai/pricing,
// read 2026-12-03). Kept beside what Lor charges, for the margin.
const ORGO_HOURLY_USD: Record<number, number> = {
  4: 0.023,
  8: 0.055,
  16: 0.11,
  32: 0.202,
}
export const orgoHourlyUsd = (memoryGb: number) =>
  ORGO_HOURLY_USD[memoryGb] ?? (memoryGb / 8) * 0.055

export function orgoConfigured(): boolean {
  return Boolean(env.ORGO_API_KEY)
}

export class OrgoError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    detail: string
  ) {
    super(`Orgo request failed (${status}${code ? ` ${code}` : ""}): ${detail}`)
    this.name = "OrgoError"
  }
}

// The machine is not running: stopped by someone else, out of credit, or
// still waking. A command sent now reaches nothing.
export function isNotRunning(err: unknown): boolean {
  if (!(err instanceof OrgoError)) return false
  return (
    err.status === 409 ||
    (err.status === 400 && /instance not available/i.test(err.message))
  )
}

export function isGone(err: unknown): boolean {
  return err instanceof OrgoError && err.status === 404
}

async function request<T>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  options: {
    body?: unknown
    headers?: Record<string, string>
    abortSignal?: AbortSignal
  } = {}
): Promise<T> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.ORGO_API_KEY}`,
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...options.headers,
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    signal: options.abortSignal
      ? AbortSignal.any([options.abortSignal, timeout])
      : timeout,
  })
  const text = await response.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    // An error page instead of JSON: reported below with its text.
  }
  if (!response.ok) {
    const body = (json ?? {}) as { error?: unknown; code?: unknown }
    throw new OrgoError(
      response.status,
      typeof body.code === "string" ? body.code : null,
      (typeof body.error === "string" ? body.error : text).slice(0, 300)
    )
  }
  return json as T
}

type OrgoWorkspace = {
  id: string
  name: string
  created_at: string
  desktops?: { id: string; name: string }[]
}

let workspaceId: Promise<string> | null = null

// The Orgo workspace Lor's computers live in, made on first use.
function orgoWorkspaceId(): Promise<string> {
  workspaceId ??= (async () => {
    const name = env.LOR_ORGO_WORKSPACE
    const { workspaces } = await request<{ workspaces: OrgoWorkspace[] }>(
      "GET",
      "/workspaces"
    )
    // The oldest of that name, so two workers that both made one agree.
    const found = workspaces
      .filter((workspace) => workspace.name === name)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0]
    if (found) return found.id
    const created = await request<OrgoWorkspace>("POST", "/workspaces", {
      body: { name },
    })
    return created.id
  })().catch((err: unknown) => {
    workspaceId = null
    throw err
  })
  return workspaceId
}

export type OrgoComputer = { id: string; status: string }

// A new computer in the US, billed by the hour. Asking again with the same
// name returns the computer made the first time, so a retry after a lost
// answer never makes a second one. Once that computer is deleted the name is
// refused for good (410 HOURLY_COMPUTER_DELETED; both checked 2026-12-03).
export async function createOrgoComputer(input: {
  name: string
  memoryGb: number
}): Promise<OrgoComputer> {
  const workspace = await orgoWorkspaceId()
  try {
    return await request<OrgoComputer>("POST", "/computers", {
      body: {
        workspace_id: workspace,
        name: input.name,
        os: "linux",
        ram: input.memoryGb,
        region: "us",
        billing_mode: "hourly",
      },
      headers: { "Idempotency-Key": input.name },
    })
  } catch (err) {
    // Orgo's docs say a taken name is refused instead.
    if (!(err instanceof OrgoError) || err.status !== 409) throw err
    const existing = await findOrgoComputer(input.name)
    if (!existing) throw err
    return existing
  }
}

// By its name: for a machine whose id was never saved (a crash between
// Orgo's answer to a create and the row's update).
export async function findOrgoComputer(
  name: string
): Promise<OrgoComputer | null> {
  const workspace = await orgoWorkspaceId()
  const found = (
    await request<OrgoWorkspace>("GET", `/workspaces/${workspace}`)
  ).desktops?.find((desktop) => desktop.name === name)
  return found ? request<OrgoComputer>("GET", `/computers/${found.id}`) : null
}

export function getOrgoComputer(
  id: string,
  abortSignal?: AbortSignal
): Promise<OrgoComputer> {
  return request<OrgoComputer>("GET", `/computers/${id}`, {
    ...(abortSignal ? { abortSignal } : {}),
  })
}

const START_WAIT_MS = 5 * 60_000

// Boots a stopped computer from its disk: about 30 seconds, more with a
// fuller disk (measured 2026-12-03). Orgo refuses while its own stop is
// still finishing, so that is waited out.
export async function startOrgoComputer(
  id: string,
  abortSignal?: AbortSignal
): Promise<void> {
  const deadline = Date.now() + START_WAIT_MS
  for (;;) {
    try {
      await request("POST", `/computers/${id}/start`, {
        ...(abortSignal ? { abortSignal } : {}),
      })
      return
    } catch (err) {
      const retry =
        err instanceof OrgoError && [409, 429, 503].includes(err.status)
      if (!retry || Date.now() > deadline) throw err
      await sleep(5_000, undefined, { signal: abortSignal })
    }
  }
}

// "frozen" is what a stopped hourly computer reads as.
const ORGO_STOPPED = new Set(["frozen", "stopped", "suspended"])

const ANSWER_WAIT_MS = 3 * 60_000

// Started when stopped, then waited for until a command answers: for the
// last backup of a computer moving to Blaxel. False: Orgo has no such
// machine any more.
export async function wakeOrgoComputer(
  id: string,
  abortSignal?: AbortSignal
): Promise<boolean> {
  const machine = await getOrgoComputer(id, abortSignal).catch(
    (err: unknown) => {
      if (isGone(err)) return null
      throw err
    }
  )
  if (!machine) return false
  if (ORGO_STOPPED.has(machine.status)) await startOrgoComputer(id, abortSignal)
  const deadline = Date.now() + ANSWER_WAIT_MS
  for (;;) {
    try {
      const result = await runOrgoCommand(id, {
        command: "true",
        timeoutSec: 10,
        ...(abortSignal ? { abortSignal } : {}),
      })
      if (result.exitCode === 0) return true
    } catch (err) {
      if (!isNotRunning(err) || Date.now() > deadline) throw err
    }
    if (Date.now() > deadline) {
      throw new Error("The Orgo computer did not answer after its start")
    }
    await sleep(2_000, undefined, { signal: abortSignal })
  }
}

// Saves the disk and ends the machine. Something already stopped or gone
// counts as stopped; a refusal from a machine that is not stopped (in the
// middle of a start, say) is an error, so the caller tries again.
export async function stopOrgoComputer(id: string): Promise<void> {
  try {
    await request("POST", `/computers/${id}/stop`)
  } catch (err) {
    if (isGone(err)) return
    if (!isNotRunning(err)) throw err
    const machine = await getOrgoComputer(id).catch((lookup: unknown) => {
      if (isGone(lookup)) return null
      throw err
    })
    if (machine && !ORGO_STOPPED.has(machine.status)) throw err
  }
}

export async function deleteOrgoComputer(id: string): Promise<void> {
  try {
    await request("DELETE", `/computers/${id}`)
  } catch (err) {
    if (isGone(err)) return
    throw err
  }
}

export type OrgoCommandResult = { output: string; exitCode: number }

// One shell command as root. `screen`: the Orgo screen whose DISPLAY it gets
// (the boot screen when omitted). Exit code -1: killed, usually by the
// timeout.
export async function runOrgoCommand(
  id: string,
  input: {
    command: string
    timeoutSec: number
    screen?: string
    abortSignal?: AbortSignal
  }
): Promise<OrgoCommandResult> {
  const query =
    input.screen && input.screen !== "default"
      ? `?screen=${encodeURIComponent(input.screen)}`
      : ""
  const result = await request<{ output?: string; exit_code?: number }>(
    "POST",
    `/computers/${id}/bash${query}`,
    {
      body: {
        command: input.command,
        timeout: Math.min(Math.max(1, input.timeoutSec), ORGO_COMMAND_MAX_SEC),
      },
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    }
  )
  return { output: result.output ?? "", exitCode: result.exit_code ?? -1 }
}

export type OrgoScreen = { id: string; display: number }

// Another screen on the same machine: its own X display, cursor and window
// manager over the same files. Orgo allows four on a Linux computer and
// brings them back after a stop.
export async function addOrgoScreen(id: string): Promise<OrgoScreen> {
  const screen = await request<{ id: string; display: string }>(
    "POST",
    `/computers/${id}/screens`,
    { body: {} }
  )
  return { id: screen.id, display: Number(screen.display.replace(":", "")) }
}

// The machine's VNC password. It also opens a root shell there, so it stays
// on the server (./rfb.ts). It can change after a restart: asked each time.
export async function getOrgoVncPassword(id: string): Promise<string> {
  const { password } = await request<{ password: string }>(
    "GET",
    `/computers/${id}/vnc-password`
  )
  return password
}

// Where one of the machine's screens streams as VNC over a WebSocket: the
// boot screen when none is named.
export const orgoViewUrl = (id: string, password: string, screen?: string) =>
  `wss://www.orgo.ai/desktops/${id}/ws/websockify?token=${encodeURIComponent(password)}${
    screen && screen !== "default"
      ? `&screen=${encodeURIComponent(screen)}`
      : ""
  }`

// A picture of the boot screen. Orgo answers with the image, a path to
// fetch it from, or base64, depending on its size (seen 2026-12-03).
export async function orgoScreenshot(id: string): Promise<Buffer> {
  const headers = { authorization: `Bearer ${env.ORGO_API_KEY}` }
  const signal = () => AbortSignal.timeout(20_000)
  const response = await fetch(`${API}/computers/${id}/screenshot`, {
    headers,
    signal: signal(),
  })
  if (!response.ok) {
    throw new OrgoError(response.status, null, "screenshot")
  }
  if ((response.headers.get("content-type") ?? "").startsWith("image/")) {
    return Buffer.from(await response.arrayBuffer())
  }
  const body = (await response.json()) as Record<string, unknown>
  const image = [body.image, body.screenshot, body.data].find(
    (value): value is string => typeof value === "string"
  )
  if (!image) throw new OrgoError(502, null, "screenshot without an image")
  if (!image.startsWith("/")) {
    return Buffer.from(image.replace(/^data:.*?,/, ""), "base64")
  }
  const stored = await fetch(`https://www.orgo.ai${image}`, {
    headers,
    signal: signal(),
  })
  if (!stored.ok) throw new OrgoError(stored.status, null, "screenshot file")
  return Buffer.from(await stored.arrayBuffer())
}
