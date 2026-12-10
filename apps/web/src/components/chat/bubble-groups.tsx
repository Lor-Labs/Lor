import { Skeleton } from "@repo/ui/components/skeleton"
import { differenceInMinutes, isSameDay } from "@repo/utils/date"
import { startedSession } from "@/components/chat/session-card"
import type { Message } from "@/lib/api-types"

// How a list of bubbles is grouped and spaced, for a chat's thread and for
// the thread panel (message-bubble.tsx draws the rows).

// One sender's messages inside this window are one group.
export const MESSAGE_GROUP_WINDOW_MINUTES = 5
// A quiet stretch this long (or a new day) is said by a time line.
export const TIME_LINE_GAP_MINUTES = 15

// Who a message is from, for grouping: an agent posts as itself, and a
// webhook's name is its sender.
function senderKey(message: Message) {
  return `${message.authorId}:${message.agentId ?? ""}:${message.overrideName ?? ""}`
}

export type GroupEdge = { first: boolean; last: boolean }

// Each message's place in its sender's group: the first carries the name,
// the last the face. A group is one sender inside the five-minute window,
// unbroken by an event line, a new day or the unread mark.
export function bubbleGroupEdges(
  // Oldest first.
  messages: Message[],
  firstUnreadMessageId?: string | null
) {
  const edges = new Map<string, GroupEdge>()
  let previous: Message | undefined
  let previousEdge: GroupEdge | undefined
  for (const message of messages) {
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
}

// Bubbles standing in while messages load: every third group is yours, on
// the right with no face.
export function BubbleSkeleton({
  groups,
}: {
  // Each group's bubbles, as widths.
  groups: { key: string; lines: string[] }[]
}) {
  return groups.map((group, index) => {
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
  })
}
