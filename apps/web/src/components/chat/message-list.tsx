import { HashtagIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { isTauri } from "@repo/auth/tauri-fetch"
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { Button } from "@repo/ui/components/button"
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@repo/ui/components/message-scroller"
import { Skeleton } from "@repo/ui/components/skeleton"
import { Spinner } from "@repo/ui/components/spinner"
import { getAvatarInitials } from "@repo/utils/avatar-colors"
import { differenceInMinutes, isSameDay } from "@repo/utils/date"
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react"
import {
  useChannelAgentContext,
  useChannelAgentNeeds,
} from "@/components/agent/channel-agent"
import {
  ChannelEventRow,
  isCollapsibleChannelEvent,
} from "@/components/chat/channel-event-row"
import type { MentionCandidate } from "@/components/chat/composer/mention-types"
import type { ChatContext } from "@/components/chat/header"
import { MessageItem } from "@/components/chat/message-item"
import {
  highlightMessage,
  jumpScrollBehavior,
  type MessageScrollCommand,
  MessageScrollerCommandBridge,
  MessageScrollerJumpToLatest,
  MessageScrollerReflowAnchor,
  MessageScrollTarget,
  pinMessageDuringReflow,
  signalMessageScrollerInteraction,
  useRegisteredMessageScroller,
} from "@/components/chat/message-scroller-controls"
import { startedSession } from "@/components/chat/session-card"
import { ThreadActivityDock } from "@/components/chat/thread-activity"
import { TimeLine } from "@/components/chat/time-line"
import { LorHuddle } from "@/components/lor-huddle"
import { PrivateHashIcon } from "@/components/ui/private-hash-icon"
import { ARRIVE_IN, useAppendedIds } from "@/hooks/use-appended-ids"
import type { ThreadActivity } from "@/hooks/use-thread-activity"
import type { Message } from "@/lib/api-types"

interface MessageListProps {
  context: ChatContext
  messages: Message[]
  currentUserId?: string
  blockedUserIds?: Set<string>
  onReact?: (messageId: string, emoji: string) => void
  onReply?: (message: Message) => void
  onReplyInThread?: (message: Message) => void
  // Text channels only: the empty state explains sessions and starts one.
  onNewSession?: () => void
  onOpenThread?: (rootMessageId: string) => void
  replyingToId?: string | null
  onDelete?: (messageId: string) => void
  onEdit?: (messageId: string, content: string) => void
  onTogglePin?: (messageId: string, currentlyPinned: boolean) => void
  canPin?: boolean
  mentionCandidates?: MentionCandidate[]
  isLoading?: boolean
  hasOlder?: boolean
  onLoadOlder?: () => void
  isFetchingOlder?: boolean
  hasNewer?: boolean
  onLoadNewer?: () => void
  isFetchingNewer?: boolean
  /**
   * Number of live messages received while the user is viewing older
   * context. Shown on the Jump-to-present pill so they know how many they're
   * behind on (Discord/Slack pattern).
   */
  pendingCount?: number
  onJumpToPresent?: () => void
  /** Message to center after an anchored/permalink page has mounted. */
  scrollTargetId?: string | null
  firstUnreadMessageId?: string | null
  highlightScrollTarget?: boolean
  /**
   * Clicking a reply preview / citation jumps to the referenced message id.
   * The route translates this into URL-anchor navigation; MessageList just
   * forwards the click.
   */
  onJumpToMessage?: (messageId: string) => void
  /**
   * Fresh thread replies surfaced in the floating dock above the composer.
   * Clicking a blob/card opens the thread (and the parent marks it read).
   */
  threadActivities?: ThreadActivity[]
  onOpenThreadActivity?: (threadRootId: string) => void
  onDismissThreadActivity?: (threadRootId: string) => void
}

function EmptyState({
  context,
  onNewSession,
}: {
  context: ChatContext
  onNewSession?: () => void
}) {
  const channelAgent = useChannelAgentContext()
  return (
    <div
      className={`flex flex-1 flex-col justify-end px-6 pb-4 ${THREAD_COLUMN}`}
    >
      <div className="flex flex-col items-start gap-3">
        {context.type === "channel" ? (
          <div className="flex size-14 items-center justify-center rounded-full bg-accent text-foreground">
            {context.isPrivate ? (
              <PrivateHashIcon className="size-7" strokeWidth={2.25} />
            ) : (
              <HugeiconsIcon
                icon={HashtagIcon}
                className="size-7"
                strokeWidth={2.25}
              />
            )}
          </div>
        ) : (
          <Avatar className="size-14">
            {context.type === "dm" && context.avatarUrl && (
              <AvatarImage src={context.avatarUrl} alt={context.name} />
            )}
            <AvatarFallback
              className="text-lg font-semibold"
              fallbackSeed={context.name}
            >
              {getAvatarInitials(context.name)}
            </AvatarFallback>
          </Avatar>
        )}
        <div>
          <h3 className="text-2xl font-extrabold">
            {context.type === "channel"
              ? `Welcome to ${context.name}!`
              : context.name}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {context.type === "channel"
              ? (context.topic ?? `This is the start of ${context.name}.`)
              : context.type === "dm"
                ? `This is the beginning of your direct message history with ${context.name}.`
                : `This is the beginning of your group conversation.`}
          </p>
        </div>
        {onNewSession && (
          <div className="mt-2 flex max-w-md flex-col items-start gap-3">
            <p className="text-sm text-pretty text-muted-foreground">
              {channelAgent
                ? `This chat is for your team and ${channelAgent.name}. Mention @${channelAgent.name} to ask it something, or start a code session here.`
                : "This chat is for your team. Add an agent in the chat's settings to have one read along, or start a code session here."}
            </p>
            <Button variant="secondary" size="sm" onClick={onNewSession}>
              <LorHuddle className="size-3.5 scale-125" />
              New session
              {isTauri && (
                <kbd className="font-sans text-[11px] text-muted-foreground">
                  ⌘N
                </kbd>
              )}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

const MESSAGE_SKELETON_GROUPS = [
  { key: "a", lines: ["80%", "45%"] },
  { key: "b", lines: ["60%"] },
  { key: "c", lines: ["90%", "70%", "35%"] },
  { key: "d", lines: ["50%"] },
  { key: "e", lines: ["75%", "55%"] },
  { key: "f", lines: ["65%"] },
  { key: "g", lines: ["85%", "40%"] },
]
const MESSAGE_GROUP_WINDOW_MINUTES = 5
// A quiet stretch this long (or a new day) is said by a time line.
const TIME_LINE_GAP_MINUTES = 15
// The thread reads as one centred column: 720px of messages plus the rows'
// own side padding.
const THREAD_COLUMN = "mx-auto w-full max-w-[752px]"
// What sits under the thread (the typing line, the composer, a chat's bars)
// shares the column, the composer 12px wider each side.
export const CHAT_DOCK_COLUMN = "mx-auto w-full max-w-[776px] shrink-0"

// Who a message is from, for grouping: an agent posts as itself, and a
// webhook's name is its sender.
function senderKey(message: Message) {
  return `${message.authorId}:${message.agentId ?? ""}:${message.overrideName ?? ""}`
}

let activeMessageScrollCommand: MessageScrollCommand | null = null
let activeMessageScrollViewport: HTMLElement | null = null

// Pins a visible message through the right panel's open/close width animation
// so it doesn't drift as rows re-wrap. The channel route calls this with the
// thread root when the thread panel opens, closes, or collapses.
export function pinMessageForPanelReflow(messageId: string): void {
  pinMessageDuringReflow(
    activeMessageScrollViewport,
    messageId,
    activeMessageScrollCommand
  )
}

export function scrollToMessage(messageId: string): boolean {
  const didScroll =
    activeMessageScrollCommand?.(messageId, {
      align: "center",
      behavior: jumpScrollBehavior(),
    }) ?? false
  if (didScroll) {
    window.requestAnimationFrame(() => highlightMessage(messageId))
  }
  return didScroll
}

export function MessageList({
  context,
  messages,
  currentUserId,
  blockedUserIds,
  onReact,
  onReply,
  onReplyInThread,
  onNewSession,
  onOpenThread,
  onDelete,
  onEdit,
  onTogglePin,
  canPin,
  mentionCandidates,
  isLoading,
  hasOlder,
  onLoadOlder,
  isFetchingOlder,
  hasNewer,
  onLoadNewer,
  isFetchingNewer,
  pendingCount = 0,
  onJumpToPresent,
  scrollTargetId,
  firstUnreadMessageId,
  highlightScrollTarget = true,
  onJumpToMessage,
  replyingToId,
  threadActivities,
  onOpenThreadActivity,
  onDismissThreadActivity,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const olderSentinelRef = useRef<HTMLDivElement>(null)
  const newerSentinelRef = useRef<HTMLDivElement>(null)
  const stickyDateRef = useRef<HTMLDivElement>(null)
  const dateDividersRef = useRef<HTMLElement[]>([])
  const scrollFrameRef = useRef<number | null>(null)
  const {
    commandRef: messageScrollCommandRef,
    register: registerScrollCommand,
  } = useRegisteredMessageScroller()
  const ownedCommandRef = useRef<MessageScrollCommand | null>(null)

  const orderedMessages = useMemo(() => [...messages].reverse(), [messages])
  // Agent posts in this chat waiting on the person's answer (LOR-180).
  const agentNeeds = useChannelAgentNeeds()
  const askedIds = useMemo(
    () =>
      new Set(
        agentNeeds
          .filter((need) => need.kind === "question" && !need.threadRootId)
          .map((need) => need.messageId)
      ),
    [agentNeeds]
  )
  // The ones answered on the agent's computer: its card, not a pill.
  const computerAskIds = useMemo(
    () =>
      new Set(
        agentNeeds
          .filter((need) => need.computerAgentId && !need.threadRootId)
          .map((need) => need.messageId)
      ),
    [agentNeeds]
  )
  const appended = useAppendedIds(
    orderedMessages.map((msg) => msg.id),
    !hasNewer
  )
  // Event rows resolve member ids (payload userIds) to names like mentions do.
  const userNameById = useMemo(
    () =>
      new Map(
        (mentionCandidates ?? []).map((candidate) => [
          candidate.id,
          candidate.name ?? candidate.label,
        ])
      ),
    [mentionCandidates]
  )
  const resolveUserName = useCallback(
    (userId: string) => userNameById.get(userId),
    [userNameById]
  )
  const contentVersion = `${messages.length}:${messages[0]?.id ?? ""}:${messages.at(-1)?.id ?? ""}`
  const oldestMessageId = orderedMessages[0]?.id
  // Each message's place in its sender's group: the first carries the name,
  // the last the face. A group is one sender inside the five-minute window,
  // unbroken by an event line, a new day or the unread mark.
  const groupEdges = useMemo(() => {
    const edges = new Map<string, { first: boolean; last: boolean }>()
    let previous: Message | undefined
    let previousEdge: { first: boolean; last: boolean } | undefined
    for (const message of orderedMessages) {
      // Not drawn (MessageItem returns nothing for it).
      if (message.type === "agent_session") continue
      // An agent's session card is one of its group; other lines break it.
      if (message.type === "event" && !startedSession(message)) {
        previous = message
        previousEdge = undefined
        continue
      }
      const first =
        !previous ||
        !previousEdge ||
        message.id === firstUnreadMessageId ||
        senderKey(previous) !== senderKey(message) ||
        !isSameDay(message.createdAt, previous.createdAt) ||
        differenceInMinutes(message.createdAt, previous.createdAt) >
          MESSAGE_GROUP_WINDOW_MINUTES
      if (!first && previousEdge) previousEdge.last = false
      const edge = { first, last: true }
      edges.set(message.id, edge)
      previous = message
      previousEdge = edge
    }
    return edges
  }, [orderedMessages, firstUnreadMessageId])

  const scrollToLocalMessage = useCallback(
    (messageId: string) => {
      const didScroll =
        messageScrollCommandRef.current?.(messageId, {
          align: "center",
          behavior: jumpScrollBehavior(),
        }) ?? false
      if (didScroll) {
        window.requestAnimationFrame(() =>
          highlightMessage(messageId, scrollRef.current ?? document)
        )
      }
      return didScroll
    },
    [messageScrollCommandRef]
  )
  const registerActiveScrollCommand = useCallback(
    (command: MessageScrollCommand | null) => {
      registerScrollCommand(command)
      if (command) {
        ownedCommandRef.current = command
        activeMessageScrollCommand = command
        return
      }
      if (activeMessageScrollCommand === ownedCommandRef.current) {
        activeMessageScrollCommand = null
      }
      ownedCommandRef.current = null
    },
    [registerScrollCommand]
  )

  const handleMessageJump = useCallback(
    (messageId: string) => {
      if (!scrollToLocalMessage(messageId)) onJumpToMessage?.(messageId)
    },
    [onJumpToMessage, scrollToLocalMessage]
  )
  // Registered every render: the viewport only exists once messages render
  // (loading/empty states return early without mounting the scroller).
  useLayoutEffect(() => {
    const viewport = scrollRef.current
    if (viewport) activeMessageScrollViewport = viewport
    return () => {
      if (activeMessageScrollViewport === viewport) {
        activeMessageScrollViewport = null
      }
    }
  })
  const handleReaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      signalMessageScrollerInteraction(
        event.target,
        messageScrollCommandRef.current
      )
    },
    [messageScrollCommandRef]
  )

  const handleScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) return

    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      const el = scrollRef.current
      if (!el) return

      // Determine which date divider has scrolled past the top
      const containerTop = el.getBoundingClientRect().top
      const dividers = dateDividersRef.current
      let low = 0
      let high = dividers.length
      while (low < high) {
        const mid = (low + high) >>> 1
        const divider = dividers[mid]
        if (
          divider &&
          divider.getBoundingClientRect().top <= containerTop + 8
        ) {
          low = mid + 1
        } else {
          high = mid
        }
      }
      const topDate = dividers[low - 1]?.dataset.dateDivider ?? ""

      const stickyDate = stickyDateRef.current
      if (!stickyDate) return
      if (stickyDate.textContent !== topDate) stickyDate.textContent = topDate
      const visible = topDate ? "true" : "false"
      if (stickyDate.dataset.visible !== visible) {
        stickyDate.dataset.visible = visible
      }
    })
  }, [])

  useLayoutEffect(() => {
    // Dates are ordered; only rebuild the index when membership changes —
    // contentVersion skips the per-delta array identity churn while streaming.
    dateDividersRef.current = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>("[data-date-divider]") ??
        []
    )
    handleScroll()
  }, [contentVersion, isLoading, handleScroll])

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
      }
    },
    []
  )

  // IntersectionObserver for fetching older (top of viewport)
  useEffect(() => {
    const sentinel = olderSentinelRef.current
    const container = scrollRef.current
    if (!sentinel || !container || !hasOlder || !onLoadOlder) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingOlder) {
          onLoadOlder()
        }
      },
      { root: container, rootMargin: "200px" }
    )

    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasOlder, onLoadOlder, isFetchingOlder, oldestMessageId, isLoading])

  // IntersectionObserver for fetching newer (bottom of viewport — only
  // active in anchored mode, where the user is looking at older context)
  useEffect(() => {
    const sentinel = newerSentinelRef.current
    const container = scrollRef.current
    if (!sentinel || !container || !hasNewer || !onLoadNewer) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNewer) {
          onLoadNewer()
        }
      },
      { root: container, rootMargin: "200px" }
    )

    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasNewer, onLoadNewer, isFetchingNewer])

  if (isLoading) {
    return (
      <div className="flex flex-1 flex-col justify-end overflow-hidden py-4">
        <div className={THREAD_COLUMN}>
          {MESSAGE_SKELETON_GROUPS.map((group, index) => {
            // Every third group is yours: on the right, no face.
            const own = index % 3 === 1
            return (
              <div key={group.key} className="mt-4 px-4">
                <div
                  className={
                    own
                      ? "flex flex-col items-end gap-0.5"
                      : "relative flex flex-col items-start gap-0.5 pl-[38px]"
                  }
                >
                  {!own && (
                    <Skeleton className="absolute bottom-0 left-0 size-7 rounded-full" />
                  )}
                  {group.lines.map((width, i) => (
                    <Skeleton
                      key={`${group.key}-${i}`}
                      className="h-[38px] max-w-full rounded-[18px]"
                      style={{ width: `calc(${width} * 0.6)` }}
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  if (messages.length === 0) {
    // An empty loaded window can still have older history (e.g. every loaded
    // message deleted, or an empty anchored page) — keep the container and
    // sentinel mounted so pagination stays reachable instead of showing a
    // false start-of-channel state.
    if (hasOlder) {
      return (
        <div
          ref={scrollRef}
          className="flex flex-1 items-center justify-center overflow-y-auto"
        >
          <div
            ref={olderSentinelRef}
            className="flex h-12 items-center justify-center"
          >
            {isFetchingOlder && (
              <Spinner className="size-5 text-muted-foreground motion-reduce:animate-none" />
            )}
          </div>
        </div>
      )
    }
    return <EmptyState context={context} onNewSession={onNewSession} />
  }

  return (
    <MessageScrollerProvider
      autoScroll
      defaultScrollPosition={scrollTargetId ? "start" : "end"}
      scrollEdgeThreshold={16}
    >
      <MessageScrollerCommandBridge register={registerActiveScrollCommand} />
      <MessageScrollTarget
        messageId={scrollTargetId}
        highlight={highlightScrollTarget}
        align={highlightScrollTarget ? "center" : "start"}
        contentVersion={contentVersion}
        containerRef={scrollRef}
      />
      <MessageScroller className="min-h-0 flex-1">
        <div
          ref={stickyDateRef}
          data-visible="false"
          className="pointer-events-none absolute top-2 left-1/2 z-30 -translate-x-1/2 rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-xs font-medium text-muted-foreground opacity-0 shadow-sm transition-[translate,opacity] duration-300 ease-out data-[visible=false]:-translate-y-2 data-[visible=true]:translate-y-0 data-[visible=true]:opacity-100 motion-reduce:transition-opacity motion-reduce:data-[visible=false]:translate-y-0"
        />
        <MessageScrollerViewport
          ref={scrollRef}
          onScroll={handleScroll}
          onPointerDown={handleReaderPointerDown}
          data-message-scroll
          aria-label={`${context.name} messages`}
          // A gutter both sides keeps the centred column still when the
          // list first grows a scrollbar.
          className="select-text [scrollbar-gutter:stable_both-edges]"
        >
          <MessageScrollerContent
            className={`relative justify-end pb-1 ${THREAD_COLUMN} ${hasOlder ? "pt-16" : "pt-4"}`}
          >
            {orderedMessages.map((msg, i) => {
              // Prepend detection needs the first content child to be a message.
              // Keep the loader out of row layout so it cannot shift the anchor.
              const olderLoader = i === 0 && hasOlder && (
                <div
                  ref={olderSentinelRef}
                  className="absolute inset-x-0 top-4 flex h-12 items-center justify-center"
                >
                  {isFetchingOlder && (
                    <Spinner className="size-5 text-muted-foreground motion-reduce:animate-none" />
                  )}
                </div>
              )
              const previous = orderedMessages[i - 1]
              const isDateBoundary =
                !previous || !isSameDay(msg.createdAt, previous.createdAt)
              const minutesSincePrevious = previous
                ? differenceInMinutes(msg.createdAt, previous.createdAt)
                : Number.POSITIVE_INFINITY
              const isWithinGroupWindow =
                minutesSincePrevious <= MESSAGE_GROUP_WINDOW_MINUTES
              const showTimeLine =
                isDateBoundary || minutesSincePrevious >= TIME_LINE_GAP_MINUTES

              if (msg.type === "event" && !startedSession(msg)) {
                // Consecutive same-kind membership events collapse into one
                // row, rendered on the first of the run. The scroll target
                // never chains — it must keep its own MessageScrollerItem so
                // an anchored jump (search/permalink) can center it.
                const chainsWithPrevious =
                  isCollapsibleChannelEvent(msg) &&
                  msg.id !== scrollTargetId &&
                  !!previous &&
                  previous.type === "event" &&
                  previous.eventType === msg.eventType &&
                  isSameDay(msg.createdAt, previous.createdAt) &&
                  isWithinGroupWindow
                if (chainsWithPrevious) return null
                const group = [msg]
                if (isCollapsibleChannelEvent(msg)) {
                  for (let j = i + 1; j < orderedMessages.length; j++) {
                    const next = orderedMessages[j]
                    const tail = group[group.length - 1]
                    if (
                      !next ||
                      !tail ||
                      next.id === scrollTargetId ||
                      next.type !== "event" ||
                      next.eventType !== msg.eventType ||
                      !isSameDay(next.createdAt, tail.createdAt) ||
                      differenceInMinutes(next.createdAt, tail.createdAt) >
                        MESSAGE_GROUP_WINDOW_MINUTES
                    ) {
                      break
                    }
                    group.push(next)
                  }
                }
                return (
                  <MessageScrollerItem
                    key={msg.id}
                    messageId={msg.id}
                    className={appended.has(msg.id) ? ARRIVE_IN : undefined}
                  >
                    {olderLoader}
                    {showTimeLine && <TimeLine date={msg.createdAt} />}
                    <ChannelEventRow
                      events={group}
                      resolveUserName={resolveUserName}
                      layout="bubble"
                    />
                  </MessageScrollerItem>
                )
              }

              const edge = groupEdges.get(msg.id)

              return (
                <MessageScrollerItem
                  key={msg.id}
                  messageId={msg.id}
                  className={appended.has(msg.id) ? ARRIVE_IN : undefined}
                >
                  {olderLoader}
                  {showTimeLine && <TimeLine date={msg.createdAt} />}
                  {msg.id === firstUnreadMessageId && (
                    <div className="mx-4 mt-4 flex items-center gap-2 text-red-500">
                      <hr
                        aria-label="New messages"
                        className="flex-1 border-current"
                      />
                      <span
                        aria-hidden="true"
                        className="text-[10px] font-bold leading-none"
                      >
                        NEW
                      </span>
                    </div>
                  )}
                  <MessageItem
                    message={msg}
                    layout="bubble"
                    showHeader={edge?.first ?? true}
                    endsGroup={edge?.last ?? true}
                    currentUserId={currentUserId}
                    isBlocked={blockedUserIds?.has(msg.authorId) ?? false}
                    onReact={onReact}
                    onReply={onReply}
                    onReplyInThread={onReplyInThread}
                    onOpenThread={onOpenThread}
                    isReplyTarget={replyingToId === msg.id}
                    onDelete={onDelete}
                    onEdit={onEdit}
                    onTogglePin={onTogglePin}
                    canPin={canPin}
                    mentionCandidates={mentionCandidates}
                    onJumpToMessage={handleMessageJump}
                    asked={askedIds.has(msg.id)}
                    askedOnComputer={computerAskIds.has(msg.id)}
                  />
                </MessageScrollerItem>
              )
            })}

            {hasNewer && (
              <MessageScrollerItem>
                <div
                  ref={newerSentinelRef}
                  className="flex justify-center py-3"
                >
                  {isFetchingNewer && (
                    <Spinner className="size-5 text-muted-foreground motion-reduce:animate-none" />
                  )}
                </div>
              </MessageScrollerItem>
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>

        <MessageScrollerReflowAnchor viewportRef={scrollRef} />

        <MessageScrollerJumpToLatest
          newestMessageId={messages[0]?.id ?? null}
          viewportRef={scrollRef}
          pendingCount={pendingCount}
          hasUnloadedNewer={Boolean(hasNewer)}
          onJumpToPresent={onJumpToPresent}
        />

        {threadActivities &&
          onOpenThreadActivity &&
          onDismissThreadActivity && (
            <ThreadActivityDock
              activities={threadActivities}
              onOpen={onOpenThreadActivity}
              onDismiss={onDismissThreadActivity}
            />
          )}
      </MessageScroller>
    </MessageScrollerProvider>
  )
}
