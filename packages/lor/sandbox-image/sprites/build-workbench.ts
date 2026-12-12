// Builds the Sprites workbench (reference/sprites-code-sessions.md): a new
// Sprite from Fly's base image, the image folder copied in, Boat's setup.sh
// run as root for Fly's `sprite` user (who works in every session), then a
// checkpoint every code session forks. Run after harness-bootstrap.ts (it
// fills claude-code/ and codex/), from packages/lor:
//   pnpm --filter @repo/lor exec tsx sandbox-image/sprites/build-workbench.ts [sprite]
// With a Sprite name, it builds on that one instead (a kept build retries).
// A finished build becomes current: the `lor-current` label moves to it, and
// new sessions fork it within minutes, no deploy. To go back to an earlier
// workbench:
//   pnpm --filter @repo/lor exec tsx sandbox-image/sprites/build-workbench.ts --promote <sprite>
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
// endpoint-only service, so every fork has its URL before a bridge runs.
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
      ...(init.body ? { body: new Uint8Array(init.body) } : {}),
    }
  )
  if (!res.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  }
  return res
}

// Reads an NDJSON stream to its end; returns its last event.
async function drain(res: Response): Promise<Record<string, unknown> | null> {
  const lines = (await res.text()).split("\n").filter((line) => line.trim())
  const last = lines.at(-1)
  if (!last) return null
  const event = JSON.parse(last) as Record<string, unknown>
  if (event.type === "error") throw new Error(last)
  return event
}

// setup.sh takes longer than an exec over HTTP may (10 minutes): it runs on
// a WebSocket exec held open, which has no limit. A dropped connection
// reattaches; the session replays its output, so what was printed is
// skipped.
function runSetup(name: string): Promise<number> {
  const query = new URLSearchParams()
  for (const arg of ["bash", "/tmp/lor-image/boat/setup.sh"])
    query.append("cmd", arg)
  query.set("user", "root")
  for (const pair of ["LOR_USER=sprite", "LOR_HOME=/home/sprite", "HOME=/root"])
    query.append("env", pair)
  const base = `${API.replace(/^http/, "ws")}/v1/sprites/${name}/exec`
  let sessionId: string | null = null
  let printed = 0
  return new Promise((resolve, reject) => {
    const connect = (tries: number) => {
      const url = sessionId ? `${base}?id=${sessionId}` : `${base}?${query}`
      // Node's WebSocket takes headers, which the DOM type doesn't list.
      const ws = new WebSocket(url, {
        headers: HEADERS,
      } as unknown as string[])
      ws.binaryType = "arraybuffer"
      let seen = 0
      let exited = false
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          sessionId ??=
            (JSON.parse(event.data) as { session_id?: string }).session_id ??
            null
          return
        }
        const bytes = new Uint8Array(event.data as ArrayBuffer)
        if (bytes[0] === 3) {
          exited = true
          ws.close()
          resolve(bytes[1] ?? -1)
          return
        }
        const body = bytes.subarray(1)
        const fresh = body.subarray(Math.max(0, printed - seen))
        seen += body.length
        printed += fresh.length
        ;(bytes[0] === 2 ? process.stderr : process.stdout).write(fresh)
      }
      ws.onclose = () => {
        if (exited) return
        if (!sessionId || tries >= 5) {
          reject(new Error("Lost the setup.sh session"))
          return
        }
        setTimeout(() => connect(tries + 1), 1000)
      }
    }
    connect(0)
  })
}

const CURRENT_LABEL = "lor-current"
const CHECKPOINT_LABEL = "lor-checkpoint:"
// sprites.ts currentWorkbench only looks at Sprites named like this.
const WORKBENCH_PREFIX = "lor-workbench-"

// Moves `lor-current` to this workbench and records its checkpoint
// (sprites.ts currentWorkbench reads both). Without one given, it keeps the
// checkpoint its label names.
async function promote(name: string, checkpoint?: string) {
  const res = await api(
    "GET",
    `/v1/sprites?prefix=${WORKBENCH_PREFIX}&max_results=500`
  )
  const { sprites = [] } = (await res.json()) as {
    sprites?: { name: string; labels?: string[] }[]
  }
  const target = sprites.find((box) => box.name === name)
  if (!target) throw new Error(`No workbench named ${name}`)
  const kept = (target.labels ?? []).filter(
    (label) => label !== CURRENT_LABEL && !label.startsWith(CHECKPOINT_LABEL)
  )
  const id =
    checkpoint ??
    target.labels
      ?.find((label) => label.startsWith(CHECKPOINT_LABEL))
      ?.slice(CHECKPOINT_LABEL.length) ??
    CHECKPOINT
  await api("PUT", `/v1/sprites/${name}`, {
    json: { labels: [...kept, CURRENT_LABEL, `${CHECKPOINT_LABEL}${id}`] },
  })
  for (const box of sprites) {
    if (box.name === name || !box.labels?.includes(CURRENT_LABEL)) continue
    await api("PUT", `/v1/sprites/${box.name}`, {
      json: { labels: box.labels.filter((label) => label !== CURRENT_LABEL) },
    })
  }
  console.log(
    `\nCurrent workbench: ${name}:${id} (new sessions use it within 5 minutes)`
  )
}

async function main() {
  if (process.argv[2] === "--promote") {
    const name = process.argv[3]
    if (!name) throw new Error("--promote needs a workbench Sprite's name")
    await promote(name)
    return
  }
  if (!process.env.SPRITES_TOKEN) throw new Error("SPRITES_TOKEN is not set")
  // A retry builds on a kept workbench only, never another Sprite.
  if (process.argv[2] && !process.argv[2].startsWith(WORKBENCH_PREFIX))
    throw new Error(`${process.argv[2]} is not a ${WORKBENCH_PREFIX}* Sprite`)
  const name =
    process.argv[2] ??
    `${WORKBENCH_PREFIX}${new Date().toISOString().slice(0, 16).replace(/\D/g, "")}`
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
    const status = await runSetup(name)
    if (status !== 0) throw new Error(`setup.sh failed (exit ${status})`)
    // Checkpoint ids can't be reused: a retry on a kept Sprite gets its own.
    const checkpoint = process.argv[2]
      ? `${CHECKPOINT}-${Date.now()}`
      : CHECKPOINT
    await drain(
      await api("POST", `/v1/sprites/${name}/checkpoint`, {
        json: { id: checkpoint, comment: "Lor workbench" },
      })
    )
    // Only its files are needed from here on.
    await drain(
      await api("POST", `/v1/sprites/${name}/stop`, { json: { cold: true } })
    )
    await promote(name, checkpoint)
  } catch (err) {
    console.error(`Sprite ${name} kept for a retry`)
    throw err
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
