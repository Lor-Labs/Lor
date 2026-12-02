import ArrowMoveDownRightIcon from "@hugeicons/core-free-icons/ArrowMoveDownRightIcon"
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon"
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { useThemeColor } from "heroui-native/hooks"
import { useToast } from "heroui-native/toast"
import { useState } from "react"
import { Text, View } from "react-native"
import { messageDisplayName } from "@/components/message-row"
import { Avatar } from "@/components/ui/avatar"
import { PressableScale } from "@/components/ui/pressable-scale"
import { useSocket } from "@/context/socket-context"
import { api } from "@/lib/api"
import type { Message } from "@/lib/api-types"
import { toSearchPreviewText } from "@/lib/message-markdown"
import { isOptimisticMessage } from "@/lib/messages"

// Messages waiting while Lor works. Each waits for the current answer
// unless it is sent now (the active run reads it at its next step, in the
// reply it is writing) or interrupts (the run is stopped and answers it
// next). In a thread, a
// Codex-style card tucked behind the composer's input card (rendered via its
// topAccessory slot; the negative bottom margin slides it under the opaque
// card's rounded top edge). In a session document, waiting turns at the end
// of the transcript: faded, with the writer in the gutter.
export function RunQueuePill({
  messages,
  currentUserId,
  canSendNow = false,
  onEdit,
  variant = "box",
}: {
  messages: Message[]
  currentUserId: string | undefined
  // Send now (LOR-137), for the viewer's own messages while the turn Lor is
  // on is theirs and its harness takes a message mid-turn.
  canSendNow?: boolean
  // Edit: the viewer's own message leaves the queue and its text goes back
  // into their composer, to reword or to drop.
  onEdit?: (message: Message) => void
  variant?: "box" | "document"
}) {
  if (messages.length === 0) return null
  if (variant === "document") {
    return (
      <View className="gap-one pb-two pt-three">
        {messages.map((message) => (
          <QueuedTurn
            canSendNow={canSendNow && message.authorId === currentUserId}
            key={message.id}
            isOwn={message.authorId === currentUserId}
            message={message}
            onEdit={onEdit}
          />
        ))}
      </View>
    )
  }
  return (
    <View className="-mb-[10px] mx-three overflow-hidden rounded-t-lor-sm border border-border bg-surface-secondary pb-[10px]">
      {messages.map((message, index) => (
        <QueueRow
          key={message.id}
          isLast={index === messages.length - 1}
          isOwn={message.authorId === currentUserId}
          message={message}
        />
      ))}
    </View>
  )
}

function useQueueActions(message: Message) {
  const socket = useSocket()
  const { toast } = useToast()
  const [pending, setPending] = useState<"steer" | "send" | "remove" | null>(
    null
  )
  // A just-sent row still carries its optimistic nonce id — the server
  // doesn't know it yet, so hold the actions until the created echo swaps in
  // the real id (milliseconds later).
  const disabled = pending !== null || isOptimisticMessage(message)

  const steer = async () => {
    setPending("steer")
    try {
      const res = await api.v1.runs["queued-messages"][
        ":messageId"
      ].steer.$post({ param: { messageId: message.id } })
      if (!res.ok) throw new Error(await refusal(res))
    } catch (error) {
      toast.show({
        variant: "danger",
        label: reason(error) ?? "Couldn't interrupt Lor with this message",
      })
    } finally {
      setPending(null)
    }
  }

  // Send now (LOR-137): the run that is already working reads the message
  // at its next step. Nothing is stopped, so background subagents keep
  // going. The routed event takes it out of the queue.
  const sendNow = async () => {
    setPending("send")
    try {
      const res = await api.v1.runs["queued-messages"][":messageId"][
        "send-now"
      ].$post({ param: { messageId: message.id } })
      if (!res.ok) throw new Error(await refusal(res))
    } catch (error) {
      toast.show({
        variant: "danger",
        label: reason(error) ?? "Couldn't send this message now",
      })
    } finally {
      setPending(null)
    }
  }

  // Whether it was withdrawn and its delete confirmed: Edit puts the text
  // back only then, so a message Lor already took, or one that could not be
  // deleted and now stands in the transcript, is not sent twice.
  const remove = async () => {
    // Deleting needs the socket — withdrawing the queue row without the
    // delete would post the message instead of removing it.
    if (!socket) {
      toast.show({ variant: "danger", label: "Connection lost — try again" })
      return false
    }
    setPending("remove")
    try {
      // Withdraw the queue row first (needs the message to still exist),
      // then delete the message itself — a queued message was never visible
      // in the transcript, so removing it means it was never sent.
      const res = await api.v1.runs["queued-messages"][":messageId"].$delete({
        param: { messageId: message.id },
      })
      if (!res.ok) throw new Error(await refusal(res))
      const deleted = await socket
        .timeout(12_000)
        .emitWithAck("message:delete", {
          channelId: message.channelId,
          messageId: message.id,
        })
        .then(
          (result) => result.ok,
          () => false
        )
      if (!deleted) throw new Error("Couldn't delete the queued message")
      return true
    } catch (error) {
      toast.show({
        variant: "danger",
        label: reason(error) ?? "Couldn't remove this message",
      })
      return false
    } finally {
      setPending(null)
    }
  }

  return { pending, disabled, steer, sendNow, remove }
}

// Why the API refused ("Lor already picked this message up"), when it says.
async function refusal(res: { json: () => Promise<unknown> }) {
  const body = (await res.json().catch(() => null)) as {
    message?: string
  } | null
  return body?.message ?? ""
}

