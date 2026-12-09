import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import Brain01Icon from "@hugeicons/core-free-icons/Brain01Icon"
import Pin02Icon from "@hugeicons/core-free-icons/Pin02Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { LOR_USER_ID } from "@repo/db/constants"
import { getAvatarInitials } from "@repo/utils/avatar-colors"
import { formatDateDivider, formatDateTime, timeAgo } from "@repo/utils/date"
import { isLorStoppedStockText } from "@repo/utils/lor"
import { runningTasksNote } from "@repo/utils/lor-tasks"
import { useThemeColor } from "heroui-native/hooks"
import { type ReactNode, useMemo } from "react"
import { Pressable, Text, View, type ViewStyle } from "react-native"
import Animated, {
  type CSSStyle,
  FadeIn,
  FadeOut,
} from "react-native-reanimated"
import { AgentCreature } from "@/components/agent-creature"
import { MessageApprovalCard } from "@/components/approval-card"
import { ConnectorIcon, connectorForName } from "@/components/connector-icon"
import { ForwardedMessageCard } from "@/components/forwarded-message-card"
import { GithubAccessCard } from "@/components/github-access-card"
import { HarnessLogo } from "@/components/harness-logo"
import { LoopCard } from "@/components/loop-card"
import { LorFailureNotice } from "@/components/lor-failure-notice"
import { LorMessageBody } from "@/components/lor-message-body"
import { LorReasoning } from "@/components/lor-reasoning"
import { LorStoppedNote } from "@/components/lor-stopped-note"
import { LorWorkingFor, lorWorkStart } from "@/components/lor-work-time"
import {
  isMeetingCard,
  MeetingRecordingCard,
} from "@/components/meeting-recording-card"
import { MessageAttachments } from "@/components/message-attachments"
import {
  MessageContent,
  MessageProseContext,
} from "@/components/message-content"
import { MessageEmbed } from "@/components/message-embed"
import { isPlanAccess, PlanAccessCard } from "@/components/plan-access-card"
import { PlanCard } from "@/components/plan-card"
import { ProposalCard } from "@/components/proposal-card"
import { ThinkingIndicator } from "@/components/thinking-indicator"
import { Avatar } from "@/components/ui/avatar"
import { triggerToggleHaptic } from "@/components/ui/haptics"
import { PressableRow } from "@/components/ui/pressable-row"
import { PressableScale } from "@/components/ui/pressable-scale"
import { CallSummaryCard } from "@/components/voice/call-summary-card"
import {
  type ChannelAgent,
  useAgentById,
  useMessageAgent,
} from "@/hooks/use-channel-agent"
import { useSessionCoder } from "@/hooks/use-session-agent"
import type { Message } from "@/lib/api-types"
import { toSearchPreviewText } from "@/lib/message-markdown"
import { isOptimisticMessage } from "@/lib/messages"
import { CSS_EASE_OUT, STATE_MS } from "@/lib/motion"

// Lor's own message, or an agent's: an agent posts as its own bot user, and
// `agentId` says so.
const isLorMessage = (message: Pick<Message, "authorId" | "agentId">) =>
  message.authorId === LOR_USER_ID || Boolean(message.agentId)

export const MESSAGE_GROUP_WINDOW_MS = 5 * 60 * 1000

const SENT_FADE: CSSStyle<ViewStyle> = {
  transitionProperty: "opacity",
  transitionDuration: STATE_MS,
  transitionTimingFunction: CSS_EASE_OUT,
}

// A message on its way to the server is dimmed and brightens in place once
// it lands. (A "Sending" line above the text moved the message when it
// went.) Only rows sent from this device carry the transition.
function sentFade(message: Message) {
  const pending = isOptimisticMessage(message)
  if (!pending && !message.clientKey) return undefined
  return [SENT_FADE, { opacity: pending ? 0.5 : 1 }]
}

export function messageDisplayName(message: Message) {
  return message.overrideName ?? message.author.name
}

