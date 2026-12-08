import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import type { AgentNeed, ChannelActivity } from "@repo/realtime-types"
import { useQueryClient } from "@tanstack/react-query"
import { router } from "expo-router"
import { useThemeColor } from "heroui-native/hooks"
import { useToast } from "heroui-native/toast"
import { useCallback, useState } from "react"
import { Text, View } from "react-native"
import { AgentCreature } from "@/components/agent-creature"
import { triggerHaptic } from "@/components/ui/haptics"
import { PressableScale } from "@/components/ui/pressable-scale"
import { useSocket } from "@/context/socket-context"
import { useWorkspace } from "@/context/workspace-context"
import {
  type ChannelAgent,
  useChannelAgentNeeds,
} from "@/hooks/use-channel-agent"
import { workspaceActivityKey } from "@/hooks/use-workspace-activity"

// The X on an agent's question (LOR-180): gone from this person's activity
// at once, then recorded so every device agrees.
export function useDismissQuestion() {
  const socket = useSocket()
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const workspaceId = workspace?.id
  return useCallback(
    (messageId: string) => {
      if (!socket || !workspaceId) return
      triggerHaptic("soft")
      const key = workspaceActivityKey(workspaceId)
      // A fetch already in flight carries the snapshot from before this.
      void queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData<ChannelActivity[]>(key, (channels) =>
        channels?.map((channel) => ({
          ...channel,
          agentNeeds: channel.agentNeeds.filter(
            (need) => need.messageId !== messageId
          ),
        }))
      )
      socket.emit("agent:question:dismiss", { messageId }, () => {
        void queryClient.invalidateQueries({ queryKey: key })
      })
    },
    [socket, workspaceId, queryClient]
  )
}

function DismissButton({ onPress }: { onPress: () => void }) {
  const muted = useThemeColor("muted")
  return (
    <PressableScale
      accessibilityLabel="Dismiss: no answer needed"
      accessibilityRole="button"
      className="size-7 items-center justify-center rounded-full"
      hitSlop={8}
      onPress={onPress}
      scale={0.9}
    >
      <HugeiconsIcon
        color={muted}
        icon={Cancel01Icon}
        size={14}
        strokeWidth={2}
      />
    </PressableScale>
  )
}

export type ComputerAsk = {
  messageId: string
  channelId: string
  agentId: string
  // The thread the ask was made in: "I'm done" answers there.
  threadRootId: string | null
}

export function openAskedComputer({ channelId, agentId }: ComputerAsk) {
  triggerHaptic("light")
  router.push({
    pathname: "/channel/[channelId]/computer",
    params: { channelId, agentId },
  } as never)
}

// "I'm done": a reply to the ask that mentions the agent, which wakes it.
// Also the message row's VoiceOver action, which can't reach the button.
export function useComputerAskDone() {
  const socket = useSocket()
  const { toast } = useToast()
  const dismiss = useDismissQuestion()
  const [sending, setSending] = useState(false)
  const done = async (ask: ComputerAsk) => {
    if (!socket?.connected || sending) return
    triggerHaptic("light")
    setSending(true)
    try {
      const result = await socket.timeout(12_000).emitWithAck("message:send", {
        channelId: ask.channelId,
        content: `<@${ask.agentId}> I'm done on your computer.`,
        referencedMessageId: ask.messageId,
        ...(ask.threadRootId ? { threadRootId: ask.threadRootId } : {}),
      })
      if (!result.ok) throw new Error(result.error)
      // Answered: gone from this person's activity now.
      dismiss(ask.messageId)
    } catch (error) {
      toast.show({
        variant: "danger",
        label:
          error instanceof Error ? error.message : "Couldn't tell the agent",
      })
    } finally {
      setSending(false)
    }
  }
  return { done, sending }
}

