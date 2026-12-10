import { LOR_USER_ID } from "@repo/db/constants"
import { MessageScrollerItem } from "@repo/ui/components/message-scroller"
import { Skeleton } from "@repo/ui/components/skeleton"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { differenceInMinutes, isSameDay } from "@repo/utils/date"
import {
  type ComponentProps,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  BubbleSkeleton,
  bubbleGroupEdges,
  MESSAGE_GROUP_WINDOW_MINUTES,
  TIME_LINE_GAP_MINUTES,
} from "@/components/chat/bubble-groups"
import { ChannelEventRow } from "@/components/chat/channel-event-row"
import { DateDivider } from "@/components/chat/date-divider"
import { MessageItem } from "@/components/chat/message-item"
import {
  type RewoundGroup,
  RewoundTurnsRow,
  rewoundGroups,
} from "@/components/chat/rewound-turns"
import { startedSession } from "@/components/chat/session-card"
import { TimeLine } from "@/components/chat/time-line"
import { ARRIVE_IN, useAppendedIds } from "@/hooks/use-appended-ids"
import type { Message } from "@/lib/api-types"

// A thread's replies while they load, as bubbles.
const BUBBLE_SKELETON_GROUPS = [
  { key: "a", lines: ["75%", "40%"] },
  { key: "b", lines: ["55%"] },
  { key: "c", lines: ["85%"] },
]

const SKELETON_GROUPS = [
  { key: "a", lines: ["75%", "40%"] },
  { key: "b", lines: ["55%"] },
  { key: "c", lines: ["85%", "30%"] },
  { key: "d", lines: ["50%"] },
]

type ItemProps = Pick<
  ComponentProps<typeof MessageItem>,
  | "currentUserId"
  | "onReact"
  | "onReply"
  | "onDelete"
  | "onEdit"
  | "onJumpToMessage"
  | "mentionCandidates"
  | "onForward"
  | "onFork"
  | "onRewind"
  | "rewindRestoresFiles"
  | "modelLabel"
>

