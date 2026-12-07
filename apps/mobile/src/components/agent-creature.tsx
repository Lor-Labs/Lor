import type { CreatureState } from "@repo/utils/bestiary"
import {
  type ActId,
  actFor,
  advance,
  canRest,
  changeAct,
  type FaceNode,
  faceNodes,
  type Live,
  type MotionSpec,
  motionSpec,
  moveOnChange,
  newLive,
  nodesMarkup,
  playOnce,
  playOwnMove,
  rigidSpec,
  type WorkAct,
} from "@repo/utils/face-motion"
import {
  FACE_BOX,
  type FaceRef,
  type FaceSpec,
  faceColor,
  faceCreature,
} from "@repo/utils/faces"
import { useThemeColor } from "heroui-native/hooks"
import {
  type ComponentType,
  createElement,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  AccessibilityInfo,
  type GestureResponderEvent,
  View,
} from "react-native"
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated"
import Svg, { Circle, Ellipse, G, Path, Polygon } from "react-native-svg"

// The driver, as on web (apps/web agent-face.tsx) without a pointer: one
// loop for every face on the JS thread, since a pose is redrawn from the
// face's solids, capped at 30 frames a second. A face that stops changing
// rests until something wakes it (a blink, a new act, a press), so a screen
// of quiet faces runs no frames.
type Rig = {
  live: Live
  shown: string
  awake: boolean
  // Frames it has gone without changing.
  same: number
  show: (nodes: FaceNode[]) => void
}

const rigs = new Set<Rig>()
let raf = 0
let last = 0
let clock: ReturnType<typeof setInterval> | undefined

const FRAME_MS = 1000 / 30
// It rests after this many frames without a change.
const REST_AFTER = 15

// Timed by performance.now(), the same clock the acts are started on.
function frame() {
  const ms = performance.now()
  if (ms - last * 1000 < FRAME_MS - 2) {
    raf = requestAnimationFrame(frame)
    return
  }
  const now = ms / 1000
  // A slow frame still covers its real time (in small steps inside
  // `advance`), so an act keeps its speed on a slow phone.
  const dt = Math.min(0.25, Math.max(0, now - last))
  last = now
  let busy = false
  for (const rig of rigs) {
    if (!rig.awake) continue
    advance(rig.live, now, dt, null)
    const nodes = faceNodes(rig.live)
    const key = nodesMarkup(nodes)
    if (key !== rig.shown) {
      rig.shown = key
      rig.same = 0
      rig.show(nodes)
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

function wake(rig: Rig) {
  rig.awake = true
  rig.same = 0
  if (raf) return
  last = performance.now() / 1000
  raf = requestAnimationFrame(frame)
}

// A resting face still blinks: a slow clock wakes it when one is due.
function onClock() {
  const now = performance.now() / 1000
  for (const rig of rigs) {
    if (!rig.awake && now >= rig.live.nextBlink) wake(rig)
  }
}

function addRig(rig: Rig) {
  if (rigs.size === 0) clock = setInterval(onClock, 500)
  rigs.add(rig)
  wake(rig)
  return () => {
    rigs.delete(rig)
    if (rigs.size === 0) {
      clearInterval(clock)
      cancelAnimationFrame(raf)
      raf = 0
    }
  }
}

// Reanimated's useReducedMotion reads the setting once at startup; a face
// must stop as soon as Reduce Motion is switched on.
function useLiveReducedMotion() {
  const [reduced, setReduced] = useState(useReducedMotion())
  useEffect(() => {
    let live = true
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (live) setReduced(value)
    })
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced
    )
    return () => {
      live = false
      subscription.remove()
    }
  }, [])
  return reduced
}

// The face in its act's pose, never stepped: a list row, or reduced motion.
function fixedNodes(spec: MotionSpec, act: ActId) {
  const live = newLive(spec, act, 0)
  live.quiet = true
  live.still = true
  return faceNodes(live)
}

