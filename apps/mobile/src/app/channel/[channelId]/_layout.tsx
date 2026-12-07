import { isChannelFeatureEnabled } from "@repo/utils/features"
import { Redirect, Stack, useLocalSearchParams } from "expo-router"
import { Screen } from "@/components/ui/screen"
import { ScreenHeader } from "@/components/ui/screen-header"
import { StatePanel } from "@/components/ui/state-panel"
import { useWorkspace } from "@/context/workspace-context"
import { ChannelAgentProvider } from "@/hooks/use-channel-agent"
import { useChannelDetail } from "@/hooks/use-channel-detail"

// Guard every channel destination, including saved call-chat and summary links.
export default function ChannelLayout() {
  const { workspace, isLoading } = useWorkspace()
  const { channelId } = useLocalSearchParams<{ channelId: string }>()
  const {
    channel,
    isLoading: loadingChannel,
    error,
    reload,
  } = useChannelDetail({
    workspaceSlug: workspace?.slug ?? "",
    channelId: channelId ?? "",
  })

  // A chat not loaded ahead (a notification tap, a cold start): its bar with
  // the way back is there at once, not a spinner on a bare screen.
  if (isLoading || loadingChannel) {
    return (
      <Screen className="bg-background" edges={["top", "bottom"]}>
        <ScreenHeader title="" />
      </Screen>
    )
  }
  if (!workspace) return <Redirect href="/" />
  if (error) {
    return (
      <Screen className="bg-background" edges={["top", "bottom"]}>
        <ScreenHeader title="" />
        <StatePanel
          title="Channel unavailable"
          detail={error}
          action={{ label: "Try again", onPress: () => void reload() }}
        />
      </Screen>
    )
  }
  if (!channel || !isChannelFeatureEnabled(channel))
    return <Redirect href="/" />
  return (
    <ChannelAgentProvider workspaceSlug={workspace.slug} channelId={channel.id}>
      {/* A stack of its own, so a chat's thread, details, pins, sessions and
          loops push over it and swipe back to it. A Slot swapped them in
          place: no transition, and the back swipe left the chat for Home. */}
      <Stack screenOptions={{ headerShown: false }}>
        {/* An agent's computer comes up over the chat and is closed by its
            own button: a swipe from the edge belongs to its screen. */}
        <Stack.Screen
          name="computer"
          options={{
            animation: "fade",
            gestureEnabled: false,
            contentStyle: { backgroundColor: "#0A0909" },
          }}
        />
      </Stack>
    </ChannelAgentProvider>
  )
}
