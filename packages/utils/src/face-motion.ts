import type { CreatureId, CreatureState } from "./bestiary"
import {
  darkEyesOn,
  FACES,
  type FacePart,
  type FaceSpec,
  faceFrame,
  tintFace,
  type V3,
} from "./faces"

// How an agent's face moves (LOR-179, built 2026-12-07; the web app's
// agent-face.tsx drives it). On top of the solids in ./faces: acts (a pose
// script per thing an agent does), eye shapes, roll and squash, soft parts
// (strands: tentacles, an antenna, a hem) that swing behind the body, and
// each creature's own move. No DOM here: `advance` steps a face, `draw`
// gives its SVG and `faceNodes` the same as elements, which is how the
// phone app draws it. The lab is /prototype/alive.

export type EyeShape =
  | "pill"
  | "wide"
  | "dot"
  | "squint"
  | "half"
  | "set"
  | "worried"
  | "happy"
  | "shut"

// An eye shape as numbers, so one shape eases into the next. `w` and `h`
// scale the face's eye, `slant` tips the tops outward (degrees), `flat`
// squares off the top (a lowered lid), `smile` draws it as an arc.
type EyeLook = {
  w: number
  h: number
  slant: number
  flat: number
  smile: number
}

const EYES: Record<EyeShape, EyeLook> = {
  pill: { w: 1, h: 1, slant: 0, flat: 0, smile: 0 },
  wide: { w: 1.25, h: 1.16, slant: 0, flat: 0, smile: 0 },
  dot: { w: 1.05, h: 0.52, slant: 0, flat: 0, smile: 0 },
  squint: { w: 1.5, h: 0.26, slant: 0, flat: 0, smile: 0 },
  half: { w: 1, h: 0.55, slant: 0, flat: 1, smile: 0 },
  set: { w: 1, h: 0.9, slant: 16, flat: 0, smile: 0 },
  worried: { w: 1, h: 0.9, slant: -16, flat: 0, smile: 0 },
  happy: { w: 1.2, h: 0.5, slant: 0, flat: 0, smile: 1 },
  shut: { w: 1.4, h: 0.18, slant: 0, flat: 0, smile: 0 },
}

// Radians for yaw and pitch, degrees for roll, `lift` in the 24 box (up).
// `flare` throws the soft parts straight out (0 to 1, a spin's pull) and
// `fade` thins the whole face toward see-through (0 solid to 1 gone).
export type Pose = {
  yaw: number
  pitch: number
  roll: number
  sx: number
  sy: number
  lift: number
  flare: number
  fade: number
  gx: number
  gy: number
  eye: EyeShape
}

const REST: Pose = {
  yaw: 0,
  pitch: 0,
  roll: 0,
  sx: 1,
  sy: 1,
  lift: 0,
  flare: 0,
  fade: 0,
  gx: 0,
  gy: 0,
  eye: "pill",
}

// A key changes only what it names and holds until the next one. `glide`
// moves there steadily from the key before (a flip), instead of jumping
// and letting the springs catch up.
type Key = Partial<Pose> & { at: number; glide?: boolean }

type Act = {
  keys: Key[]
  length: number
  loop?: boolean
  // Stays on its last key (waiting on a person).
  hold?: boolean
  // Mirrored for a creature that rests facing the other way.
  faced?: boolean
}

// "special" is each creature's own move; the rest are the same for all.
export type ActId =
  | "idle"
  | "asleep"
  | "wakes"
  | "thinking"
  | "reading"
  | "writing"
  | "computer"
  | "step"
  | "special"
  | "needs"
  | "done"
  | "failed"

type SharedAct = Exclude<ActId, "special">

// The acts that say what kind of work a turn is doing: the worker names one
// on its typing signal (AgentWork in @repo/realtime-types).
export type WorkAct = Extract<
  ActId,
  "thinking" | "reading" | "writing" | "computer"
>

const STATE_ACT: Record<CreatureState, ActId> = {
  asleep: "asleep",
  idle: "idle",
  working: "thinking",
  needs_you: "needs",
}

// The act a face is in for its agent's state: working, the kind of work
// the worker last named, thinking until it has.
export function actFor(state: CreatureState, work?: WorkAct | null): ActId {
  return state === "working" ? (work ?? "thinking") : STATE_ACT[state]
}

// What a face is told about its agent: its state, whether its turn just
// failed, and how many tool calls the turn has finished.
export type FaceNow = { state: CreatureState; failed: boolean; steps: number }

// The act a change plays once, wherever the face is: it wakes when its
// agent starts work, flips when the work is done, sags when it failed and
// nods as a step lands.
export function moveOnChange(from: FaceNow, now: FaceNow): ActId | null {
  if (now.failed && !from.failed) return "failed"
  if (
    now.state === "working" &&
    (from.state === "asleep" || from.state === "idle")
  ) {
    return "wakes"
  }
  if (
    from.state === "working" &&
    now.state !== "working" &&
    now.state !== "needs_you"
  ) {
    return now.failed ? "failed" : "done"
  }
  return now.steps > from.steps ? "step" : null
}

const TURN = Math.PI * 2