// The face's elements now, and the rig stepping it (null while fixed).
function useFace(
  spec: MotionSpec,
  act: ActId,
  quiet: boolean,
  fixed: boolean,
  once: { act: ActId; key: number } | null
) {
  const still = useMemo(
    () => (fixed ? fixedNodes(spec, act) : null),
    [fixed, spec, act]
  )
  const [moving, setMoving] = useState<FaceNode[] | null>(null)
  const rigRef = useRef<Rig | null>(null)

  // One rig per spec, made with the act and quiet of that moment: the
  // effects below keep it in step with them after that.
  useEffect(() => {
    if (fixed) return
    const live = newLive(spec, act, performance.now() / 1000)
    live.quiet = quiet
    const nodes = faceNodes(live)
    const rig: Rig = {
      live,
      shown: nodesMarkup(nodes),
      awake: true,
      same: 0,
      show: setMoving,
    }
    rigRef.current = rig
    setMoving(nodes)
    const remove = addRig(rig)
    return () => {
      remove()
      rigRef.current = null
      setMoving(null)
    }
  }, [spec, fixed])

  useEffect(() => {
    const rig = rigRef.current
    if (!rig) return
    changeAct(rig.live, act, performance.now() / 1000)
    wake(rig)
  }, [act])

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
    wake(rig)
  }, [quiet])

  // A tap plays its creature's own move; a finger that drags (a scroll
  // that began on the face) or rests doesn't.
  const touch = useRef<{ x: number; y: number; at: number } | null>(null)
  const onTouchStart = (event: GestureResponderEvent) => {
    const { pageX, pageY } = event.nativeEvent
    touch.current = { x: pageX, y: pageY, at: Date.now() }
  }
  const onTouchEnd = (event: GestureResponderEvent) => {
    const began = touch.current
    const rig = rigRef.current
    touch.current = null
    if (!began || !rig) return
    const { pageX, pageY } = event.nativeEvent
    if (Date.now() - began.at > 400) return
    if (Math.hypot(pageX - began.x, pageY - began.y) > 10) return
    playOwnMove(rig.live, performance.now() / 1000)
    wake(rig)
  }
  return {
    // Before a rig's first frame it holds its act's pose, so a face never
    // arrives empty.
    nodes: still ?? moving ?? fixedNodes(spec, act),
    onTouchStart,
    onTouchEnd,
  }
}

const TAGS: Record<FaceNode["tag"], ComponentType<Record<string, unknown>>> = {
  g: G as ComponentType<Record<string, unknown>>,
  ellipse: Ellipse as ComponentType<Record<string, unknown>>,
  circle: Circle as ComponentType<Record<string, unknown>>,
  polygon: Polygon as ComponentType<Record<string, unknown>>,
  path: Path as ComponentType<Record<string, unknown>>,
}

// SVG's attribute names (what a FaceNode carries) as react-native-svg's.
const PROPS: Record<string, string> = {
  "stroke-width": "strokeWidth",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-linecap": "strokeLinecap",
}

function elements(nodes: FaceNode[]): ReactNode[] {
  return nodes.map((node, index) => {
    const props: Record<string, unknown> = { key: index }
    for (const [name, value] of Object.entries(node.attrs)) {
      props[PROPS[name] ?? name] = value
    }
    return createElement(
      TAGS[node.tag],
      props,
      ...(node.children ? elements(node.children) : [])
    )
  })
}

// Room round a moving face for what leaves its box: a hop, a spin's arms.
// The drawing is this much larger than its slot, centred on it.
const ROOM = 8

