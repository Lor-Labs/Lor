// A person's live view of an agent's computer (reference/agent-computer.md):
// the computer streams each screen as VNC (RFB) over a WebSocket (websockify
// behind a private Blaxel preview), and neither its password nor the
// preview's token reaches a browser. This relay signs in itself, tells the
// browser's VNC client that no password is needed, then passes the picture
// down and, only from the person who has control, the mouse and keyboard up.
// Blaxel closes long connections, so the relay reconnects on its own.

const VERSION = Buffer.from("RFB 003.008\n", "latin1")

// --- VNC authentication: the challenge encrypted with DES, keyed by the
// password with each byte's bits reversed. Written out here: one 16-byte
// encryption, and no dependence on which ciphers a runtime ships.

// prettier-ignore
const IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38,
  30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8, 57, 49, 41, 33, 25, 17, 9, 1,
  59, 51, 43, 35, 27, 19, 11, 3, 61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39,
  31, 23, 15, 7,
]
// prettier-ignore
const FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31, 38, 6, 46, 14,
  54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29, 36, 4, 44, 12, 52, 20, 60, 28,
  35, 3, 43, 11, 51, 19, 59, 27, 34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9,
  49, 17, 57, 25,
]
// prettier-ignore
const E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16,
  17, 16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25, 24, 25, 26, 27, 28, 29,
  28, 29, 30, 31, 32, 1,
]
// prettier-ignore
const P = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32,
  27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
]
// prettier-ignore
const PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35,
  27, 19, 11, 3, 60, 52, 44, 36, 63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38,
  30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
]
// prettier-ignore
const PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27,
  20, 13, 2, 41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34,
  53, 46, 42, 50, 36, 29, 32,
]
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1]
// prettier-ignore
const S = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2,
    13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7,
    3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8,
    14, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9,
    3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6,
    10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5,
    10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15,
    0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14,
    5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7,
    13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6,
    3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12,
    9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1,
    13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1,
    10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0,
    5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3,
    7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13,
    15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
]

const bitsOf = (bytes: Uint8Array) =>
  Array.from({ length: bytes.length * 8 }, (_, i) => {
    const byte = bytes[i >> 3] ?? 0
    return (byte >> (7 - (i & 7))) & 1
  })
const pick = (bits: number[], table: number[]) =>
  table.map((position) => bits[position - 1] ?? 0)

function desEncryptBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  const permuted = pick(bitsOf(key), PC1)
  let c = permuted.slice(0, 28)
  let d = permuted.slice(28)
  const subkeys = SHIFTS.map((shift) => {
    c = [...c.slice(shift), ...c.slice(0, shift)]
    d = [...d.slice(shift), ...d.slice(0, shift)]
    return pick([...c, ...d], PC2)
  })
  const start = pick(bitsOf(block), IP)
  let left = start.slice(0, 32)
  let right = start.slice(32)
  for (const subkey of subkeys) {
    const mixed = pick(right, E).map((bit, i) => bit ^ (subkey[i] ?? 0))
    const boxed: number[] = []
    for (let box = 0; box < 8; box += 1) {
      const six = mixed.slice(box * 6, box * 6 + 6)
      const [b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0] = six
      const row = (b0 << 1) | b5
      const column = (b1 << 3) | (b2 << 2) | (b3 << 1) | b4
      const value = S[box]?.[row * 16 + column] ?? 0
      boxed.push(
        (value >> 3) & 1,
        (value >> 2) & 1,
        (value >> 1) & 1,
        value & 1
      )
    }
    const next = pick(boxed, P).map((bit, i) => bit ^ (left[i] ?? 0))
    left = right
    right = next
  }
  const out = pick([...right, ...left], FP)
  const bytes = new Uint8Array(8)
  for (const [i, bit] of out.entries()) {
    bytes[i >> 3] = ((bytes[i >> 3] ?? 0) << 1) | bit
  }
  return bytes
}

