import { createHmac, timingSafeEqual } from "node:crypto"

// Lor's preview relay for code sessions on Fly Sprites
// (reference/sprites-code-sessions.md, apps/preview-relay). Each
// exposed port gets a host of its own, `<label>.<relay host>`, whose label
// names the session and port and is signed, so the relay needs no stored
// routes and a label can't be edited into another session's. A private
// label also needs a short-lived token (query, then a cookie on its host).
// Keys are derived from BETTER_AUTH_SECRET, which the API, worker and relay
// share.

export type PreviewAccess = "public" | "private"
export type PreviewTarget = {
  sessionId: string
  port: number
  access: PreviewAccess
}

export const PREVIEW_TOKEN_PARAM = "lor_preview_token"
export const PREVIEW_COOKIE = "lor_preview"

const UUID_HEX = /^[0-9a-f]{32}$/
// `u` public, `r` private; the port; the session id without dashes; the
// signature. At most 56 characters, under DNS's 63 for one label.
const LABEL = /^([ur])(\d{1,5})-([0-9a-f]{32})-([0-9a-f]{16})$/

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update("lor-preview-relay").digest()
}

function sign(secret: string, text: string, chars: number): string {
  return createHmac("sha256", key(secret))
    .update(text)
    .digest("hex")
    .slice(0, chars)
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

export function previewLabel(secret: string, target: PreviewTarget): string {
  const hex = target.sessionId.replace(/-/g, "").toLowerCase()
  if (!UUID_HEX.test(hex)) throw new Error("Not a session id")
  const head = `${target.access === "public" ? "u" : "r"}${target.port}-${hex}`
  return `${head}-${sign(secret, head, 16)}`
}

export function parsePreviewLabel(
  secret: string,
  label: string
): PreviewTarget | null {
  const match = LABEL.exec(label.toLowerCase())
  if (!match) return null
  const [, kind = "", port = "", hex = "", signature = ""] = match
  if (!same(signature, sign(secret, `${kind}${port}-${hex}`, 16))) return null
  const portNumber = Number(port)
  if (!(portNumber > 0 && portNumber < 65536)) return null
  return {
    sessionId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
    port: portNumber,
    access: kind === "u" ? "public" : "private",
  }
}

export function previewToken(
  secret: string,
  label: string,
  expiresAt: Date
): string {
  const exp = Math.floor(expiresAt.getTime() / 1000)
  return `${exp}.${sign(secret, `token:${label}:${exp}`, 32)}`
}

export function verifyPreviewToken(
  secret: string,
  label: string,
  token: string,
  now = Date.now()
): boolean {
  const [exp = "", signature = ""] = token.split(".")
  const expSec = Number(exp)
  if (!Number.isInteger(expSec) || expSec * 1000 < now) return false
  return same(signature, sign(secret, `token:${label}:${exp}`, 32))
}

// A session's Sprite name. Fly serves each of a Sprite's services at one
// DNS label, `<service>--<sprite>--default--<org>`, which can't pass 63
// characters: `ses-<uuid>` (40) left no room, so the session id goes in
// base36 (25).
export function sessionSpriteName(sessionId: string): string {
  const hex = sessionId.replace(/-/g, "").toLowerCase()
  if (!UUID_HEX.test(hex)) throw new Error("Not a session id")
  return `s${BigInt(`0x${hex}`).toString(36).padStart(25, "0")}`
}

// The session a Sprite named by sessionSpriteName belongs to; null for any
// other name.
export function sessionIdOfSpriteName(name: string): string | null {
  if (!/^s[0-9a-z]{25}$/.test(name)) return null
  let value = 0n
  for (const char of name.slice(1))
    value = value * 36n + BigInt(Number.parseInt(char, 36))
  const hex = value.toString(16).padStart(32, "0")
  if (hex.length !== 32) return null
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// The preview's own origin on the relay: `https://preview.lor.chat` gives
// `https://<label>.preview.lor.chat`.
export function previewOrigin(relayUrl: string, label: string): string {
  const url = new URL(relayUrl)
  return `${url.protocol}//${label}.${url.host}`
}
