import type { GuardedMcpFetch } from "./mcp-guarded-fetch"

// Structured, credential-free diagnostics for MCP discovery/OAuth failures.
// Railway shows only the first ~12 log attributes and pino writes base and
// request-context fields first, so callers also put `summary` in the log
// message — otherwise the upstream reason is invisible in production logs.

const MAX_TEXT = 300
const MAX_CAUSES = 4

const SECRET_PATTERNS: [RegExp, string][] = [
  // A challenge parameter is `name="…"` or `name=value`; base64 padding (`==`
  // at the end of a credential) is not, so padded Basic credentials redact.
  [/\b(bearer|basic)\s+(?![\w-]+=(?:"|[^=\s,;]))[^\s"',;]+/gi, "$1 [redacted]"],
  [
    /("?(?:access_token|refresh_token|id_token|client_secret|code_verifier|token|api[_-]?key|password|authorization)"?\s*[:=]\s*"?)[^"&\s,;}]+/gi,
    "$1[redacted]",
  ],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted-jwt]"],
  [/[A-Za-z0-9_\-~+]{40,}={0,2}/g, "[redacted]"],
]

export function sanitizeDiagnosticText(text: string, max = MAX_TEXT): string {
  let value = text.replace(/\s+/g, " ").trim()
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    value = value.replace(pattern, replacement)
  }
  return value.length > max ? `${value.slice(0, max)}…` : value
}

type ErrorLink = {
  name: string
  message: string
  code?: string | number
  status?: number
}

export type McpErrorDiagnostics = {
  errorClass: string
  errorMessage: string
  errorCode?: string | number
  upstreamStatus?: number
  upstreamBody?: string
  causes?: ErrorLink[]
  upstream?: string[]
  summary: string
}

function prop(value: object, key: string): unknown {
  return (value as Record<string, unknown>)[key]
}

function link(error: unknown): ErrorLink {
  if (!(error instanceof Error)) {
    return {
      name: "NonError",
      message: sanitizeDiagnosticText(
        typeof error === "string" ? error : (JSON.stringify(error) ?? "")
      ),
    }
  }
  const code = prop(error, "code")
  const status = prop(error, "statusCode") ?? prop(error, "status")
  return {
    name: error.name,
    message: sanitizeDiagnosticText(error.message),
    ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
    ...(typeof status === "number" ? { status } : {}),
  }
}

export function mcpErrorDiagnostics(
  error: unknown,
  guardedFetch?: Pick<GuardedMcpFetch, "upstreamTrace">
): McpErrorDiagnostics {
  const chain: ErrorLink[] = []
  let upstreamStatus: number | undefined
  let upstreamBody: string | undefined
  let current: unknown = error
  const seen = new Set<unknown>()
  while (current !== undefined && chain.length < MAX_CAUSES) {
    if (seen.has(current)) break
    seen.add(current)
    const entry = link(current)
    chain.push(entry)
    if (upstreamStatus === undefined && entry.status !== undefined) {
      upstreamStatus = entry.status
    }
    if (current instanceof Error) {
      const body = prop(current, "responseBody")
      if (upstreamBody === undefined && typeof body === "string" && body) {
        upstreamBody = sanitizeDiagnosticText(body)
      }
      current = current.cause
    } else {
      break
    }
  }
  const [head, ...causes] = chain
  const root = head ?? { name: "UnknownError", message: "" }
  const upstream = guardedFetch
    ?.upstreamTrace()
    .map((line) => sanitizeDiagnosticText(line, 400))
  // Last failing upstream response is the most actionable single fact.
  const failed = upstream
    ?.slice()
    .reverse()
    .find((line) => !/ -> 2\d\d\b/.test(line))
  const deepest = causes.at(-1)
  // Each segment is capped on its own so status and the failing upstream
  // request always survive (worst case ~490 chars).
  const summary = [
    sanitizeDiagnosticText(`${root.name}: ${root.message}`, 180),
    deepest && deepest.message !== root.message
      ? sanitizeDiagnosticText(`cause ${deepest.name}: ${deepest.message}`, 120)
      : null,
    upstreamStatus !== undefined ? `HTTP ${upstreamStatus}` : null,
    failed ? sanitizeDiagnosticText(`last upstream ${failed}`, 170) : null,
  ]
    .filter(Boolean)
    .join(" | ")
    .slice(0, 500)
  return {
    errorClass: root.name,
    errorMessage: root.message,
    ...(root.code !== undefined ? { errorCode: root.code } : {}),
    ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
    ...(upstreamBody ? { upstreamBody } : {}),
    ...(causes.length > 0 ? { causes } : {}),
    ...(upstream && upstream.length > 0 ? { upstream } : {}),
    summary,
  }
}
