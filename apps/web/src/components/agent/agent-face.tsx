import { cn } from "@repo/ui/lib/utils"
import type { CreatureState } from "@repo/utils/bestiary"
import {
  type FacePose,
  type FaceRef,
  type FaceSpec,
  faceFrame,
  faceOf,
  restPose,
} from "@repo/utils/faces"
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react"

// The channel agents' faces, alive (reference/always-on-agents.md, decision
// 41). A face is 3D: solids defined in @repo/utils/faces, turned in space
// and drawn flat. Here it turns toward the pointer on a spring with its eyes
// a little ahead of its head, glances around and blinks when idle, looks
// about while its agent works, and bows its head to sleep, stirring awake
// while the pointer is near (LOR-179). The same definition draws the stills
// for Discord. The detailed pixel-art set this replaced is kept, unused, in
// components/agent/agent-creature.tsx.

// How far a face turns toward what it looks at, in radians.
const TURN = 0.8
const TILT = 0.45
// How far the eyes run ahead of the head, in the face's 24 box.
const GAZE: [number, number] = [0.7, 0.45]

// One driver for every face on the page. It runs frames only while
// something moves.
type Rig = {
  root: HTMLElement
  size: number
  rest: [number, number]
  // Where it holds its head asleep.
  bowed: [number, number]
  // Looks at the pointer from anywhere (the agent is waiting on the person).
  anywhere: boolean
  // Darts about on its own (the agent is working), unless a pointer
  // nearby has its attention.
  working: boolean
  // Where a working face looks, and until when.
  scan: [number, number]
  scanUntil: number
  // Sleeps until the pointer comes near (the agent has nothing to do).
  asleep: boolean
  yaw: number
  pitch: number
  vy: number
  vp: number
  // Its eyes: 1 open, 0 awake to 1 asleep, and their lead over the head.
  lids: number
  sleep: number
  gaze: [number, number]
  // The pointer has its attention.
  attending: boolean
  // A woken face stays up until then, after the pointer leaves it.
  awakeUntil: number
  glance: [number, number] | null
  glanceUntil: number
  nextGlance: number
  nextBlink: number
  blinkUntil: number
  blinks: number
  // When it next needs a frame though nothing is moving; 0 for never.
  wakeAt: number
  shown: Required<Pick<FacePose, "yaw" | "pitch" | "lids" | "sleep" | "gaze">>
  show: (pose: FacePose) => void
}

const rigs = new Set<Rig>()
const pointer = { x: 0, y: 0, at: Number.NEGATIVE_INFINITY, here: false }
let raf = 0
let last = 0
let clock: ReturnType<typeof setInterval> | undefined

// Turning to look. Sinking into sleep is slower and has no bounce.
const ALERT = { stiffness: 110, damping: 15 }
const DROWSY = { stiffness: 40, damping: 12.6 }
// The pointer holds a face's attention this long after it stops moving.
const ATTENTION_MS = 3_500
// A woken face looks ahead this long before it nods off again.
const LINGER_MS = 1_200
const BLINK_MS = 90

function between(min: number, max: number) {
  return min + Math.random() * (max - min)
}

function clamp(value: number) {
  return Math.max(-1, Math.min(1, value))
}

// Eases a value toward its target, the same at any frame rate. `seconds`
// is how long it takes to cover about two thirds of the way.
function approach(value: number, target: number, dt: number, seconds: number) {
  return value + (target - value) * (1 - Math.exp(-dt / seconds))
}

function wakeBy(rig: Rig, time: number) {
  if (!rig.wakeAt || time < rig.wakeAt) rig.wakeAt = time
}

function blink(rig: Rig, now: number) {
  rig.blinkUntil = now + BLINK_MS
}

