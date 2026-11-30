import ArrowMoveDownRightIcon from "@hugeicons/core-free-icons/ArrowMoveDownRightIcon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { useThemeColor } from "heroui-native/hooks"
import { Text, View } from "react-native"

// Where a reply read a message sent into it mid-turn (Send now, LOR-137):
// who wrote it and what it said, as the line the next stretch answers. The
// label is "<name>: <text>". Web lor-steer-marker.tsx port.
export function LorSteerMarker({ label }: { label: string }) {
  const muted = useThemeColor("muted")
  const split = label.indexOf(": ")
  const author = split > 0 ? label.slice(0, split) : null
  const text = split > 0 ? label.slice(split + 2) : label
  return (
    <View className="my-three flex-row items-start gap-two border-t border-border pt-three">
      <HugeiconsIcon
        color={muted}
        icon={ArrowMoveDownRightIcon}
        size={14}
        style={{ marginTop: 3 }}
      />
      <Text className="min-w-0 flex-1 text-sm text-muted">
        {author ? (
          <Text className="font-medium text-foreground">{author} </Text>
        ) : null}
        {text}
      </Text>
    </View>
  )
}
