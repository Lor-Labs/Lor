import ArrowTurnForwardIcon from "@hugeicons/core-free-icons/ArrowTurnForwardIcon"
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon"
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon"
import Edit02Icon from "@hugeicons/core-free-icons/Edit02Icon"
import GitForkIcon from "@hugeicons/core-free-icons/GitForkIcon"
import MessageCircleReplyIcon from "@hugeicons/core-free-icons/MessageCircleReplyIcon"
import Pin02Icon from "@hugeicons/core-free-icons/Pin02Icon"
import PinOffIcon from "@hugeicons/core-free-icons/PinOffIcon"
import ThreadIcon from "@hugeicons/core-free-icons/ThreadIcon"
import Undo02Icon from "@hugeicons/core-free-icons/Undo02Icon"
import Unlink02Icon from "@hugeicons/core-free-icons/Unlink02Icon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import * as Clipboard from "expo-clipboard"
import { useThemeColor } from "heroui-native/hooks"
import { Menu } from "heroui-native/menu"
import { type ReactNode, useState } from "react"
import { ScrollView, Text, View } from "react-native"
import { KeyboardController } from "react-native-keyboard-controller"
import { triggerHaptic, triggerToggleHaptic } from "@/components/ui/haptics"
import { PressableRow } from "@/components/ui/pressable-row"
import { PressableScale } from "@/components/ui/pressable-scale"
import { LorMark } from "@/components/voice/lor-window"
import type { Message } from "@/lib/api-types"

const QUICK_REACTIONS = ["👍", "😂", "❤️", "🎉", "👀", "🔥"] as const

type MessageActionMenuProps = {
  message: Message | null
  onOpenChange: (isOpen: boolean) => void
  // Unset where nothing can be sent (an archived session).
  onReply?: () => void
  onOpenThread?: () => void
  // Channel chat: start a session about this message.
  onAskLor?: () => void
  // Session: post this message into the channel chat.
  onForward?: () => void
  onEdit?: (message: Message) => void
  onDelete?: (message: Message) => void
  onToggleReaction?: (message: Message, emoji: string) => void
  onTogglePin?: (message: Message) => void
  // Session, one of Lor's finished replies: a new session from it, or Lor
  // going back to it. Rewind asks before it runs; the caller confirms.
  onFork?: () => void
  onRewind?: () => void
  // Unset unless the person may remove this message's link previews.
  onRemoveEmbed?: (message: Message, url: string) => void
}

// The menu shows what it opened with until it has slid shut. Its callers
// clear the message to close it, and with it the handlers they derive from
// it: drawn live, the reactions and rows vanished and the tiles re-flowed
// while the sheet was still on its way down.
export function MessageActionMenu(props: MessageActionMenuProps) {
  const [opened, setOpened] = useState(props)
  if (props.message && props.message !== opened.message) setOpened(props)
  const shown = props.message ? props : opened
  return (
    <MessageActionMenuView
      {...shown}
      isOpen={props.message !== null}
      onOpenChange={props.onOpenChange}
    />
  )
}