// Where the pointer has a face look, or null when it doesn't have its
// attention: it is too far off, or it has stopped moving for a while.
function attention(rig: Rig, now: number): [number, number] | null {
  if (!pointer.here) return null
  const stale = now - pointer.at > ATTENTION_MS
  // A pointer that stopped long ago can only still hold a face it had.
  if (stale && (rig.anywhere || !rig.attending)) return null
  const box = rig.root.getBoundingClientRect()
  const dx = pointer.x - (box.left + box.width / 2)
  const dy = pointer.y - (box.top + box.height / 2)
  if (!rig.anywhere) {
    const distance = Math.hypot(dx, dy)
    if (distance > Math.max(rig.size * 5, 140)) return null
    // Right beside it, it keeps looking for as long as the pointer stays.
    if (stale && distance > Math.max(rig.size * 1.5, 44)) return null
  }
  if (!stale) wakeBy(rig, pointer.at + ATTENTION_MS)
  // A pointer this far to the side has it fully turned. One that waits on
  // the person looks across the page, so it turns more gradually.
  const full = rig.anywhere ? 320 : Math.max(rig.size * 2.2, 60)
  return [clamp(dx / full) * TURN, -clamp(dy / full) * TILT]
}

function step(rig: Rig, now: number, dt: number) {
  rig.wakeAt = 0
  let target = rig.rest
  let spring = ALERT
  let awake = true
  const look = attention(rig, now)
  if (look) {
    target = look
    // Eyes often blink as they turn to something new.
    if (!rig.attending && !rig.asleep && Math.random() < 0.4) blink(rig, now)
    rig.attending = true
    rig.awakeUntil = now + LINGER_MS
    rig.glance = null
  } else {
    // Frames stop while a pointer rests beside it, so the linger starts
    // when the pointer leaves.
    if (rig.attending) rig.awakeUntil = now + LINGER_MS
    rig.attending = false
    if (rig.working) {
      // Darts from spot to spot, as eyes do over work.
      if (now >= rig.scanUntil) {
        rig.scan = [between(-0.55, 0.55), between(0, 0.16)]
        rig.scanUntil = now + between(500, 1_300)
      }
      target = rig.scan
      wakeBy(rig, rig.scanUntil)
    } else if (rig.asleep) {
      if (now < rig.awakeUntil) {
        wakeBy(rig, rig.awakeUntil)
      } else {
        target = rig.bowed
        spring = DROWSY
        awake = false
      }
    } else if (rig.glance && now < rig.glanceUntil) {
      target = rig.glance
      wakeBy(rig, rig.glanceUntil)
    } else {
      rig.glance = null
    }
  }

  const { stiffness, damping } = spring
  rig.vy += ((target[0] - rig.yaw) * stiffness - rig.vy * damping) * dt
  rig.vp += ((target[1] - rig.pitch) * stiffness - rig.vp * damping) * dt
  rig.yaw += rig.vy * dt
  rig.pitch += rig.vp * dt
  const turning =
    Math.abs(rig.vy) + Math.abs(rig.vp) > 0.01 ||
    Math.abs(target[0] - rig.yaw) + Math.abs(target[1] - rig.pitch) > 0.005

  const blinking = now < rig.blinkUntil
  if (!blinking && rig.blinks > 0 && now > rig.blinkUntil + 130) {
    rig.blinks -= 1
    blink(rig, now)
  }
  // Lids shut faster than they open, and waking is quicker than nodding off.
  const lids = blinking ? 0.1 : 1
  rig.lids = approach(rig.lids, lids, dt, lids < rig.lids ? 0.022 : 0.045)
  const sleep = awake ? 0 : 1
  rig.sleep = approach(rig.sleep, sleep, dt, awake ? 0.06 : 0.22)
  // The eyes get there first, and settle as the head catches up.
  const alert = 1 - rig.sleep
  const gazeX = clamp((target[0] - rig.yaw) / TURN) * GAZE[0] * alert
  const gazeY = -clamp((target[1] - rig.pitch) / TILT) * GAZE[1] * alert
  rig.gaze = [
    approach(rig.gaze[0], gazeX, dt, 0.05),
    approach(rig.gaze[1], gazeY, dt, 0.05),
  ]
  const easing =
    Math.abs(lids - rig.lids) > 0.01 ||
    Math.abs(sleep - rig.sleep) > 0.004 ||
    Math.abs(gazeX - rig.gaze[0]) + Math.abs(gazeY - rig.gaze[1]) > 0.01

  const { shown } = rig
  if (
    Math.abs(shown.yaw - rig.yaw) > 0.004 ||
    Math.abs(shown.pitch - rig.pitch) > 0.004 ||
    Math.abs(shown.lids - rig.lids) > 0.01 ||
    Math.abs(shown.sleep - rig.sleep) > 0.004 ||
    Math.abs(shown.gaze[0] - rig.gaze[0]) > 0.01 ||
    Math.abs(shown.gaze[1] - rig.gaze[1]) > 0.01
  ) {
    rig.shown = {
      yaw: rig.yaw,
      pitch: rig.pitch,
      lids: rig.lids,
      sleep: rig.sleep,
      gaze: rig.gaze,
    }
    rig.show(rig.shown)
  }
  return turning || easing || blinking || rig.blinks > 0
}