export const ACTS: Record<SharedAct, Act> = {
  // At rest it faces a little to one side, level.
  idle: {
    loop: true,
    faced: true,
    length: 8,
    keys: [{ at: 0, yaw: 0.3, pitch: -0.06 }],
  },
  asleep: {
    loop: true,
    faced: true,
    length: 8,
    keys: [{ at: 0, yaw: 0.18, pitch: -0.26, eye: "shut", gy: 0.8 }],
  },
  wakes: {
    length: 1.2,
    keys: [
      { at: 0, yaw: 0.18, pitch: -0.26, eye: "shut", gy: 0.8 },
      { at: 0.22, pitch: -0.1, sx: 1.14, sy: 0.82, eye: "squint", gy: 0.2 },
      { at: 0.42, yaw: 0, pitch: 0, sx: 0.88, sy: 1.14, lift: 3, eye: "wide" },
      { at: 0.42, gy: 0 },
      { at: 0.66, sx: 1.1, sy: 0.88, lift: 0 },
      { at: 0.82, sx: 1, sy: 1, yaw: 0.15, eye: "pill" },
    ],
  },
  thinking: {
    loop: true,
    length: 3.2,
    keys: [
      { at: 0, yaw: -0.45, pitch: 0.15, roll: -9, eye: "squint", gx: -0.3 },
      { at: 0, gy: -0.5 },
      { at: 0.9, yaw: 0.45, roll: 9, gx: 0.3 },
      { at: 1.8, eye: "dot", gx: 0.4, gy: -0.7 },
      { at: 2.3, yaw: 0.1, pitch: -0.2, roll: 0, eye: "half", gx: 0, gy: 0.5 },
    ],
  },
  reading: {
    loop: true,
    length: 2.4,
    keys: [
      { at: 0, yaw: -0.6, pitch: -0.08, eye: "dot" },
      { at: 0.45, yaw: -0.2 },
      { at: 0.9, yaw: 0.25 },
      { at: 1.35, yaw: 0.6 },
      { at: 1.85, yaw: -0.5, pitch: -0.22, eye: "shut", gy: 0.5 },
      { at: 2, eye: "dot", gy: 0 },
    ],
  },
  writing: {
    loop: true,
    length: 4,
    keys: [
      { at: 0, yaw: 0.2, pitch: -0.3, eye: "half", gy: 0.6 },
      { at: 0.2, sx: 1.06, sy: 0.92 },
      { at: 0.4, sx: 1, sy: 1, yaw: 0.05, roll: 5 },
      { at: 0.6, sx: 1.06, sy: 0.92 },
      { at: 0.8, sx: 1, sy: 1, yaw: 0.2, roll: 0 },
      { at: 1, sx: 1.06, sy: 0.92 },
      { at: 1.2, sx: 1, sy: 1, yaw: 0.32, roll: -4 },
      { at: 1.4, sx: 1.06, sy: 0.92 },
      { at: 1.6, sx: 1, sy: 1, yaw: 0.2, roll: 0 },
      { at: 1.8, sx: 1.06, sy: 0.92 },
      { at: 2, sx: 1, sy: 1, yaw: 0.05, roll: 5 },
      { at: 2.2, sx: 1.06, sy: 0.92 },
      { at: 2.4, sx: 1, sy: 1, yaw: 0.2, roll: 0 },
      // A glance up from the page.
      { at: 3.1, yaw: 0.1, pitch: 0.1, eye: "pill", gy: -0.3 },
    ],
  },
  computer: {
    loop: true,
    length: 4.2,
    keys: [
      { at: 0, yaw: 0.9, pitch: 0, eye: "pill" },
      { at: 0.9, pitch: -0.15, roll: 10, eye: "half", gy: 0.5 },
      { at: 1.9, pitch: 0, roll: 4, eye: "squint", gy: 0 },
      // Peeks back at the person.
      { at: 2.8, yaw: 0.2, roll: 0, eye: "pill" },
      { at: 3.5, yaw: 0.9 },
    ],
  },
  // A step of work lands: one nod.
  step: {
    length: 0.7,
    keys: [
      { at: 0, yaw: 0.15, pitch: -0.42, sx: 1.04, sy: 0.94, eye: "shut" },
      { at: 0, gy: 0.5 },
      { at: 0.17, pitch: 0.14, sx: 0.98, sy: 1.04, lift: 1.2, eye: "pill" },
      { at: 0.17, gy: 0 },
      { at: 0.36, pitch: 0, sx: 1, sy: 1, lift: 0 },
    ],
  },
  needs: {
    hold: true,
    faced: true,
    length: 2,
    keys: [
      { at: 0, yaw: 0, pitch: 0, eye: "wide", sx: 1.12, sy: 0.86 },
      { at: 0.14, sx: 0.88, sy: 1.14, lift: 3 },
      { at: 0.36, sx: 1.12, sy: 0.86, lift: 0 },
      { at: 0.5, sx: 0.9, sy: 1.12, lift: 2.2 },
      { at: 0.7, sx: 1.1, sy: 0.9, lift: 0 },
      { at: 0.86, sx: 1, sy: 1, roll: 12, yaw: 0.3 },
      { at: 1.6, eye: "pill" },
    ],
  },
  // The turn finished: a coin flip, a soft landing, happy eyes.
  done: {
    length: 2,
    keys: [
      { at: 0, yaw: 0.2, sx: 1.14, sy: 0.82, eye: "squint" },
      { at: 0.14, sx: 0.92, sy: 1.1, lift: 3.2 },
      { at: 0.56, yaw: TURN + 0.15, glide: true, lift: 3.2 },
      { at: 0.62, lift: 0, sx: 1.12, sy: 0.86, eye: "happy" },
      { at: 0.8, sx: 1, sy: 1 },
    ],
  },
  failed: {
    length: 2,
    keys: [
      { at: 0, yaw: 0.1, roll: -12, eye: "worried" },
      { at: 0.1, roll: 12 },
      { at: 0.2, roll: -9 },
      { at: 0.3, roll: 6 },
      { at: 0.4, roll: 0, pitch: -0.15, sx: 1.1, sy: 0.88 },
      { at: 0.62, sx: 1, sy: 1, pitch: -0.25, eye: "half", gy: 0.6 },
    ],
  },
}

