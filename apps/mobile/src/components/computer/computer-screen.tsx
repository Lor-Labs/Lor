"use dom"

import RFB from "@novnc/novnc/lib/rfb"
import {
  type DOMImperativeFactory,
  type DOMProps,
  IS_DOM,
  useDOMImperativeHandle,
} from "expo/dom"
import { type Ref, useEffect, useRef } from "react"
import { RfbChannel } from "@/lib/rfb-channel"
import {
  BUTTON,
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  pointerEvent,
} from "@/lib/rfb-input"

// The screen of an agent's computer on a phone (LOR-175, the Paper file
// "Agent computer view", page Mobile): noVNC, the viewer web uses, in a web
// page embedded in the app. The app holds the realtime connection, so the
// screen's bytes cross to this page and back as base64 text. Touches are read
// here: while the person has control one finger works the computer and two
// move their own view; while watching every touch moves the view.

// `push(session, data)`: the computer's bytes for a view.
export type ComputerScreenRef = DOMImperativeFactory

// Until the computer says its own size.
const SCREEN = { width: 1280, height: 720 }
// The most a screen pixel is enlarged to, in points.
const MAX_SCALE = 1.5
const DOUBLE_TAP_ZOOM = 2.5
const DOUBLE_TAP_MS = 300
const SLOP = 8
const HOLD_MS = 420
// How far a finger travels on the computer's screen per wheel click.
const WHEEL_STEP = 80
const DISMISS_DISTANCE = 110
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)"

type Point = { x: number; y: number }

// Where the screen's picture sits in the page, in points: the viewer
// pointers drawn over it in the app follow its zoom and pan. `animated`: it
// gets there with the picture's own 200ms transition.
export type ScreenStage = {
  x: number
  y: number
  width: number
  height: number
  animated: boolean
}

// The screen's size, the room there is for it, and where the person has
// moved it: `zoom` over the size that fits, `ox` and `oy` its corner.
type View = {
  fw: number
  fh: number
  vw: number
  vh: number
  zoom: number
  ox: number
  oy: number
}

// The scale at which the whole screen fits the room.
const fitOf = (view: View) =>
  Math.min(view.vw / view.fw, view.vh / view.fh) || 1 / 3
const scaleOf = (view: View) => fitOf(view) * view.zoom
const maxZoomOf = (view: View) => Math.max(1, MAX_SCALE / fitOf(view))

type Gesture =
  | { kind: "none" }
  // One finger down that has not moved yet. `held`: long enough for a right
  // click, or a mouse drag if it moves now.
  | { kind: "pending"; start: Point; held: boolean; timer: number }
  | { kind: "scroll"; at: Point; last: Point; rest: Point }
  | { kind: "drag"; last: Point }
  | { kind: "pan"; last: Point }
  | { kind: "dismiss"; start: Point; by: number }
  // `anchor`: the point of the screen under the fingers' midpoint.
  | { kind: "pinch"; distance: number; zoom: number; anchor: Point }
  // Until every finger lifts.
  | { kind: "over" }