function frame(now: number) {
  const dt = Math.min(0.032, (now - last) / 1000)
  last = now
  let busy = false
  for (const rig of rigs) busy = step(rig, now, dt) || busy
  raf = busy ? requestAnimationFrame(frame) : 0
}

function wake() {
  if (raf) return
  last = performance.now()
  raf = requestAnimationFrame(frame)
}

function onPointerMove(event: PointerEvent) {
  // A finger is not a pointer to follow: a scroll would drag every gaze.
  if (event.pointerType === "touch") return
  pointer.x = event.clientX
  pointer.y = event.clientY
  pointer.at = performance.now()
  pointer.here = true
  wake()
}

// The pointer left the page: nothing to look at.
function onPointerLeave() {
  pointer.here = false
  wake()
}

// Blinks, glances and the ends of attention come due on a slow clock, which
// wakes the frames.
function onClock() {
  const now = performance.now()
  let due = false
  for (const rig of rigs) {
    if (now > rig.nextBlink) {
      rig.nextBlink = now + between(2_400, 6_500)
      if (rig.sleep < 0.5) {
        blink(rig, now)
        // Now and then a double blink.
        rig.blinks = Math.random() < 0.18 ? 1 : 0
        due = true
      }
    }
    if (now > rig.nextGlance) {
      rig.nextGlance = now + between(5_000, 14_000)
      if (!rig.asleep && !rig.working && !rig.attending) {
        rig.glance = [between(-0.55, 0.55), between(-0.2, 0.25)]
        rig.glanceUntil = now + between(800, 1_800)
        if (Math.random() < 0.35) blink(rig, now)
        due = true
      }
    }
    if (rig.wakeAt && now >= rig.wakeAt) due = true
  }
  if (due) wake()
}

function addRig(rig: Rig) {
  if (rigs.size === 0) {
    window.addEventListener("pointermove", onPointerMove, { passive: true })
    document.documentElement.addEventListener("pointerleave", onPointerLeave)
    clock = setInterval(onClock, 250)
  }
  rigs.add(rig)
  wake()
  return () => {
    rigs.delete(rig)
    if (rigs.size === 0) {
      window.removeEventListener("pointermove", onPointerMove)
      document.documentElement.removeEventListener(
        "pointerleave",
        onPointerLeave
      )
      clearInterval(clock)
    }
  }
}

// Reduced motion, followed while the page is open: a face stops turning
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