function avatarInitial(message: Message) {
  return getAvatarInitials(messageDisplayName(message))
}

// Webhook/app posts author as the shared app user — no profile to show.
function authorPressHandler(
  message: Message,
  onPressAuthor?: (message: Message) => void
) {
  if (!onPressAuthor) return undefined
  if (message.overrideName || message.overrideAvatarUrl) return undefined
  return () => onPressAuthor(message)
}

export function areMessagesOnSameDay(left: string, right: string) {
  const leftDate = new Date(left)
  const rightDate = new Date(right)
  return (
    leftDate.getFullYear() === rightDate.getFullYear() &&
    leftDate.getMonth() === rightDate.getMonth() &&
    leftDate.getDate() === rightDate.getDate()
  )
}

function MessageAvatar({
  avatarColor,
  className,
  message,
  size = "sm",
  agent,
}: {
  avatarColor?: string | null
  className?: string
  message: Message
  size?: "xs" | "sm" | "md"
  // The channel agent wears its creature (decision 33).
  agent?: ChannelAgent | null
}) {
  const foreground = useThemeColor("foreground")
  // In a code session Lor's replies are its coding agent's.
  const coder = useSessionCoder()
  const isLor = isLorMessage(message)
  if (agent && isLor) {
    // The session gutter: centred on the 28px slot a person's avatar fills,
    // so an agent's row is no taller than anyone else's.
    if (size === "xs") {
      return (
        <View className="size-7 items-center justify-center">
          <AgentCreature creature={agent.creature} size={32} still />
        </View>
      )
    }
    return (
      <AgentCreature
        creature={agent.creature}
        size={size === "md" ? 48 : 40}
        still
      />
    )
  }
  if (coder && isLor && !agent) {
    const box = size === "md" ? 48 : size === "xs" ? 28 : 40
    return (
      <View
        accessibilityLabel={coder.name}
        className="items-center justify-center rounded-full bg-surface-secondary"
        style={{ height: box, width: box }}
      >
        <HarnessLogo harness={coder.harness} size={box * 0.58} />
      </View>
    )
  }
  const connector = message.overrideAvatarUrl
    ? null
    : connectorForName(message.overrideName)

  return (
    <Avatar
      avatarColor={avatarColor}
      className={className}
      color={isLor ? "accent" : "default"}
      fallback={
        connector ? (
          <ConnectorIcon color={foreground} connector={connector} size={18} />
        ) : (
          avatarInitial(message)
        )
      }
      image={message.overrideAvatarUrl ?? message.author.image}
      name={messageDisplayName(message)}
      size={size}
    />
  )
}

function PinnedBadge() {
  const accent = useThemeColor("accent")
  return (
    <View className="mb-one flex-row items-center gap-one">
      <HugeiconsIcon color={accent} icon={Pin02Icon} size={12} />
      <Text className="text-xs text-muted">Pinned</Text>
    </View>
  )
}

function AppBadge() {
  return (
    <Text className="rounded-sm bg-accent-soft px-one py-px text-[9px] font-bold text-accent">
      APP
    </Text>
  )
}

// A mid-run send was absorbed into the active run's next step boundary.
// (Queued sends surface in the composer's run-queue pill instead.)
function RoutedChip() {
  return (
    <View className="mt-one self-start rounded-lor-sm bg-accent-soft px-two py-one">
      <Text className="text-[11px] text-accent">
        Steering Lor&apos;s current answer
      </Text>
    </View>
  )
}

