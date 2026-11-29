import BubbleChatQuestionIcon from "@hugeicons/core-free-icons/BubbleChatQuestionIcon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import type { AgentNeed } from "@repo/realtime-types"
import { useThemeColor } from "heroui-native/hooks"
import { Text, View } from "react-native"
import { AgentCreature } from "@/components/agent-creature"
import { triggerHaptic } from "@/components/ui/haptics"
import { PressableScale } from "@/components/ui/pressable-scale"
import type { ChannelAgent } from "@/hooks/use-channel-agent"

// Under an agent's post that waits on this person's answer (LOR-180). Only
// they see it, and it goes once they reply there.
export function AgentAskMarker({ onReply }: { onReply: () => void }) {
  const accent = useThemeColor("accent")
  return (
    <View className="mt-two flex-row items-center gap-two rounded-lor-md bg-accent-soft py-one pl-three pr-one">
      <HugeiconsIcon
        color={accent}
        icon={BubbleChatQuestionIcon}
        size={16}
        strokeWidth={2}
      />
      <Text
        className="min-w-0 flex-1 text-[13px] font-semibold text-accent"
        numberOfLines={1}
      >
        Waiting for your answer
      </Text>
      <PressableScale
        accessibilityLabel="Reply to this question"
        accessibilityRole="button"
        className="h-8 items-center justify-center rounded-full bg-accent px-three"
        onPress={() => {
          triggerHaptic("light")
          onReply()
        }}
        scale={0.95}
      >
        <Text className="text-[13px] font-semibold text-accent-foreground">
          Reply
        </Text>
      </PressableScale>
    </View>
  )
}

// Above the composer while what waits on this person is out of view: the
// question's post or the approval card scrolled away, or in a thread.
// Tapping it opens that message; Reply answers a question in this chat.
export function AgentAskBar({
  agent,
  need,
  onOpen,
  onReply,
}: {
  agent: ChannelAgent | null
  need: AgentNeed
  onOpen: () => void
  onReply?: () => void
}) {
  const name = agent?.name ?? "An agent"
  const time = new Date(need.createdAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  })
  const title =
    need.kind === "approval"
      ? `${name} needs your approval`
      : need.threadRootId
        ? `${name} asked you in a thread`
        : `${name} asked you · ${time}`
  const action = onReply
    ? { label: "Reply", onPress: onReply }
    : { label: need.kind === "approval" ? "View" : "Open", onPress: onOpen }
  return (
    <View className="px-three pt-one">
      <View className="min-h-14 flex-row items-center gap-three rounded-lor-lg bg-surface-secondary py-two pl-three pr-two">
        <PressableScale
          accessibilityHint="Shows the message"
          accessibilityLabel={`${title}. ${need.text}`}
          accessibilityRole="button"
          className="min-w-0 flex-1 flex-row items-center gap-three"
          feedback="dim"
          onPress={() => {
            triggerHaptic("light")
            onOpen()
          }}
        >
          {agent ? (
            <AgentCreature creature={agent.creature} size={28} still />
          ) : null}
          <View className="min-w-0 flex-1 gap-px">
            <Text
              className="text-[13px] font-semibold text-accent"
              numberOfLines={1}
            >
              {title}
            </Text>
            {need.text ? (
              <Text className="text-[13px] text-muted" numberOfLines={1}>
                {need.text}
              </Text>
            ) : null}
          </View>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          className={`h-9 items-center justify-center rounded-full px-four ${
            onReply ? "bg-accent" : "bg-surface-tertiary"
          }`}
          onPress={() => {
            triggerHaptic("light")
            action.onPress()
          }}
          scale={0.95}
        >
          <Text
            className={`text-[14px] font-semibold ${
              onReply ? "text-accent-foreground" : "text-foreground"
            }`}
          >
            {action.label}
          </Text>
        </PressableScale>
      </View>
    </View>
  )
}
