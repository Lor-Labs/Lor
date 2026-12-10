import {
  ArrowRight01Icon,
  BrainIcon,
  Pin02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { LOR_USER_ID } from "@repo/db/constants"
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui/components/alert-dialog"
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { Button } from "@repo/ui/components/button"
import {
  Tooltip,
  TooltipContent,
  TooltipCreateHandle,
  TooltipTrigger,
} from "@repo/ui/components/tooltip"
import { cn } from "@repo/ui/lib/utils"
import { getAvatarInitials } from "@repo/utils/avatar-colors"
import { formatTime, timeAgo } from "@repo/utils/date"
import { isLorStoppedStockText } from "@repo/utils/lor"
import { memo, useCallback, useEffect, useRef, useState } from "react"
import { AgentAvatar } from "@/components/agent/agent-avatar"
import { AgentCreature } from "@/components/agent/agent-creature"
import { useAgentById, useMessageAgent } from "@/components/agent/channel-agent"
import { AgentAskMarker } from "@/components/chat/agent-ask"
import { AgentPostWork } from "@/components/chat/agent-post-work"
import { MessageApprovalCard } from "@/components/chat/approval-card"
import type { MentionCandidate } from "@/components/chat/composer/mention-types"
import { EmbedCard } from "@/components/chat/embed-card"
import { ForwardedMessageCard } from "@/components/chat/forwarded-message-card"
import { LoopCard } from "@/components/chat/loop-card"
import { LorFailureNotice } from "@/components/chat/lor-failure-notice"
import { LorMessageBody } from "@/components/chat/lor-message-body"
import { LorReasoning } from "@/components/chat/lor-reasoning"
import { LorReplyActions } from "@/components/chat/lor-reply-actions"
import { LorStoppedNote } from "@/components/chat/lor-stopped-note"
import {
  LorWorkingFor,
  lorWorkedMs,
  lorWorkStart,
} from "@/components/chat/lor-work-time"
import { MessageActionBar } from "@/components/chat/message-action-bar"
import { AttachmentGrid } from "@/components/chat/message-attachment"
import {
  BubbleFold,
  BubbleRow,
  ReplyQuote,
} from "@/components/chat/message-bubble"
import { MessageEditInput } from "@/components/chat/message-edit-input"
import { MessageEmbeds } from "@/components/chat/message-embeds"
import { MessageMarkdown } from "@/components/chat/message-markdown"
import { PlanCard } from "@/components/chat/plan-card"
import { ProposalCard } from "@/components/chat/proposal-card"
import { RewindDivider } from "@/components/chat/rewind-divider"
import { SessionCard, startedSession } from "@/components/chat/session-card"
import { ThinkingIndicator } from "@/components/chat/thinking-indicator"
import {
  SessionAgentAvatar,
  useSessionAgent,
} from "@/components/session/session-agent"
import { UserProfilePopover } from "@/components/ui/user-profile-card"
import type { RunModelLabel } from "@/hooks/use-agent-models"
import { useEditableRow } from "@/hooks/use-message-editing"
import type { Message } from "@/lib/api-types"
import { connectorMessageEmbed } from "@/lib/connector-message-embed"
import {
  connectorAvatarClassName,
  connectorForName,
  connectorLogo,
} from "@/lib/connector-ui"
import { runningTasksNote } from "@/lib/lor-subagents"
import { toSearchPreviewText } from "@/lib/search-preview"

interface MessageItemProps {
  message: Message
  showHeader: boolean
  /** Let thread message bodies reclaim the avatar gutter once they clear it. */
  wrapContentAroundAvatar?: boolean
  currentUserId?: string
  isBlocked?: boolean
  isReplyTarget?: boolean
  onReact?: (messageId: string, emoji: string) => void
  onReply?: (message: Message) => void
  onReplyInThread?: (message: Message) => void
  // Session: forward a message into the channel chat.
  onForward?: (message: Message) => void
  // Session: a new session from one of Lor's finished replies.
  onFork?: (message: Message) => Promise<unknown>
  // Session: the newest Lor reply keeps its reply time in view.
  isLatestLorReply?: boolean
  // Session: a Lor reply whose turn goes on (paused on approvals, or resumed
  // in a later reply). The turn's last reply gets the action row.
  midTurn?: boolean
  // Session: "Rewind to here" under the reply. `canRewind` (set per message)
  // when it is on the current line, not the newest turn, and Lor is idle.
  onRewind?: (message: Message) => Promise<unknown>
  canRewind?: boolean
  rewindRestoresFiles?: boolean
  // Session: names the model a Lor reply ran on, shown beside its time.
  modelLabel?: (model: string) => RunModelLabel
  onOpenThread?: (rootMessageId: string) => void
  onDelete?: (messageId: string) => void
  onEdit?: (messageId: string, content: string) => void
  onTogglePin?: (messageId: string, currentlyPinned: boolean) => void
  canPin?: boolean
  mentionCandidates?: MentionCandidate[]
  onJumpToMessage?: (messageId: string) => void
  // Session transcript: reads as a document. Each turn has a small avatar in
  // a narrow gutter and no name row. A chat's own thread is bubbles
  // (message-bubble.tsx).
  layout?: "chat" | "document" | "bubble"
  // Bubble layout: the last of its sender's group, which wears the face.
  endsGroup?: boolean
  // Another conversation's message shown for context (a session's starting
  // context fold): no action bar or reply actions.
  readOnly?: boolean
  // An agent's post waiting on this person's answer: it gets the marker.
  asked?: boolean
  // And the answer is something done on the agent's computer.
  askedOnComputer?: boolean
}

const PREVIEW_MAX_CHARS = 100

// Prefer the mentions the API now attaches to the quoted message; fall back to
// the channel's mentionable users for optimistic sends and older payloads that
// predate that field. Converting before truncating also stops a token being
// sliced in half mid-uuid.
function replyPreviewText(
  referencedMessage: NonNullable<Message["referencedMessage"]>,
  mentionCandidates?: MentionCandidate[]
) {
  const mentions = referencedMessage.mentions?.length
    ? referencedMessage.mentions
    : (mentionCandidates ?? []).map((candidate) => ({
        id: candidate.id,
        name: candidate.name ?? candidate.label,
      }))
  const text = toSearchPreviewText(referencedMessage.content, mentions)
  return text.length > PREVIEW_MAX_CHARS
    ? `${text.slice(0, PREVIEW_MAX_CHARS)}...`
    : text
}

function ReplyPreview({
  referencedMessage,
  mentionCandidates,
  onJumpToMessage,
  compact = false,
}: {
  referencedMessage: Message["referencedMessage"]
  mentionCandidates?: MentionCandidate[]
  onJumpToMessage?: (messageId: string) => void
  // Document layout: the curve starts at the 28px gutter avatar's center.
  compact?: boolean
}) {
  const repliedAgent = useMessageAgent(referencedMessage?.agentId)
  const connector = (
    <div
      className={cn(
        "mb-1 h-3 rounded-tl-md border-t-2 border-l-2 border-muted-foreground/40",
        compact ? "ml-3 w-7" : "ml-4 w-8"
      )}
    />
  )
  if (!referencedMessage) {
    return (
      <div
        className={cn(
          "mb-0.5 flex items-center gap-2 text-xs text-muted-foreground italic",
          !compact && "pl-6"
        )}
      >
        {connector}
        <span>Original message was deleted</span>
      </div>
    )
  }

  const author = referencedMessage.author
  // The agent a reply is to: its own bot user wrote it, or Lor did.
  const agent =
    author.id === LOR_USER_ID || referencedMessage.agentId ? repliedAgent : null
  const referencedName =
    agent?.name ?? referencedMessage.overrideName ?? author.name
  const referencedAvatar = referencedMessage.overrideAvatarUrl ?? author.image
  const referencedConnector = referencedMessage.overrideAvatarUrl
    ? null
    : connectorForName(referencedMessage.overrideName)
  const ReferencedConnectorMark = referencedConnector
    ? connectorLogo(referencedConnector)
    : null
  const truncatedContent = replyPreviewText(
    referencedMessage,
    mentionCandidates
  )

  return (
    <button
      type="button"
      onClick={() => onJumpToMessage?.(referencedMessage.id)}
      className="mb-0.5 flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-xs hover:opacity-80"
    >
      {connector}
      {agent ? (
        <AgentAvatar creature={agent.creature} size={16} />
      ) : (
        <Avatar size="sm" className="size-4">
          {referencedAvatar && (
            <AvatarImage src={referencedAvatar} alt={referencedName} />
          )}
          <AvatarFallback
            avatarColor={author.avatarColor}
            className={cn(
              "text-[8px] font-semibold",
              referencedConnector &&
                connectorAvatarClassName(referencedConnector)
            )}
            fallbackSeed={referencedName}
          >
            {ReferencedConnectorMark ? (
              <ReferencedConnectorMark className="size-2.5" />
            ) : (
              getAvatarInitials(referencedName)
            )}
          </AvatarFallback>
        </Avatar>
      )}
      <span className="shrink-0 font-semibold text-foreground/80">
        {referencedName}
      </span>
      {truncatedContent && (
        <span className="truncate text-muted-foreground">
          {truncatedContent}
        </span>
      )}
    </button>
  )
}

function ThreadFooter({
  summary,
  onClick,
  chip = false,
}: {
  summary: NonNullable<Message["threadSummary"]>
  onClick: () => void
  // Bubble layout: a pill that hangs off the bubble, on its side.
  chip?: boolean
}) {
  const replyLabel =
    summary.replyCount === 1 ? "1 reply" : `${summary.replyCount} replies`
  const agentById = useAgentById()
  const faceSize = chip ? 20 : 22
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group/thread items-center gap-2 text-[12.5px]",
        chip
          ? "mt-0.5 inline-flex max-w-full cursor-pointer rounded-full border border-border/70 py-[3px] pr-2.5 pl-[3px] outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.98]"
          : // `bg-sidebar` is the one token below `--background` in the surface
            // hierarchy — gives a "deeper / pressed-in" hover in both themes.
            "mt-1.5 flex w-full max-w-[480px] cursor-pointer rounded-lg border border-transparent py-1 pr-2 pl-1 transition-colors hover:border-border/70 hover:bg-sidebar/50"
      )}
    >
      <div className="flex shrink-0 -space-x-1.5">
        {summary.participants.slice(0, 3).map((p) => {
          const agent = agentById(p.id)
          return agent ? (
            <AgentAvatar
              key={p.id}
              creature={agent.creature}
              size={faceSize}
              label={agent.name}
            />
          ) : (
            <span
              key={p.id}
              className={cn(
                "rounded-full ring-2 ring-background",
                !chip && "transition-[box-shadow] group-hover/thread:ring-card"
              )}
            >
              <Avatar size="sm" className={chip ? "size-5" : "size-[22px]"}>
                {p.image && <AvatarImage src={p.image} alt={p.name} />}
                <AvatarFallback
                  avatarColor={p.avatarColor}
                  className="text-[10px] font-semibold"
                  fallbackSeed={p.name}
                >
                  {getAvatarInitials(p.name)}
                </AvatarFallback>
              </Avatar>
            </span>
          )
        })}
      </div>
      {chip ? (
        <>
          <span className="shrink-0 font-medium text-foreground">
            {replyLabel}
          </span>
          <span className="truncate text-muted-foreground">
            {timeAgo(summary.lastReplyAt)}
          </span>
        </>
      ) : (
        <>
          <span className="shrink-0 font-semibold text-primary group-hover/thread:underline">
            {replyLabel}
          </span>
          <span className="truncate text-muted-foreground">
            Last reply {timeAgo(summary.lastReplyAt)}
          </span>
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className="-mr-0.5 ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread:opacity-100"
            strokeWidth={2.25}
          />
        </>
      )}
    </button>
  )
}