// Each creature's own move, thrown in now and then: the one thing only it
// does, made from what its shape is.
const SPECIAL: Partial<Record<CreatureId, Act>> & { lor: Act } = {
  // The little guy tips up onto one corner and spins there.
  lor: {
    length: 2.4,
    keys: [
      { at: 0, yaw: 0, sx: 1.08, sy: 0.9, eye: "set" },
      { at: 0.14, sx: 1, sy: 1, roll: 45, lift: 1.4 },
      { at: 0.3, eye: "wide" },
      { at: 1.3, yaw: TURN * 2, glide: true },
      { at: 1.42, roll: 0, lift: 0, sx: 1.1, sy: 0.88, eye: "happy" },
      { at: 1.6, sx: 1, sy: 1 },
    ],
  },
  // The ghost lifts off, goes see-through and drifts, then drops back in.
  ghost: {
    length: 2.8,
    keys: [
      { at: 0, yaw: 0, eye: "wide" },
      { at: 0.2, lift: 3, fade: 0.72, sx: 0.96, sy: 1.06, eye: "shut" },
      { at: 0.7, yaw: -0.5, roll: -8 },
      { at: 1.2, yaw: 0.5, roll: 8 },
      { at: 1.7, yaw: 0, roll: 0, fade: 0, lift: 0, sx: 1.08, sy: 0.92 },
      { at: 1.7, eye: "wide" },
      { at: 1.9, sx: 1, sy: 1, eye: "happy" },
    ],
  },
  // Clanker ticks side to side like a metronome, then pops.
  automaton: {
    length: 2.2,
    keys: [
      { at: 0, yaw: 0, roll: -16, sx: 1.04, sy: 0.96, eye: "wide" },
      { at: 0.24, roll: 16 },
      { at: 0.48, roll: -16 },
      { at: 0.72, roll: 16 },
      { at: 0.96, roll: 0, sx: 0.94, sy: 1.08, lift: 2, eye: "happy" },
      { at: 1.16, lift: 0, sx: 1.08, sy: 0.92 },
      { at: 1.32, sx: 1, sy: 1 },
    ],
  },
  // The kraken flips onto its head and spins there, its arms thrown
  // straight out above it like a rotor, then flips back onto them.
  kraken: {
    length: 3.2,
    keys: [
      { at: 0, yaw: 0, sx: 1.1, sy: 0.86, eye: "set" },
      { at: 0.14, sx: 0.96, sy: 1.06, lift: 3 },
      // Tipped a little toward the viewer, so the arms show as a wheel
      // and not one flat bar.
      { at: 0.44, roll: 180, pitch: 0.34, flare: 1, glide: true },
      { at: 0.5, eye: "wide" },
      { at: 1.8, yaw: TURN * 2, lift: 4, glide: true },
      { at: 2.1, roll: 360, pitch: 0, flare: 0, lift: 3, glide: true },
      { at: 2.2, lift: 0, sx: 1.12, sy: 0.86, eye: "happy" },
      { at: 2.4, sx: 1, sy: 1 },
    ],
  },
}

type Script = { at: number; glide: boolean; pose: Pose }[]

// An act's keys as whole poses.
function script(act: Act): Script {
  let pose = REST
  return act.keys.map(({ at, glide, ...change }) => {
    pose = { ...pose, ...change }
    return { at, glide: Boolean(glide), pose }
  })
}

const SCRIPTS = Object.fromEntries(
  Object.entries(ACTS).map(([id, act]) => [id, script(act)])
) as Record<SharedAct, Script>
const SPECIAL_SCRIPTS = {
  ...Object.fromEntries(
    Object.entries(SPECIAL).map(([id, act]) => [id, script(act)])
  ),
  lor: script(SPECIAL.lor),
} as Partial<Record<CreatureId, Script>> & { lor: Script }

// A creature with no move of its own (one no longer offered, a team's own
// face) borrows the little guy's.
function actOf(creature: CreatureId | null, id: ActId) {
  if (id !== "special") return ACTS[id]
  return (creature && SPECIAL[creature]) || SPECIAL.lor
}

function scriptOf(creature: CreatureId | null, id: ActId) {
  if (id !== "special") return SCRIPTS[id]
  return (creature && SPECIAL_SCRIPTS[creature]) || SPECIAL_SCRIPTS.lor
}

const CHANNELS = [
  "yaw",
  "pitch",
  "roll",
  "sx",
  "sy",
  "lift",
  "flare",
  "fade",
] as const
type Channel = (typeof CHANNELS)[number]

function sample(keys: Script, time: number): Pose {
  let index = 0
  while (index + 1 < keys.length && (keys[index + 1]?.at ?? 0) <= time) {
    index += 1
  }
  const key = keys[index]
  if (!key) return REST
  const next = keys[index + 1]
  if (!next?.glide || next.at <= key.at) return key.pose
  const along = Math.min(1, Math.max(0, (time - key.at) / (next.at - key.at)))
  const pose = { ...key.pose }
  for (const channel of CHANNELS) {
    pose[channel] += (next.pose[channel] - pose[channel]) * along
  }
  return pose
}

// What a face holds, still, where it isn't the one performing: a pose that
// reads as its state at a glance.
const BUSY: Pose = { ...REST, yaw: 0.3, pitch: -0.14, eye: "dot", gy: 0.3 }
const QUIET: Partial<Record<ActId, Pose>> = {
  wakes: BUSY,
  thinking: BUSY,
  reading: BUSY,
  writing: BUSY,
  computer: BUSY,
  step: BUSY,
  special: BUSY,
  needs: { ...REST, yaw: 0.3, roll: 12, eye: "wide" },
  failed: { ...REST, yaw: 0.1, pitch: -0.25, eye: "half", gy: 0.6 },
}

// Resting, asleep or just done, it holds that act's first pose.
function quietPose(act: ActId): Pose {
  return QUIET[act] ?? sample(SCRIPTS[act === "asleep" ? "asleep" : "idle"], 0)
}

// A soft part: a chain of bend points from where it joins the body to its
// tip. It is not posed: it follows the body with a lag that grows toward
// the tip, so it swings and settles on its own.
export type Strand = {
  // In the face's 24 box at rest, root first.
  points: V3[]
  r: [root: number, tip: number]
  // A ball on the tip (an antenna's).
  knob?: number
  // 0 limp (a tentacle) to 1 springy (an antenna).
  stiff: number
  // How far it curls on its own while the face performs, in radians.
  wave: number
  color?: string
  // Where its points go when a spin throws it straight out (`flare`).
  out?: V3[]
}

export type MotionSpec = {
  // Null for a face that isn't one of the built-in creatures'.
  creature: CreatureId | null
  // The parts that don't bend, and the eyes.
  face: FaceSpec
  strands: Strand[]
  eye: [width: number, height: number]
  // Which way it faces at rest.
  side: 1 | -1
}

export type KrakenTune = {
  // "dome" is the app's round head; "octopus" is the redrawn body.
  shape: "dome" | "octopus"
  // The octopus's proportions and eyes, when not the default.
  look?: OctopusLook
  legs: number
  bends: number
  stiff: number
  wave: number
}
export const KRAKEN_TUNE: KrakenTune = {
  shape: "octopus",
  legs: 7,
  bends: 4,
  stiff: 0.44,
  wave: 0.12,
}