export const AgentFace = memo(function AgentFace({
  creature,
  face: custom,
  state = "idle",
  size = 48,
  still = false,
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
  className?: string
  label?: string
}) {
  const face = custom ?? faceOf(creature)
  const asleep = state === "asleep"
  const working = state === "working"
  const anywhere = state === "needs_you"
  const rootRef = useRef<HTMLSpanElement>(null)
  const reduced = useSyncExternalStore(
    onReducedMotionChange,
    prefersReducedMotion
  )
  const driven = !still && !reduced
  // The pop is for a change of state, not for arriving on the page or a
  // pose update.
  const [shownState, setShownState] = useState(state)
  const [popped, setPopped] = useState(false)
  if (shownState !== state) {
    setShownState(state)
    setPopped(true)
  }
  const [restYaw, restPitch] = face.rest
  const { yaw: bowedYaw, pitch: bowedPitch } = restPose(face, true)
  // Where the driver has it now; null while it holds its resting pose.
  const [turned, setTurned] = useState<FacePose | null>(null)
  const rigRef = useRef<Rig | null>(null)

  // One rig for as long as the face is driven, so a change of state carries
  // on from the pose it is in. The effect below keeps it in step.
  useEffect(() => {
    const root = rootRef.current
    if (!driven || !root) return
    const now = performance.now()
    const [yaw, pitch] = asleep ? [bowedYaw, bowedPitch] : [restYaw, restPitch]
    const sleep = asleep ? 1 : 0
    const rig: Rig = {
      root,
      size,
      rest: [restYaw, restPitch],
      bowed: [bowedYaw, bowedPitch],
      anywhere,
      working,
      asleep,
      yaw,
      pitch,
      vy: 0,
      vp: 0,
      lids: 1,
      sleep,
      gaze: [0, 0],
      attending: false,
      awakeUntil: 0,
      scan: [restYaw, restPitch],
      scanUntil: 0,
      glance: null,
      glanceUntil: 0,
      nextGlance: now + between(3_000, 12_000),
      nextBlink: now + between(800, 5_000),
      blinkUntil: 0,
      blinks: 0,
      wakeAt: 0,
      shown: { yaw, pitch, lids: 1, sleep, gaze: [0, 0] },
      show: setTurned,
    }
    rigRef.current = rig
    const remove = addRig(rig)
    return () => {
      remove()
      rigRef.current = null
      setTurned(null)
    }
  }, [driven])

  useEffect(() => {
    const rig = rigRef.current
    if (!rig) return
    rig.size = size
    rig.rest = [restYaw, restPitch]
    rig.bowed = [bowedYaw, bowedPitch]
    rig.anywhere = anywhere
    rig.working = working
    rig.asleep = asleep
    wake()
  }, [
    driven,
    size,
    restYaw,
    restPitch,
    bowedYaw,
    bowedPitch,
    anywhere,
    working,
    asleep,
  ])

  const { shapes, eyes, eyeFill } = faceFrame(
    face,
    (driven && turned) || restPose(face, asleep)
  )

  return (
    <span
      ref={rootRef}
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true })}
      className={cn("relative inline-block shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        className={cn(
          "block overflow-visible",
          !still && asleep && "face-breathe",
          !still && working && "face-bob"
        )}
      >
        {/* A change of state lands with a small squash and stretch. */}
        <g key={state} className={cn(!still && popped && "face-pop")}>
          {shapes.map((shape) =>
            shape.kind === "ellipse" ? (
              <ellipse
                key={shape.key}
                cx={shape.cx}
                cy={shape.cy}
                rx={shape.rx}
                ry={shape.ry}
                transform={`rotate(${shape.tilt} ${shape.cx} ${shape.cy})`}
                fill={shape.fill}
                stroke={shape.stroke}
                strokeWidth={shape.strokeWidth}
              />
            ) : shape.kind === "limb" ? (
              <g
                key={shape.key}
                fill={shape.fill}
                stroke={shape.stroke}
                strokeWidth={shape.strokeWidth}
                strokeLinejoin="round"
              >
                <circle cx={shape.ax} cy={shape.ay} r={shape.ar} />
                <circle cx={shape.bx} cy={shape.by} r={shape.br} />
                {shape.quad && <polygon points={shape.quad} />}
              </g>
            ) : (
              <polygon
                key={shape.key}
                points={shape.points}
                fill={shape.fill}
                stroke={shape.stroke ?? shape.fill}
                strokeWidth={shape.soft + (shape.strokeWidth ?? 0)}
                strokeLinejoin="round"
              />
            )
          )}
          <g fill={eyeFill}>
            {eyes.map((eye, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a face has two eyes, in order
              <rect key={index} {...eye} />
            ))}
          </g>
        </g>
        {state === "needs_you" && (
          <circle
            cx="19.6"
            cy="19.6"
            r="3.2"
            className={cn(
              "fill-warning stroke-background",
              !still && "face-alert"
            )}
            strokeWidth="1.4"
          />
        )}
      </svg>
    </span>
  )
})
