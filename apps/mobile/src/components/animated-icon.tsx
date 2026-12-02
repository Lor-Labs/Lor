import * as SplashScreen from "expo-splash-screen"
import { useEffect, useState } from "react"
import { useColorScheme, View } from "react-native"
import Animated, {
  Easing,
  FadeOut,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated"
import Svg, {
  Defs,
  G,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg"
import { useWorkspace } from "@/context/workspace-context"
import { useHomeReady } from "@/hooks/use-home-ready"
import {
  HUDDLE_BODY as BODY,
  HUDDLE_EYE as EYE,
  HUDDLE_GUYS,
  type HuddleGuyArt,
  HUDDLE_VIEW_BOX as VIEW_BOX,
} from "@/lib/lor-huddle"

// The animated splash (LOR-179). The native launch screen is a still of the
// huddle (splash-icon.png, 92 x 82 pt, app.json); this draws the same three
// in the same place and takes over: each hops and lands with a squash, they
// glance at one another and blink, and a beat later it fades, once the chat
// list has loaded underneath. Art and positions are brand/huddle.svg's
// (lib/lor-huddle.ts).

const WIDTH = 92
const HEIGHT = 82
type Guy = HuddleGuyArt & {
  // In points within the 92 x 82 box: where it stands (a squash holds its
  // feet still), the middle of its eyes (a blink closes about it), and how
  // far the eyes move to look at the others.
  feet: [number, number]
  eyeCenter: [number, number]
  look: [number, number]
}

const MOTION: Record<
  HuddleGuyArt["id"],
  Pick<Guy, "feet" | "eyeCenter" | "look">
> = {
  deep: { feet: [23.6, 45], eyeCenter: [22.7, 20.3], look: [1.3, 0.9] },
  mid: { feet: [58, 77], eyeCenter: [58.9, 37.5], look: [-1.8, -0.5] },
  pale: { feet: [24, 78.8], eyeCenter: [26.6, 55.4], look: [1, -0.8] },
}

const GUYS: Guy[] = HUDDLE_GUYS.map((guy) => ({ ...guy, ...MOTION[guy.id] }))

// One after another.
const HOP_EVERY_MS = 130
const HOP_MS = 170
const LOOK_AT_MS = 780
const BLINK_AT_MS = 960
// A beat after the blink, so it doesn't end on it.
const DONE_MS = 1_550
// While it waits on a slow network they keep blinking.
const IDLE_BLINK_MS = 2_200
const STILL_DONE_MS = 400
// It never holds the app back longer than this for a slow network.
const MAX_MS = 3_000

function HuddleGuy({
  guy,
  index,
  moving,
}: {
  guy: Guy
  index: number
  moving: boolean
}) {
  const lift = useSharedValue(0)
  const squash = useSharedValue(0)
  const look = useSharedValue(0)
  const lids = useSharedValue(1)

  useEffect(() => {
    if (!moving) return
    const start = 40 + index * HOP_EVERY_MS
    lift.value = withDelay(
      start,
      withSequence(
        withTiming(-13, {
          duration: HOP_MS,
          easing: Easing.out(Easing.quad),
        }),
        withTiming(0, { duration: HOP_MS, easing: Easing.in(Easing.quad) })
      )
    )
    squash.value = withDelay(
      start + HOP_MS * 2,
      withSequence(
        withTiming(1, { duration: 70 }),
        withSpring(0, { damping: 9, stiffness: 260 })
      )
    )
    look.value = withDelay(
      LOOK_AT_MS,
      withSequence(
        withTiming(1, { duration: 130, easing: Easing.out(Easing.cubic) }),
        withDelay(240, withTiming(0, { duration: 170 }))
      )
    )
    lids.value = withDelay(
      BLINK_AT_MS + index * 40,
      withRepeat(
        withSequence(
          withTiming(0.1, { duration: 70 }),
          withTiming(1, { duration: 110 }),
          withDelay(IDLE_BLINK_MS, withTiming(1, { duration: 0 }))
        ),
        -1
      )
    )
  }, [moving, index, lift, squash, look, lids])

  const body = useAnimatedStyle(() => ({
    transform: [
      { translateY: lift.value },
      { scaleX: 1 + squash.value * 0.09 },
      { scaleY: 1 - squash.value * 0.13 },
    ],
  }))
  const eyes = useAnimatedStyle(() => ({
    transform: [
      { translateX: look.value * guy.look[0] },
      { translateY: look.value * guy.look[1] },
      { scaleY: lids.value },
    ],
  }))

  return (
    <Animated.View
      style={[
        { position: "absolute", width: WIDTH, height: HEIGHT },
        { transformOrigin: [guy.feet[0], guy.feet[1], 0] },
        body,
      ]}
    >
      <Svg width={WIDTH} height={HEIGHT} viewBox={VIEW_BOX}>
        <Defs>
          <LinearGradient
            id={guy.id}
            x1={guy.from[0]}
            y1={guy.from[1]}
            x2={guy.to[0]}
            y2={guy.to[1]}
          >
            <Stop offset="0" stopColor={guy.colors[0]} />
            <Stop offset="1" stopColor={guy.colors[1]} />
          </LinearGradient>
        </Defs>
        <G transform={guy.transform}>
          <Path d={BODY} fill={`url(#${guy.id})`} />
        </G>
      </Svg>
      <Animated.View
        style={[
          { position: "absolute", width: WIDTH, height: HEIGHT },
          { transformOrigin: [guy.eyeCenter[0], guy.eyeCenter[1], 0] },
          eyes,
        ]}
      >
        <Svg width={WIDTH} height={HEIGHT} viewBox={VIEW_BOX}>
          <G transform={guy.transform} fill={EYE}>
            {guy.eyes.map((eye) => (
              <Rect key={eye.x} {...eye} />
            ))}
          </G>
        </Svg>
      </Animated.View>
    </Animated.View>
  )
}

// Mounted inside the workspace provider: it stays up until the animation is
// over and everything the home list draws has loaded (useHomeReady), so the
// app appears filled in rather than loading and shifting.
export function AnimatedSplashOverlay() {
  // Gone for good once it has lifted, and its readiness queries with it.
  const [done, setDone] = useState(false)
  if (done) return null
  return <SplashUntilReady onDone={() => setDone(true)} />
}

function SplashUntilReady({ onDone }: { onDone: () => void }) {
  const scheme = useColorScheme()
  const reduced = useReducedMotion()
  const { workspace, isLoading } = useWorkspace()
  const homeReady = useHomeReady(workspace)
  const loaded = !isLoading && homeReady
  const [played, setPlayed] = useState(false)
  const [late, setLate] = useState(false)

  useEffect(() => {
    void SplashScreen.hideAsync()
    const done = setTimeout(
      () => setPlayed(true),
      reduced ? STILL_DONE_MS : DONE_MS
    )
    const cap = setTimeout(() => setLate(true), MAX_MS)
    return () => {
      clearTimeout(done)
      clearTimeout(cap)
    }
  }, [reduced])

  const lifted = played && (loaded || late)
  useEffect(() => {
    if (lifted) onDone()
  }, [lifted, onDone])

  return (
    <Animated.View
      className="absolute inset-0 z-[1000] items-center justify-center"
      style={{ backgroundColor: scheme === "dark" ? "#0e0d0b" : "#fdfcf9" }}
      exiting={FadeOut.duration(180)}
    >
      <View style={{ width: WIDTH, height: HEIGHT }}>
        {GUYS.map((guy, index) => (
          <HuddleGuy key={guy.id} guy={guy} index={index} moving={!reduced} />
        ))}
      </View>
    </Animated.View>
  )
}
