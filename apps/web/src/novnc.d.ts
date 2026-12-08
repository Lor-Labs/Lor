// noVNC ships no types: what the computer's live view uses of it. Pinned to
// 1.5.0 and its `lib` build: later releases use top-level await, which the
// app's build targets do not allow.
declare module "@novnc/novnc/lib/rfb" {
  export default class RFB extends EventTarget {
    constructor(
      target: HTMLElement,
      urlOrChannel: string | object,
      options?: Record<string, unknown>
    )
    viewOnly: boolean
    scaleViewport: boolean
    focusOnClick: boolean
    background: string
    qualityLevel: number
    disconnect(): void
    focus(): void
    blur(): void
  }
}
