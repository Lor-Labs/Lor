import type { ComputerViewerPointer } from "@repo/realtime-types"
import { useEffect, useState } from "react"
import { StyleSheet, Text, View } from "react-native"
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import Svg, { Path } from "react-native-svg"
import type { ScreenStage } from "@/components/computer/computer-screen"
import { useSocket } from "@/context/socket-context"
import { EASE_OUT } from "@/lib/motion"

// Named pointers on an agent's computer (Jacob, 2026-12-09), as on the web:
// where each other viewer's pointer is over the same screen, with their name.
// A phone only shows them; touches there are the screen's own input.

const COLORS = [
  "#7c5cff",
  "#e5484d",
  "#12a594",
  "#f76b15",
  "#3e63dd",
  "#d6409f",
]
const REST_MS = 4_000
const GONE_MS = 20_000
// The picture's own zoom transition (computer-screen.tsx), which the
// pointers follow.
const STAGE_MS = 200

function colorOf(userId: string): string {
  let sum = 0
  for (const char of userId) sum = (sum * 31 + char.charCodeAt(0)) >>> 0
  return COLORS[sum % COLORS.length] ?? "#7c5cff"
}

type Pointer = { name: string; x: number; y: number; at: number }

type Box = {
  x: SharedValue<number>
  y: SharedValue<number>
  width: SharedValue<number>
  height: SharedValue<number>
}

export function ViewerPointers({
  active,
  stage,
}: {
  active: boolean
  // The screen's picture as zoomed and panned; the whole overlay until known.
  stage: ScreenStage | null
}) {
  const socket = useSocket()
  const [pointers, setPointers] = useState<Map<string, Pointer>>(new Map())
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [now, setNow] = useState(() => Date.now())
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const width = useSharedValue(0)
  const height = useSharedValue(0)

  useEffect(() => {
    const next = stage ?? { x: 0, y: 0, ...size, animated: false }
    const to = (value: number) =>
      next.animated
        ? withTiming(value, { duration: STAGE_MS, easing: EASE_OUT })
        : value
    x.value = to(next.x)
    y.value = to(next.y)
    width.value = to(next.width)
    height.value = to(next.height)
  }, [stage, size, x, y, width, height])

  useEffect(() => {
    if (!socket) return
    const onPointer = (pointer: ComputerViewerPointer) => {
      setPointers((current) => {
        const next = new Map(current)
        if ("gone" in pointer) next.delete(pointer.userId)
        else {
          next.set(pointer.userId, {
            name: pointer.name,
            x: pointer.x,
            y: pointer.y,
            at: Date.now(),
          })
        }
        return next
      })
    }
    socket.on("computer:view:pointer", onPointer)
    return () => {
      socket.off("computer:view:pointer", onPointer)
    }
  }, [socket])

  useEffect(() => {
    if (!active) setPointers(new Map())
  }, [active])

  useEffect(() => {
    if (pointers.size === 0) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [pointers.size])

  if (!active) return null
  return (
    <View
      onLayout={(event) => setSize(event.nativeEvent.layout)}
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
    >
      {[...pointers.entries()].map(([userId, pointer]) => {
        const idle = now - pointer.at
        if (idle > GONE_MS) return null
        return (
          <PointerMark
            box={{ x, y, width, height }}
            color={colorOf(userId)}
            key={userId}
            pointer={pointer}
            resting={idle > REST_MS}
          />
        )
      })}
    </View>
  )
}

function PointerMark({
  box,
  color,
  pointer,
  resting,
}: {
  box: Box
  color: string
  pointer: Pointer
  resting: boolean
}) {
  const place = useAnimatedStyle(
    () => ({
      transform: [
        { translateX: box.x.value + pointer.x * box.width.value },
        { translateY: box.y.value + pointer.y * box.height.value },
      ],
    }),
    [pointer.x, pointer.y]
  )
  return (
    <Animated.View
      style={[styles.pointer, { opacity: resting ? 0.45 : 1 }, place]}
    >
      <Svg height={18} viewBox="0 0 18 20" width={16}>
        <Path
          d="M2 1.5v15.2l4.2-3.7 2.7 6 2.4-1.1-2.7-5.9h5.7z"
          fill={color}
          stroke="#fff"
          strokeLinejoin="round"
          strokeWidth={1.5}
        />
      </Svg>
      <Text
        numberOfLines={1}
        style={[styles.label, { backgroundColor: color }]}
      >
        {pointer.name}
      </Text>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  pointer: { left: 0, position: "absolute", top: 0 },
  label: {
    borderRadius: 999,
    color: "#fff",
    fontSize: 10,
    fontWeight: "600",
    left: 10,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 1,
    position: "absolute",
    top: 14,
  },
})
