import type { AppSocket } from "@/lib/socket"

// What noVNC's client reads and writes instead of a WebSocket of its own: the
// screen's bytes over the app's realtime socket, which the server relays to
// the agent's computer (the computer's password stays there). Shaped like a
// WebSocket, as noVNC asks of a custom channel.
export class ComputerChannel {
  binaryType = "arraybuffer"
  protocol = ""
  // WebSocket's numbers: connecting, open, closing, closed.
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  // Bytes that arrived before the client was attached.
  private early: ArrayBuffer[] = []
  private readonly receive = (data: ArrayBuffer | Uint8Array) => {
    const bytes =
      data instanceof ArrayBuffer
        ? data
        : (data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength
          ) as ArrayBuffer)
    if (this.readyState === 1 && this.onmessage) this.onmessage({ data: bytes })
    else if (this.readyState === 0) this.early.push(bytes)
  }

  constructor(private readonly socket: AppSocket) {
    socket.on("computer:view:data", this.receive)
  }

  // The server has the computer: noVNC may start talking.
  open() {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.onopen?.()
    for (const bytes of this.early.splice(0)) this.onmessage?.({ data: bytes })
  }

  send(data: ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== 1) return
    this.socket.emit(
      "computer:view:data",
      data instanceof ArrayBuffer
        ? data
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
    )
  }

  // Ends this side only; the view on the server is closed by its owner.
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.socket.off("computer:view:data", this.receive)
    this.onclose?.({ code: 1000, reason: "" })
  }
}
