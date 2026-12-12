import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import { Agent, request } from "node:https"
import type { Duplex } from "node:stream"
import { connect } from "node:tls"
import { createLogger } from "@repo/logger"
import {
  PREVIEW_COOKIE,
  PREVIEW_TOKEN_PARAM,
  type PreviewTarget,
  parsePreviewLabel,
  sessionSpriteName,
  verifyPreviewToken,
} from "@repo/utils/preview-relay"

// Lor's preview relay for code sessions on Fly Sprites
// (reference/sprites-code-sessions.md). A Sprite's port is reached at
// its Fly service URL only with the org token, which never goes to a browser:
// the relay serves each exposed port at `<label>.<LOR_PREVIEW_RELAY_URL host>`
// (the label is signed for one session and port, packages/utils
// preview-relay.ts), checks a private one's token or cookie, and forwards
// HTTP and WebSockets with the token added. An open WebSocket holds the
// Sprite awake: an idle connection alone lets it suspend (measured
// 2026-12-11), which would drop a quiet terminal.

const logger = createLogger("preview-relay")

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const PORT = Number(process.env.PORT ?? 4180)
const SECRET = required("BETTER_AUTH_SECRET")
const SPRITES_TOKEN = required("SPRITES_TOKEN")
const RELAY = new URL(required("LOR_PREVIEW_RELAY_URL"))
const SECURE = RELAY.protocol === "https:"
const SUFFIX = `.${RELAY.host.toLowerCase()}`
const API = "https://api.sprites.dev"
const API_HEADERS = {
  Authorization: `Bearer ${SPRITES_TOKEN}`,
  "Sprites-Api-Beta": "2026-12-01",
}
// A viewer's lease: renewed while a WebSocket is open, then left to run out,
// so the box sleeps about a minute after the last viewer goes (Jacob,
// 2026-12-11). Not released: a Sprite has one lease and a turn's may be the
// one in place (the worker renews its own every minute). Renewed well
// inside Fly's 30 s idle timeout.
const VIEW_LEASE_MS = 60_000
const VIEW_LEASE_RENEW_MS = 20_000
const UPSTREAM_TTL_MS = 10 * 60_000

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "authorization",
])

const agent = new Agent({ keepAlive: true, maxSockets: 256 })
const sprite = (target: PreviewTarget) => sessionSpriteName(target.sessionId)

// The port's Fly host, from the endpoint service Lor made when it exposed
// the port (sprites.ts exposeSpritesPort). Null when there is none.
const upstreams = new Map<string, { host: string; at: number }>()

async function upstreamHost(target: PreviewTarget): Promise<string | null> {
  const key = `${target.sessionId}:${target.port}`
  const known = upstreams.get(key)
  if (known && Date.now() - known.at < UPSTREAM_TTL_MS) return known.host
  const res = await fetch(
    `${API}/v1/sprites/${sprite(target)}/services/p-${target.port}`,
    { headers: API_HEADERS }
  )
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Sprites answered ${res.status}`)
  const body = (await res.json()) as {
    data?: { public_url?: string; endpoint?: { port?: number } | null }
  }
  if (body.data?.endpoint?.port !== target.port || !body.data.public_url)
    return null
  const host = new URL(body.data.public_url).host
  upstreams.set(key, { host, at: Date.now() })
  return host
}

function cookieToken(header: string | undefined): string | null {
  for (const part of (header ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=")
    if (name === PREVIEW_COOKIE) return value.join("=")
  }
  return null
}

// The app's own cookies, without the relay's.
function appCookies(header: string | undefined): string | null {
  const kept = (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${PREVIEW_COOKIE}=`))
  return kept.length > 0 ? kept.join("; ") : null
}

type Resolved = {
  label: string
  target: PreviewTarget
  url: URL
  // A valid token came in the query: an HTTP GET swaps it for a cookie.
  queryToken: string | null
}