type Limb = Extract<FacePart, { limb: [V3, V3] }>

function isLimb(part: FacePart | undefined): part is Limb {
  return Boolean(part && "limb" in part)
}

// A straight limb of the app's face, as a strand with `bends` segments.
function soften(
  limb: Limb,
  bends: number,
  stiff: number,
  wave: number,
  knob?: number
): Strand {
  const [from, to] = limb.limb
  const points = Array.from({ length: bends + 1 }, (_, index): V3 => {
    const along = index / bends
    return [
      from[0] + (to[0] - from[0]) * along,
      from[1] + (to[1] - from[1]) * along,
      from[2] + (to[2] - from[2]) * along,
    ]
  })
  return { points, r: limb.r, knob, stiff, wave, color: limb.color }
}

// The kraken as an octopus: a tall mantle set a little back, widening into
// a skirt the arms grow from. Where the eyes sit on the mantle (degrees
// round to the side and up), their size and their colour are what gives it
// its look.
export type OctopusLook = {
  mantle: { at: V3; r: V3 }
  skirt: { at: V3; r: V3 }
  eyeLon: number
  eyeLat: number
  eye: [width: number, height: number]
  // Dark eyes where the body's colour is bright enough to carry them.
  darkEyes: boolean
}
// The look picked on 2026-12-06 from four tried side by side: eyes wide
// and low on the mantle, white, over a skirt as wide as the head.
export const OCTOPUS: OctopusLook = {
  mantle: { at: [12, 8.8, -0.8], r: [6.2, 6.8, 6.4] },
  skirt: { at: [12, 14, 0.2], r: [5.6, 2.7, 5.4] },
  eyeLon: 24,
  eyeLat: -18,
  eye: [2.5, 5],
  darkEyes: false,
}

// A point on a ball's surface and the way it faces: degrees round to the
// side and up.
function onBall(centre: V3, r: V3, lon: number, lat: number) {
  const a = (lon * Math.PI) / 180
  const b = (lat * Math.PI) / 180
  const dir: V3 = [
    Math.sin(a) * Math.cos(b),
    -Math.sin(b),
    Math.cos(a) * Math.cos(b),
  ]
  const facing: V3 = [dir[0] / r[0], dir[1] / r[1], dir[2] / r[2]]
  const length = Math.hypot(...facing)
  return {
    at: [
      centre[0] + r[0] * dir[0],
      centre[1] + r[1] * dir[1],
      centre[2] + r[2] * dir[2],
    ] as V3,
    normal: [facing[0] / length, facing[1] / length, facing[2] / length] as V3,
  }
}

function octopus(face: FaceSpec, look: OctopusLook): FaceSpec {
  const { mantle, skirt } = look
  const left = onBall(mantle.at, mantle.r, -look.eyeLon, look.eyeLat)
  const right = onBall(mantle.at, mantle.r, look.eyeLon, look.eyeLat)
  return {
    ...face,
    parts: [
      { ball: mantle.at, r: mantle.r },
      { ball: skirt.at, r: skirt.r },
    ],
    eyes: {
      ...face.eyes,
      at: [left.at, right.at],
      normal: [left.normal, right.normal],
      dark: darkEyesOn(face.color, look.darkEyes),
    },
  }
}

// The kraken's tentacles, redrawn: a ring from under the body, each
// curling out to a thin tip, with `bends` joints. An octopus's spread wide
// from its skirt and lift at the tip; the dome's hang closer.
function tentacles(tune: KrakenTune): Strand[] {
  const { shape, legs, bends, stiff, wave } = tune
  const { skirt } = tune.look ?? OCTOPUS
  // An octopus's arms start just inside its skirt's rim.
  const root = skirt.r[0] - 1.2
  const step = 360 / legs
  // Turned so the ring is the same left and right and none hangs straight
  // down the middle of the face: an odd one out goes at the back.
  const first = legs % 2 === 1 ? 270 : legs % 4 === 0 ? step / 2 : 0
  const wide = shape === "octopus"
  return Array.from({ length: legs }, (_, index) => {
    const angle = ((first + step * index) * Math.PI) / 180
    const points = Array.from({ length: bends + 1 }, (_, joint): V3 => {
      const along = joint / bends
      const out = wide
        ? root + (8.8 - root) * (0.6 * along + 0.4 * along * along)
        : 3.4 + 1.4 * along + 2.8 * along * along
      const down = wide
        ? skirt.at[1] + 0.6 + 5.4 * Math.sin(along * 1.95)
        : 13.4 + 6.8 * (1 - (1 - along) ** 1.7)
      return [12 + out * Math.cos(angle), down, out * Math.sin(angle)]
    })
    return { points, r: wide ? [2.2, 0.9] : [2, 0.85], stiff, wave }
  })
}

// A strand pulled straight: out from the middle of the body, level, as
// long as it is. One that joins on the middle (an antenna) stays as it is.
function thrown(points: V3[]): V3[] {
  const root = points[0]
  if (!root) return points
  const dx = root[0] - 12
  const dz = root[2]
  const away = Math.hypot(dx, dz)
  if (away < 0.5) return points
  let length = 0
  return points.map((point, index): V3 => {
    const before = points[index - 1]
    if (before) {
      length += Math.hypot(
        point[0] - before[0],
        point[1] - before[1],
        point[2] - before[2]
      )
    }
    return [
      root[0] + (dx / away) * length,
      root[1] + 0.14 * length,
      root[2] + (dz / away) * length,
    ]
  })
}

// A built-in creature in a colour, ready to move.
export function motionSpec(
  creature: CreatureId,
  color: string,
  tune: KrakenTune = KRAKEN_TUNE
): MotionSpec {
  const spec = shape(creature, tintFace(FACES[creature], color), tune)
  return {
    ...spec,
    creature,
    strands: spec.strands.map((strand) => ({
      ...strand,
      out: thrown(strand.points),
    })),
  }
}

