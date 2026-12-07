// noVNC ships no types: what the computer's live view uses of it. Pinned to
// 1.5.0 and its `lib` build, as on web (apps/web/src/novnc.d.ts).
declare module "@novnc/novnc/lib/rfb" {
  export default class RFB extends EventTarget {
    constructor(
      target: HTMLElement,
      urlOrChannel: string | object,
      options?: Record<string, unknown>
    )
    viewOnly: boolean
    background: string
    qualityLevel: number
    compressionLevel: number
    disconnect(): void
  }
}