function vncAuthResponse(password: string, challenge: Uint8Array): Buffer {
  const key = new Uint8Array(8)
  const raw = Buffer.from(password, "latin1")
  for (let i = 0; i < 8; i += 1) {
    const byte = raw[i] ?? 0
    let reversed = 0
    for (let bit = 0; bit < 8; bit += 1) {
      reversed |= ((byte >> bit) & 1) << (7 - bit)
    }
    key[i] = reversed
  }
  return Buffer.concat([
    desEncryptBlock(key, challenge.subarray(0, 8)),
    desEncryptBlock(key, challenge.subarray(8, 16)),
  ])
}

// --- What the browser's client may send once connected.

// How long a message is, or null when more bytes are needed to know. -1: not
// a message this relay knows, and the view ends.
function clientMessageLength(buffer: Buffer): number | null {
  const type = buffer[0]
  switch (type) {
    case 0: // SetPixelFormat
      return 20
    case 2: // SetEncodings
      return buffer.length < 4 ? null : 4 + 4 * buffer.readUInt16BE(2)
    case 3: // FramebufferUpdateRequest
      return 10
    case 4: // KeyEvent
      return 8
    case 5: // PointerEvent
      return 6
    case 6: {
      // ClientCutText; a negative length is the extended clipboard's.
      if (buffer.length < 8) return null
      return 8 + Math.abs(buffer.readInt32BE(4))
    }
    case 150: // EnableContinuousUpdates
      return 10
    case 248: // ClientFence
      return buffer.length < 9 ? null : 9 + (buffer[8] ?? 0)
    case 251: // SetDesktopSize
      return buffer.length < 8 ? null : 8 + 16 * (buffer[6] ?? 0)
    case 252: // xvp
      return 4
    case 255: // QEMU's extended key event
      return 12
    default:
      return -1
  }
}

// Mouse, keyboard and clipboard: only from the person who has control.
const INPUT = new Set([4, 5, 6, 255])
// A viewer must not resize or power off the machine's screen.
const NEVER = new Set([251, 252])
// The most one message may be (a pasted clipboard).
const MESSAGE_MAX_BYTES = 1024 * 1024
// How long the machine has to let the relay in. One that accepts the
// connection and then says nothing would hold the view open for good.
const HANDSHAKE_MS = 20_000
// Reconnects after the stream closed, within RECONNECT_WINDOW_MS: a
// connection that keeps dropping at once is lost, one closed after a long
// while (Blaxel's limit) comes back unseen.
const RECONNECTS_MAX = 3
const RECONNECT_WINDOW_MS = 60_000

export type RfbRelayEnd =
  // The machine is not running (Orgo's close code, kept for the client).
  | "asleep"
  // The view itself timed out.
  | "idle"
  | "lost"

export type RfbRelayOptions = {
  // websockify's address for the screen, its token included.
  url: string
  password: string
  // A fresh address, for reconnecting after the stream closed.
  reconnect?: () => Promise<string>
  toClient: (bytes: Buffer) => void
  // Asked for every input message.
  mayInput: () => boolean
  // An input message went through.
  onInput: () => void
  onEnd: (why: RfbRelayEnd) => void
}

// One viewer's connection: the browser's VNC client on one side (through
// Lor's own socket), the computer's on the other.
export class RfbRelay {
  private upstream: WebSocket
  private upstreamBuffer = Buffer.alloc(0)
  private upstreamStep:
    | "version"
    | "types"
    | "challenge"
    | "result"
    // A reconnect: the new ServerInit, which the client already has.
    | "serverInit"
    | "open" = "version"
  private clientBuffer = Buffer.alloc(0)
  private clientStep: "version" | "security" | "init" | "open" = "version"
  // The browser's ClientInit, held until the machine has let the relay in.
  private clientInit = false
  private ended = false
  private handshake: NodeJS.Timeout
  // Where this viewer last had a mouse button down on the computer.
  private pressed: { x: number; y: number } | null = null
  // The client's last SetPixelFormat, SetEncodings and
  // EnableContinuousUpdates, sent again to a reconnected stream.
  private readonly settings = new Map<number, Buffer>()
  private reconnects: number[] = []
  // Between a dropped stream and its replacement: the old socket's later
  // error or close is the same drop.
  private reconnecting = false
  private wasOpen = false

  constructor(private readonly options: RfbRelayOptions) {
    this.upstream = this.connect(options.url)
    this.handshake = setTimeout(() => this.end("lost"), HANDSHAKE_MS)
    // After the constructor: the caller's callback may use this relay.
    queueMicrotask(() => {
      if (!this.ended) options.toClient(VERSION)
    })
  }

