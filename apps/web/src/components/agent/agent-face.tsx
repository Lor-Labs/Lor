import { cn } from "@repo/ui/lib/utils"
import type { CreatureState } from "@repo/utils/bestiary"
import {
  type ActId,
  advance,
  canRest,
  draw,
  type Live,
  type MotionSpec,
  motionSpec,
  newLive,
  playOnce,
  playOwnMove,
  rigidSpec,
  startAct,
} from "@repo/utils/face-motion"
import {
  type FaceRef,
  type FaceSpec,
  faceColor,
  faceCreature,
} from "@repo/utils/faces"
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

// The agents' faces, alive (LOR-179; how they move is @repo/utils/face-motion,
// their solids @repo/utils/faces). A face holds a still pose that reads as
// its agent's state and looks at a pointer that comes close. One place
// performs what the agent is doing (`perform`: the working line); a change
// of state plays once everywhere (it wakes, it is done); a press on a face
// plays its creature's own move. The detailed pixel-art set this replaced
// is kept, unused, in components/agent/agent-creature.tsx.

type Rig = {
  el: SVGSVGElement
  live: Live
  size: number
  shown: string
  // On screen: a face scrolled out of view is not stepped or redrawn.
  seen: boolean
  // Being stepped. A face that stops changing rests until something wakes
  // it, so a page of still faces runs no frames.
  awake: boolean
  // Frames it has gone without changing.
  same: number
  // Had the pointer's attention on the last frame.
  watched: boolean
}

// The dot a face waiting on a person carries.
const ALERT = "fill-warning stroke-background face-alert"
// It rests after this many frames without a change.
const REST_AFTER = 30

const rigs = new Set<Rig>()
const byElement = new Map<Element, Rig>()
const pointer = { x: 0, y: 0, here: false, movedAt: 0 }
let raf = 0
let last = 0
let clock: ReturnType<typeof setInterval> | undefined
let watcher: IntersectionObserver | undefined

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
  // The pointer is only read against the faces while it moves, and every
  // read comes before any write, so no face forces a layout on the next.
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
  // A finger is not a pointer to follow: a scroll would drag every gaze.
  if (event.pointerType === "touch") return
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.here = true
  pointer.movedAt = performance.now() / 1000
  run()
}

// The pointer left the page: nothing to look at.
function onPointerLeave() {
  pointer.here = false
  for (const rig of rigs) if (rig.watched) wake(rig)
}

// A resting face still blinks: a slow clock wakes it when one is due.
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
        if (found.seen) wake(found)
      }
    },
    { rootMargin: "80px" }
  )
  if (rigs.size === 0) {
    window.addEventListener("pointermove", onPointerMove, { passive: true })
    document.documentElement.addEventListener("pointerleave", onPointerLeave)
    clock = setInterval(onClock, 500)
  }
  rigs.add(rig)
  byElement.set(rig.el, rig)
  watcher.observe(rig.el)
  wake(rig)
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

// Reduced motion, followed while the page is open: a face stops moving
// when the preference is switched on, not only on the next load.
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

function onReducedMotionChange(notify: () => void) {
  const query = window.matchMedia(REDUCED_MOTION)
  query.addEventListener("change", notify)
  return () => query.removeEventListener("change", notify)
}

function prefersReducedMotion() {
  return window.matchMedia(REDUCED_MOTION).matches
}