function MessageRowBody({
  message,
  onOpenThread,
  onAskLor,
  onJumpToMessage,
  onToggleReaction,
  sessionThreadRootId = null,
}: {
  message: Message
  onOpenThread?: (message: Message) => void
  onAskLor?: (message: Message, prompt?: string) => void
  onJumpToMessage?: (messageId: string) => void
  onToggleReaction?: (message: Message, emoji: string) => void
  // In a session: its approval cards stay after the decision.
  sessionThreadRootId?: string | null
}) {
  const accent = useThemeColor("accent")
  const isLor = isLorMessage(message)
  const isPending = isOptimisticMessage(message)
  const isStreaming = isLor && message.status === "pending"
  const isMeetingPost =
    ["attio", "granola", "circleback"].includes(
      connectorForName(message.overrideName) ?? ""
    ) && message.embeds.some(isMeetingCard)
  const hasTimeline =
    (message.lorToolCalls?.length ?? 0) > 0 ||
    (message.lorReasoningSegments?.length ?? 0) > 0
  // Someone pressed Stop: show who instead of the stock "Stopped." text.
  const lorStopped =
    isLor && message.status === "complete"
      ? (message.lorRun?.stopped ?? null)
      : null
  const content =
    lorStopped && isLorStoppedStockText(message.content)
      ? null
      : message.content

  return (
    <>
      {message.type === "plan_card" ? (
        <PlanCard message={message} onOpenThread={onOpenThread} />
      ) : message.type === "loop_card" || message.type === "loop_fire" ? (
        <LoopCard message={message} />
      ) : message.type === "proposal_card" ? (
        <ProposalCard message={message} />
      ) : message.type === "call_summary" ? (
        <CallSummaryCard message={message} />
      ) : (
        <>
          {message.type === "reply" ? (
            <ReplyPreview message={message} onJumpToMessage={onJumpToMessage} />
          ) : null}
          {isStreaming && (message.content || hasTimeline) ? (
            <LorWorkingFor
              background={runningTasksNote(message.lorToolCalls)}
              since={lorWorkStart(message)}
            />
          ) : null}
          {isLor &&
          message.lorReasoning &&
          (message.lorReasoningSegments?.length ?? 0) === 0 ? (
            <LorReasoning
              active={isStreaming && !message.content}
              text={message.lorReasoning}
            />
          ) : null}
          {isLor && hasTimeline ? (
            <LorMessageBody
              message={message}
              onCitationJump={onJumpToMessage}
              stopped={Boolean(lorStopped)}
              streaming={isStreaming}
            />
          ) : isLor && message.status === "failed" ? (
            <LorFailureNotice
              text={message.content || "Lor couldn't respond to that."}
            />
          ) : content && !isMeetingPost ? (
            <MessageContent
              content={content}
              mentions={message.mentions}
              onCitationJump={onJumpToMessage}
              streaming={isStreaming}
            />
          ) : null}
          {lorStopped ? <LorStoppedNote by={lorStopped.by} /> : null}
          {message.type === "forward" && message.forwarded ? (
            <ForwardedMessageCard forwarded={message.forwarded} />
          ) : null}
          {isStreaming && !message.content && !hasTimeline ? (
            <ThinkingIndicator />
          ) : null}
          {isLor && (message.lorTriggerMessageId || message.agentId) ? (
            <MessageApprovalCard
              channelId={message.channelId}
              messageId={message.id}
              threadRootId={sessionThreadRootId}
            />
          ) : null}
          {message.routedOutcome === "steered" ? <RoutedChip /> : null}
          {message.editedAt ? (
            <Text className="text-[11px] text-muted">(edited)</Text>
          ) : null}
        </>
      )}
      {message.remembered?.length ? (
        <View className="mt-two flex-row flex-wrap gap-one">
          {message.remembered.map((memory) => (
            <View
              className="flex-row items-center gap-two rounded-lor-sm border border-accent-soft bg-accent-soft px-two py-one"
              key={memory.path}
            >
              <HugeiconsIcon color={accent} icon={Brain01Icon} size={14} />
              <Text className="text-xs text-muted">
                {memory.action === "created"
                  ? "Saved to memory"
                  : "Updated memory"}{" "}
                <Text className="font-mono text-xs text-foreground">
                  {memory.path}
                </Text>
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {message.attachments?.length ? (
        <MessageAttachments
          attachments={message.attachments}
          messageId={message.id}
        />
      ) : null}
      {message.embeds.map((embed, index) =>
        isMeetingCard(embed) ? (
          <MeetingRecordingCard
            embed={embed}
            // recordingId keeps card state (transcript expand) pinned to the
            // recording if embeds reorder; eventLabel-matched embeds lack it.
            key={embed.meeting?.recordingId ?? `${embed.url}-${index}`}
            message={message}
            onAskLor={onAskLor}
          />
        ) : embed.githubAccess ? (
          <GithubAccessCard
            card={embed.githubAccess}
            key={`github-access-${embed.githubAccess.userId}`}
            messageId={message.id}
          />
        ) : isPlanAccess(embed.planAccess) ? (
          <PlanAccessCard
            card={embed.planAccess}
            key={`plan-access-${embed.planAccess.userId}`}
            messageId={message.id}
          />
        ) : (
          <MessageEmbed embed={embed} key={`${embed.url}-${index}`} />
        )
      )}
      {message.reactions.length > 0 ? (
        <View className="mt-one flex-row flex-wrap gap-one">
          {message.reactions.map((reaction) => (
            <PressableScale
              accessibilityLabel={`${reaction.emoji}, ${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}`}
              accessibilityRole="button"
              accessibilityState={{
                selected: reaction.reactedByCurrentUser,
              }}
              className={`min-h-7 flex-row items-center gap-one rounded-full border px-two py-one ${
                reaction.reactedByCurrentUser
                  ? "border-accent bg-accent-soft"
                  : "border-border bg-background"
              }`}
              // Not dimmed where reacting is off: the chip still reads.
              key={reaction.emoji}
              onPress={
                onToggleReaction && !isPending
                  ? () => {
                      triggerToggleHaptic(!reaction.reactedByCurrentUser)
                      onToggleReaction(message, reaction.emoji)
                    }
                  : undefined
              }
              scale={0.92}
            >
              <Text className="text-xs">{reaction.emoji}</Text>
              <Text
                className={`text-xs font-semibold ${
                  reaction.reactedByCurrentUser ? "text-accent" : "text-muted"
                }`}
              >
                {reaction.count}
              </Text>
            </PressableScale>
          ))}
        </View>
      ) : null}
      {onOpenThread && message.threadSummary ? (
        <ThreadFooter message={message} onOpenThread={onOpenThread} />
      ) : null}
    </>
  )
}

export function MessageRow({
  avatarColorByUserId,
  message,
  showHeader,
  onOpenThread,
  onAskLor,
  onJumpToMessage,
  onPressAuthor,
  isHighlighted = false,
  isActionHighlighted = false,
  onToggleReaction,
  layout = "chat",
  footer,
}: {
  avatarColorByUserId?: ReadonlyMap<string, string>
  message: Message
  showHeader: boolean
  onOpenThread?: (message: Message) => void
  // A meeting recording's questions for the channel's agent.
  onAskLor?: (message: Message, prompt?: string) => void
  onJumpToMessage?: (messageId: string) => void
  onPressAuthor?: (message: Message) => void
  isHighlighted?: boolean
  isActionHighlighted?: boolean
  onToggleReaction?: (message: Message, emoji: string) => void
  // A session transcript reads as a document: a small avatar in the gutter
  // on each turn's first message (Lor's too), no name row. Mirrors web's
  // message-item.tsx document layout.
  layout?: "chat" | "document"
  // Session: under the row's content, the action row of a finished Lor
  // reply (lor-reply-actions.tsx).
  footer?: ReactNode
}) {
  const isDocument = layout === "document"
  const prose = useMemo(
    () => ({
      document: isDocument,
      muted: isDocument && message.routedToLor === false,
    }),
    [isDocument, message.routedToLor]
  )
  const channelAgent = useMessageAgent(message.agentId)
  if (message.type === "agent_session") return null
  const isLor = isLorMessage(message)
  // In a session Lor's own are the coding agent's; only an agent that
  // joined posts as itself.
  const agent = isLor && (!isDocument || message.agentId) ? channelAgent : null
  const displayName = agent?.name ?? messageDisplayName(message)
  const isApp = Boolean(message.overrideName || message.overrideAvatarUrl)
  const authorPress = authorPressHandler(message, onPressAuthor)
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  })
  const avatarColor =
    message.author.avatarColor ?? avatarColorByUserId?.get(message.author.id)

  if (isDocument) {
    return (
      <View
        className={`${showHeader ? "pt-three" : ""} ${
          isHighlighted ? "bg-accent-soft" : ""
        } relative flex-row gap-three px-four pb-[3px]`}
      >
        {isActionHighlighted ? (
          <Animated.View
            className="absolute inset-0 bg-surface-secondary"
            entering={FadeIn.duration(70)}
            exiting={FadeOut.duration(180)}
            pointerEvents="none"
          />
        ) : null}
        {isHighlighted ? (
          <View className="absolute inset-y-0 left-0 w-[3px] bg-accent" />
        ) : null}
        <View className="w-7 pt-px">
          {showHeader ? (
            <Pressable
              accessibilityElementsHidden
              accessible={false}
              disabled={!authorPress}
              importantForAccessibility="no-hide-descendants"
              onPress={authorPress}
            >
              <MessageAvatar
                agent={agent}
                avatarColor={avatarColor}
                className="size-7"
                message={message}
                size="xs"
              />
            </Pressable>
          ) : null}
        </View>
        <Animated.View
          className="min-w-0 flex-1 gap-[2px]"
          style={sentFade(message)}
        >
          {message.pinned ? <PinnedBadge /> : null}
          <MessageProseContext.Provider value={prose}>
            <MessageRowBody
              message={message}
              onAskLor={onAskLor}
              onJumpToMessage={onJumpToMessage}
              onOpenThread={onOpenThread}
              onToggleReaction={onToggleReaction}
              sessionThreadRootId={message.threadRootId}
            />
          </MessageProseContext.Provider>
          {footer}
        </Animated.View>
      </View>
    )
  }

  return (
    <View
      className={`${showHeader ? "py-three" : "py-[3px]"} ${
        isHighlighted ? "bg-accent-soft" : ""
      } relative flex-row gap-three px-four`}
    >
      {isActionHighlighted ? (
        <Animated.View
          className="absolute inset-0 bg-surface-secondary"
          entering={FadeIn.duration(70)}
          exiting={FadeOut.duration(180)}
          pointerEvents="none"
        />
      ) : null}
      {isHighlighted ? (
        <View className="absolute inset-y-0 left-0 w-[3px] bg-accent" />
      ) : null}
      <View className="min-w-10 pt-px">
        {showHeader ? (
          <Pressable
            accessibilityElementsHidden
            accessible={false}
            disabled={!authorPress}
            importantForAccessibility="no-hide-descendants"
            onPress={authorPress}
          >
            <MessageAvatar
              agent={agent}
              avatarColor={avatarColor}
              message={message}
            />
          </Pressable>
        ) : null}
      </View>
      <Animated.View
        className="min-w-0 flex-1 gap-[2px]"
        style={sentFade(message)}
      >
        {message.pinned ? <PinnedBadge /> : null}
        {showHeader ? (
          <View className="flex-row items-baseline gap-two">
            <Text
              accessibilityLabel={
                authorPress ? `View ${displayName}'s profile` : undefined
              }
              accessibilityRole={authorPress ? "button" : undefined}
              className={
                isLor
                  ? "text-[15px] font-bold tracking-[-0.1px] text-accent"
                  : "text-[15px] font-bold tracking-[-0.1px] text-foreground"
              }
              onPress={authorPress}
              suppressHighlighting
            >
              {displayName}
            </Text>
            {isApp ? <AppBadge /> : null}
            <Text className="text-xs font-medium text-muted">{time}</Text>
          </View>
        ) : null}
        <MessageRowBody
          message={message}
          onAskLor={onAskLor}
          onJumpToMessage={onJumpToMessage}
          onOpenThread={onOpenThread}
          onToggleReaction={onToggleReaction}
        />
        {footer}
      </Animated.View>
    </View>
  )
}

export function ThreadRootMessage({
  avatarColorByUserId,
  message,
  isHighlighted = false,
  isActionHighlighted = false,
  onJumpToMessage,
  onPressAuthor,
  onToggleReaction,
}: {
  avatarColorByUserId?: ReadonlyMap<string, string>
  message: Message
  isHighlighted?: boolean
  isActionHighlighted?: boolean
  onJumpToMessage?: (messageId: string) => void
  onPressAuthor?: (message: Message) => void
  onToggleReaction?: (message: Message, emoji: string) => void
}) {
  const channelAgent = useMessageAgent(message.agentId)
  if (message.type === "agent_session") return null
  const isLor = isLorMessage(message)
  const agent = isLor ? channelAgent : null
  const displayName = agent?.name ?? messageDisplayName(message)
  const isApp = Boolean(message.overrideName || message.overrideAvatarUrl)
  const authorPress = authorPressHandler(message, onPressAuthor)

  return (
    <View
      className={`${
        isHighlighted ? "bg-accent-soft" : ""
      } relative gap-two px-four pb-one pt-three`}
    >
      {isActionHighlighted ? (
        <Animated.View
          className="absolute inset-0 bg-surface-secondary"
          entering={FadeIn.duration(70)}
          exiting={FadeOut.duration(180)}
          pointerEvents="none"
        />
      ) : null}
      {isHighlighted ? (
        <View className="absolute inset-y-0 left-0 w-[3px] bg-accent" />
      ) : null}
      <View className="flex-row items-center gap-three">
        <Pressable
          accessibilityElementsHidden
          accessible={false}
          disabled={!authorPress}
          importantForAccessibility="no-hide-descendants"
          onPress={authorPress}
        >
          <MessageAvatar
            avatarColor={
              message.author.avatarColor ??
              avatarColorByUserId?.get(message.author.id)
            }
            message={message}
            size="md"
            agent={agent}
          />
        </Pressable>
        <View className="min-w-0 flex-1 gap-px">
          <View className="flex-row items-center gap-two">
            <Text
              accessibilityLabel={
                authorPress ? `View ${displayName}'s profile` : undefined
              }
              accessibilityRole={authorPress ? "button" : undefined}
              className={
                isLor
                  ? "text-base font-bold tracking-[-0.2px] text-accent"
                  : "text-base font-bold tracking-[-0.2px] text-foreground"
              }
              numberOfLines={1}
              onPress={authorPress}
              suppressHighlighting
            >
              {displayName}
            </Text>
            {isApp ? <AppBadge /> : null}
          </View>
          <Text className="text-xs font-medium text-muted">
            {formatDateTime(message.createdAt)}
          </Text>
        </View>
      </View>
      <View className="gap-[2px]">
        {message.pinned ? <PinnedBadge /> : null}
        <MessageRowBody
          message={message}
          onJumpToMessage={onJumpToMessage}
          onToggleReaction={onToggleReaction}
        />
      </View>
    </View>
  )
}

function ReplyPreview({
  message,
  onJumpToMessage,
}: {
  message: Message
  onJumpToMessage?: (messageId: string) => void
}) {
  const referenced = message.referencedMessage
  const repliedAgent = useMessageAgent(referenced?.agentId)
  // The agent a reply is to: its own bot user wrote it, or Lor did.
  const agent =
    referenced && (referenced.author.id === LOR_USER_ID || referenced.agentId)
      ? repliedAgent
      : null
  const referencedName = referenced
    ? (agent?.name ?? referenced.overrideName ?? referenced.author.name)
    : null
  const canJump = !!referenced && !!onJumpToMessage
  const Quote = canJump ? PressableScale : View

  return (
    <Quote
      accessibilityLabel={
        referencedName
          ? canJump
            ? `Jump to message from ${referencedName}`
            : `Replying to ${referencedName}`
          : "Original message was deleted"
      }
      accessibilityRole={canJump ? "button" : undefined}
      className="mb-one min-h-7 flex-row items-center gap-two"
      {...(canJump
        ? {
            feedback: "dim" as const,
            onPress: () => {
              if (referenced) onJumpToMessage?.(referenced.id)
            },
          }
        : null)}
    >
      <View className="ml-two h-5 w-px bg-border" />
      {agent ? (
        <AgentCreature creature={agent.creature} size={32} still />
      ) : referenced && referencedName ? (
        <Avatar
          avatarColor={referenced.author.avatarColor}
          fallback={getAvatarInitials(referencedName)}
          image={referenced.overrideAvatarUrl ?? referenced.author.image}
          name={referencedName}
          size="xs"
        />
      ) : null}
      <Text className="shrink-0 text-xs font-semibold text-muted">
        {referencedName ?? "Original message was deleted"}
      </Text>
      {referenced?.content ? (
        <Text className="min-w-0 flex-1 text-xs text-muted" numberOfLines={1}>
          {/* Resolve the quoted message's stored `<@uuid>` mention tokens; the
              API attaches the mentions its content references. */}
          {toSearchPreviewText(referenced.content, referenced.mentions ?? [])}
        </Text>
      ) : null}
    </Quote>
  )
}

function ThreadFooter({
  message,
  onOpenThread,
}: {
  message: Message
  onOpenThread: (message: Message) => void
}) {
  const [muted, background] = useThemeColor(["muted", "background"])
  const agentById = useAgentById()
  const summary = message.threadSummary
  if (!summary) return null

  const replyLabel = `${summary.replyCount} ${
    summary.replyCount === 1 ? "reply" : "replies"
  }`

  return (
    <PressableRow
      accessibilityLabel={`${replyLabel}. Last reply ${timeAgo(summary.lastReplyAt)}`}
      accessibilityRole="button"
      className="-ml-two mt-two min-h-9 flex-row items-center gap-two py-one pl-two pr-two"
      highlightClassName="rounded-lor-sm"
      hitSlop={{ top: 4, bottom: 4 }}
      onPress={() => onOpenThread(message)}
    >
      <View className="flex-row pl-one">
        {summary.participants.slice(0, 3).map((participant, index) => {
          const agent = agentById(participant.id)
          return agent ? (
            <View
              className={`size-6 items-center justify-center rounded-full ${index === 0 ? "" : "-ml-two"}`}
              key={participant.id}
              style={{ backgroundColor: background }}
            >
              <AgentCreature creature={agent.creature} size={24} still />
            </View>
          ) : (
            <Avatar
              avatarColor={participant.avatarColor}
              className={index === 0 ? "size-6" : "-ml-two size-6"}
              fallback={getAvatarInitials(participant.name)}
              image={participant.image}
              key={participant.id}
              name={participant.name}
              size="xs"
              style={{ borderColor: background, borderWidth: 2 }}
            />
          )
        })}
      </View>
      <Text className="text-[13px] font-semibold text-accent">
        {replyLabel}
      </Text>
      <Text className="min-w-0 flex-1 text-[13px] text-muted" numberOfLines={1}>
        Last reply {timeAgo(summary.lastReplyAt)}
      </Text>
      <HugeiconsIcon color={muted} icon={ArrowRight01Icon} size={15} />
    </PressableRow>
  )
}

export function DatePill({
  label,
  className = "",
}: {
  label: string
  className?: string
}) {
  return (
    <Text
      className={`rounded-full border border-separator bg-background px-[10px] py-[2px] text-xs font-medium text-muted ${className}`}
    >
      {label}
    </Text>
  )
}

export function MessageDateDivider({ date }: { date: string }) {
  return (
    <View className="flex-row items-center py-three">
      <View className="h-px flex-1 bg-separator" />
      <DatePill label={formatDateDivider(date)} />
      <View className="h-px flex-1 bg-separator" />
    </View>
  )
}