function resolve(
  req: IncomingMessage
): Resolved | { status: number; text: string } {
  const host = (req.headers.host ?? "").toLowerCase()
  if (!host.endsWith(SUFFIX)) return { status: 404, text: "Not a preview" }
  const label = host.slice(0, -SUFFIX.length)
  const target = parsePreviewLabel(SECRET, label)
  if (!target) return { status: 404, text: "Not a preview" }
  const url = new URL(req.url ?? "/", `${RELAY.protocol}//${host}`)
  const queryToken = url.searchParams.get(PREVIEW_TOKEN_PARAM)
  url.searchParams.delete(PREVIEW_TOKEN_PARAM)
  if (target.access === "public")
    return { label, target, url, queryToken: null }
  if (queryToken && verifyPreviewToken(SECRET, label, queryToken))
    return { label, target, url, queryToken }
  const cookie = cookieToken(req.headers.cookie)
  if (cookie && verifyPreviewToken(SECRET, label, cookie))
    return { label, target, url, queryToken: null }
  return {
    status: 401,
    text: "This preview link has expired. Open it again from Lor.",
  }
}

// The fixed hop-by-hop headers plus those a Connection header nominates.
function hopByHop(headers: IncomingHttpHeaders): Set<string> {
  const names = new Set(HOP_BY_HOP)
  const connection = headers.connection
  for (const value of Array.isArray(connection) ? connection : [connection]) {
    for (const name of value?.split(",") ?? []) {
      const trimmed = name.trim().toLowerCase()
      if (trimmed) names.add(trimmed)
    }
  }
  return names
}

function forwardHeaders(
  headers: IncomingHttpHeaders,
  upstream: string,
  original: string
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  const skip = hopByHop(headers)
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || skip.has(name) || name === "cookie") continue
    out[name] = value
  }
  const cookies = appCookies(headers.cookie)
  if (cookies) out.cookie = cookies
  out.host = upstream
  // Fly reads the org token here; an app's own Authorization header can't
  // pass through (a limit of private Sprite URLs).
  out.authorization = `Bearer ${SPRITES_TOKEN}`
  out["x-forwarded-host"] = original
  out["x-forwarded-proto"] = SECURE ? "https" : "http"
  return out
}

function tokenCookie(token: string): string {
  const exp = Number(token.split(".")[0])
  const maxAge = Math.max(0, exp - Math.floor(Date.now() / 1000))
  return [
    `${PREVIEW_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAge}`,
    ...(SECURE ? ["Secure", "SameSite=None"] : ["SameSite=Lax"]),
  ].join("; ")
}

function fail(res: ServerResponse, status: number, text: string) {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" })
  res.end(text)
}

async function onRequest(req: IncomingMessage, res: ServerResponse) {
  if (req.url === "/healthz" && !req.headers.host?.endsWith(SUFFIX)) {
    res.writeHead(200).end("ok")
    return
  }
  const resolved = resolve(req)
  if ("status" in resolved) return fail(res, resolved.status, resolved.text)
  const { target, url, queryToken } = resolved
  if (queryToken && req.method === "GET") {
    res.writeHead(302, {
      location: `${url.pathname}${url.search}`,
      "set-cookie": tokenCookie(queryToken),
      "cache-control": "no-store",
    })
    res.end()
    return
  }
  const host = await upstreamHost(target).catch((err: unknown) => {
    logger.error(
      { err, session: target.sessionId },
      "Preview upstream lookup failed"
    )
    return null
  })
  if (!host) return fail(res, 502, "This preview isn't running.")
  const original = req.headers.host ?? ""
  const upstream = request(
    {
      host,
      port: 443,
      servername: host,
      method: req.method,
      path: `${url.pathname}${url.search}`,
      headers: forwardHeaders(req.headers, host, original),
      agent,
    },
    (reply) => {
      const headers: Record<string, string | string[]> = {}
      const skip = hopByHop(reply.headers)
      for (const [name, value] of Object.entries(reply.headers)) {
        if (value === undefined || skip.has(name)) continue
        headers[name] = value
      }
      // A redirect to the Sprite's own host comes back to the relay's.
      const location = reply.headers.location
      if (location?.includes(host))
        headers.location = location.replace(
          `https://${host}`,
          `${RELAY.protocol}//${original}`
        )
      res.writeHead(reply.statusCode ?? 502, headers)
      reply.on("error", (err) => {
        logger.warn(
          { err, session: target.sessionId, port: target.port },
          "Preview upstream response failed"
        )
        res.destroy()
      })
      reply.pipe(res)
    }
  )
  // A viewer gone before the response finished (a closed tab, an event
  // stream) frees the upstream request and its response.
  res.on("close", () => {
    if (res.writableFinished) return
    upstream.destroy()
  })
  upstream.on("error", (err) => {
    // Our own cleanup after the viewer left.
    if (res.destroyed) return
    logger.warn(
      { err, session: target.sessionId, port: target.port },
      "Preview upstream failed"
    )
    fail(res, 502, "This preview didn't answer.")
  })
  req.pipe(upstream)
}