export default function ComputerScreen(props: {
  // Raised for every view opened; 0: nothing to show.
  session: number
  // This person has control: one finger works the computer.
  control: boolean
  // noVNC's picture quality, 0 to 9.
  quality: number
  onReady: (session: number) => Promise<void>
  onSend: (session: number, data: string) => Promise<void>
  onLive: (session: number, width: number, height: number) => Promise<void>
  onLost: (session: number) => Promise<void>
  onFeel: (kind: "hold") => Promise<void>
  onDismiss: () => Promise<void>
  onStage: (stage: ScreenStage) => Promise<void>
  ref?: Ref<ComputerScreenRef>
  dom?: DOMProps
}) {
  const { session, control, quality, ref } = props
  const latest = useRef(props)
  latest.current = props
  const rootRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const touchRef = useRef<HTMLDivElement>(null)
  const markRef = useRef<HTMLDivElement>(null)
  const live = useRef<{
    session: number
    channel: RfbChannel
    rfb: RFB
    write: (bytes: Uint8Array) => void
    connected: boolean
  } | null>(null)
  const view = useRef<View>({
    fw: SCREEN.width,
    fh: SCREEN.height,
    vw: 0,
    vh: 0,
    zoom: 1,
    ox: 0,
    oy: 0,
  })
  const layout = useRef<(animated?: boolean) => void>(() => {})

  useDOMImperativeHandle(
    ref ?? null,
    () => ({
      push: (to, data) => {
        const current = live.current
        if (!current || current.session !== to || typeof data !== "string") {
          return
        }
        current.channel.receive(base64ToBytes(data))
      },
    }),
    []
  )

  // The page is the screen and nothing else: it never scrolls, bounces or
  // zooms by itself.
  useEffect(() => {
    if (!IS_DOM) return
    const html = document.documentElement
    for (const element of [html, document.body]) {
      element.style.margin = "0"
      element.style.height = "100%"
      element.style.overflow = "hidden"
      element.style.overscrollBehavior = "none"
      element.style.background = "transparent"
    }
    const stop = (event: Event) => event.preventDefault()
    document.addEventListener("gesturestart", stop)
    return () => document.removeEventListener("gesturestart", stop)
  }, [])

  useEffect(() => {
    const root = rootRef.current
    const stage = stageRef.current
    if (!root || !stage) return
    const state = view.current
    let sent = ""
    layout.current = (animated = false) => {
      const scale = scaleOf(state)
      const width = state.fw * scale
      const height = state.fh * scale
      state.ox =
        width <= state.vw
          ? (state.vw - width) / 2
          : Math.min(0, Math.max(state.vw - width, state.ox))
      state.oy =
        height <= state.vh
          ? (state.vh - height) / 2
          : Math.min(0, Math.max(state.vh - height, state.oy))
      stage.style.width = `${state.fw}px`
      stage.style.height = `${state.fh}px`
      stage.style.transition = animated ? `transform 200ms ${EASE_OUT}` : "none"
      stage.style.transform = `translate3d(${state.ox}px, ${state.oy}px, 0) scale(${scale})`
      const placed = { x: state.ox, y: state.oy, width, height, animated }
      const key = `${placed.x}:${placed.y}:${width}:${height}`
      if (key !== sent) {
        sent = key
        void latest.current.onStage(placed)
      }
    }
    const measure = () => {
      state.vw = root.clientWidth
      state.vh = root.clientHeight
      layout.current()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || session === 0) return
    let ended = false
    const waiting: Uint8Array[] = []
    // Everything written in one go crosses to the app as one message.
    const write = (bytes: Uint8Array) => {
      waiting.push(bytes)
      if (waiting.length > 1) return
      queueMicrotask(() => {
        const all = concatBytes(waiting.splice(0))
        if (!ended) void latest.current.onSend(session, bytesToBase64(all))
      })
    }
    const channel = new RfbChannel(write)
    const rfb = new RFB(stage, channel)
    // Touches are read below, not by noVNC, which only draws here.
    rfb.viewOnly = true
    rfb.background = "transparent"
    rfb.qualityLevel = latest.current.quality
    const current = { session, channel, rfb, write, connected: false }
    // The computer's screen can change size later; the canvas follows it.
    const resized = new MutationObserver(() => {
      const canvas = stage.querySelector("canvas")
      if (!canvas || canvas.width === 0 || canvas.height === 0) return
      if (
        canvas.width === view.current.fw &&
        canvas.height === view.current.fh
      ) {
        return
      }
      view.current.fw = canvas.width
      view.current.fh = canvas.height
      layout.current()
      if (current.connected) {
        void latest.current.onLive(session, canvas.width, canvas.height)
      }
    })
    rfb.addEventListener("connect", () => {
      if (ended) return
      const canvas = stage.querySelector("canvas")
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        view.current.fw = canvas.width
        view.current.fh = canvas.height
        resized.observe(canvas, {
          attributes: true,
          attributeFilter: ["width", "height"],
        })
      }
      view.current.zoom = 1
      layout.current()
      current.connected = true
      void latest.current.onLive(session, view.current.fw, view.current.fh)
    })
    // The client gave up by itself (a handshake that went wrong).
    rfb.addEventListener("disconnect", () => {
      if (!ended) void latest.current.onLost(session)
    })
    live.current = current
    channel.open()
    void latest.current.onReady(session)
    return () => {
      ended = true
      live.current = null
      resized.disconnect()
      try {
        rfb.disconnect()
      } catch {
        // Never connected.
      }
      channel.close()
      stage.replaceChildren()
    }
  }, [session])

  useEffect(() => {
    if (live.current) live.current.rfb.qualityLevel = quality
  }, [quality])

  useEffect(() => {
    const root = rootRef.current
    const stage = stageRef.current
    const surface = touchRef.current
    const mark = markRef.current
    if (!root || !stage || !surface || !mark) return
    const state = view.current
    let gesture: Gesture = { kind: "none" }
    // The view the finger came down on: a gesture that outlives it (the
    // link dropped mid-scroll) writes nothing into the next one's greeting.
    let began = 0
    let lastTap: { at: number; point: Point } | null = null
    let frame = 0

    const scale = () => scaleOf(state)
    const pointOf = (touch: Touch): Point => {
      const box = root.getBoundingClientRect()
      return { x: touch.clientX - box.left, y: touch.clientY - box.top }
    }
    // Where on the computer's screen a point of the view is.
    const onScreen = (point: Point): Point => ({
      x: Math.round(
        Math.min(state.fw - 1, Math.max(0, (point.x - state.ox) / scale()))
      ),
      y: Math.round(
        Math.min(state.fh - 1, Math.max(0, (point.y - state.oy) / scale()))
      ),
    })
    const driving = () =>
      latest.current.control && Boolean(live.current?.connected)
    // On the picture, not the bars beside it (the room is taller than the
    // screen while the keyboard is up).
    const onPicture = (point: Point) => {
      const size = scale()
      return (
        point.x >= state.ox &&
        point.y >= state.oy &&
        point.x <= state.ox + state.fw * size &&
        point.y <= state.oy + state.fh * size
      )
    }
    const pointer = (point: Point, mask: number) => {
      const current = live.current
      if (!current?.connected || current.session !== began) return
      const at = onScreen(point)
      current.write(pointerEvent(at.x, at.y, mask))
    }
    const click = (point: Point, button: number) => {
      pointer(point, 0)
      pointer(point, button)
      pointer(point, 0)
    }
    const showMark = (point: Point, stay: boolean) => {
      mark.style.left = `${point.x}px`
      mark.style.top = `${point.y}px`
      for (const animation of mark.getAnimations()) animation.cancel()
      if (stay) {
        mark.style.opacity = "1"
        return
      }
      mark.style.opacity = "0"
      mark.animate(
        [
          { opacity: 0.9, transform: "translate(-50%, -50%) scale(0.6)" },
          { opacity: 0, transform: "translate(-50%, -50%) scale(1.3)" },
        ],
        { duration: 280, easing: EASE_OUT }
      )
    }
    const hideMark = () => {
      mark.style.opacity = "0"
    }
    const zoomAt = (point: Point, zoom: number, animated: boolean) => {
      const before = scale()
      const anchor = {
        x: (point.x - state.ox) / before,
        y: (point.y - state.oy) / before,
      }
      state.zoom = Math.min(maxZoomOf(state), Math.max(1, zoom))
      const after = scale()
      state.ox = point.x - anchor.x * after
      state.oy = point.y - anchor.y * after
      layout.current(animated)
    }
    // A gesture cut short: a held mouse button is let go.
    const finish = () => {
      if (gesture.kind === "pending") window.clearTimeout(gesture.timer)
      if (gesture.kind === "drag" && driving()) pointer(gesture.last, 0)
      if (gesture.kind === "dismiss") layout.current(true)
      cancelAnimationFrame(frame)
      hideMark()
    }

    const onStart = (event: TouchEvent) => {
      event.preventDefault()
      const [first, second] = event.touches
      if (!first) return
      if (second) {
        finish()
        const a = pointOf(first)
        const b = pointOf(second)
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        const current = scale()
        gesture = {
          kind: "pinch",
          distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          zoom: state.zoom,
          anchor: {
            x: (middle.x - state.ox) / current,
            y: (middle.y - state.oy) / current,
          },
        }
        return
      }
      const start = pointOf(first)
      began = live.current?.session ?? 0
      // A finger beside the picture works nothing on the computer.
      if (driving() && !onPicture(start)) {
        gesture = { kind: "over" }
        return
      }
      const pending: Extract<Gesture, { kind: "pending" }> = {
        kind: "pending",
        start,
        held: false,
        timer: driving()
          ? window.setTimeout(() => {
              if (gesture !== pending || !driving()) return
              pending.held = true
              showMark(start, true)
              void latest.current.onFeel("hold")
            }, HOLD_MS)
          : 0,
      }
      gesture = pending
    }

    const onMove = (event: TouchEvent) => {
      event.preventDefault()
      const [first, second] = event.touches
      if (!first) return
      if (gesture.kind === "pinch") {
        if (!second) return
        const a = pointOf(first)
        const b = pointOf(second)
        const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1
        state.zoom = Math.min(
          maxZoomOf(state),
          Math.max(1, (gesture.zoom * distance) / gesture.distance)
        )
        const current = scale()
        state.ox = middle.x - gesture.anchor.x * current
        state.oy = middle.y - gesture.anchor.y * current
        layout.current()
        return
      }
      const point = pointOf(first)
      if (gesture.kind === "pending") {
        const dx = point.x - gesture.start.x
        const dy = point.y - gesture.start.y
        if (Math.hypot(dx, dy) < SLOP) return
        window.clearTimeout(gesture.timer)
        if (driving()) {
          if (gesture.held) {
            pointer(gesture.start, 0)
            pointer(gesture.start, BUTTON.left)
            gesture = { kind: "drag", last: gesture.start }
          } else {
            // The wheel turns where the finger came down.
            pointer(gesture.start, 0)
            gesture = {
              kind: "scroll",
              at: gesture.start,
              last: gesture.start,
              rest: { x: 0, y: 0 },
            }
          }
        } else if (state.zoom > 1.02) {
          gesture = { kind: "pan", last: gesture.start }
        } else if (dy > 0 && dy > Math.abs(dx) * 1.15) {
          gesture = { kind: "dismiss", start: gesture.start, by: 0 }
        } else {
          gesture = { kind: "over" }
        }
      }
      if (gesture.kind === "scroll") {
        const step = Math.max(10, WHEEL_STEP * scale())
        gesture.rest.x += point.x - gesture.last.x
        gesture.rest.y += point.y - gesture.last.y
        gesture.last = point
        // The page follows the finger, as on a phone.
        for (let turns = 0; Math.abs(gesture.rest.y) >= step; turns++) {
          const down = gesture.rest.y < 0
          gesture.rest.y += down ? step : -step
          if (turns < 8) {
            click(gesture.at, down ? BUTTON.wheelDown : BUTTON.wheelUp)
          }
        }
        for (let turns = 0; Math.abs(gesture.rest.x) >= step; turns++) {
          const right = gesture.rest.x < 0
          gesture.rest.x += right ? step : -step
          if (turns < 8) {
            click(gesture.at, right ? BUTTON.wheelRight : BUTTON.wheelLeft)
          }
        }
      } else if (gesture.kind === "drag") {
        gesture.last = point
        showMark(point, true)
        // One move a frame is as much as the screen can show.
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          if (gesture.kind === "drag") pointer(gesture.last, BUTTON.left)
        })
      } else if (gesture.kind === "pan") {
        state.ox += point.x - gesture.last.x
        state.oy += point.y - gesture.last.y
        gesture.last = point
        layout.current()
      } else if (gesture.kind === "dismiss") {
        gesture.by = Math.max(0, point.y - gesture.start.y)
        const shrink = 1 - Math.min(gesture.by / 1800, 0.08)
        stage.style.transition = "none"
        stage.style.transform = `translate3d(${state.ox}px, ${state.oy + gesture.by}px, 0) scale(${scale() * shrink})`
      }
    }

    const onEnd = (event: TouchEvent) => {
      event.preventDefault()
      const ended = gesture
      if (event.touches.length > 0) {
        // A finger of two lifted: the other does nothing until it lifts too.
        if (ended.kind === "pinch") gesture = { kind: "over" }
        return
      }
      gesture = { kind: "none" }
      cancelAnimationFrame(frame)
      if (ended.kind === "pinch" || ended.kind === "over") {
        if (state.zoom < 1.03) {
          state.zoom = 1
          layout.current(true)
        }
        return
      }
      if (ended.kind === "drag") {
        if (driving()) pointer(ended.last, 0)
        hideMark()
        return
      }
      if (ended.kind === "dismiss") {
        if (ended.by > DISMISS_DISTANCE) void latest.current.onDismiss()
        else layout.current(true)
        return
      }
      if (ended.kind !== "pending") return
      window.clearTimeout(ended.timer)
      if (driving()) {
        click(ended.start, ended.held ? BUTTON.right : BUTTON.left)
        showMark(ended.start, false)
        return
      }
      const now = Date.now()
      const again =
        lastTap &&
        now - lastTap.at < DOUBLE_TAP_MS &&
        Math.hypot(
          ended.start.x - lastTap.point.x,
          ended.start.y - lastTap.point.y
        ) < 40
      lastTap = again ? null : { at: now, point: ended.start }
      if (again) {
        zoomAt(ended.start, state.zoom > 1.02 ? 1 : DOUBLE_TAP_ZOOM, true)
      }
    }

    const onCancel = (event: TouchEvent) => {
      event.preventDefault()
      finish()
      gesture = event.touches.length > 0 ? { kind: "over" } : { kind: "none" }
    }

    const options = { passive: false } as const
    surface.addEventListener("touchstart", onStart, options)
    surface.addEventListener("touchmove", onMove, options)
    surface.addEventListener("touchend", onEnd, options)
    surface.addEventListener("touchcancel", onCancel, options)
    return () => {
      finish()
      surface.removeEventListener("touchstart", onStart)
      surface.removeEventListener("touchmove", onMove)
      surface.removeEventListener("touchend", onEnd)
      surface.removeEventListener("touchcancel", onCancel)
    }
  }, [])

  // Handing control back leaves the view where it is, without a finger's
  // mark on it.
  useEffect(() => {
    if (!control && markRef.current) markRef.current.style.opacity = "0"
  }, [control])

  return (
    <div
      ref={rootRef}
      style={{
        position: IS_DOM ? "fixed" : "relative",
        inset: IS_DOM ? 0 : undefined,
        width: IS_DOM ? undefined : "100%",
        height: IS_DOM ? undefined : "100%",
        overflow: "hidden",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      }}
    >
      <div
        ref={stageRef}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: SCREEN.width,
          height: SCREEN.height,
          transformOrigin: "0 0",
          willChange: "transform",
        }}
      />
      <div
        ref={touchRef}
        style={{ position: "absolute", inset: 0, touchAction: "none" }}
      />
      <div
        ref={markRef}
        style={{
          position: "absolute",
          width: 30,
          height: 30,
          borderRadius: 15,
          border: "2px solid rgba(255, 255, 255, 0.95)",
          background: "rgba(255, 255, 255, 0.2)",
          boxShadow: "0 0 0 1px rgba(0, 0, 0, 0.35)",
          boxSizing: "border-box",
          transform: "translate(-50%, -50%)",
          opacity: 0,
          pointerEvents: "none",
        }}
      />
    </div>
  )
}