// A face that isn't a built-in creature's (a team's own): all rigid.
export function rigidSpec(face: FaceSpec): MotionSpec {
  return { ...shape(null, face, KRAKEN_TUNE), creature: null }
}

// Eyes are drawn larger than the still face's, so their shape reads at 16px.
function eyeSize(face: FaceSpec): [number, number] {
  if (face.eyes.fixed) return [2, 3.6]
  return [Math.max(2.5, face.eyes.size[0]), Math.max(5, face.eyes.size[1])]
}

function shape(
  creature: CreatureId | null,
  face: FaceSpec,
  tune: KrakenTune
): Omit<MotionSpec, "creature"> {
  const side = face.rest[0] < 0 ? -1 : 1
  const eye = eyeSize(face)
  if (creature === "kraken") {
    if (tune.shape !== "octopus") {
      return {
        face: { ...face, parts: face.parts.slice(0, 1) },
        strands: tentacles(tune),
        eye,
        side,
      }
    }
    const look = tune.look ?? OCTOPUS
    return {
      face: octopus(face, look),
      strands: tentacles(tune),
      eye: look.eye,
      side,
    }
  }
  if (creature === "ghost") {
    // Its hem: the lobes hang from the body and sway.
    return {
      face: { ...face, parts: face.parts.slice(0, 1) },
      strands: face.parts
        .slice(1)
        .filter(isLimb)
        .map((limb) =>
          soften(
            { ...limb, limb: [limb.limb[0], lower(limb.limb[1], 0.9)] },
            3,
            0.45,
            0.12
          )
        ),
      eye,
      side,
    }
  }
  if (creature === "automaton") {
    // Its antenna: parts 1 (the stalk) and 2 (the ball on it).
    const stalk = face.parts[1]
    return {
      face: {
        ...face,
        parts: face.parts.filter((_, index) => index !== 1 && index !== 2),
      },
      strands: isLimb(stalk) ? [soften(stalk, 3, 0.9, 0, 1.4)] : [],
      eye,
      side,
    }
  }
  return { face, strands: [], eye, side }
}

function lower([x, y, z]: V3, by: number): V3 {
  return [x, y + by, z]
}

type Point = [number, number]

// A face in motion: what the driver steps and draws each frame.
export type Live = {
  spec: MotionSpec
  act: ActId
  // When the act began, in seconds on the driver's clock.
  since: number
  // Holds its state's pose instead of performing the act.
  quiet: boolean
  // No motion of its own at all (reduced motion).
  still: boolean
  // Playing its own move because it was clicked: it performs even where it
  // is quiet, then goes back to the act it left.
  solo: ActId | null
  value: Record<Channel, number>
  speed: Record<Channel, number>
  eye: EyeLook
  gaze: Point
  strands: { at: Point[]; speed: Point[] }[]
  // How lively the strands are: 1 performing, 0 quiet.
  energy: number
  nextBlink: number
  blinkUntil: number
  phase: number
}

export function newLive(spec: MotionSpec, act: ActId, since: number): Live {
  const pose = quietPose(act)
  const side = spec.side
  const live: Live = {
    spec,
    act,
    since,
    quiet: false,
    still: false,
    solo: null,
    value: {
      yaw: pose.yaw * side,
      pitch: pose.pitch,
      roll: pose.roll * side,
      sx: 1,
      sy: 1,
      lift: 0,
      flare: 0,
      fade: 0,
    },
    speed: {
      yaw: 0,
      pitch: 0,
      roll: 0,
      sx: 0,
      sy: 0,
      lift: 0,
      flare: 0,
      fade: 0,
    },
    eye: { ...EYES[pose.eye] },
    gaze: [pose.gx * side, pose.gy],
    strands: [],
    energy: 0,
    nextBlink: since + 1 + Math.random() * 4,
    blinkUntil: 0,
    phase: Math.random() * 20,
  }
  // Its soft parts start hanging where they rest, so a face drawn once and
  // never stepped has them.
  swing(live, since, 0)
  return live
}

// A new act starts from where the face is: a flip or a spin that ended
// whole turns round counts as facing front again.
export function startAct(live: Live, act: ActId, since: number) {
  live.act = act
  live.since = since
  live.solo = null
  live.value.yaw -= TURN * Math.round(live.value.yaw / TURN)
  live.value.roll -= 360 * Math.round(live.value.roll / 360)
}

// The face's act changed (a new kind of work, a new state). A one-shot
// playing (a nod, a wake, its own move) isn't cut off: it goes back to the
// new act when it ends. A later playOnce (it is done) still replaces it.
export function changeAct(live: Live, act: ActId, since: number) {
  if (live.solo !== null) live.solo = act
  else startAct(live, act, since)
}

// Plays an act once, even where the face is quiet, then goes back to what
// it was doing: a change of state (it wakes, it is done).
export function playOnce(live: Live, act: ActId, now: number) {
  if (live.still) return
  const from = live.solo ?? live.act
  startAct(live, act, now)
  live.solo = from
}

// A press on the face plays its creature's own move. Presses during the
// move are ignored.
export function playOwnMove(live: Live, now: number) {
  if (live.act !== "special") playOnce(live, "special", now)
}

// Whether a face that has stopped changing can go unstepped until
// something wakes it (a pointer, a blink, a new act): it is holding a pose,
// with no key of its act still to come.
export function canRest(live: Live, now: number) {
  if (live.still || (live.quiet && live.solo === null)) return true
  const act = actOf(live.spec.creature, live.act)
  return Boolean(act.hold) && now - live.since > act.length
}

// Stiffness and damping per channel: turns settle, squash and roll bounce.
const SPRINGS: Record<Channel, [number, number]> = {
  yaw: [130, 15],
  pitch: [130, 15],
  roll: [300, 21],
  sx: [340, 17],
  sy: [340, 17],
  lift: [320, 23],
  flare: [150, 20],
  fade: [70, 15],
}

function approach(value: number, target: number, dt: number, seconds: number) {
  return value + (target - value) * (1 - Math.exp(-dt / seconds))
}