// An agent's face, on the engine web draws with (@repo/utils/face-motion;
// reference/always-on-agents.md, decision 41). Unless `still`, it holds a
// pose that reads as its agent's state and blinks; a change of state plays
// once (it wakes, it is done, it failed), and a tap plays its creature's
// own move. With `perform` it acts out what its agent is doing: the one
// place on a screen that does. Lists pass `still`: a row seen all day
// shouldn't move for decoration.
export const AgentCreature = memo(function AgentCreature({
  creature,
  face: custom,
  state = "idle",
  size,
  still = false,
  perform = false,
  work,
  steps = 0,
  failed = false,
}: {
  // The agent's creature, in its colour (agentCreature in use-agents).
  creature: FaceRef
  // A face that isn't one of the built-in creatures' (a team's own, later).
  face?: FaceSpec
  state?: CreatureState
  size: number
  still?: boolean
  // The one place that performs what the agent is doing. Everywhere else a
  // face holds its state's pose.
  perform?: boolean
  // What the agent's turn is doing (typing:update `work`): the act the
  // performing face plays. Thinking until the worker says.
  work?: WorkAct | null
  // Tool calls the turn has finished: the face nods as each lands.
  steps?: number
  // Its turn failed (agent:working `failed`): it doesn't cheer.
  failed?: boolean
}) {
  const spec = useMemo(
    () =>
      custom
        ? rigidSpec(custom)
        : motionSpec(faceCreature(creature), faceColor(creature)),
    [custom, creature]
  )
  const needsYou = state === "needs_you"
  const reduced = useLiveReducedMotion()
  const fixed = still || reduced
  const [warning, background] = useThemeColor(["warning", "background"])

  // A change plays once, wherever the face is (moveOnChange). Not on
  // arriving.
  const [once, setOnce] = useState<{ act: ActId; key: number } | null>(null)
  const before = useRef({ state, failed, steps })
  useEffect(() => {
    const now = { state, failed, steps }
    const move = moveOnChange(before.current, now)
    before.current = now
    // Only the face that performs nods as a step lands, so one that starts
    // performing doesn't nod for the steps it was already shown.
    if (move && (move !== "step" || perform)) {
      setOnce((prev) => ({ act: move, key: (prev?.key ?? 0) + 1 }))
    }
  }, [state, failed, steps])

  const { nodes, onTouchStart, onTouchEnd } = useFace(
    spec,
    // A fixed face can't play the failure, so it holds the failed pose.
    fixed && failed ? "failed" : actFor(state, work),
    !perform && !needsYou,
    fixed,
    once
  )
  const drawn = useMemo(() => elements(nodes), [nodes])
  const unit = size / FACE_BOX
  // A fixed face stays in its box; a moving one gets room round it.
  const room = fixed ? 0 : ROOM

  const alert = useSharedValue(0)
  const pulses = needsYou && !fixed
  useEffect(() => {
    if (!pulses) return
    alert.value = withRepeat(
      withTiming(1, { duration: 600, easing: Easing.inOut(Easing.ease) }),
      -1,
      true
    )
    return () => {
      cancelAnimation(alert)
      alert.value = 0
    }
  }, [pulses, alert])
  const alertStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + alert.value * 0.18 }],
  }))

  return (
    // The tap is only watched, never claimed: the row or button the face
    // sits in still gets its press.
    <View
      onTouchEnd={onTouchEnd}
      onTouchStart={onTouchStart}
      style={{ height: size, width: size }}
    >
      <Svg
        height={(FACE_BOX + room * 2) * unit}
        pointerEvents="none"
        style={{ left: -room * unit, position: "absolute", top: -room * unit }}
        viewBox={`${-room} ${-room} ${FACE_BOX + room * 2} ${FACE_BOX + room * 2}`}
        width={(FACE_BOX + room * 2) * unit}
      >
        {drawn}
      </Svg>
      {needsYou ? (
        <Animated.View
          className="absolute rounded-full"
          style={[
            {
              backgroundColor: warning,
              borderColor: background,
              borderWidth: Math.max(1, unit * 1.2),
              bottom: 0,
              height: unit * 7.6,
              right: 0,
              width: unit * 7.6,
            },
            alertStyle,
          ]}
        />
      ) : null}
    </View>
  )
})