// Viewers' leases, per Sprite: held while one of its WebSockets is open.
const viewers = new Map<
  string,
  { sockets: number; timer: ReturnType<typeof setInterval> | null }
>()

function renewViewLease(name: string) {
  fetch(`${API}/v1/sprites/${name}/keep-awake`, {
    method: "POST",
    headers: { ...API_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({ duration_ms: VIEW_LEASE_MS }),
  })
    .then((res) => res.body?.cancel())
    .catch((err: unknown) => {
      logger.warn({ err, sprite: name }, "Preview keep-awake failed")
    })
}

function holdViewer(name: string): () => void {
  const entry = viewers.get(name) ?? { sockets: 0, timer: null }
  entry.sockets += 1
  if (!entry.timer) {
    renewViewLease(name)
    entry.timer = setInterval(() => renewViewLease(name), VIEW_LEASE_RENEW_MS)
  }
  viewers.set(name, entry)
  let released = false
  return () => {
    if (released) return
    released = true
    entry.sockets -= 1
    if (entry.sockets > 0) return
    if (entry.timer) clearInterval(entry.timer)
    viewers.delete(name)
  }
}

async function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const refuse = (status: number, text: string) => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`)
  }
  const resolved = resolve(req)
  if ("status" in resolved) {
    logger.warn(
      { host: req.headers.host, status: resolved.status },
      "Preview WebSocket refused"
    )
    return refuse(resolved.status, "Refused")
  }
  const { target, url } = resolved
  // The viewer can drop while the upstream is looked up.
  const early = () => socket.destroy()
  socket.on("error", early)
  const host = await upstreamHost(target).catch(() => null)
  if (socket.destroyed) return
  if (!host) return refuse(502, "Bad Gateway")
  const original = req.headers.host ?? ""
  const headers = forwardHeaders(req.headers, host, original)
  const upstream = connect({ host, port: 443, servername: host })
  const release = holdViewer(sprite(target))
  const close = () => {
    release()
    socket.destroy()
    upstream.destroy()
  }
  upstream.once("secureConnect", () => {
    const lines = [
      `${req.method ?? "GET"} ${url.pathname}${url.search} HTTP/1.1`,
    ]
    for (const [name, value] of Object.entries(headers)) {
      for (const one of Array.isArray(value) ? value : [value])
        lines.push(`${name}: ${one}`)
    }
    lines.push(
      "connection: Upgrade",
      `upgrade: ${req.headers.upgrade ?? "websocket"}`
    )
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`)
    if (head.length > 0) upstream.write(head)
    socket.pipe(upstream).pipe(socket)
  })
  upstream.on("error", (err) => {
    logger.warn(
      { err, session: target.sessionId, port: target.port },
      "Preview WebSocket upstream failed"
    )
    close()
  })
  socket.on("error", close)
  upstream.on("close", close)
  socket.on("close", close)
}

const server = createServer((req, res) => {
  void onRequest(req, res).catch((err: unknown) => {
    logger.error({ err }, "Preview request failed")
    fail(res, 500, "Something went wrong.")
  })
})
server.on("upgrade", (req, socket, head) => {
  void onUpgrade(req, socket, head).catch((err: unknown) => {
    logger.error({ err }, "Preview upgrade failed")
    socket.destroy()
  })
})
server.listen(PORT, () => {
  logger.info({ port: PORT, relay: RELAY.origin }, "Preview relay listening")
})
