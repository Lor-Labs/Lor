import { Spinner } from "heroui-native/spinner"
import { useEffect } from "react"
import { AccessibilityInfo, Platform, Text, View } from "react-native"
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated"
import { useConnectionLost } from "@/context/socket-context"
import { EASE_OUT } from "@/lib/motion"

const PILL_IN = FadeInUp.duration(220).easing(EASE_OUT)
const PILL_OUT = FadeOutUp.duration(160).easing(EASE_OUT)

// "Reconnecting…" over the top of a list while the realtime connection is
// down, for screens with no header line to say so (the Home tab): unread
// marks and session states may be stale until it returns. Floats over the
// list, so nothing shifts when it comes and goes.
export function ConnectionPill() {
  const lost = useConnectionLost()
  useEffect(() => {
    // Android reads the live region; iOS needs the announcement. Queued: a
    // routine status never cuts off what is being read.
    if (lost && Platform.OS === "ios") {
      AccessibilityInfo.announceForAccessibilityWithOptions("Reconnecting", {
        queue: true,
      })
    }
  }, [lost])

  if (!lost) return null
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      className="absolute inset-x-0 top-two items-center"
      entering={PILL_IN}
      exiting={PILL_OUT}
      pointerEvents="none"
    >
      <View className="min-h-8 flex-row items-center gap-two rounded-full border border-border bg-overlay px-three shadow-sm">
        <Spinner color="default" size="sm" />
        <Text className="text-[13px] font-medium text-foreground">
          Reconnecting…
        </Text>
      </View>
    </Animated.View>
  )
}