function ReactionPills({
  reactions,
  currentUserId,
  onReact,
  edge = false,
}: {
  reactions: Message["reactions"]
  currentUserId: string | undefined
  onReact: (emoji: string) => void
  // Bubble layout: the chips sit on the lower edge of the message's last
  // surface, ringed in the thread's colour so they read as cut out of it.
  edge?: boolean
}) {
  const [tooltipHandle] = useState(() => TooltipCreateHandle<string>())

  return (
    <div
      className={cn(
        "flex flex-wrap gap-1",
        edge ? "relative z-10 -mt-2 px-3" : "mt-1"
      )}
    >
      {reactions.map((reaction) => {
        const reactors = reaction.reactors ?? []
        const names = reactors.map((r) =>
          r.id === currentUserId ? "You" : r.name
        )
        const tooltipText =
          names.length > 0
            ? `${names.join(", ")} reacted with ${reaction.emoji}`
            : `${reaction.count} reaction${reaction.count !== 1 ? "s" : ""}`

        return (
          <TooltipTrigger
            key={reaction.emoji}
            handle={tooltipHandle}
            payload={tooltipText}
            render={
              <button
                type="button"
                onClick={() => onReact(reaction.emoji)}
                aria-pressed={reaction.reactedByCurrentUser}
                className={cn(
                  "relative inline-flex cursor-pointer items-center gap-1 rounded-full pointer-fine:after:absolute pointer-fine:after:left-full pointer-fine:after:h-full pointer-fine:after:w-1",
                  edge
                    ? // Solid mixes, not alpha: a chip covers the bubble's edge.
                      cn(
                        "h-[22px] px-[7px] text-[12px] tabular-nums leading-none outline-none ring-2 ring-background transition-[background-color,scale] duration-150 ease-out focus-visible:ring-ring/60 active:scale-[0.96]",
                        reaction.reactedByCurrentUser
                          ? "bg-[color-mix(in_oklab,var(--primary)_28%,var(--background))] text-foreground hover:bg-[color-mix(in_oklab,var(--primary)_36%,var(--background))]"
                          : "bg-[color-mix(in_oklab,var(--foreground)_12%,var(--background))] text-foreground/80 hover:bg-[color-mix(in_oklab,var(--foreground)_17%,var(--background))]"
                      )
                    : cn(
                        "border px-2 py-0.5 text-xs transition-colors",
                        reaction.reactedByCurrentUser
                          ? "border-primary/40 bg-primary/15 text-primary hover:bg-primary/20"
                          : "border-border/70 bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                      )
                )}
              />
            }
          >
            <span>{reaction.emoji}</span>
            <span>{reaction.count}</span>
          </TooltipTrigger>
        )
      })}
      <Tooltip handle={tooltipHandle}>
        {({ payload }) => <TooltipContent side="top">{payload}</TooltipContent>}
      </Tooltip>
    </div>
  )
}

export const MessageItem = memo(function MessageItem({
  message,
  showHeader,
  wrapContentAroundAvatar = false,
  currentUserId,
  isBlocked = false,
  isReplyTarget = false,
  onReact,
  onReply,
  onReplyInThread,
  onForward,
  onFork,
  isLatestLorReply = false,
  midTurn = false,
  onRewind,
  canRewind = false,
  rewindRestoresFiles = false,
  modelLabel,
  onOpenThread,
  onDelete,
  onEdit,
  onTogglePin,
  canPin = false,
  mentionCandidates,
  onJumpToMessage,
  layout = "chat",
  endsGroup = true,
  readOnly = false,
  asked = false,
  askedOnComputer = false,
}: MessageItemProps) {
  const author = message.author
  // Lor in a channel's chat or thread is the channel's agent: its name and
  // creature (reference/always-on-agents.md, decisions 32 and 33).
  const messageAgent = useMessageAgent(message.agentId)
  // An agent's message is by its own bot user; Lor's own is the first
  // agent's. In a session Lor's own are the coding agent's, and only an
  // agent that joined posts as itself.
  const byAgent = message.authorId === LOR_USER_ID || !!message.agentId
  const agent =
    byAgent && (layout !== "document" || message.agentId) ? messageAgent : null
  const agentInFlight =
    !!agent && (!!message.streaming || message.status === "pending")
  // Webhook/connector messages render an overridden identity and aren't a
  // real user — no profile popover.
  const isApp =
    !agent && (!!message.overrideName || !!message.overrideAvatarUrl)
  const plainAuthor = isApp || !!agent
  // Mirrored from a linked Discord channel, by someone who hasn't linked
  // their Lor account (reference/always-on-agents.md §10).
  const fromDiscord =
    isApp &&
    !!message.overrideAvatarUrl?.startsWith("https://cdn.discordapp.com/")
  // In a code session Lor's replies are its coding agent's, Claude or Codex.
  const sessionAgentContext = useSessionAgent()
  const sessionAgent =
    message.authorId === LOR_USER_ID && layout === "document" && !agent
      ? sessionAgentContext
      : null
  const displayName =
    agent?.name ?? sessionAgent?.name ?? message.overrideName ?? author.name
  const avatarUrl = message.overrideAvatarUrl ?? author.image
  // Connector-named bot posts ("GitHub", "Linear") wear the provider mark
  // when no uploaded avatar is set.
  const connectorKey = message.overrideAvatarUrl
    ? null
    : connectorForName(message.overrideName)
  const ConnectorMark = connectorKey ? connectorLogo(connectorKey) : null
  const [isActionBarPinned, setIsActionBarPinned] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [showBlockedContent, setShowBlockedContent] = useState(false)
  const wasInFlight = useRef(false)
  if (message.streaming || message.status === "pending") {
    wasInFlight.current = true
  }

  useEffect(() => {
    setShowBlockedContent(false)
  }, [message.id])

  const isOwnMessage = !!currentUserId && currentUserId === message.authorId
  // Match the broadcast tokens recognized by messaging fanout, including app posts.
  const hasBroadcastMention = /(^|\s)@(chat|here)\b/i.test(
    message.content ?? ""
  )
  const canWrapUnderAvatar = wrapContentAroundAvatar && byAgent
  const isDocument = layout === "document"
  const isReply = message.type === "reply"
  const hasToolCalls = (message.lorToolCalls?.length ?? 0) > 0
  const hasReasoningSegments = (message.lorReasoningSegments?.length ?? 0) > 0
  // An agent's post in a chat's bubbles: what it did sits in a fold above
  // the bubble, and the bubble holds only what it said.
  const agentPostWork =
    layout === "bubble" && message.type === "agent_post" && hasToolCalls
  // Someone pressed Stop: show who instead of the stock "Stopped." text.
  const lorStopped =
    message.authorId === LOR_USER_ID &&
    !message.streaming &&
    message.status === "complete"
      ? (message.lorRun?.stopped ?? null)
      : null
  const lorContent =
    lorStopped && isLorStoppedStockText(message.content) ? "" : message.content

  const handleCopyText = useCallback(() => {
    if (!message.content) return

    void navigator.clipboard.writeText(message.content).catch(() => {})
  }, [message.content])

  const handleReact = useCallback(
    (emoji: string) => {
      if (!currentUserId) return
      if (!onReact) return

      onReact(message.id, emoji)
    },
    [currentUserId, message.id, onReact]
  )

  const handleReply = useCallback(() => {
    onReply?.(message)
  }, [message, onReply])

  const handleReplyInThread = useCallback(() => {
    onReplyInThread?.(message)
  }, [message, onReplyInThread])

  const handleForward = useCallback(() => {
    onForward?.(message)
  }, [message, onForward])
  // A finished message with text, Lor's or a person's; never a placeholder,
  // an event line or a card. Mirrors the gateway's loadForwardSnapshot.
  const canForward =
    Boolean(onForward) &&
    (message.type === "default" || message.type === "reply") &&
    message.status === "complete" &&
    !message.streaming &&
    Boolean(message.content?.trim())

  const handleFork = useCallback(
    () => onFork?.(message) ?? Promise.resolve(),
    [message, onFork]
  )
  const handleRewind = useCallback(
    () => onRewind?.(message) ?? Promise.resolve(),
    [message, onRewind]
  )
  // The API checks the turn saved; this only hides it where it can't apply.
  const canFork =
    Boolean(onFork) &&
    message.authorId === LOR_USER_ID &&
    (message.type === "default" || message.type === "reply") &&
    message.status === "complete" &&
    !message.streaming
  // Lor's replies in a session get an action row under them instead of the
  // floating bar, once the reply is finished.
  const lorReplyRow = isDocument && message.authorId === LOR_USER_ID
  const turnFinished =
    !message.streaming && message.status !== "pending" && !midTurn

  const handleOpenThread = useCallback(() => {
    onOpenThread?.(message.id)
  }, [message.id, onOpenThread])

  // Channel-level messages (not thread replies) can host a thread.
  const canStartThread = !message.threadRootId && !!onReplyInThread

  const handleDeleteRequest = useCallback(() => {
    setIsDeleteDialogOpen(true)
  }, [])

  const handleDeleteConfirm = useCallback(() => {
    onDelete?.(message.id)
    setIsDeleteDialogOpen(false)
  }, [message.id, onDelete])

  const handleTogglePin = useCallback(() => {
    onTogglePin?.(message.id, message.pinned)
  }, [message.id, message.pinned, onTogglePin])

  // Set when the edit was opened with Up from a composer: saving or
  // cancelling goes back to typing there, as in Slack.
  const editReturnFocusRef = useRef<HTMLElement | null>(null)
  const endEdit = useCallback(() => {
    setIsEditing(false)
    const returnTo = editReturnFocusRef.current
    editReturnFocusRef.current = null
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true })
  }, [])

  const handleEditRequest = useCallback(() => {
    editReturnFocusRef.current = null
    setIsEditing(true)
  }, [])

  const handleEditFromComposer = useCallback(() => {
    const active = document.activeElement
    editReturnFocusRef.current = active instanceof HTMLElement ? active : null
    setIsEditing(true)
  }, [])

  // The rows whose action bar offers Edit.
  const canEditFromComposer =
    isOwnMessage &&
    !readOnly &&
    !lorReplyRow &&
    !isBlocked &&
    message.type !== "agent_session" &&
    message.type !== "plan_card" &&
    message.type !== "loop_card" &&
    message.type !== "loop_fire" &&
    message.type !== "proposal_card"
  useEditableRow(
    onEdit,
    message.id,
    message.createdAt,
    canEditFromComposer ? handleEditFromComposer : undefined
  )

  const handleEditSave = useCallback(
    (content: string) => {
      onEdit?.(message.id, content)
      endEdit()
    },
    [message.id, onEdit, endEdit]
  )

  if (message.type === "agent_session") return null

  if (isBlocked && !showBlockedContent) {
    return (
      <div data-message-id={message.id} className="px-4 py-1">
        <button
          type="button"
          className="text-xs text-muted-foreground/60 transition-colors hover:text-muted-foreground"
          onClick={() => setShowBlockedContent(true)}
        >
          Blocked message — click to reveal
        </button>
      </div>
    )
  }

  const inFlight = Boolean(message.streaming) || message.status === "pending"
  // What a message shows, top to bottom. Every layout draws these in this
  // order; the bubble layout puts the talk in a bubble and the rest under it.
  // The empty in-flight reply already shows ThinkingIndicator.
  const workingFor =
    message.authorId === LOR_USER_ID &&
    inFlight &&
    !isEditing &&
    (message.content ||
      message.lorReasoning ||
      hasReasoningSegments ||
      hasToolCalls) ? (
      <LorWorkingFor
        since={lorWorkStart(message)}
        background={runningTasksNote(message.lorToolCalls)}
      />
    ) : null
  const reasoning =
    message.lorReasoning && !hasReasoningSegments && !hasToolCalls ? (
      <LorReasoning
        text={message.lorReasoning}
        active={!!message.streaming && !message.content}
      />
    ) : null
  // Which form the body takes: the edit box, an in-flight or failed notice,
  // Lor's body with its tool trail, a connector's card, nothing, or text.
  const bodyKind = isEditing
    ? "edit"
    : inFlight &&
        !message.content &&
        !message.lorReasoning &&
        !hasReasoningSegments &&
        !hasToolCalls
      ? "thinking"
      : message.status === "failed" &&
          message.authorId === LOR_USER_ID &&
          !hasToolCalls &&
          !hasReasoningSegments
        ? "failed"
        : (hasToolCalls || hasReasoningSegments) && !agentPostWork
          ? "lor"
          : connectorKey && message.embeds.length > 0
            ? "none"
            : connectorKey && message.content
              ? "card"
              : lorStopped && !lorContent
                ? "none"
                : "text"
  const body =
    bodyKind === "edit" ? (
      <MessageEditInput
        initialContent={message.content ?? ""}
        mentions={message.mentions}
        onSave={handleEditSave}
        onCancel={endEdit}
        mentionCandidates={mentionCandidates}
      />
    ) : bodyKind === "thinking" ? (
      // In-flight Lor reply: `streaming` covers the live client, while
      // `status === "pending"` survives a reload / late thread join. Once
      // reasoning starts, that block takes over the "thinking" affordance.
      <ThinkingIndicator />
    ) : bodyKind === "failed" ? (
      <LorFailureNotice
        arrived={wasInFlight.current}
        text={message.content || "Lor couldn't respond to that."}
      />
    ) : bodyKind === "lor" ? (
      <LorMessageBody
        content={lorContent}
        toolCalls={message.lorToolCalls ?? []}
        reasoningSegments={message.lorReasoningSegments ?? []}
        streaming={inFlight}
        failed={message.status === "failed"}
        stopped={Boolean(lorStopped)}
        workedMs={lorWorkedMs(message)}
        legacyReasoning={!hasReasoningSegments ? message.lorReasoning : null}
        mentions={message.mentions}
        onCitationJump={onJumpToMessage}
      />
    ) : bodyKind === "card" && connectorKey ? (
      <EmbedCard
        embed={connectorMessageEmbed(
          connectorKey,
          message.content ?? "",
          displayName
        )}
      />
    ) : bodyKind === "text" ? (
      <MessageMarkdown
        content={lorContent}
        mentions={message.mentions}
        editedAt={message.editedAt}
        onCitationJump={onJumpToMessage}
      />
    ) : null
  const stoppedNote =
    lorStopped && !isEditing ? (
      <LorStoppedNote by={lorStopped.by} arrived={wasInFlight.current} />
    ) : null
  const forwardedCard =
    message.type === "forward" && message.forwarded ? (
      <ForwardedMessageCard forwarded={message.forwarded} />
    ) : null
  // Policy-gated approval parked on this run's reply (LOR-81).
  // lorTriggerMessageId marks run replies live and on reload; an agent turn
  // woken by a note (a session's report) has none.
  const approvalCard =
    (message.lorTriggerMessageId || message.agentId) && !isEditing ? (
      <MessageApprovalCard
        channelId={message.channelId}
        messageId={message.id}
        threadRootId={isDocument ? message.threadRootId : null}
      />
    ) : null
  const steeredChip =
    message.routedOutcome === "steered" ? (
      <span className="mt-1 inline-flex w-fit items-center gap-1 rounded-md bg-agent/10 px-1.5 py-0.5 text-[11px] text-agent">
        Steering Lor's current answer
      </span>
    ) : null
  const rememberedChips =
    message.remembered && message.remembered.length > 0 ? (
      <div className="mt-3.5 flex flex-wrap gap-1.5">
        {message.remembered.map((r) => (
          <span
            key={r.path}
            className="inline-flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 py-1 pr-2.5 pl-2 text-xs text-muted-foreground"
          >
            <HugeiconsIcon
              icon={BrainIcon}
              className="size-3.5 shrink-0 text-primary"
              strokeWidth={2}
            />
            <span>
              {r.action === "created" ? "Saved to memory" : "Updated memory"}
              <span className="ml-1.5 font-mono text-[11px] text-foreground/85">
                {r.path}
              </span>
            </span>
          </span>
        ))}
      </div>
    ) : null
  const attachmentGrid =
    message.attachments && message.attachments.length > 0 ? (
      <AttachmentGrid
        messageId={message.id}
        attachments={message.attachments}
      />
    ) : null
  // No link previews on session messages sent to Lor (LOR-167).
  const linkEmbeds =
    message.embeds.length > 0 && message.routedToLor !== true ? (
      <MessageEmbeds
        message={message}
        isOwnMessage={isOwnMessage}
        readOnly={readOnly}
      />
    ) : null
  const askMarker =
    asked && onReply && !readOnly ? (
      <AgentAskMarker
        messageId={message.id}
        channelId={message.channelId}
        onReply={handleReply}
        card={layout === "bubble"}
      />
    ) : null
  // Under a bubble, an ask answered on the agent's computer is a card.
  const askCard = askedOnComputer && layout === "bubble"
  const reactionPills =
    message.reactions.length > 0 ? (
      <ReactionPills
        reactions={message.reactions}
        currentUserId={currentUserId}
        onReact={handleReact}
        edge={layout === "bubble"}
      />
    ) : null
  const threadFooter =
    message.threadSummary && message.threadSummary.replyCount > 0 ? (
      <ThreadFooter
        summary={message.threadSummary}
        onClick={handleOpenThread}
        chip={layout === "bubble"}
      />
    ) : null
  const deleteDialog = (
    <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete message</AlertDialogTitle>
          <AlertDialogDescription>
            Are you sure you want to delete this message? This action cannot be
            undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            Cancel
          </AlertDialogClose>
          <AlertDialogClose
            render={
              <Button variant="destructive" onClick={handleDeleteConfirm} />
            }
          >
            Delete
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  // Document layout: the first message of each turn wears a small avatar in
  // the gutter (Lor's too) instead of a name row; name and time on hover.
  const documentGutter = (
    <div className="w-7 shrink-0">
      {/* A person's follow-up line shows its time on hover, like channel
          chat; Lor's replies carry theirs in the action row. */}
      {!showHeader && !lorReplyRow && (
        <div className="flex justify-end whitespace-nowrap text-[10px] text-muted-foreground leading-6 opacity-0 transition-opacity duration-100 group-hover:opacity-100">
          {formatTime(message.createdAt)}
        </div>
      )}
      {showHeader && sessionAgent && (
        <SessionAgentAvatar
          agent={sessionAgent}
          className="-mt-0.5 size-7"
          title={`${displayName} · ${formatTime(message.createdAt)}`}
        />
      )}
      {showHeader && agent && (
        <AgentAvatar
          creature={agent.creature}
          size={28}
          state={agentInFlight ? "working" : "idle"}
          still={!agentInFlight}
          label={agent.name}
          title={`${displayName} · ${formatTime(message.createdAt)}`}
          className="-mt-0.5"
        />
      )}
      {showHeader && !sessionAgent && !agent && (
        <Avatar
          className="-mt-0.5 size-7"
          title={`${displayName} · ${formatTime(message.createdAt)}`}
        >
          {avatarUrl && <AvatarImage src={avatarUrl} alt={displayName} />}
          <AvatarFallback
            avatarColor={author.avatarColor}
            fallbackSeed={displayName}
            className="text-xs font-semibold"
          >
            {getAvatarInitials(displayName)}
          </AvatarFallback>
        </Avatar>
      )}
    </div>
  )

  // A chat's thread: bubbles. Talk goes in the bubble, everything else hangs
  // under it as cards (message-bubble.tsx).
  if (layout === "bubble") {
    // An agent's "started a code session" line: the session's card.
    const session = startedSession(message)
    const isCard =
      message.type === "plan_card" ||
      message.type === "loop_card" ||
      message.type === "loop_fire" ||
      message.type === "proposal_card" ||
      Boolean(session)
    const own = isOwnMessage && !isApp
    const person = (
      <Avatar className="size-7">
        {avatarUrl && <AvatarImage src={avatarUrl} alt={displayName} />}
        <AvatarFallback
          avatarColor={author.avatarColor}
          className={cn(
            "font-semibold text-[11px]",
            connectorKey && connectorAvatarClassName(connectorKey)
          )}
          fallbackSeed={isApp ? displayName : author.name}
        >
          {ConnectorMark ? (
            <ConnectorMark className="size-4" />
          ) : (
            getAvatarInitials(isApp ? displayName : author.name)
          )}
        </AvatarFallback>
      </Avatar>
    )
    const avatar = agent ? (
      // A face fills about five eighths of its box: drawn larger than the
      // lane, it reads the same size as a 28px photo.
      <AgentCreature
        creature={agent.creature}
        size={38}
        state={agentInFlight ? "working" : "idle"}
        still={!agentInFlight}
        label={agent.name}
        className="-m-[5px]"
      />
    ) : isApp ? (
      person
    ) : (
      <UserProfilePopover
        align="start"
        avatarColor={author.avatarColor}
        side="right"
        userId={author.id}
      >
        <button
          type="button"
          className="cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {person}
        </button>
      </UserProfilePopover>
    )
    const name = own ? null : (
      <>
        {plainAuthor ? (
          <span>{displayName}</span>
        ) : (
          <UserProfilePopover
            avatarColor={author.avatarColor}
            userId={author.id}
            side="right"
            align="start"
          >
            <button
              type="button"
              className="cursor-pointer rounded-sm outline-none transition-colors duration-150 ease-out hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {displayName}
            </button>
          </UserProfilePopover>
        )}
        {isApp && (
          <span className="self-center rounded-sm bg-primary/15 px-1 py-px font-semibold text-[10px] text-primary">
            {fromDiscord ? "DISCORD" : "APP"}
          </span>
        )}
      </>
    )
    // Text with nothing in it (a message that is only files) has no bubble.
    const says =
      !isCard &&
      (bodyKind === "thinking" ||
        bodyKind === "failed" ||
        bodyKind === "lor" ||
        (bodyKind === "text" && Boolean(lorContent?.trim())))
    const bubble =
      !isCard && (says || isReply || workingFor || reasoning) ? (
        <>
          {isReply && (
            <ReplyQuote
              referencedMessage={message.referencedMessage}
              excerpt={
                message.referencedMessage
                  ? replyPreviewText(
                      message.referencedMessage,
                      mentionCandidates
                    )
                  : ""
              }
              onJumpToMessage={onJumpToMessage}
            />
          )}
          {workingFor}
          {reasoning}
          {says ? <BubbleFold disabled={inFlight}>{body}</BubbleFold> : null}
        </>
      ) : null
    return (
      <>
        <BubbleRow
          messageId={message.id}
          own={own}
          first={showHeader}
          last={endsGroup}
          name={name}
          avatar={avatar}
          time={formatTime(message.createdAt)}
          pinned={message.pinned}
          work={agentPostWork ? <AgentPostWork message={message} /> : null}
          bubble={bodyKind === "edit" ? null : bubble}
          edit={bodyKind === "edit" ? body : null}
          cards={
            session ? (
              <SessionCard
                channelId={message.channelId}
                sessionId={session.sessionId}
                title={session.title}
                repoFullName={session.repoFullName}
              />
            ) : isCard ? (
              message.type === "proposal_card" ? (
                <ProposalCard message={message} />
              ) : message.type === "plan_card" ? (
                <PlanCard message={message} />
              ) : (
                <LoopCard message={message} />
              )
            ) : (
              <>
                {bodyKind === "card" ? body : null}
                {stoppedNote}
                {forwardedCard}
                {approvalCard}
                {steeredChip}
                {rememberedChips}
                {attachmentGrid}
                {linkEmbeds}
                {askCard ? askMarker : null}
              </>
            )
          }
          meta={
            <>
              {reactionPills}
              {askCard ? null : askMarker}
              {threadFooter}
            </>
          }
          actions={
            readOnly || session ? null : (
              <MessageActionBar
                onReact={handleReact}
                onReply={handleReply}
                onReplyInThread={
                  canStartThread ? handleReplyInThread : undefined
                }
                onForward={canForward ? handleForward : undefined}
                onCopyText={handleCopyText}
                onEdit={isOwnMessage && onEdit ? handleEditRequest : undefined}
                onDelete={
                  isOwnMessage && onDelete ? handleDeleteRequest : undefined
                }
                onTogglePin={canPin ? handleTogglePin : undefined}
                isPinned={message.pinned}
                canManageMessage={isOwnMessage}
                canPin={canPin}
                onOverlayOpenChange={setIsActionBarPinned}
                pill
              />
            )
          }
          actionsOpen={isActionBarPinned}
          tone={
            isReplyTarget
              ? "reply-target"
              : hasBroadcastMention
                ? "broadcast"
                : undefined
          }
        />
        {deleteDialog}
      </>
    )
  }

  // Plan, loop and proposal cards (and per-fire loop chips) render as their
  // own surface, but inside the normal message row — so they keep Lor's
  // avatar, name and timestamp, and line up with every other message.
  if (
    message.type === "plan_card" ||
    message.type === "loop_card" ||
    message.type === "loop_fire" ||
    message.type === "proposal_card"
  ) {
    // A card in a session (a proposal Lor filed there) follows the
    // document look: gutter avatar, no name row.
    if (isDocument) {
      return (
        <div
          data-message-id={message.id}
          className={cn("group px-4 py-0.5", showHeader && "pt-3")}
        >
          <div className="flex gap-3">
            {documentGutter}
            <div className="min-w-0 flex-1">
              {message.type === "proposal_card" ? (
                <ProposalCard message={message} />
              ) : message.type === "plan_card" ? (
                <PlanCard message={message} />
              ) : (
                <LoopCard message={message} />
              )}
            </div>
          </div>
        </div>
      )
    }
    const planAvatar = (
      <Avatar size="lg">
        {avatarUrl && <AvatarImage src={avatarUrl} alt={displayName} />}
        <AvatarFallback
          avatarColor={author.avatarColor}
          className="text-base font-semibold"
          fallbackSeed={author.name}
        >
          {getAvatarInitials(author.name)}
        </AvatarFallback>
      </Avatar>
    )
    return (
      <div data-message-id={message.id} className="group px-4 py-0.5">
        <div className="flex gap-3">
          {showHeader ? (
            agent ? (
              <div className="mt-0.5 self-start">
                <AgentCreature
                  creature={agent.creature}
                  size={48}
                  still
                  className="-m-1"
                />
              </div>
            ) : isApp ? (
              <div className="mt-0.5 self-start">{planAvatar}</div>
            ) : (
              <UserProfilePopover
                align="start"
                avatarColor={author.avatarColor}
                side="right"
                userId={author.id}
              >
                <button
                  type="button"
                  className="mt-0.5 cursor-pointer self-start"
                >
                  {planAvatar}
                </button>
              </UserProfilePopover>
            )
          ) : (
            <div className="w-10 shrink-0" />
          )}
          <div className="min-w-0 flex-1">
            {showHeader && (
              <div className="flex items-baseline gap-2">
                {plainAuthor ? (
                  <span className="text-sm font-semibold leading-snug">
                    {displayName}
                  </span>
                ) : (
                  <UserProfilePopover
                    avatarColor={author.avatarColor}
                    userId={author.id}
                    side="right"
                    align="start"
                  >
                    <button
                      type="button"
                      className="cursor-pointer text-sm font-semibold leading-snug hover:underline"
                    >
                      {displayName}
                    </button>
                  </UserProfilePopover>
                )}
                <span className="text-xs text-muted-foreground">
                  {formatTime(message.createdAt)}
                </span>
              </div>
            )}
            {message.type === "plan_card" ? (
              <PlanCard message={message} />
            ) : message.type === "proposal_card" ? (
              <ProposalCard message={message} />
            ) : (
              <LoopCard message={message} />
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      data-message-id={message.id}
      className={cn(
        "group relative px-4 py-0.5 transition-colors",
        isDocument && showHeader && "pt-3",
        isReplyTarget
          ? "bg-primary/[0.07] before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-primary"
          : hasBroadcastMention
            ? "bg-gold/10 hover:bg-gold/15 before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-gold"
            : !canWrapUnderAvatar && !isDocument && "hover:bg-muted/30"
      )}
    >
      {!lorReplyRow && !readOnly && (
        <div
          className={cn(
            "absolute top-0 right-4 z-20 -translate-y-1/2 opacity-0 transition-opacity duration-100",
            "pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100",
            isActionBarPinned && "pointer-events-auto opacity-100"
          )}
        >
          <MessageActionBar
            onReact={handleReact}
            onReply={handleReply}
            onReplyInThread={canStartThread ? handleReplyInThread : undefined}
            onForward={canForward ? handleForward : undefined}
            onCopyText={handleCopyText}
            onEdit={isOwnMessage && onEdit ? handleEditRequest : undefined}
            onDelete={
              isOwnMessage && onDelete ? handleDeleteRequest : undefined
            }
            onTogglePin={canPin ? handleTogglePin : undefined}
            isPinned={message.pinned}
            canManageMessage={isOwnMessage}
            canPin={canPin}
            onOverlayOpenChange={setIsActionBarPinned}
          />
        </div>
      )}
      {message.pinned && (
        <div
          className={cn(
            "mb-0.5 flex items-center gap-1.5 text-xs text-muted-foreground",
            isDocument ? "pl-10" : "pl-[52px]"
          )}
        >
          <HugeiconsIcon icon={Pin02Icon} size={12} />
          <span>Pinned</span>
        </div>
      )}
      {isReply && (
        <ReplyPreview
          referencedMessage={message.referencedMessage}
          mentionCandidates={mentionCandidates}
          onJumpToMessage={onJumpToMessage}
          compact={isDocument}
        />
      )}
      <div className={cn(canWrapUnderAvatar ? "flow-root" : "flex gap-3")}>
        {isDocument ? (
          documentGutter
        ) : showHeader ? (
          agent ? (
            <div
              className={cn(
                "mt-0.5 self-start",
                canWrapUnderAvatar && "float-left mr-3"
              )}
            >
              <AgentCreature
                creature={agent.creature}
                size={48}
                state={agentInFlight ? "working" : "idle"}
                still={!agentInFlight}
                label={agent.name}
                className="-m-1"
              />
            </div>
          ) : isApp ? (
            <div
              className={cn(
                "mt-0.5 self-start",
                canWrapUnderAvatar && "float-left mr-3"
              )}
            >
              <Avatar size="lg">
                {avatarUrl && <AvatarImage src={avatarUrl} alt={displayName} />}
                <AvatarFallback
                  avatarColor={author.avatarColor}
                  className={cn(
                    "text-base font-semibold",
                    connectorKey && connectorAvatarClassName(connectorKey)
                  )}
                  fallbackSeed={displayName}
                >
                  {ConnectorMark ? (
                    <ConnectorMark className="size-6" />
                  ) : (
                    getAvatarInitials(displayName)
                  )}
                </AvatarFallback>
              </Avatar>
            </div>
          ) : (
            <UserProfilePopover
              align="start"
              avatarColor={author.avatarColor}
              side="right"
              userId={author.id}
            >
              <button
                type="button"
                className={cn(
                  "mt-0.5 cursor-pointer self-start",
                  canWrapUnderAvatar && "float-left mr-3"
                )}
              >
                <Avatar size="lg">
                  {avatarUrl && (
                    <AvatarImage src={avatarUrl} alt={displayName} />
                  )}
                  <AvatarFallback
                    avatarColor={author.avatarColor}
                    className="text-base font-semibold"
                    fallbackSeed={author.name}
                  >
                    {getAvatarInitials(author.name)}
                  </AvatarFallback>
                </Avatar>
              </button>
            </UserProfilePopover>
          )
        ) : (
          <div
            className={cn(
              "w-10 shrink-0 text-right text-[10px] leading-6 text-muted-foreground opacity-0 transition-opacity duration-100 group-hover:opacity-100",
              canWrapUnderAvatar && "float-left mr-3"
            )}
          >
            <span className="whitespace-nowrap">
              {formatTime(message.createdAt)}
            </span>
          </div>
        )}
        <div
          className={cn(
            "min-w-0",
            !canWrapUnderAvatar && "flex-1",
            // Every turn reads as document prose, 15/24, edit box included.
            // The inner `.prose` sets its own size, so pin it; line height
            // goes through --chat-leading (globals.css chat prose).
            isDocument &&
              "[--chat-leading:24px] [&_.composer-prose]:text-[15px] [&_.message-markdown]:text-[15px] [&_.message-markdown_.prose]:text-[15px]",
            // A message for the session's subscribers only (Lor didn't get it) reads
            // as an aside: muted, never labelled.
            isDocument &&
              message.routedToLor === false &&
              "[&_.message-markdown]:text-muted-foreground"
          )}
        >
          {showHeader && !isDocument && (
            <div className="flex items-baseline gap-2">
              {plainAuthor ? (
                <span className="text-sm font-semibold leading-snug">
                  {displayName}
                </span>
              ) : (
                <UserProfilePopover
                  avatarColor={author.avatarColor}
                  userId={author.id}
                  side="right"
                  align="start"
                >
                  <button
                    type="button"
                    className="cursor-pointer text-sm font-semibold leading-snug hover:underline"
                  >
                    {displayName}
                  </button>
                </UserProfilePopover>
              )}
              {isApp && (
                <span className="self-center rounded-sm bg-primary/15 px-1 py-px text-[10px] font-semibold text-primary">
                  {fromDiscord ? "DISCORD" : "APP"}
                </span>
              )}
              <span className="text-xs text-muted-foreground">
                {formatTime(message.createdAt)}
              </span>
            </div>
          )}
          {workingFor}
          {reasoning}
          {body}
          {stoppedNote}
          {forwardedCard}
          {approvalCard}
          {steeredChip}
          {rememberedChips}
          {attachmentGrid}
          {linkEmbeds}
          {askMarker}
          {reactionPills}
          {lorReplyRow && turnFinished && !isEditing && !readOnly && (
            <LorReplyActions
              timeAlwaysVisible={isLatestLorReply}
              time={formatTime(message.createdAt)}
              model={
                message.lorRun?.model && modelLabel
                  ? modelLabel(message.lorRun.model)
                  : null
              }
              onCopyText={message.content ? handleCopyText : undefined}
              onReact={handleReact}
              onReply={handleReply}
              onForward={canForward ? handleForward : undefined}
              onFork={canFork ? handleFork : undefined}
              onTogglePin={canPin ? handleTogglePin : undefined}
              isPinned={message.pinned}
            />
          )}
          {threadFooter}
        </div>
      </div>
      {lorReplyRow && turnFinished && canRewind && onRewind && (
        <RewindDivider
          restoresFiles={rewindRestoresFiles}
          onRewind={handleRewind}
        />
      )}
      {deleteDialog}
    </div>
  )
})
