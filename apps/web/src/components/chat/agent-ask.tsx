import { BubbleChatQuestionIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { AgentNeed } from "@repo/realtime-types"
import { formatTime } from "@repo/utils/date"
import { useEffect, useState } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import {
  useChannelAgentContext,
  useChannelAgentNeeds,
} from "@/components/agent/channel-agent"

// Under an agent's post that waits on this person's answer (LOR-180). Only
// they see it, and it goes once they reply there.
export function AgentAskMarker({ onReply }: { onReply: () => void }) {
  return (
    <div className="mt-1.5 flex max-w-md items-center gap-2 rounded-lg bg-agent/10 py-1 pr-1 pl-3">
      <HugeiconsIcon
        icon={BubbleChatQuestionIcon}
        className="size-4 shrink-0 text-agent"
        strokeWidth={2}
      />
      <span className="min-w-0 flex-1 truncate font-medium text-[13px] text-agent">
        Waiting for your answer
      </span>
      <button
        type="button"
        onClick={onReply}
        className="h-7 shrink-0 cursor-pointer rounded-full bg-agent px-3 font-medium text-[13px] text-agent-foreground transition-opacity duration-150 ease-out hover:opacity-90"
      >
        Reply
      </button>
    </div>
  )
}

// Whether a chat message is on screen, rechecked when the loaded messages
// change (`version`), since the row may mount later.
function useMessageOnScreen(messageId: string | null, version: string) {
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    if (!messageId || !version) return
    const element = document.querySelector(
      `[data-slot="message-scroller-item"][data-message-id="${CSS.escape(messageId)}"]`
    )
    if (!element) {
      setOnScreen(false)
      return
    }
    const observer = new IntersectionObserver(([entry]) =>
      setOnScreen(Boolean(entry?.isIntersecting))
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [messageId, version])
  return onScreen
}

// Above the composer while what waits on this person is out of view: the
// question's post or the approval card scrolled away, or in a thread.
// Clicking it opens that message; Reply answers a question in this chat.
export function AgentAskBar({
  messagesVersion,
  replyingToId,
  onOpen,
  onReply,
}: {
  messagesVersion: string
  replyingToId: string | null
  onOpen: (need: AgentNeed) => void
  onReply?: (messageId: string) => void
}) {
  const needs = useChannelAgentNeeds()
  const agent = useChannelAgentContext()
  const need =
    needs.find((item) => item.kind === "approval") ?? needs[0] ?? null
  const onScreen = useMessageOnScreen(
    need && !need.threadRootId ? need.messageId : null,
    messagesVersion
  )
  if (!need || (!need.threadRootId && onScreen)) return null
  if (replyingToId === need.messageId) return null
  const name = agent?.name ?? "An agent"
  const title =
    need.kind === "approval"
      ? `${name} needs your approval`
      : need.threadRootId
        ? `${name} asked you in a thread`
        : `${name} asked you · ${formatTime(need.createdAt)}`
  const reply =
    onReply && need.kind === "question" && !need.threadRootId
      ? () => onReply(need.messageId)
      : null
  return (
    <div className="px-4 pt-1">
      <div className="flex items-center gap-3 rounded-xl bg-muted/60 py-2 pr-2 pl-3">
        <button
          type="button"
          onClick={() => onOpen(need)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
        >
          {agent && <AgentCreature creature={agent.creature} size={28} still />}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-[13px] text-agent">
              {title}
            </span>
            {need.text && (
              <span className="block truncate text-[13px] text-muted-foreground">
                {need.text}
              </span>
            )}
          </span>
        </button>
        {reply ? (
          <button
            type="button"
            onClick={reply}
            className="h-8 shrink-0 cursor-pointer rounded-full bg-agent px-4 font-medium text-[13px] text-agent-foreground transition-opacity duration-150 ease-out hover:opacity-90"
          >
            Reply
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onOpen(need)}
            className="h-8 shrink-0 cursor-pointer rounded-full bg-background px-4 font-medium text-[13px] transition-colors duration-150 ease-out hover:bg-accent"
          >
            {need.kind === "approval" ? "View" : "Open"}
          </button>
        )}
      </div>
    </div>
  )
}
