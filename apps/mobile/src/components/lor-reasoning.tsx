import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { useThemeColor } from "heroui-native/hooks"
import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import { PressableScale } from "@/components/ui/pressable-scale"
import { SCROLL_PRESS_DELAY_MS } from "@/lib/motion"

export function LorReasoning({
  text,
  active,
}: {
  text: string
  active: boolean
}) {
  const muted = useThemeColor("muted")
  const [isOpen, setIsOpen] = useState(active)

  useEffect(() => {
    if (!active) setIsOpen(false)
  }, [active])

  return (
    <View className="mb-two">
      <PressableScale
        feedback="dim"
        unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
        accessibilityLabel={active ? "Thinking" : "Thought process"}
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        className="min-h-8 flex-row items-center gap-one self-start"
        onPress={() => setIsOpen((current) => !current)}
      >
        <HugeiconsIcon
          color={muted}
          icon={ArrowRight01Icon}
          size={13}
          style={{ transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }}
        />
        <Text className="text-xs italic text-muted">
          {active ? "Thinking…" : "Thought process"}
        </Text>
      </PressableScale>
      {isOpen ? (
        <View className="ml-one border-l-2 border-border pl-three">
          <Text className="text-xs leading-[18px] text-muted">{text}</Text>
        </View>
      ) : null}
    </View>
  )
}