  private connect(url: string): WebSocket {
    const socket = new WebSocket(url, ["binary"])
    socket.binaryType = "arraybuffer"
    const current = () => socket === this.upstream && !this.reconnecting
    socket.addEventListener("message", (event) => {
      if (!current() || typeof event.data === "string") return
      this.fromUpstream(Buffer.from(event.data as ArrayBuffer))
    })
    socket.addEventListener("close", (event) => {
      if (!current()) return
      if (event.code === 4003) return this.end("asleep")
      if (event.code === 4008) return this.end("idle")
      this.reconnect()
    })
    socket.addEventListener("error", () => {
      if (current()) this.reconnect()
    })
    return socket
  }

  // Only once the view was open: a first connection that fails is lost. A
  // retry that fails tries again after a pause, up to the limit.
  private reconnect() {
    if (this.ended) return
    const now = Date.now()
    this.reconnects = this.reconnects.filter(
      (at) => at > now - RECONNECT_WINDOW_MS
    )
    if (
      !this.wasOpen ||
      !this.options.reconnect ||
      this.reconnects.length >= RECONNECTS_MAX
    ) {
      return this.end("lost")
    }
    this.reconnects.push(now)
    this.reconnecting = true
    try {
      this.upstream.close()
    } catch {
      // Already closed.
    }
    this.letGo()
    this.upstreamStep = "version"
    this.upstreamBuffer = Buffer.alloc(0)
    clearTimeout(this.handshake)
    this.handshake = setTimeout(() => this.end("lost"), HANDSHAKE_MS)
    const pause = (this.reconnects.length - 1) * 1_000
    setTimeout(() => {
      if (this.ended) return
      this.options.reconnect?.().then(
        (url) => {
          if (this.ended) return
          this.upstream = this.connect(url)
          this.reconnecting = false
        },
        () => this.end("lost")
      )
    }, pause)
  }

  // A viewer who stops driving mid-drag (a teammate took over, the view
  // closed) lets the button go: nothing else would until the next click.
  private letGo() {
    const at = this.pressed
    if (!at) return
    this.pressed = null
    this.sendUpstream(
      Buffer.from([5, 0, at.x >> 8, at.x & 0xff, at.y >> 8, at.y & 0xff])
    )
  }