function MessageActionMenuView({
  isOpen,
  message,
  onOpenChange,
  onReply,
  onOpenThread,
  onAskLor,
  onForward,
  onEdit,
  onDelete,
  onToggleReaction,
  onTogglePin,
  onFork,
  onRewind,
  onRemoveEmbed,
}: MessageActionMenuProps & { isOpen: boolean }) {
  const [foreground, accent, danger] = useThemeColor([
    "foreground",
    "accent",
    "danger",
  ])
  const threadActionLabel = message?.threadSummary
    ? "Open thread"
    : "Reply in thread"
  const previewUrls = onRemoveEmbed
    ? (message?.embeds ?? []).flatMap((embed) =>
        embed.type === "link" && embed.url ? [embed.url] : []
      )
    : []

  return (
    <Menu
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      presentation="bottom-sheet"
    >
      <Menu.Portal unstable_accessibilityContainerViewIsModal>
        <Menu.Overlay className="bg-neutral-950/50" />
        <Menu.Content
          contentContainerClassName="gap-four px-four pb-six pt-two"
          enableDynamicSizing={false}
          keyboardBehavior="interactive"
          keyboardBlurBehavior="none"
          onAnimate={(fromIndex, toIndex) => {
            if (fromIndex !== -1 || toIndex < 0) return

            requestAnimationFrame(() => {
              void KeyboardController.dismiss().catch(() => undefined)
            })
          }}
          presentation="bottom-sheet"
          snapPoints={["54%", "92%"]}
        >
          {message && onToggleReaction ? (
            <ScrollView
              contentContainerClassName="gap-two"
              horizontal
              showsHorizontalScrollIndicator={false}
            >
              {QUICK_REACTIONS.map((emoji) => {
                const isSelected = message.reactions.some(
                  (reaction) =>
                    reaction.emoji === emoji && reaction.reactedByCurrentUser
                )

                return (
                  <PressableScale
                    accessibilityLabel={`React with ${emoji}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    className={`size-14 items-center justify-center rounded-lor-lg border ${
                      isSelected
                        ? "border-accent bg-accent-soft"
                        : "border-transparent bg-surface-secondary"
                    }`}
                    hitSlop={0}
                    key={emoji}
                    onPress={() => {
                      triggerToggleHaptic(!isSelected)
                      onToggleReaction(message, emoji)
                      onOpenChange(false)
                    }}
                    scale={0.9}
                  >
                    <Text className="text-[26px] leading-8">{emoji}</Text>
                  </PressableScale>
                )
              })}
            </ScrollView>
          ) : null}

          {onReply || onOpenThread || onAskLor || onForward ? (
            <View className="flex-row gap-three">
              {onReply ? (
                <ActionTile
                  icon={MessageCircleReplyIcon}
                  label="Reply"
                  onPress={onReply}
                  tint={foreground}
                />
              ) : null}
              {onOpenThread ? (
                <ActionTile
                  icon={ThreadIcon}
                  label={threadActionLabel}
                  onPress={onOpenThread}
                  tint={accent}
                />
              ) : null}
              {onAskLor ? (
                <ActionTile
                  accessibilityLabel="Ask Lor about this"
                  // The mark is wide; 28 wide sits level with 25px icons.
                  glyph={<LorMark size={28} />}
                  label="Ask Lor"
                  onPress={onAskLor}
                />
              ) : null}
              {onForward ? (
                <ActionTile
                  icon={ArrowTurnForwardIcon}
                  label="Forward"
                  onPress={onForward}
                  tint={foreground}
                />
              ) : null}
            </View>
          ) : null}

          {message?.content || (message && (onEdit || onTogglePin)) ? (
            <View className="overflow-hidden rounded-lor-lg bg-surface-secondary">
              {message.content ? (
                <ActionRow
                  icon={Copy01Icon}
                  label="Copy text"
                  onPress={() => {
                    void Clipboard.setStringAsync(message.content ?? "")
                      .then(() => onOpenChange(false))
                      .catch(() => undefined)
                  }}
                  tint={foreground}
                />
              ) : null}
              {message.content && (onEdit || onTogglePin) ? (
                <View className="ml-14 h-px bg-separator" />
              ) : null}
              {message.content && onEdit ? (
                <ActionRow
                  icon={Edit02Icon}
                  label="Edit message"
                  onPress={() => {
                    onOpenChange(false)
                    onEdit(message)
                  }}
                  tint={foreground}
                />
              ) : null}
              {message.content && onEdit && onTogglePin ? (
                <View className="ml-14 h-px bg-separator" />
              ) : null}
              {onTogglePin ? (
                <ActionRow
                  icon={message.pinned ? PinOffIcon : Pin02Icon}
                  label={message.pinned ? "Unpin message" : "Pin message"}
                  onPress={() => {
                    triggerHaptic("selection")
                    onTogglePin(message)
                    onOpenChange(false)
                  }}
                  tint={message.pinned ? accent : foreground}
                />
              ) : null}
            </View>
          ) : null}

          {onFork || onRewind ? (
            <View className="overflow-hidden rounded-lor-lg bg-surface-secondary">
              {onFork ? (
                <ActionRow
                  icon={GitForkIcon}
                  label="Fork from here"
                  onPress={onFork}
                  tint={foreground}
                />
              ) : null}
              {onFork && onRewind ? (
                <View className="ml-14 h-px bg-separator" />
              ) : null}
              {onRewind ? (
                <ActionRow
                  icon={Undo02Icon}
                  label="Rewind to here"
                  onPress={onRewind}
                  tint={foreground}
                />
              ) : null}
            </View>
          ) : null}

          {message && (onDelete || previewUrls.length > 0) ? (
            <View className="overflow-hidden rounded-lor-lg bg-surface-secondary">
              {previewUrls.map((url, index) => (
                <View key={url}>
                  {index > 0 ? (
                    <View className="ml-14 h-px bg-separator" />
                  ) : null}
                  <ActionRow
                    danger
                    icon={Unlink02Icon}
                    label={
                      previewUrls.length > 1
                        ? `Remove preview · ${previewHost(url)}`
                        : "Remove preview"
                    }
                    onPress={() => {
                      onOpenChange(false)
                      onRemoveEmbed?.(message, url)
                    }}
                    tint={danger}
                  />
                </View>
              ))}
              {previewUrls.length > 0 && onDelete ? (
                <View className="ml-14 h-px bg-separator" />
              ) : null}
              {onDelete ? (
                <ActionRow
                  danger
                  icon={Delete02Icon}
                  label="Delete message"
                  onPress={() => {
                    onOpenChange(false)
                    onDelete(message)
                  }}
                  tint={danger}
                />
              ) : null}
            </View>
          ) : null}
        </Menu.Content>
      </Menu.Portal>
    </Menu>
  )
}

function previewHost(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return url
  }
}

function ActionRow({
  danger = false,
  icon,
  label,
  onPress,
  tint,
}: {
  danger?: boolean
  icon: IconSvgElement
  label: string
  onPress: () => void
  tint: string
}) {
  return (
    <PressableRow
      accessibilityLabel={label}
      accessibilityRole="button"
      className="min-h-14 flex-row items-center gap-three px-four py-three"
      highlightClassName="rounded-none bg-surface-tertiary"
      onPress={onPress}
    >
      <HugeiconsIcon color={tint} icon={icon} size={21} strokeWidth={1.8} />
      <Text
        className={`flex-1 text-[15px] font-medium ${danger ? "text-danger" : "text-foreground"}`}
      >
        {label}
      </Text>
    </PressableRow>
  )
}

function ActionTile({
  accessibilityLabel,
  glyph,
  icon,
  label,
  onPress,
  tint,
}: {
  accessibilityLabel?: string
  // Drawn instead of an icon (the Lor mark).
  glyph?: ReactNode
  icon?: IconSvgElement
  label: string
  onPress: () => void
  tint?: string
}) {
  return (
    <PressableScale
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      className="min-h-24 flex-1 items-center justify-center gap-two rounded-lor-lg bg-surface-secondary px-three py-four"
      hitSlop={0}
      onPress={onPress}
    >
      {glyph ??
        (icon ? (
          <HugeiconsIcon color={tint} icon={icon} size={25} strokeWidth={1.8} />
        ) : null)}
      <Text className="text-sm font-semibold text-foreground">{label}</Text>
    </PressableScale>
  )
}
