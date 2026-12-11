// Builds the Sprites workbench (reference/planned/sprites-code-sessions.md):
// a new Sprite from Fly's base image, the image folder copied in, Boat's
// setup.sh run as root (it supports Ubuntu 26.04, Fly's base), then a
// checkpoint every code session forks. Run after harness-bootstrap.ts (it
// fills claude-code/ and codex/), from packages/lor:
//   pnpm --filter @repo/lor exec tsx sandbox-image/sprites/build-workbench.ts [sprite]
// With a Sprite name, it builds on that one instead (a kept build retries).
// Prints the LOR_SPRITES_WORKBENCH value to set.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { config } from "dotenv"

const here = dirname(fileURLToPath(import.meta.url))
config({ path: join(here, "../../../../.env"), quiet: true })
const API = "https://api.sprites.dev"
const HEADERS = {
  Authorization: `Bearer ${process.env.SPRITES_TOKEN ?? ""}`,
  "Sprites-Api-Beta": "2026-12-01",
}
const IMAGE = join(here, "..")
const FILES = [
  "claude-code",
  "codex",
  "terminal",
  "browser",
  "codex-config.toml",
  "boat/setup.sh",
]
const CHECKPOINT = "ready"
// The harness bridge's port (session-sandbox.ts HARNESS_BRIDGE_PORT): an
// endpoint-only service, so every fork has a URL for it.
const BRIDGE_PORT = 8790

function walk(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path)
    .filter((entry) => entry !== "node_modules" && entry !== ".pnpm-store")
    .flatMap((entry) => walk(join(path, entry)))
}

async function api(
  method: string,
  path: string,
  init: { json?: unknown; body?: Uint8Array; query?: URLSearchParams } = {}
): Promise<Response> {
  const res = await fetch(
    `${API}${path}${init.query ? `?${init.query}` : ""}`,
    {
      method,
      headers: {
        ...HEADERS,
        "Content-Type":
          init.json !== undefined
            ? "application/json"
            : "application/octet-stream",
      },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
      ...(init.body ? { body: init.body } : {}),
    }
  )
  if (!res.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  }
  return res
}

const STILL_RUNNING = 199
const START_SETUP = `rm -f /tmp/lor-setup.log /tmp/lor-setup.exit
systemd-run --quiet --collect --unit=lor-workbench-setup --setenv=HOME=/root \\
  -p StandardOutput=file:/tmp/lor-setup.log -p StandardError=file:/tmp/lor-setup.log \\
  -p "ExecStopPost=/bin/sh -c 'echo \\$\\\${EXIT_STATUS} > /tmp/lor-setup.exit'" \\
  bash /tmp/lor-image/boat/setup.sh
`

function exec(name: string, command: string) {
  return api("POST", `/v1/sprites/${name}/exec`, {
    json: {
      argv: ["bash", "-c", command],
      user: "root",
      timeout_ms: 60_000,
      max_output_bytes: 1,
    },
  })
}

// Prints an NDJSON stream as it comes; returns its last event.
async function follow(
  res: Response,
  onStdout?: (text: string) => void
): Promise<Record<string, unknown> | null> {
  const decoder = new TextDecoder()
  let buffer = ""
  let last: Record<string, unknown> | null = null
  if (!res.body) return null
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true })
    let newline = buffer.indexOf("\n")
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf("\n")
      if (!line) continue
      const event = JSON.parse(line) as Record<string, unknown>
      if (event.type === "stdout") {
        onStdout?.(String(event.data))
        process.stdout.write(String(event.data))
      } else if (event.type === "stderr")
        process.stderr.write(String(event.data))
      else if (event.type === "error") throw new Error(line)
      last = event
    }
  }
  return last
}

async function main() {
  if (!process.env.SPRITES_TOKEN) throw new Error("SPRITES_TOKEN is not set")
  const name =
    process.argv[2] ??
    `lor-workbench-${new Date().toISOString().slice(0, 16).replace(/\D/g, "")}`
  if (!process.argv[2]) {
    await api("POST", "/v1/sprites", {
      json: {
        name,
        config: { auto_idle: "suspend", max_ram_gb: 8 },
        services: {
          bridge: { endpoint: { port: BRIDGE_PORT, protocol: "http" } },
        },
      },
    })
  }
  console.log(`Building on ${name}`)
  try {
    for (const file of FILES.flatMap((f) => walk(join(IMAGE, f)))) {
      await api("PUT", `/v1/sprites/${name}/fs/write`, {
        body: readFileSync(file),
        query: new URLSearchParams({
          path: `/tmp/lor-image/${relative(IMAGE, file)}`,
          mode: statSync(file).mode & 0o111 ? "0755" : "0644",
        }),
      })
    }
    // An exec is capped at 10 minutes and setup takes longer: it runs in a
    // systemd unit, and short execs follow its log from where the last left.
    await api("PUT", `/v1/sprites/${name}/fs/write`, {
      body: new TextEncoder().encode(START_SETUP),
      query: new URLSearchParams({ path: "/tmp/lor-start-setup.sh" }),
    })
    const started = await follow(
      await exec(name, "bash /tmp/lor-start-setup.sh")
    )
    if (started?.exit_status !== 0) throw new Error("Starting setup.sh failed")
    let read = 0
    for (;;) {
      const step = await follow(
        await exec(
          name,
          `tail -c +${read + 1} /tmp/lor-setup.log; [ -s /tmp/lor-setup.exit ] && exit "$(cat /tmp/lor-setup.exit)"; sleep 15; exit ${STILL_RUNNING}`
        ),
        (text) => {
          read += Buffer.byteLength(text)
        }
      )
      if (step?.exit_status === STILL_RUNNING) continue
      if (step?.exit_status !== 0) {
        throw new Error(`setup.sh failed (exit ${String(step?.exit_status)})`)
      }
      break
    }
    // Checkpoint ids can't be reused: a retry on a kept Sprite gets its own.
    const checkpoint = process.argv[2]
      ? `${CHECKPOINT}-${Date.now()}`
      : CHECKPOINT
    await follow(
      await api("POST", `/v1/sprites/${name}/checkpoint`, {
        json: { id: checkpoint, comment: "Lor workbench" },
      })
    )
    // Only its files are needed from here on.
    await follow(
      await api("POST", `/v1/sprites/${name}/stop`, { json: { cold: true } })
    )
    console.log(`\nLOR_SPRITES_WORKBENCH=${name}:${checkpoint}`)
  } catch (err) {
    console.error(`Sprite ${name} kept for a retry`)
    throw err
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
