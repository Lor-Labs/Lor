"use client"

import {
  type ActId,
  advance,
  canRest,
  draw,
  type FaceNode,
  faceNodes,
  type Live,
  motionSpec,
  newLive,
  playOnce,
  playOwnMove,
} from "@repo/utils/face-motion"
import {
  createElement,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import type { Agent } from "@/app/components/home/cast"

// The agents' faces moving on the marketing site, with the app's own engine
// (@repo/utils/face-motion; apps/web agent-face.tsx is the app's driver).
// One frame loop runs every face: one off screen or holding still is not
// stepped, a resting one is woken for its next blink, and a face looks at
// the pointer when it comes close. The server sends the act's first frame,
// so a face never arrives empty.

type Rig = {
  el: SVGSVGElement
  live: Live
  size: number
  shown: string
  seen: boolean
  awake: boolean
  same: number
  watched: boolean
  // Played once the first time the face is on screen.
  greet: ActId | null
}

const ALERT = "fill-warning stroke-background face-alert"
const REST_AFTER = 30

const rigs = new Set<Rig>()
const byElement = new Map<Element, Rig>()
const pointer = { x: 0, y: 0, here: false, movedAt: 0 }
let raf = 0
let last = 0
let clock: ReturnType<typeof setInterval> | undefined
let watcher: IntersectionObserver | undefined

function lookAt(rig: Rig): [number, number] | null {
  if (!pointer.here) return null
  const box = rig.el.getBoundingClientRect()
  const dx = pointer.x - (box.left + box.width / 2)
  const dy = pointer.y - (box.top + box.height / 2)
  const anywhere = rig.live.act === "needs"
  if (!anywhere && Math.hypot(dx, dy) > Math.max(rig.size * 1.3, 40)) {
    return null
  }
  const full = anywhere ? 320 : Math.max(rig.size * 0.9, 28)
  const clamp = (value: number) => Math.max(-1, Math.min(1, value))
  return [clamp(dx / full), clamp(dy / full)]
}

function frame(ms: number) {
  const now = ms / 1000
  const dt = Math.min(0.25, Math.max(0, now - last))
  last = now
  const moving = now - pointer.movedAt < 0.2
  const looks = new Map<Rig, [number, number] | null>()
  for (const rig of rigs) {
    if (!rig.seen || !(rig.awake || moving)) continue
    const look = lookAt(rig)
    looks.set(rig, look)
    if (look || rig.watched) rig.awake = true
    rig.watched = look !== null
  }
  let busy = moving
  for (const rig of rigs) {
    if (!rig.seen || !rig.awake) continue
    advance(rig.live, now, dt, looks.get(rig) ?? null)
    const svg = draw(rig.live, ALERT)
    if (svg !== rig.shown) {
      rig.el.innerHTML = svg
      rig.shown = svg
      rig.same = 0
    } else {
      rig.same += 1
      if (rig.same > REST_AFTER && canRest(rig.live, now)) {
        rig.awake = false
        continue
      }
    }
    busy = true
  }
  raf = busy ? requestAnimationFrame(frame) : 0
}

function run() {
  if (raf) return
  last = performance.now() / 1000
  raf = requestAnimationFrame(frame)
}

function wake(rig: Rig) {
  rig.awake = true
  rig.same = 0
  run()
}

function onPointerMove(event: PointerEvent) {
  if (event.pointerType === "touch") return
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.here = true
  pointer.movedAt = performance.now() / 1000
  run()
}

function onPointerLeave() {
  pointer.here = false
  for (const rig of rigs) if (rig.watched) wake(rig)
}

function onClock() {
  const now = performance.now() / 1000
  for (const rig of rigs) {
    if (rig.seen && !rig.awake && now >= rig.live.nextBlink) wake(rig)
  }
}

function addRig(rig: Rig) {
  watcher ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const found = byElement.get(entry.target)
        if (!found) continue
        found.seen = entry.isIntersecting
        if (!found.seen) continue
        if (found.greet) {
          playOnce(found.live, found.greet, performance.now() / 1000)
          found.greet = null
        }
        wake(found)
      }
    },
    { rootMargin: "0px 0px -12% 0px" }
  )
  if (rigs.size === 0) {
    window.addEventListener("pointermove", onPointerMove, { passive: true })
    document.documentElement.addEventListener("pointerleave", onPointerLeave)
    clock = setInterval(onClock, 500)
  }
  rigs.add(rig)
  byElement.set(rig.el, rig)
  watcher.observe(rig.el)
  return () => {
    rigs.delete(rig)
    byElement.delete(rig.el)
    watcher?.unobserve(rig.el)
    if (rigs.size === 0) {
      window.removeEventListener("pointermove", onPointerMove)
      document.documentElement.removeEventListener(
        "pointerleave",
        onPointerLeave
      )
      clearInterval(clock)
      cancelAnimationFrame(raf)
      raf = 0
    }
  }
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

