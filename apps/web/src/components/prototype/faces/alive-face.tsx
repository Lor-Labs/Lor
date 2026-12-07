import { cn } from "@repo/ui/lib/utils"
import { memo, useEffect, useMemo, useRef } from "react"
import {
  type ActId,
  type AliveCreature,
  advance,
  aliveSpec,
  draw,
  type KrakenTune,
  type Live,
  newLive,
  playOwnMove,
  startAct,
} from "@/components/prototype/faces/alive"

// Dev-only: one livelier face (/prototype/alive). One driver steps every
// face on the page and writes each one's SVG when it changes. A click on a
// face plays its creature's own move.

type Rig = {
  el: SVGSVGElement
  live: Live
  size: number
  shown: string
  // On screen: a face scrolled out of view is not stepped or redrawn.
  seen: boolean
}

const rigs = new Set<Rig>()
const pointer = { x: 0, y: 0, here: false }
let raf = 0
let last = 0

// Where the pointer has a face look, each way from -1 to 1. A face waiting
// on a person watches it across the page; any other only when it is close.
function lookAt(rig: Rig): [number, number] | null {
  if (!pointer.here) return null
  const box = rig.el.getBoundingClientRect()
  const dx = pointer.x - (box.left + box.width / 2)
  const dy = pointer.y - (box.top + box.height / 2)
  const anywhere = rig.live.act === "needs"
  const near = Math.max(rig.size * 1.3, 40)
  if (!anywhere && Math.hypot(dx, dy) > near) return null
  const full = anywhere ? 320 : Math.max(rig.size * 0.9, 28)
  const clamp = (value: number) => Math.max(-1, Math.min(1, value))
  return [clamp(dx / full), clamp(dy / full)]
}

function frame(ms: number) {
  const now = ms / 1000
  // A slow frame still covers its real time (in small steps inside
  // `advance`), so an act keeps its speed on a machine that draws slowly.
  const dt = Math.min(0.25, Math.max(0, now - last))
  last = now
  for (const rig of rigs) {
    if (!rig.seen) continue
    advance(rig.live, now, dt, lookAt(rig))
    const svg = draw(rig.live)
    if (svg !== rig.shown) {
      rig.el.innerHTML = svg
      rig.shown = svg
    }
  }
  raf = requestAnimationFrame(frame)
}

function onPointerMove(event: PointerEvent) {
  if (event.pointerType === "touch") return
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.here = true
}

function onPointerLeave() {
  pointer.here = false
}

const byElement = new Map<Element, Rig>()
let watcher: IntersectionObserver | undefined

function addRig(rig: Rig) {
  watcher ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const seen = byElement.get(entry.target)
        if (seen) seen.seen = entry.isIntersecting
      }
    },
    { rootMargin: "80px" }
  )
  byElement.set(rig.el, rig)
  watcher.observe(rig.el)
  if (rigs.size === 0) {
    window.addEventListener("pointermove", onPointerMove, { passive: true })
    document.documentElement.addEventListener("pointerleave", onPointerLeave)
    last = performance.now() / 1000
    raf = requestAnimationFrame(frame)
  }
  rigs.add(rig)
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
      cancelAnimationFrame(raf)
    }
  }
}

export const AliveFace = memo(function AliveFace({
  creature,
  color,
  act,
  since,
  size = 48,
  quiet = false,
  tune,
  className,
}: {
  creature: AliveCreature
  color: string
  act: ActId
  // When the act began (performance.now()): faces given the same one move
  // together.
  since: number
  size?: number
  // Holds its state's pose and only follows a pointer that is very close.
  quiet?: boolean
  tune?: KrakenTune
  className?: string
}) {
  const ref = useRef<SVGSVGElement>(null)
  const rigRef = useRef<Rig | null>(null)
  const spec = useMemo(
    () => aliveSpec(creature, color, tune),
    [creature, color, tune]
  )

  // One rig per spec; the effects below keep it in step with the other props.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const live = newLive(spec, act, since / 1000)
    live.still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    live.quiet = quiet
    const rig: Rig = { el, live, size, shown: "", seen: true }
    rigRef.current = rig
    const remove = addRig(rig)
    return () => {
      remove()
      rigRef.current = null
    }
  }, [spec])

  useEffect(() => {
    const rig = rigRef.current
    if (rig) startAct(rig.live, act, since / 1000)
  }, [act, since])

  useEffect(() => {
    const rig = rigRef.current
    if (!rig) return
    rig.live.quiet = quiet
    rig.size = size
  }, [quiet, size])

  return (
    // Click to play its own move. A try-out: in the app the face sits in a button.
    <svg
      ref={ref}
      aria-hidden="true"
      // On press, not click: the face's shapes are redrawn every frame, so
      // the one pressed is gone by release and no click would follow.
      onPointerDown={(event) => {
        const rig = rigRef.current
        if (rig && event.button === 0) {
          playOwnMove(rig.live, performance.now() / 1000)
        }
      }}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={cn(
        "block shrink-0 cursor-pointer overflow-visible",
        className
      )}
    />
  )
})