// A thread's or session's replies inside a MessageScrollerContent: the
// load-older sentinel, then a skeleton or the grouped replies. `document` is
// the session layout (gutter avatars, no name rows); `bubble` the thread
// panel's, which reads like the chat it came from.
export function ConversationMessages({
  layout,
  replies,
  isAwaitingReplies,
  hasOlder,
  isFetchingOlder,
  fetchOlder,
  scrollRef,
  anchorIds,
  replyingToId,
  pausedLorMessageId = null,
  after,
  itemProps,
}: {
  layout: "bubble" | "document"
  // Oldest first.
  replies: Message[]
  isAwaitingReplies: boolean
  hasOlder: boolean
  isFetchingOlder: boolean
  fetchOlder: () => unknown
  scrollRef: RefObject<HTMLDivElement | null>
  anchorIds: Set<string>
  replyingToId: string | undefined
  // Session: Lor's reply whose turn waits on approvals.
  pausedLorMessageId?: string | null
  // Bubbles: when the message above the first reply was sent (a thread's
  // root), so a first reply on a later day or after a quiet stretch says so.
  after?: string
  itemProps: ItemProps
}) {
  const isDocument = layout === "document"
  const edges = useMemo(
    () => (isDocument ? null : bubbleGroupEdges(replies)),
    [isDocument, replies]
  )
  // Sessions fold the turns a rewind set aside (rewound-turns.tsx).
  const groups = useMemo(
    () => (isDocument ? rewoundGroups(replies) : []),
    [isDocument, replies]
  )
  const appended = useAppendedIds(replies.map((msg) => msg.id))
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const toggleGroup = (id: string) =>
    setUnfolded((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const setAside = (index: number) =>
    groups.some((group) => index >= group.start && index <= group.end)
  const isLorReply = (msg: Message) =>
    msg.authorId === LOR_USER_ID &&
    (msg.type === "default" || msg.type === "reply")
  // An approval resume answers Lor's paused reply with a new one: both are
  // one turn, so only its last reply gets the action row and rewind point.
  const lorReplyIds = new Set(
    isDocument ? replies.filter(isLorReply).map((msg) => msg.id) : []
  )
  const continuesTurn = (msg: Message) =>
    isLorReply(msg) && lorReplyIds.has(msg.lorTriggerMessageId ?? "")
  const resumedIds = new Set(
    replies.flatMap((msg) =>
      continuesTurn(msg) && msg.lorTriggerMessageId
        ? [msg.lorTriggerMessageId]
        : []
    )
  )
  const isMidTurn = (msg: Message) =>
    resumedIds.has(msg.id) || msg.id === pausedLorMessageId
  // The newest reply on the current line; earlier ones can be rewound to,
  // while Lor isn't working.
  let latestLorIndex = -1
  if (isDocument) {
    for (let i = replies.length - 1; i >= 0; i--) {
      const msg = replies[i]
      if (msg && isLorReply(msg) && !setAside(i)) {
        latestLorIndex = i
        break
      }
    }
  }
  const lorBusy = replies.some(
    (msg) =>
      msg.authorId === LOR_USER_ID &&
      (msg.streaming || msg.status === "pending")
  )
  const canRewindAt = (msg: Message, index: number) =>
    !lorBusy &&
    index < latestLorIndex &&
    isLorReply(msg) &&
    msg.status === "complete" &&
    !isMidTurn(msg) &&
    !setAside(index)
  const renderReply = (msg: Message, i: number, history?: RewoundGroup) => {
    // Keep items as direct scroller children so message jumps still work.
    // Joined borders give the expanded history one continuous surface.
    const historyClassName = history
      ? cn(
          "mx-4 border-border/70 border-x bg-muted/35 fade-in-0 animate-in duration-200 ease-out motion-reduce:animate-none",
          i === history.start && "pt-1",
          i === history.end - 1 && "mb-3 rounded-b-xl border-b pb-3"
        )
      : appended.has(msg.id)
        ? ARRIVE_IN
        : undefined
    const prev = replies[i - 1]
    const isDateBoundary = !prev || !isSameDay(msg.createdAt, prev.createdAt)
    // Bubbles say a new day or a quiet stretch with a time line.
    const before = prev?.createdAt ?? after
    const timeLine =
      !isDocument &&
      before &&
      (!isSameDay(msg.createdAt, before) ||
        differenceInMinutes(msg.createdAt, before) >= TIME_LINE_GAP_MINUTES) ? (
        <TimeLine date={msg.createdAt} />
      ) : null
    const isWithinGroupWindow =
      !!prev &&
      differenceInMinutes(msg.createdAt, prev.createdAt) <=
        MESSAGE_GROUP_WINDOW_MINUTES
    // A session marks each new day like channel chat. Not above its first
    // message: the heading says when it started.
    const dayDivider =
      isDocument && prev && isDateBoundary ? (
        <div className="px-4">
          <DateDivider date={msg.createdAt} />
        </div>
      ) : null
    // Events (a loop's "ran on schedule" line) are muted rows that break the
    // author group, so Lor's reply after one keeps its avatar.
    // In bubbles an agent's session line is its card, drawn by the row.
    if (msg.type === "event" && (isDocument || !startedSession(msg))) {
      return (
        <MessageScrollerItem
          key={msg.id}
          messageId={msg.id}
          className={historyClassName}
        >
          {dayDivider}
          {timeLine}
          <ChannelEventRow events={[msg]} layout={layout} />
        </MessageScrollerItem>
      )
    }
    // However long the approval took, the resumed reply reads on from it.
    const resumesPrev =
      !!prev && continuesTurn(msg) && msg.lorTriggerMessageId === prev.id
    const edge = edges?.get(msg.id)
    const showHeader = edge
      ? edge.first
      : isDateBoundary ||
        !prev ||
        prev.authorId !== msg.authorId ||
        prev.type === "event" ||
        (!isWithinGroupWindow && !resumesPrev)
    return (
      <MessageScrollerItem
        key={msg.id}
        messageId={msg.id}
        scrollAnchor={anchorIds.has(msg.id)}
        className={cn(historyClassName, resumesPrev && "pt-2")}
      >
        {dayDivider}
        {timeLine}
        <MessageItem
          {...itemProps}
          message={msg}
          showHeader={showHeader}
          endsGroup={edge?.last ?? true}
          layout={layout}
          isReplyTarget={replyingToId === msg.id}
          isLatestLorReply={i === latestLorIndex}
          midTurn={isMidTurn(msg)}
          canRewind={canRewindAt(msg, i)}
        />
      </MessageScrollerItem>
    )
  }
  const olderSentinelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const sentinel = olderSentinelRef.current
    const container = scrollRef.current
    if (!sentinel || !container || !hasOlder) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingOlder) {
          void fetchOlder()
        }
      },
      { root: container, rootMargin: "200px" }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasOlder, isFetchingOlder, fetchOlder, scrollRef])

  return (
    <>
      {hasOlder && (
        <MessageScrollerItem>
          <div ref={olderSentinelRef} className="flex justify-center py-3">
            {isFetchingOlder && (
              <Spinner className="size-5 text-muted-foreground motion-reduce:animate-none" />
            )}
          </div>
        </MessageScrollerItem>
      )}

      {isAwaitingReplies && !isDocument ? (
        <MessageScrollerItem className="flex flex-col pb-2">
          <BubbleSkeleton groups={BUBBLE_SKELETON_GROUPS} />
        </MessageScrollerItem>
      ) : isAwaitingReplies ? (
        <MessageScrollerItem className="flex flex-col py-2">
          {SKELETON_GROUPS.map((group) => (
            <div key={group.key} className="px-4 pt-3">
              <div className="flex gap-3">
                {/* A session's skeleton matches its document rows: a small
                    gutter avatar and text, no name row. */}
                <Skeleton className="-mt-0.5 size-7 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  {group.lines.map((width, i) => (
                    <Skeleton
                      key={`${group.key}-${i}`}
                      className="h-3 rounded"
                      style={{ width }}
                    />
                  ))}
                </div>
              </div>
            </div>
          ))}
        </MessageScrollerItem>
      ) : (
        replies.flatMap((msg, i) => {
          const group = groups.find((g) => i >= g.start && i <= g.end)
          if (!group) return [renderReply(msg, i)]
          // The fold's row sits under the reply rewound to; the rewind event
          // itself is that row.
          const open = group.count > 0 && unfolded.has(group.event.id)
          return [
            ...(i === group.start
              ? [
                  <MessageScrollerItem
                    key={`rewound-${group.event.id}`}
                    messageId={group.event.id}
                    className={cn(
                      "mx-4 mt-3 border border-border/70 bg-muted/35",
                      open ? "rounded-t-xl" : "mb-3 rounded-xl"
                    )}
                  >
                    <RewoundTurnsRow
                      group={group}
                      expanded={open}
                      onToggle={() => toggleGroup(group.event.id)}
                    />
                  </MessageScrollerItem>,
                ]
              : []),
            ...(open && i < group.end ? [renderReply(msg, i, group)] : []),
          ]
        })
      )}
    </>
  )
}