// A face playing an act. The app's faces go through `AgentFace`, which
// picks the act from the agent's state; the lab drives this directly.
export const ActedFace = memo(function ActedFace({
  spec,
  act,
  since,
  once,
  quiet = true,
  still = false,
  size = 48,
  className,
  label,
}: {
  spec: MotionSpec
  act: ActId
  // When the act began (performance.now()): faces given the same one move
  // together. Left out, it begins when the act changes.
  since?: number
  // An act to play once on top (a change of state); a new `key` plays it.
  once?: { act: ActId; key: number } | null
  // Holds its act's pose and only follows a pointer that is very close.
  quiet?: boolean
  still?: boolean
  size?: number
  className?: string
  label?: string
}) {
  const ref = useRef<SVGSVGElement>(null)
  const rigRef = useRef<Rig | null>(null)
  const reduced = useSyncExternalStore(
    onReducedMotionChange,
    prefersReducedMotion
  )
  const fixed = still || reduced

  // Drawn before the first paint, so a face never arrives empty. Fixed, it
  // is drawn once in its act's pose and never stepped. One rig per spec:
  // the effects below keep it in step with the other props.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const live = newLive(spec, act, (since ?? performance.now()) / 1000)
    live.quiet = quiet
    live.still = fixed
    const shown = draw(live, fixed ? undefined : ALERT)
    el.innerHTML = shown
    if (fixed) return
    const rig: Rig = {
      el,
      live,
      size,
      shown,
      seen: true,
      awake: true,
      same: 0,
      watched: false,
    }
    rigRef.current = rig
    const remove = addRig(rig)
    return () => {
      remove()
      rigRef.current = null
    }
  }, [spec, fixed, fixed ? act : null])

  useEffect(() => {
    const rig = rigRef.current
    if (!rig) return
    startAct(rig.live, act, (since ?? performance.now()) / 1000)
    wake(rig)
  }, [act, since])

  const onceKey = once?.key
  const onceAct = once?.act
  useEffect(() => {
    const rig = rigRef.current
    if (!rig || onceKey === undefined || !onceAct) return
    playOnce(rig.live, onceAct, performance.now() / 1000)
    wake(rig)
  }, [onceKey, onceAct])

  useEffect(() => {
    const rig = rigRef.current
    if (!rig) return
    rig.live.quiet = quiet
    rig.size = size
    wake(rig)
  }, [quiet, size])

  return (
    <span
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
      className={cn("relative inline-block shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <svg
        ref={ref}
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        className="block overflow-visible"
        // On press, not click: the face's shapes are redrawn every frame,
        // so the one pressed is gone by release and no click would follow.
        // The press is left to carry on to whatever the face sits in.
        onPointerDown={(event) => {
          const rig = rigRef.current
          if (!rig || event.button !== 0) return
          playOwnMove(rig.live, performance.now() / 1000)
          wake(rig)
        }}
      />
    </span>
  )
})

// How long the one face that performs spends on each act while its agent
// works. The app only knows that an agent is working, not at what, so the
// working line alternates the two acts that fit any work.
const WORKING: [ActId, number][] = [
  ["thinking", 6400],
  ["reading", 7200],
]

function useWorkingAct(on: boolean): ActId {
  const [turn, setTurn] = useState(0)
  const [act, ms] = WORKING[turn % WORKING.length] ?? ["thinking", 6400]
  useEffect(() => {
    if (!on) return
    const timer = setTimeout(() => setTurn((value) => value + 1), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return on ? act : "thinking"
}

const ACT_OF: Record<CreatureState, ActId> = {
  asleep: "asleep",
  idle: "idle",
  working: "thinking",
  needs_you: "needs",
}

export const AgentFace = memo(function AgentFace({
  creature,
  face: custom,
  state = "idle",
  size = 48,
  still = false,
  perform = false,
  className,
  label,
}: {
  // The agent's creature, in its colour (agentCreature in use-agents).
  creature: FaceRef
  // A face that isn't one of the built-in creatures' (a team's own, later).
  face?: FaceSpec
  state?: CreatureState
  size?: number
  still?: boolean
  // The one place that performs what the agent is doing (the working
  // line). Everywhere else a face holds its state's pose.
  perform?: boolean
  className?: string
  label?: string
}) {
  const spec = useMemo(
    () =>
      custom
        ? rigidSpec(custom)
        : motionSpec(faceCreature(creature), faceColor(creature)),
    [custom, creature]
  )
  const working = useWorkingAct(perform && !still && state === "working")
  const act = state === "working" ? working : ACT_OF[state]

  // A change of state plays once, wherever the face is: it wakes when its
  // agent starts work and flips when the work is done. Not on arriving.
  const [once, setOnce] = useState<{ act: ActId; key: number } | null>(null)
  const before = useRef(state)
  useEffect(() => {
    const from = before.current
    if (from === state) return
    before.current = state
    const move: ActId | null =
      state === "working" && from === "asleep"
        ? "wakes"
        : from === "working" && state !== "needs_you"
          ? "done"
          : null
    if (move) setOnce((last) => ({ act: move, key: (last?.key ?? 0) + 1 }))
  }, [state])

  return (
    <ActedFace
      spec={spec}
      act={act}
      once={once}
      // Waiting on a person, it watches the pointer from anywhere.
      quiet={!perform && state !== "needs_you"}
      still={still}
      size={size}
      className={className}
      label={label}
    />
  )
})