function turned(yaw: number, pitch: number, [px, py, pz]: V3): V3 {
  const x = px - 12
  const y = py - 13
  const cy = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  return [
    cy * x + sy * pz + 12,
    sp * sy * x + cp * y - sp * cy * pz + 13,
    -cp * sy * x + sp * y + cp * cy * pz,
  ]
}

// Where a point of the turned face lands once the body squashes, rolls and
// lifts: the same as the SVG transform the body is drawn with.
function landed(value: Record<Channel, number>, x: number, y: number): Point {
  const dx = (x - 12) * value.sx
  const dy = 20 + (y - 20) * value.sy - 13
  const angle = (value.roll * Math.PI) / 180
  return [
    12 + dx * Math.cos(angle) - dy * Math.sin(angle),
    13 + dx * Math.sin(angle) + dy * Math.cos(angle) - value.lift,
  ]
}

function swing(live: Live, now: number, dt: number) {
  const { value, spec } = live
  spec.strands.forEach((strand, index) => {
    const flare = Math.max(0, Math.min(1, value.flare))
    const rest = strand.points.map((point, joint) => {
      const out = strand.out?.[joint] ?? point
      const [x, y] = turned(value.yaw, value.pitch, [
        point[0] + (out[0] - point[0]) * flare,
        point[1] + (out[1] - point[1]) * flare,
        point[2] + (out[2] - point[2]) * flare,
      ])
      return landed(value, x, y)
    })
    let state = live.strands[index]
    if (!state || state.at.length !== rest.length) {
      state = {
        at: rest.map(([x, y]): Point => [x, y]),
        speed: rest.map((): Point => [0, 0]),
      }
      live.strands[index] = state
    }
    const base = 45 + 420 * strand.stiff ** 2
    const droop = 26 * (1 - strand.stiff) * (1 - flare)
    const limit = 0.5 + 0.9 * (1 - strand.stiff)
    const root = rest[0]
    const first = state.at[0]
    if (!root || !first) return
    first[0] = root[0]
    first[1] = root[1]
    for (let joint = 1; joint < rest.length; joint += 1) {
      const to = rest[joint]
      const from = rest[joint - 1]
      const at = state.at[joint]
      const parent = state.at[joint - 1]
      const speed = state.speed[joint]
      if (!to || !from || !at || !parent || !speed) continue
      // Firmer where it joins the body, limp at the tip: it holds its
      // shape near the root and the tip does the trailing.
      const stiffness = base * (1 + 2.2 * (1 - joint / (rest.length - 1)))
      const damping = 2 * (0.42 - 0.2 * strand.stiff) * Math.sqrt(stiffness)
      // Its own slow curl, a wave that runs from root to tip.
      const curl =
        strand.wave *
        (1 - flare) *
        live.energy *
        Math.sin(now * 2.4 + live.phase + index * 1.7 - joint * 0.9)
      const cos = Math.cos(curl)
      const sin = Math.sin(curl)
      const ox = to[0] - from[0]
      const oy = to[1] - from[1]
      const wantX = parent[0] + ox * cos - oy * sin
      const wantY = parent[1] + ox * sin + oy * cos
      speed[0] += ((wantX - at[0]) * stiffness - speed[0] * damping) * dt
      speed[1] +=
        ((wantY - at[1]) * stiffness - speed[1] * damping + droop) * dt
      at[0] += speed[0] * dt
      at[1] += speed[1] * dt
      // It bends but doesn't stretch.
      const length = Math.hypot(ox, oy)
      const dx = at[0] - parent[0]
      const dy = at[1] - parent[1]
      const reach = Math.hypot(dx, dy)
      if (reach > 1e-4) {
        at[0] = parent[0] + (dx / reach) * length
        at[1] = parent[1] + (dy / reach) * length
      }
      // A joint only bends so far, so a fast spin trails the strand behind
      // the body instead of folding it back through it.
      const wx = wantX - parent[0]
      const wy = wantY - parent[1]
      const bend = Math.atan2(wx * dy - wy * dx, wx * dx + wy * dy)
      if (Math.abs(bend) > limit) {
        const angle = Math.atan2(wy, wx) + Math.sign(bend) * limit
        at[0] = parent[0] + Math.cos(angle) * length
        at[1] = parent[1] + Math.sin(angle) * length
        speed[0] *= 0.6
        speed[1] *= 0.6
      }
      // Thrown out by a spin it is held on its line with no lag, so it is
      // straight to the tip; as the pull eases it falls back to swinging.
      if (flare > 0) {
        at[0] += (to[0] - at[0]) * flare
        at[1] += (to[1] - at[1]) * flare
        speed[0] *= 1 - flare
        speed[1] *= 1 - flare
      }
    }
  })
}

