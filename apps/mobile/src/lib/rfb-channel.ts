// What noVNC's client reads and writes instead of a WebSocket of its own, in
// the page that shows an agent's computer on a phone (LOR-175): the screen's
// bytes come and go through the app, which holds the realtime connection.
// Shaped like a WebSocket, as noVNC asks of a custom channel. As web's
// computer-channel.ts, without a socket of its own. Used as it is, never
// subclassed: noVNC looks for `send` and `close` on the object and its own
// class only.
export class RfbChannel {
  binaryType = "arraybuffer"
  protocol = ""
  // WebSocket's numbers: connecting, open, closing, closed.
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  constructor(private readonly write: (bytes: Uint8Array) => void) {}

  // The computer's bytes. Before open() they belong to a view just closed
  // (another screen of the computer): the server answers the open first,
  // then sends this one's.
  readonly receive = (data: ArrayBuffer | Uint8Array) => {
    if (this.readyState !== 1) return
    this.onmessage?.({
      data:
        data instanceof ArrayBuffer
          ? data
          : (data.buffer.slice(
              data.byteOffset,
              data.byteOffset + data.byteLength
            ) as ArrayBuffer),
    })
  }

  // The server has the computer: noVNC may start talking.
  open() {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.onopen?.()
  }

  send(data: ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== 1) return
    // A copy: noVNC reuses its send buffer.
    this.write(
      data instanceof ArrayBuffer
        ? new Uint8Array(data.slice(0))
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
    )
  }

  // Ends this side only; the view on the server is closed by its owner.
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code: 1000, reason: "" })
  }
}