  private end(why: RfbRelayEnd) {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.handshake)
    this.letGo()
    try {
      this.upstream.close()
    } catch {
      // Already closed.
    }
    this.options.onEnd(why)
  }

  close() {
    this.ended = true
    clearTimeout(this.handshake)
    this.letGo()
    try {
      this.upstream.close()
    } catch {
      // Already closed.
    }
  }

  private sendUpstream(bytes: Uint8Array) {
    if (this.upstream.readyState !== WebSocket.OPEN) return
    // A copy with a buffer of its own: `bytes` may be a view into a larger one.
    this.upstream.send(new Uint8Array(bytes).buffer)
  }

  private fromUpstream(bytes: Buffer) {
    if (this.ended) return
    if (this.upstreamStep === "open") {
      this.options.toClient(bytes)
      return
    }
    this.upstreamBuffer = Buffer.concat([this.upstreamBuffer, bytes])
    for (;;) {
      const buffer = this.upstreamBuffer
      if (this.upstreamStep === "version") {
        if (buffer.length < 12) return
        this.upstreamBuffer = buffer.subarray(12)
        this.sendUpstream(VERSION)
        this.upstreamStep = "types"
      } else if (this.upstreamStep === "types") {
        const count = buffer[0]
        if (count === undefined || buffer.length < 1 + count) return
        const types = buffer.subarray(1, 1 + count)
        this.upstreamBuffer = buffer.subarray(1 + count)
        // 2: VNC authentication, all the computer's TigerVNC offers.
        if (!types.includes(2)) return this.end("lost")
        this.sendUpstream(Buffer.from([2]))
        this.upstreamStep = "challenge"
      } else if (this.upstreamStep === "challenge") {
        if (buffer.length < 16) return
        this.upstreamBuffer = buffer.subarray(16)
        this.sendUpstream(
          vncAuthResponse(this.options.password, buffer.subarray(0, 16))
        )
        this.upstreamStep = "result"
      } else if (this.upstreamStep === "result") {
        if (buffer.length < 4) return
        if (buffer.readUInt32BE(0) !== 0) return this.end("lost")
        const rest = buffer.subarray(4)
        if (this.clientStep === "open" && !this.clientInit) {
          // A reconnect: the client is past its own handshake.
          this.upstreamBuffer = rest
          this.upstreamStep = "serverInit"
          this.sendUpstream(Buffer.from([1]))
          continue
        }
        this.upstreamBuffer = Buffer.alloc(0)
        this.upstreamStep = "open"
        this.wasOpen = true
        clearTimeout(this.handshake)
        this.sendClientInit()
        if (rest.length > 0) this.options.toClient(rest)
        return
      } else if (this.upstreamStep === "serverInit") {
        if (buffer.length < 24) return
        const length = 24 + buffer.readUInt32BE(20)
        if (buffer.length < length) return
        const width = buffer.readUInt16BE(0)
        const height = buffer.readUInt16BE(2)
        const rest = buffer.subarray(length)
        this.upstreamBuffer = Buffer.alloc(0)
        this.upstreamStep = "open"
        clearTimeout(this.handshake)
        // The client's settings again, then the whole screen: the update it
        // asked for went with the old stream.
        for (const type of [0, 2]) {
          const message = this.settings.get(type)
          if (message) this.sendUpstream(message)
        }
        const full = Buffer.alloc(10)
        full.writeUInt8(3, 0)
        full.writeUInt16BE(width, 6)
        full.writeUInt16BE(height, 8)
        this.sendUpstream(full)
        const continuous = this.settings.get(150)
        if (continuous) this.sendUpstream(continuous)
        if (rest.length > 0) this.options.toClient(rest)
        return
      } else return
    }
  }

  // Shared, always: each viewer has a connection of its own, and an
  // exclusive one would throw the others out.
  private sendClientInit() {
    if (this.clientInit && this.upstreamStep === "open") {
      this.clientInit = false
      this.sendUpstream(Buffer.from([1]))
    }
  }

  fromClient(bytes: Uint8Array) {
    if (this.ended) return
    this.clientBuffer = Buffer.concat([this.clientBuffer, bytes])
    for (;;) {
      const buffer = this.clientBuffer
      if (buffer.length === 0) return
      if (this.clientStep === "version") {
        if (buffer.length < 12) return
        // The step first: the callback may hand over the answer at once.
        this.clientBuffer = buffer.subarray(12)
        this.clientStep = "security"
        // One security type on offer: none.
        this.options.toClient(Buffer.from([1, 1]))
      } else if (this.clientStep === "security") {
        this.clientBuffer = buffer.subarray(1)
        this.clientStep = "init"
        this.options.toClient(Buffer.from([0, 0, 0, 0]))
      } else if (this.clientStep === "init") {
        this.clientBuffer = buffer.subarray(1)
        this.clientStep = "open"
        this.clientInit = true
        this.sendClientInit()
      } else {
        const length = clientMessageLength(buffer)
        if (length === null) return
        if (length < 0 || length > MESSAGE_MAX_BYTES) return this.end("lost")
        if (buffer.length < length) return
        const message = buffer.subarray(0, length)
        this.clientBuffer = buffer.subarray(length)
        const type = message[0] ?? 0
        if (NEVER.has(type)) continue
        if (type === 0 || type === 2 || type === 150) {
          this.settings.set(type, Buffer.from(message))
        }
        if (INPUT.has(type)) {
          if (!this.options.mayInput()) {
            this.letGo()
            continue
          }
          this.options.onInput()
          if (type === 5 && message.length >= 6) {
            this.pressed =
              (message[1] ?? 0) & 7
                ? { x: message.readUInt16BE(2), y: message.readUInt16BE(4) }
                : null
          }
        }
        // Messages sent before the machine let the relay in would arrive
        // ahead of the ClientInit; a client sends none that early. Those
        // sent while reconnecting are dropped.
        if (this.upstreamStep === "open") this.sendUpstream(message)
      }
    }
  }
}
