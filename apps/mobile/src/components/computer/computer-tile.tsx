import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import type { ChatComputerPayload } from "@repo/realtime-types"
import { Image } from "expo-image"
import { Spinner } from "heroui-native/spinner"
import { StyleSheet, View } from "react-native"
import { triggerHaptic } from "@/components/ui/haptics"
import { PressableScale } from "@/components/ui/pressable-scale"
import { useComputerPreview } from "@/hooks/use-chat-computers"
import wallpaper from "../../../assets/images/computer-wallpaper-small.jpg"

// The view the tile opens is always dark, and so is the tile's own shade.
const SHADE = "rgba(10, 9, 9, 0.74)"
const MOON = "rgba(244, 243, 241, 0.6)"

// An agent's computer at the right of its row in a chat's details (LOR-175,
// as web's computer-tile): a small recent picture of the screen while it is
// awake, dimmed with a moon while it is asleep. A tap opens the computer;
// looking wakes nothing.
export function ComputerTile({
  channelId,
  agentName,
  computer,
  onOpen,
}: {
  channelId: string
  agentName: string
  computer: ChatComputerPayload
  onOpen: () => void
}) {
  const awake = computer.state === "awake"
  const preview = useComputerPreview(channelId, computer.agentId, awake)
  return (
    <PressableScale
      accessibilityHint="Opens its screen"
      accessibilityLabel={`${agentName}'s computer, ${
        awake ? "awake" : computer.state === "asleep" ? "asleep" : "starting"
      }`}
      accessibilityRole="button"
      className="h-[45px] w-20 overflow-hidden rounded-[10px] border border-border bg-black"
      onPress={() => {
        triggerHaptic("selection")
        onOpen()
      }}
      scale={0.95}
    >
      <Image
        contentFit="cover"
        source={wallpaper}
        style={StyleSheet.absoluteFill}
      />
      {preview ? (
        <Image
          contentFit="cover"
          source={{ uri: preview }}
          style={StyleSheet.absoluteFill}
          transition={160}
        />
      ) : null}
      {awake ? null : (
        <View
          className="items-center justify-center"
          style={[StyleSheet.absoluteFill, { backgroundColor: SHADE }]}
        >
          {computer.state === "asleep" ? (
            <HugeiconsIcon
              color={MOON}
              icon={Moon02Icon}
              size={15}
              strokeWidth={2}
            />
          ) : (
            <Spinner color={MOON} size="sm" />
          )}
        </View>
      )}
    </PressableScale>
  )
}