function reason(error: unknown) {
  return error instanceof Error && error.message ? error.message : null
}

function QueueRow({
  message,
  isOwn,
  isLast,
}: {
  message: Message
  isOwn: boolean
  isLast: boolean
}) {
  const muted = useThemeColor("muted")
  const { pending, disabled, steer, remove } = useQueueActions(message)

  return (
    <View
      className={`flex-row items-center gap-two px-two py-[7px] ${
        isLast ? "" : "border-b border-border"
      }`}
    >
      <HugeiconsIcon color={muted} icon={ArrowMoveDownRightIcon} size={13} />
      {isOwn ? null : (
        <Text className="text-[13px] font-medium text-muted">
          {messageDisplayName(message)}
        </Text>
      )}
      <Text
        className="min-w-0 flex-1 text-[13px] text-foreground"
        numberOfLines={1}
      >
        {message.content}
      </Text>
      {pending === "steer" ? (
        <Text className="text-xs italic text-muted">Stopping Lor…</Text>
      ) : (
        <PressableScale
          scale={0.95}
          accessibilityHint="Lor stops what it is doing and starts on this"
          accessibilityLabel="Interrupt Lor with this message"
          className={`min-h-7 flex-row items-center gap-one rounded-lor-sm px-two ${
            disabled ? "opacity-40" : ""
          }`}
          disabled={disabled}
          hitSlop={6}
          onPress={() => void steer()}
        >
          <HugeiconsIcon
            color={muted}
            icon={ArrowMoveDownRightIcon}
            size={12}
          />
          <Text className="text-xs font-medium text-muted">Interrupt</Text>
        </PressableScale>
      )}
      {isOwn ? (
        <PressableScale
          scale={0.95}
          accessibilityLabel="Remove from queue"
          className={`min-h-7 items-center justify-center rounded-lor-sm px-one ${
            disabled ? "opacity-40" : ""
          }`}
          disabled={disabled}
          hitSlop={6}
          onPress={() => void remove()}
        >
          <HugeiconsIcon color={muted} icon={Delete02Icon} size={13} />
        </PressableScale>
      ) : null}
    </View>
  )
}

// A waiting message in a session: reads as the next turn of the document,
// faded until Lor takes it. Mirrors web's QueuedTurn.
function QueuedTurn({
  message,
  isOwn,
  canSendNow,
  onEdit,
}: {
  message: Message
  isOwn: boolean
  canSendNow: boolean
  onEdit?: (message: Message) => void
}) {
  const muted = useThemeColor("muted")
  const { pending, disabled, steer, sendNow, remove } = useQueueActions(message)
  const name = messageDisplayName(message)
  const action = `text-xs font-medium text-muted ${disabled ? "opacity-50" : ""}`
  // Its files cannot follow the text back into the composer, so a message
  // with attachments can only be removed.
  const editable = Boolean(onEdit) && !message.attachments?.length

  return (
    <View className="flex-row gap-three px-four">
      <View className="w-7 pt-px opacity-60">
        <Avatar
          avatarColor={message.author.avatarColor}
          className="size-7"
          image={message.author.image}
          name={name}
          size="xs"
        />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-base leading-6 text-muted" numberOfLines={3}>
          {toSearchPreviewText(message.content, message.mentions)}
        </Text>
        <View className="mt-px min-h-7 flex-row flex-wrap items-center gap-x-two">
          <View className="flex-row items-center gap-one">
            <HugeiconsIcon color={muted} icon={Clock01Icon} size={12} />
            <Text className="text-xs text-muted">
              {pending === "steer"
                ? "Stopping Lor…"
                : isOwn
                  ? "Queued"
                  : `Queued by ${name}`}
            </Text>
          </View>
          {pending !== "steer" && canSendNow ? (
            <>
              <Text className="text-xs text-muted">·</Text>
              <PressableScale
                feedback="dim"
                accessibilityHint="Lor keeps working and reads this at its next step"
                accessibilityLabel="Send now"
                accessibilityRole="button"
                disabled={disabled}
                hitSlop={8}
                onPress={() => void sendNow()}
              >
                <Text className={action}>Send now</Text>
              </PressableScale>
            </>
          ) : null}
          {pending === "steer" ? null : (
            <>
              <Text className="text-xs text-muted">·</Text>
              <PressableScale
                feedback="dim"
                accessibilityHint="Lor stops what it is doing, with any subagent it started, and starts on this"
                accessibilityLabel="Interrupt"
                accessibilityRole="button"
                disabled={disabled}
                hitSlop={8}
                onPress={() => void steer()}
              >
                <Text className={action}>Interrupt</Text>
              </PressableScale>
            </>
          )}
          {isOwn ? (
            <>
              <Text className="text-xs text-muted">·</Text>
              <PressableScale
                feedback="dim"
                accessibilityHint={
                  editable
                    ? "Takes it out of the queue and back into your message"
                    : undefined
                }
                accessibilityLabel={editable ? "Edit" : "Remove from queue"}
                accessibilityRole="button"
                disabled={disabled}
                hitSlop={8}
                onPress={() =>
                  void remove().then((removed) => {
                    if (removed && editable) onEdit?.(message)
                  })
                }
              >
                <Text className={action}>{editable ? "Edit" : "Remove"}</Text>
              </PressableScale>
            </>
          ) : null}
        </View>
      </View>
    </View>
  )
}