function onReducedMotionChange(notify: () => void) {
  const query = window.matchMedia(REDUCED_MOTION)
  query.addEventListener("change", notify)
  return () => query.removeEventListener("change", notify)
}

// SVG's attribute names as React's props (stroke-width → strokeWidth).
function renderNodes(nodes: FaceNode[]): ReactNode[] {
  return nodes.map(({ tag, attrs, children }, index) => {
    const props: Record<string, string | number> = { key: index }
    for (const [name, value] of Object.entries(attrs)) {
      props[
        name.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
      ] = value
    }
    return createElement(tag, props, children ? renderNodes(children) : null)
  })
}

export function LiveFace({
  agent,
  act = "idle",
  quiet = true,
  greet = null,
  size = 32,
  className = "",
}: {
  agent: Agent
  act?: ActId
  // Holds its act's pose and only follows a pointer that is very close.
  quiet?: boolean
  greet?: ActId | null
  size?: number
  className?: string
}) {
  const ref = useRef<SVGSVGElement>(null)
  const [moving, setMoving] = useState(false)
  const reduced = useSyncExternalStore(
    onReducedMotionChange,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false
  )
  const spec = useMemo(
    () => motionSpec(agent.creature, agent.color),
    [agent.creature, agent.color]
  )
  // The act's first frame draws the same on the server and in the browser:
  // newLive's random blink and phase don't reach it.
  const first = useMemo(
    () => renderNodes(faceNodes(newLive(spec, act, 0))),
    [spec, act]
  )

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || reduced) {
      if (el) el.innerHTML = ""
      setMoving(false)
      return
    }
    const live = newLive(spec, act, performance.now() / 1000)
    live.quiet = quiet
    const shown = draw(live, ALERT)
    el.innerHTML = shown
    setMoving(true)
    return addRig({
      el,
      live,
      size,
      shown,
      seen: false,
      awake: true,
      same: 0,
      watched: false,
      greet,
    })
  }, [spec, act, quiet, greet, size, reduced])

  return (
    // Decorative: the agent's name is always written beside its face.
    <span
      aria-hidden="true"
      className={`relative inline-block shrink-0 ${className}`}
      style={{ width: size, height: size }}
    >
      {moving ? null : (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width={size}
          height={size}
          className="absolute inset-0 overflow-visible"
        >
          {first}
          {act === "needs" ? (
            <circle
              cx="19.6"
              cy="19.6"
              r="3.2"
              strokeWidth="1.4"
              className="fill-warning stroke-background"
            />
          ) : null}
        </svg>
      )}
      <svg
        ref={ref}
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        className="absolute inset-0 overflow-visible"
        // On press: the shapes are redrawn every frame, so no click follows.
        onPointerDown={(event) => {
          const rig = ref.current ? byElement.get(ref.current) : undefined
          if (!rig || event.button !== 0) return
          playOwnMove(rig.live, performance.now() / 1000)
          wake(rig)
        }}
      />
    </span>
  )
}