// One frame. `look` is where a pointer near enough has it look, each way
// from -1 to 1, or null.
export function advance(
  live: Live,
  now: number,
  frame: number,
  look: Point | null
) {
  const { creature } = live.spec
  let act = actOf(creature, live.act)
  let time = now - live.since
  if (!act.loop && !act.hold && time > act.length) {
    const back = live.solo ?? "idle"
    const next = actOf(creature, back)
    // Back in an act that holds (waiting on a person), it doesn't play
    // its way in again: it is already there.
    startAct(live, back, next.hold ? now - next.length : now)
    act = next
    time = now - live.since
  }
  if (act.loop) time %= act.length
  // Where it holds its state's pose instead of performing.
  const quiet = (live.quiet && live.solo === null) || live.still

  let want = quiet
    ? quietPose(live.act)
    : sample(scriptOf(creature, live.act), time)
  if (act.faced || quiet) {
    const { side } = live.spec
    want = {
      ...want,
      yaw: want.yaw * side,
      roll: want.roll * side,
      gx: want.gx * side,
    }
  }
  const heeds =
    quiet ||
    live.act === "idle" ||
    live.act === "asleep" ||
    (live.act === "needs" && time > 1)
  if (look && heeds && !live.still) {
    want = {
      ...want,
      yaw: look[0] * 0.8,
      pitch: -look[1] * 0.45,
      roll: look[0] * 7,
      gx: look[0] * 0.7,
      gy: look[1] * 0.45,
      eye: want.eye === "shut" ? "pill" : want.eye,
    }
  }
  const calm = live.act === "idle" || live.act === "asleep"
  const breath = quiet
    ? 0
    : Math.sin((now + live.phase) * 1.6) * (calm ? 0.028 : 0.01)
  const target: Record<Channel, number> = {
    yaw: want.yaw,
    pitch: want.pitch,
    roll: want.roll,
    sx: want.sx * (1 - breath * 0.5),
    sy: want.sy * (1 + breath),
    lift: want.lift,
    flare: want.flare,
    fade: want.fade,
  }

  // Not in the middle of a hop or a flip.
  if (!live.still && (act.loop || act.hold) && now > live.nextBlink) {
    live.blinkUntil = now + 0.11
    live.nextBlink = now + 4 + Math.random() * 3
  }
  const shape = EYES[want.eye]
  const blinking = now < live.blinkUntil && shape.smile === 0

  // Small steps keep the stiff springs stable on a slow frame.
  const steps = Math.max(1, Math.ceil(frame / 0.008))
  const dt = frame / steps
  for (let step = 0; step < steps; step += 1) {
    for (const channel of CHANNELS) {
      const [stiffness, damping] = SPRINGS[channel]
      live.speed[channel] +=
        ((target[channel] - live.value[channel]) * stiffness -
          live.speed[channel] * damping) *
        dt
      live.value[channel] += live.speed[channel] * dt
    }
    swing(live, now, dt)
  }

  const { eye } = live
  eye.w = approach(eye.w, shape.w, frame, 0.05)
  eye.h = approach(
    eye.h,
    blinking ? 0.1 : shape.h,
    frame,
    blinking ? 0.02 : 0.05
  )
  eye.slant = approach(eye.slant, shape.slant, frame, 0.06)
  eye.flat = approach(eye.flat, shape.flat, frame, 0.06)
  eye.smile = approach(eye.smile, shape.smile, frame, 0.05)
  live.gaze = [
    approach(live.gaze[0], want.gx, frame, 0.06),
    approach(live.gaze[1], want.gy, frame, 0.06),
  ]
  live.energy = approach(live.energy, quiet ? 0 : 1, frame, 0.4)
}

const n = (value: number) => Math.round(value * 100) / 100

