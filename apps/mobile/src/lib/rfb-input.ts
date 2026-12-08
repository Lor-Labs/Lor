// What a person's touches and typing become on an agent's computer (LOR-175,
// the mobile live view): VNC (RFB) client messages, written to the same
// stream noVNC writes to. The realtime server passes them on only from the
// person in control.

// X11 keysyms for the keys a phone's keyboard lacks.
export const KEYSYM = {
  backspace: 0xff08,
  tab: 0xff09,
  enter: 0xff0d,
  escape: 0xff1b,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  shift: 0xffe1,
  control: 0xffe3,
} as const

// Mouse buttons as RFB's mask bits. The wheel is four buttons.
export const BUTTON = {
  left: 1,
  right: 4,
  wheelUp: 8,
  wheelDown: 16,
  wheelLeft: 32,
  wheelRight: 64,
} as const

export function pointerEvent(x: number, y: number, mask: number) {
  return new Uint8Array([5, mask, x >> 8, x & 0xff, y >> 8, y & 0xff])
}

export function keyEvent(keysym: number, down: boolean) {
  return new Uint8Array([
    4,
    down ? 1 : 0,
    0,
    0,
    (keysym >>> 24) & 0xff,
    (keysym >>> 16) & 0xff,
    (keysym >>> 8) & 0xff,
    keysym & 0xff,
  ])
}

export function concatBytes(parts: Uint8Array[]) {
  let length = 0
  for (const part of parts) length += part.byteLength
  const bytes = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  return bytes
}

export function keyPress(keysym: number) {
  return concatBytes([keyEvent(keysym, true), keyEvent(keysym, false)])
}

// The characters a US keyboard types with Shift held. A real keyboard sends
// Shift around them, and the computer's own layout is US.
const SHIFTED = '~!@#$%^&*()_+{}|:"<>?'

function keysymOf(char: string) {
  if (char === "\n" || char === "\r") return KEYSYM.enter
  if (char === "\t") return KEYSYM.tab
  const code = char.codePointAt(0) ?? 0
  // Latin-1 keysyms are their code points; the rest are Unicode keysyms.
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
    return code
  }
  return code >= 0x100 ? 0x01000000 + code : null
}

// What a phone's keyboard puts in place of the plain character typed
// (curly quotes, a long dash for two hyphens): a command line wants the
// plain ones back.
const PLAIN: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u2013": "-",
  "\u2014": "--",
  "\u2026": "...",
}

// Text as key presses, one after the other. With `control`, each key is
// pressed with Ctrl held (ctrl+c), as its unshifted letter.
// Text as the computer gets it: one line end, and plain punctuation.
export function plainText(text: string) {
  return Array.from(text.replace(/\r\n?/g, "\n"), (char) =>
    char in PLAIN ? PLAIN[char] : char
  ).join("")
}

export function typeText(text: string, control = false) {
  const parts: Uint8Array[] = []
  const plain = plainText(text)
  for (const char of control ? plain.toLowerCase() : plain) {
    const keysym = keysymOf(char)
    if (keysym === null) continue
    const shifted =
      !control && ((char >= "A" && char <= "Z") || SHIFTED.includes(char))
    const held = control ? KEYSYM.control : shifted ? KEYSYM.shift : null
    if (held) parts.push(keyEvent(held, true))
    parts.push(keyPress(keysym))
    if (held) parts.push(keyEvent(held, false))
  }
  return concatBytes(parts)
}

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const CODES = new Uint8Array(64)
const VALUES = new Uint8Array(128)
for (let index = 0; index < 64; index++) {
  CODES[index] = ALPHABET.charCodeAt(index)
  VALUES[ALPHABET.charCodeAt(index)] = index
}

// Bytes cross between the app and the screen's embedded page as base64 text:
// the bridge between them carries strings only.
export function bytesToBase64(bytes: Uint8Array) {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4)
  let at = 0
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0
    const b = bytes[index + 1] ?? 0
    const c = bytes[index + 2] ?? 0
    out[at++] = CODES[a >> 2] ?? 0
    out[at++] = CODES[((a & 3) << 4) | (b >> 4)] ?? 0
    out[at++] =
      index + 1 < bytes.length ? (CODES[((b & 15) << 2) | (c >> 6)] ?? 0) : 61
    out[at++] = index + 2 < bytes.length ? (CODES[c & 63] ?? 0) : 61
  }
  let text = ""
  // In pieces: one call with every code would overflow the argument limit.
  for (let index = 0; index < out.length; index += 0x2000) {
    text += String.fromCharCode(...out.subarray(index, index + 0x2000))
  }
  return text
}

export function base64ToBytes(text: string) {
  let length = (text.length / 4) * 3
  if (text.endsWith("==")) length -= 2
  else if (text.endsWith("=")) length -= 1
  const bytes = new Uint8Array(length)
  let at = 0
  for (let index = 0; index < text.length; index += 4) {
    const a = VALUES[text.charCodeAt(index)] ?? 0
    const b = VALUES[text.charCodeAt(index + 1)] ?? 0
    const c = VALUES[text.charCodeAt(index + 2)] ?? 0
    const d = VALUES[text.charCodeAt(index + 3)] ?? 0
    if (at < length) bytes[at++] = (a << 2) | (b >> 4)
    if (at < length) bytes[at++] = ((b & 15) << 4) | (c >> 2)
    if (at < length) bytes[at++] = ((c & 3) << 6) | d
  }
  return bytes
}