// An agent's ask for something only a person can do on its computer (a
// sign-in, a 2FA code, a CAPTCHA; LOR-175): its computer is a tap away, and
// "I'm done" answers the question, which wakes the agent. As web's.
function AgentComputerAskMarker({
  messageId,
  channelId,
  agentId,
  threadRootId,
}: {
  messageId: string
  channelId: string
  agentId: string
  // The thread the ask was made in: "I'm done" answers there.
  threadRootId: string | null
}) {
  const dismiss = useDismissQuestion()
  const ask = { messageId, channelId, agentId, threadRootId }
  const { done, sending } = useComputerAskDone()
  return (
    <View className="mt-two self-start rounded-lor-md border border-accent/25 bg-accent/5 py-one pl-three pr-one">
      <View className="flex-row items-center">
        <View className="size-1.5 rounded-full bg-accent" />
        <Text className="ml-two flex-1 text-[13px] text-muted">
          Needs you on its computer
        </Text>
        <DismissButton onPress={() => dismiss(messageId)} />
      </View>
      <View className="flex-row items-center gap-one">
        <PressableScale
          accessibilityRole="button"
          className="rounded-full px-two py-one"
          feedback="dim"
          onPress={() => openAskedComputer(ask)}
        >
          <Text className="text-[13px] font-semibold text-accent">
            Open computer
          </Text>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          className="rounded-full px-two py-one"
          disabled={sending}
          feedback="dim"
          onPress={() => void done(ask)}
        >
          <Text className="text-[13px] font-semibold text-accent">
            I'm done
          </Text>
        </PressableScale>
      </View>
    </View>
  )
}

// Under an agent's post that waits on this person's answer. Only they see
// it; it goes once they reply there or dismiss it.
export function AgentAskMarker({
  messageId,
  channelId,
  onReply,
}: {
  messageId: string
  channelId: string
  onReply: () => void
}) {
  const dismiss = useDismissQuestion()
  const need = useChannelAgentNeeds().find(
    (item) => item.messageId === messageId
  )
  if (need?.computerAgentId) {
    return (
      <AgentComputerAskMarker
        agentId={need.computerAgentId}
        channelId={channelId}
        messageId={messageId}
        threadRootId={need.threadRootId}
      />
    )
  }
  return (
    <View className="mt-two flex-row items-center self-start rounded-full border border-accent/25 bg-accent/5 py-px pl-three pr-px">
      <View className="size-1.5 rounded-full bg-accent" />
      <Text className="ml-two text-[13px] text-muted">
        Waiting for your answer
      </Text>
      <PressableScale
        accessibilityLabel="Reply to this question"
        accessibilityRole="button"
        className="ml-one rounded-full px-two py-one"
        feedback="dim"
        onPress={() => {
          triggerHaptic("light")
          onReply()
        }}
      >
        <Text className="text-[13px] font-semibold text-accent">Reply</Text>
      </PressableScale>
      <DismissButton onPress={() => dismiss(messageId)} />
    </View>
  )
}

// A tab on the composer while what waits on this person is out of view: the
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
  const dismiss = useDismissQuestion()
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
  return (
    <View className="px-three pt-one">
      <View className="mx-three flex-row items-center gap-two rounded-t-lor-md border border-b-0 border-separator bg-surface-secondary py-one pl-three pr-one">
        <PressableScale
          accessibilityHint="Shows the message"
          accessibilityLabel={`${title}. ${need.text}`}
          accessibilityRole="button"
          className="min-w-0 flex-1 flex-row items-center gap-two"
          feedback="dim"
          onPress={() => {
            triggerHaptic("light")
            onOpen()
          }}
        >
          {agent ? (
            <AgentCreature creature={agent.creature} size={18} still />
          ) : null}
          <View className="min-w-0 flex-1">
            <Text
              className="text-[13px] font-semibold text-foreground"
              numberOfLines={1}
            >
              {title}
            </Text>
            {need.text ? (
              <Text className="text-[12px] text-muted" numberOfLines={1}>
                {need.text}
              </Text>
            ) : null}
          </View>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          className="rounded-lor-sm px-two py-one"
          feedback="dim"
          onPress={() => {
            triggerHaptic("light")
            ;(onReply ?? onOpen)()
          }}
        >
          <Text className="text-[14px] font-semibold text-accent">
            {onReply ? "Reply" : need.kind === "approval" ? "View" : "Open"}
          </Text>
        </PressableScale>
        {need.kind === "question" ? (
          <DismissButton onPress={() => dismiss(need.messageId)} />
        ) : null}
      </View>
    </View>
  )
}