// A strand as a filled shape: its bend points smoothed into a curve that
// thins toward the tip.
function tube(
  points: Point[],
  strand: Strand,
  paint: FaceNode["attrs"]
): FaceNode {
  const line: Point[] = []
  const pick = (index: number) =>
    points[Math.max(0, Math.min(points.length - 1, index))] ?? [0, 0]
  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = pick(index - 1)
    const b = pick(index)
    const c = pick(index + 1)
    const d = pick(index + 2)
    for (let part = 0; part < 4; part += 1) {
      const t = part / 4
      // Catmull-Rom through the bend points.
      const at = (axis: 0 | 1) =>
        0.5 *
        (2 * b[axis] +
          (c[axis] - a[axis]) * t +
          (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
          (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t)
      line.push([at(0), at(1)])
    }
  }
  line.push(pick(points.length - 1))
  const [rootRadius, tipRadius] = strand.r
  const left: string[] = []
  const right: string[] = []
  line.forEach((point, index) => {
    const before = line[Math.max(0, index - 1)] ?? point
    const after = line[Math.min(line.length - 1, index + 1)] ?? point
    const dx = after[0] - before[0]
    const dy = after[1] - before[1]
    const length = Math.hypot(dx, dy) || 1
    const radius =
      rootRadius + (tipRadius - rootRadius) * (index / (line.length - 1))
    const nx = (-dy / length) * radius
    const ny = (dx / length) * radius
    left.push(`${n(point[0] + nx)},${n(point[1] + ny)}`)
    right.unshift(`${n(point[0] - nx)},${n(point[1] - ny)}`)
  })
  const root = line[0] ?? [0, 0]
  const tip = line[line.length - 1] ?? [0, 0]
  return {
    tag: "g",
    attrs: paint,
    children: [
      { tag: "polygon", attrs: { points: [...left, ...right].join(" ") } },
      {
        tag: "circle",
        attrs: { cx: n(root[0]), cy: n(root[1]), r: rootRadius },
      },
      {
        tag: "circle",
        attrs: { cx: n(tip[0]), cy: n(tip[1]), r: strand.knob ?? tipRadius },
      },
    ],
  }
}

function eyePath(
  cx: number,
  cy: number,
  width: number,
  height: number,
  flat: number
) {
  const radius = Math.min(width, height) / 2
  const top = radius * (1 - flat)
  const x0 = cx - width / 2
  const x1 = cx + width / 2
  const y0 = cy - height / 2
  const y1 = cy + height / 2
  return (
    `M${n(x0 + top)} ${n(y0)}H${n(x1 - top)}A${n(top)} ${n(top)} 0 0 1 ${n(x1)} ${n(y0 + top)}` +
    `V${n(y1 - radius)}A${n(radius)} ${n(radius)} 0 0 1 ${n(x1 - radius)} ${n(y1)}` +
    `H${n(x0 + radius)}A${n(radius)} ${n(radius)} 0 0 1 ${n(x0)} ${n(y1 - radius)}` +
    `V${n(y0 + top)}A${n(top)} ${n(top)} 0 0 1 ${n(x0 + top)} ${n(y0)}Z`
  )
}

const OUTLINE: FaceNode["attrs"] = {
  fill: "#8b849b",
  stroke: "#8b849b",
  "stroke-width": 0.8,
}

// What a face is drawn with: SVG elements by name, with SVG's own attribute
// names. The web writes them as markup (`draw`); a phone maps them onto
// react-native-svg (apps/mobile agent-creature.tsx).
export type FaceNode = {
  tag: "g" | "ellipse" | "circle" | "polygon" | "path"
  attrs: Record<string, string | number>
  children?: FaceNode[]
}

// The elements as SVG markup: what the web draws, and what a phone compares
// to tell whether a face changed.
export function nodesMarkup(nodes: FaceNode[]): string {
  return nodes
    .map(({ tag, attrs, children }) => {
      const set = Object.entries(attrs)
        .map(([name, value]) => ` ${name}="${value}"`)
        .join("")
      return children
        ? `<${tag}${set}>${nodesMarkup(children)}</${tag}>`
        : `<${tag}${set}/>`
    })
    .join("")
}

// Whether the face carries the dot of one waiting on a person: it stays
// through its own move.
export function waitsOnPerson(live: Live) {
  return live.act === "needs" || live.solo === "needs"
}

// The face as the inside of a 24-box SVG. `alert` is the class of the dot
// a face waiting on a person carries (the app's amber, pulsing).
export function draw(live: Live, alert?: string): string {
  return (
    nodesMarkup(faceNodes(live)) +
    (waitsOnPerson(live)
      ? `<circle cx="19.6" cy="19.6" r="3.2" stroke-width="1.4" ${alert ? `class="${alert}"` : 'fill="#f5a524"'}/>`
      : "")
  )
}

// The face as elements in a 24 box, back to front, without the dot.
export function faceNodes(live: Live): FaceNode[] {
  const inner = paint(live)
  const fade = Math.max(0, Math.min(0.9, live.value.fade))
  return fade > 0.01
    ? [{ tag: "g", attrs: { opacity: n(1 - fade) }, children: inner }]
    : inner
}

function paint(live: Live): FaceNode[] {
  const { spec, value, eye } = live
  const frame = faceFrame(spec.face, {
    yaw: value.yaw,
    pitch: value.pitch,
    gaze: live.gaze,
  })
  // A pale body is outlined: every outline sits behind every fill.
  const outlined = (frame.shapes[0]?.key ?? 0) < 0
  const body = (outline: boolean) =>
    frame.shapes
      .filter((shape) => shape.key < 0 === outline)
      .map((shape): FaceNode => {
        const stroke: FaceNode["attrs"] = shape.stroke
          ? { stroke: shape.stroke, "stroke-width": shape.strokeWidth ?? 0 }
          : {}
        if (shape.kind === "ellipse") {
          return {
            tag: "ellipse",
            attrs: {
              cx: shape.cx,
              cy: shape.cy,
              rx: shape.rx,
              ry: shape.ry,
              fill: shape.fill,
              transform: `rotate(${shape.tilt} ${shape.cx} ${shape.cy})`,
              ...stroke,
            },
          }
        }
        if (shape.kind === "limb") {
          return {
            tag: "g",
            attrs: {
              fill: shape.fill,
              ...stroke,
              ...(shape.stroke ? { "stroke-linejoin": "round" } : {}),
            },
            children: [
              {
                tag: "circle",
                attrs: { cx: shape.ax, cy: shape.ay, r: shape.ar },
              },
              {
                tag: "circle",
                attrs: { cx: shape.bx, cy: shape.by, r: shape.br },
              },
              ...(shape.quad
                ? [{ tag: "polygon" as const, attrs: { points: shape.quad } }]
                : []),
            ],
          }
        }
        return {
          tag: "polygon",
          attrs: {
            points: shape.points,
            fill: shape.fill,
            stroke: shape.stroke ?? shape.fill,
            "stroke-width": n(shape.soft + (shape.strokeWidth ?? 0)),
            "stroke-linejoin": "round",
          },
        }
      })

  const [eyeWidth, eyeHeight] = spec.eye
  const eyes = frame.eyes.flatMap((seen, index): FaceNode[] => {
    if (seen.opacity <= 0.02) return []
    const cx = seen.x + seen.width / 2
    const cy = seen.y + seen.height / 2
    // How far the turn has thinned it.
    const thin = seen.width / spec.face.eyes.size[0]
    const width = eyeWidth * eye.w * thin
    const height = Math.max(0.5, eyeHeight * eye.h)
    // With one eye hidden by a turn, the one left is whichever it is.
    const which =
      frame.eyes.length === 2 ? (index === 0 ? -1 : 1) : Math.sign(cx - 12)
    const fade: FaceNode["attrs"] =
      seen.opacity < 1 ? { opacity: seen.opacity } : {}
    if (eye.smile > 0.5) {
      const half = width / 2
      return [
        {
          tag: "path",
          attrs: {
            d: `M${n(cx - half)} ${n(cy + 1)}Q${n(cx)} ${n(cy - 2.6)} ${n(cx + half)} ${n(cy + 1)}`,
            fill: "none",
            stroke: frame.eyeFill,
            "stroke-width": 1.3,
            "stroke-linecap": "round",
            ...fade,
          },
        },
      ]
    }
    // A lowered lid takes the top of the eye, so it sits lower.
    const drop = eye.flat * 0.22 * eyeHeight
    const tilt = which * eye.slant
    return [
      {
        tag: "path",
        attrs: {
          d: eyePath(cx, cy + drop, width, height, eye.flat),
          ...(tilt
            ? { transform: `rotate(${n(tilt)} ${n(cx)} ${n(cy + drop)})` }
            : {}),
          ...fade,
        },
      },
    ]
  })

  const strands = spec.strands.map((strand, index) => {
    const root = strand.points[0] ?? [12, 13, 0]
    return {
      strand,
      points: live.strands[index]?.at ?? [],
      // Behind the body when it joins on the far side.
      behind: turned(value.yaw, value.pitch, root)[2] < 0,
    }
  })
  const soft = (behind: boolean, outline: boolean) =>
    strands
      .filter((item) => item.behind === behind && item.points.length > 1)
      .map(({ strand, points }) =>
        tube(
          points,
          strand,
          outline ? OUTLINE : { fill: strand.color ?? spec.face.color }
        )
      )

  const moved =
    `translate(0 ${n(-value.lift)}) rotate(${n(value.roll)} 12 13) ` +
    `translate(12 20) scale(${n(value.sx)} ${n(value.sy)}) translate(-12 -20)`
  return [
    ...(outlined
      ? [
          ...soft(true, true),
          ...soft(false, true),
          {
            tag: "g" as const,
            attrs: { transform: moved },
            children: body(true),
          },
        ]
      : []),
    ...soft(true, false),
    { tag: "g", attrs: { transform: moved }, children: body(false) },
    ...soft(false, false),
    // The eyes go on last: a tentacle joins the head just under them.
    {
      tag: "g",
      attrs: { transform: moved, fill: frame.eyeFill },
      children: eyes,
    },
  ]
}
