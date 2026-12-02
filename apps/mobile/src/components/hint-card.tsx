import { cn } from "heroui-native/utils"
import type { ReactNode } from "react"
import { Text } from "react-native"
import Animated, { FadeIn, FadeOut } from "react-native-reanimated"
import { PressableScale } from "@/components/ui/pressable-scale"

// Mobile's product hint: an inline card rather than web's anchored popover,
// so it never covers the keyboard or the thing it explains. No delay before
// it fades in: it takes its room at once, so a delay was an empty band
// above the composer on every chat opened.
export function HintCard({
  children,
  className,
  onDismiss,
}: {
  children: ReactNode
  className?: string
  onDismiss: () => void
}) {
  return (
    <Animated.View
      className={cn(
        "mb-two flex-row items-center gap-three rounded-lor-sm border border-border bg-surface px-three py-two",
        className
      )}
      entering={FadeIn.duration(200)}
      exiting={FadeOut.duration(150)}
    >
      <Text className="min-w-0 flex-1 text-[13px] leading-[18px] text-foreground">
        {children}
      </Text>
      <PressableScale
        accessibilityRole="button"
        feedback="dim"
        hitSlop={12}
        onPress={onDismiss}
      >
        <Text className="text-[13px] font-semibold text-accent">Got it</Text>
      </PressableScale>
    </Animated.View>
  )
}
