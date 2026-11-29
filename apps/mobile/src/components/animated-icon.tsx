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
import { useChats } from "@/hooks/use-chats"

// The animated splash (LOR-179). The native launch screen is a still of the
// huddle (splash-icon.png, 92 x 82 pt, app.json); this draws the same three
// in the same place and takes over: each hops and lands with a squash, they
// glance at one another and blink, and a beat later it fades, once the chat
// list has loaded underneath. Art and positions are brand/huddle.svg's.

const WIDTH = 92
const HEIGHT = 82
const VIEW_BOX = "60 0 920 820"
const EYE = "#07060f"
const BODY =
  "M100 0C100 15.1 99.7 34.8 99 45.4C98.4 56 97.4 58.4 96.1 63.6C94.8 68.8 93.2 72.8 91.2 76.6C89.2 80.4 86.9 83.6 84.1 86.4C81.3 89.3 78.2 91.7 74.5 93.7C70.8 95.8 66.9 97.5 61.9 98.8C56.8 100.2 54.5 101.1 44.2 101.8C33.9 102.5 14.7 102.8 0 102.8C-14.7 102.8 -33.9 102.5 -44.2 101.8C-54.5 101.1 -56.8 100.2 -61.9 98.8C-66.9 97.5 -70.8 95.8 -74.5 93.7C-78.2 91.7 -81.3 89.3 -84.1 86.4C-86.9 83.6 -89.2 80.4 -91.2 76.6C-93.2 72.8 -94.8 68.8 -96.1 63.6C-97.4 58.4 -98.4 56 -99 45.4C-99.7 34.8 -100 15.1 -100 0C-100 -15.1 -99.7 -34.8 -99 -45.4C-98.4 -56 -97.4 -58.4 -96.1 -63.6C-94.8 -68.8 -93.2 -72.8 -91.2 -76.6C-89.2 -80.4 -86.9 -83.6 -84.1 -86.4C-81.3 -89.3 -78.2 -91.7 -74.5 -93.7C-70.8 -95.8 -66.9 -97.5 -61.9 -98.8C-56.8 -100.2 -54.5 -101.1 -44.2 -101.8C-33.9 -102.5 -14.7 -102.8 0 -102.8C14.7 -102.8 33.9 -102.5 44.2 -101.8C54.5 -101.1 56.8 -100.2 61.9 -98.8C66.9 -97.5 70.8 -95.8 74.5 -93.7C78.2 -91.7 81.3 -89.3 84.1 -86.4C86.9 -83.6 89.2 -80.4 91.2 -76.6C93.2 -72.8 94.8 -68.8 96.1 -63.6C97.4 -58.4 98.4 -56 99 -45.4C99.7 -34.8 100 -15.1 100 0Z"

type Guy = {
  id: string
  transform: string
  // Gradient: its direction and two colours.
  from: [string, string]
  to: [string, string]
  colors: [string, string]
  eyes: { x: number; y: number; width: number; height: number; rx: number }[]
  // In points within the 92 x 82 box: where it stands (a squash holds its
  // feet still), the middle of its eyes (a blink closes about it), and how
  // far the eyes move to look at the others.
  feet: [number, number]
  eyeCenter: [number, number]
  look: [number, number]
}

// Back to front, as the huddle is drawn.
const GUYS: Guy[] = [
  {
    id: "deep",
    transform: "translate(296 236) rotate(-16) scale(2.14)",
    from: ["0.1", "0"],
    to: ["0.9", "1"],
    colors: ["#3a12bd", "#9f7ff8"],
    eyes: [
      { x: -44.4, y: -44.9, width: 30.8, height: 57.9, rx: 15.4 },
      { x: 15, y: -42.1, width: 28, height: 54.2, rx: 14 },
    ],
    feet: [23.6, 45],
    eyeCenter: [22.7, 20.3],
    look: [1.3, 0.9],
  },
  {
    id: "mid",
    transform: "translate(640 470) rotate(-10) scale(3)",
    from: ["0.1", "0"],
    to: ["0.9", "1"],
    colors: ["#bea4ff", "#6431ee"],
    eyes: [
      { x: -37.3, y: -62.3, width: 30.7, height: 63.3, rx: 15.3 },
      { x: 27, y: -59.7, width: 27.3, height: 58, rx: 13.7 },
    ],
    feet: [58, 77],
    eyeCenter: [58.9, 37.5],
    look: [-1.8, -0.5],
  },
  {
    id: "pale",
    transform: "translate(300 600) rotate(10) scale(1.88)",
    from: ["0.9", "0"],
    to: ["0.1", "1"],
    colors: ["#f4ebff", "#bb97f5"],
    eyes: [
      { x: -35.1, y: -56.4, width: 29.8, height: 57.4, rx: 14.9 },
      { x: 20.7, y: -56.9, width: 33, height: 60.6, rx: 16.5 },
    ],
    feet: [24, 78.8],
    eyeCenter: [26.6, 55.4],
    look: [1, -0.8],
  },
]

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
// over and the home screen's chat list has loaded, so the app appears
// filled in rather than loading.
export function AnimatedSplashOverlay() {
  const scheme = useColorScheme()
  const reduced = useReducedMotion()
  const { workspace, isLoading } = useWorkspace()
  // The same query the chat list reads, so this is its first fetch.
  const chats = useChats(workspace?.slug)
  const loaded = !isLoading && (!workspace || !chats.isPending)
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

  if (played && (loaded || late)) return null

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
