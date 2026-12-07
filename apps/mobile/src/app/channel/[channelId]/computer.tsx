import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { router, useLocalSearchParams, useNavigation } from "expo-router"
import { useCallback, useEffect, useState } from "react"
import { View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { ComputerView } from "@/components/computer/computer-view"
import { PressableScale } from "@/components/ui/pressable-scale"
import { useWorkspace } from "@/context/workspace-context"
import { useAgents } from "@/hooks/use-agents"
import { useChannelDetail } from "@/hooks/use-channel-detail"
import { useChatComputers } from "@/hooks/use-chat-computers"

// An agent's computer over its chat (LOR-175): opened from the picture at
// the right of the agent's row in the chat's details. The chat's other
// agents with computers are a tap away at the top.
export default function ComputerRoute() {
  const { channelId, agentId: opened } = useLocalSearchParams<{
    channelId: string
    agentId?: string
  }>()
  const navigation = useNavigation()
  const insets = useSafeAreaInsets()
  const { workspace } = useWorkspace()
  // A swipe from the edge belongs to the computer's screen. This route's own
  // is off in the chat's stack; the chat itself is a screen of the app's
  // stack, whose swipe back would take the whole chat away.
  useEffect(() => {
    const parent = navigation.getParent()
    parent?.setOptions({ gestureEnabled: false })
    return () => parent?.setOptions({ gestureEnabled: true })
  }, [navigation])
  const { channel } = useChannelDetail({
    workspaceSlug: workspace?.slug ?? "",
    channelId: channelId ?? "",
  })
  const agents = useAgents(workspace?.slug)
  const { data: computers = [] } = useChatComputers(channelId ?? "")
  const [agentId, setAgentId] = useState(opened ?? "")
  const close = useCallback(() => {
    if (router.canGoBack()) router.back()
    else if (channelId) {
      router.replace({
        pathname: "/channel/[channelId]",
        params: { channelId },
      })
    } else router.replace("/")
  }, [channelId])

  // The one opened is shown before the list of computers has come.
  const withComputers = (channel?.agentIds ?? []).flatMap((id) => {
    const agent = agents.find((item) => item.id === id)
    return agent &&
      (id === agentId || computers.some((item) => item.agentId === id))
      ? agent
      : []
  })
  // Not loaded yet, or the agent was taken out of the chat meanwhile.
  if (!workspace || !channelId || withComputers.length === 0) {
    return (
      <View
        className="flex-1 items-end bg-[#0A0909] px-three"
        style={{ paddingTop: insets.top + 4 }}
      >
        <PressableScale
          accessibilityLabel="Close"
          accessibilityRole="button"
          className="size-11 items-center justify-center rounded-[14px] bg-[#161514]"
          onPress={close}
          scale={0.94}
        >
          <HugeiconsIcon
            color="#ECEBE9"
            icon={Cancel01Icon}
            size={20}
            strokeWidth={2}
          />
        </PressableScale>
      </View>
    )
  }
  return (
    <ComputerView
      agentId={agentId}
      agents={withComputers}
      channelId={channelId}
      onAgentChange={setAgentId}
      onClose={close}
      workspaceSlug={workspace.slug}
    />
  )
}
