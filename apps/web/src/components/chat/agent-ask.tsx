import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type {
  AgentNeed,
  ChannelActivity,
  RealtimeMessage,
} from "@repo/realtime-types"
import { toast } from "@repo/ui/components/toast"
import { formatTime } from "@repo/utils/date"
import { useQueryClient } from "@tanstack/react-query"
import { useParams } from "@tanstack/react-router"
import { AnimatePresence } from "motion/react"
import { useCallback, useEffect, useState } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import {
  useChannelAgentContext,
  useChannelAgentNeeds,
  useChannelAgentNeedsWorkspaceId,
} from "@/components/agent/channel-agent"
import { ComputerOverlay } from "@/components/computer/computer-overlay"
import { useSocket } from "@/context/socket-context"
import { useAgents } from "@/hooks/use-agents"
import { workspaceActivityKey } from "@/hooks/use-workspace-activity"

// The X on an agent's question (LOR-180): gone from this person's activity
// at once, then recorded so every device agrees.
export function useDismissQuestion() {
  const socket = useSocket()
  const queryClient = useQueryClient()
  const workspaceId = useChannelAgentNeedsWorkspaceId()
  return useCallback(
    (messageId: string) => {
      if (!socket || !workspaceId) return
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

const askButton =
  "ml-1 cursor-pointer rounded-full px-2 py-0.5 font-medium text-agent transition-colors duration-150 ease-out hover:bg-agent/10 disabled:opacity-50"

// An agent's ask for something only a person can do on its computer (a
// sign-in, a 2FA code, a CAPTCHA; LOR-175): its computer is a click away,
// and "I'm done" answers the question, which wakes the agent.
function AgentComputerAskMarker({
  messageId,
  channelId,
  agentId,
}: {
  messageId: string
  channelId: string
  agentId: string
}) {
  const socket = useSocket()
  const dismiss = useDismissQuestion()
  const { workspaceSlug } = useParams({ strict: false })
  const agent = useAgents(workspaceSlug).find((item) => item.id === agentId)
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const done = async () => {
    if (!socket?.connected || sending) return
    setSending(true)
    try {
      const result = await socket.timeout(12_000).emitWithAck("message:send", {
        channelId,
        content: `<@${agentId}> I'm done on your computer.`,
        referencedMessageId: messageId,
        nonce: crypto.randomUUID(),
      })
      if (!result.ok) throw new Error(result.error)
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Couldn't tell the agent"
      )
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="mt-1.5 inline-flex h-7 items-center gap-1 rounded-full border border-agent/25 bg-agent/[0.06] pr-0.5 pl-2.5 text-[12.5px]">
      <span className="size-1.5 shrink-0 rounded-full bg-agent" />
      <span className="ml-1 text-muted-foreground">
        Needs you on its computer
      </span>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!agent}
        className={askButton}
      >
        Open computer
      </button>
      <button
        type="button"
        onClick={() => void done()}
        disabled={sending}
        className={askButton}
      >
        I'm done
      </button>
      <button
        type="button"
        onClick={() => dismiss(messageId)}
        aria-label="Dismiss: nothing to do"
        title="Nothing to do"
        className="flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <HugeiconsIcon
          icon={Cancel01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
      </button>
      <AnimatePresence>
        {open && agent && (
          <ComputerOverlay
            channelId={channelId}
            agents={[agent]}
            agentId={agent.id}
            onAgentChange={() => undefined}
            onClose={() => setOpen(false)}
            origin={null}
          />
        )}
      </AnimatePresence>
    </div>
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
  const computerAgentId = useChannelAgentNeeds().find(
    (need) => need.messageId === messageId
  )?.computerAgentId
  if (computerAgentId) {
    return (
      <AgentComputerAskMarker
        agentId={computerAgentId}
        channelId={channelId}
        messageId={messageId}
      />
    )
  }
  return (
    <div className="mt-1.5 inline-flex h-7 items-center gap-1 rounded-full border border-agent/25 bg-agent/[0.06] pr-0.5 pl-2.5 text-[12.5px]">
      <span className="size-1.5 shrink-0 rounded-full bg-agent" />
      <span className="ml-1 text-muted-foreground">
        Waiting for your answer
      </span>
      <button
        type="button"
        onClick={onReply}
        className="ml-1 cursor-pointer rounded-full px-2 py-0.5 font-medium text-agent transition-colors duration-150 ease-out hover:bg-agent/10"
      >
        Reply
      </button>
      <button
        type="button"
        onClick={() => dismiss(messageId)}
        aria-label="Dismiss: no answer needed"
        title="No answer needed"
        className="flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <HugeiconsIcon
          icon={Cancel01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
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

// A person's own post in a chat with a question waiting refetches their
// activity, so a reply clears the marker, bar and "?" without waiting for
// the agent's turn to end.
function useRefreshOnOwnPost(
  channelId: string,
  currentUserId: string | undefined,
  waiting: boolean
) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  const workspaceId = useChannelAgentNeedsWorkspaceId()
  useEffect(() => {
    if (!socket || !workspaceId || !currentUserId || !waiting) return
    const onCreated = (message: RealtimeMessage) => {
      if (message.channelId !== channelId) return
      if (message.author.id !== currentUserId) return
      void queryClient.invalidateQueries({
        queryKey: workspaceActivityKey(workspaceId),
      })
    }
    socket.on("message:created", onCreated)
    return () => {
      socket.off("message:created", onCreated)
    }
  }, [socket, workspaceId, currentUserId, waiting, channelId, queryClient])
}

// A tab on the composer while what waits on this person is out of view: the
// question's post or the approval card scrolled away, or in a thread.
// Clicking it opens that message; Reply answers a question in this chat.
export function AgentAskBar({
  channelId,
  currentUserId,
  messagesVersion,
  replyingToId,
  onOpen,
  onReply,
}: {
  channelId: string
  currentUserId: string | undefined
  messagesVersion: string
  replyingToId: string | null
  onOpen: (need: AgentNeed) => void
  onReply?: (messageId: string) => void
}) {
  const needs = useChannelAgentNeeds()
  const agent = useChannelAgentContext()
  const dismiss = useDismissQuestion()
  const need =
    needs.find((item) => item.kind === "approval") ?? needs[0] ?? null
  useRefreshOnOwnPost(
    channelId,
    currentUserId,
    needs.some((item) => item.kind === "question")
  )
  const onScreen = useMessageOnScreen(
    need && !need.threadRootId ? need.messageId : null,
    messagesVersion
  )
  // A reply in progress has the composer's own strip.
  if (!need || replyingToId || (!need.threadRootId && onScreen)) return null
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
    <div className="shrink-0 px-4">
      <div className="mx-3 flex items-center gap-2 rounded-t-lg border border-input border-b-0 bg-muted/60 py-1 pr-1 pl-3 text-sm">
        <button
          type="button"
          onClick={() => onOpen(need)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          title="Show the message"
        >
          {agent && <AgentCreature creature={agent.creature} size={16} still />}
          <span className="shrink-0 font-medium text-foreground">{title}</span>
          {need.text && (
            <span className="truncate text-muted-foreground">{need.text}</span>
          )}
        </button>
        <button
          type="button"
          onClick={reply ?? (() => onOpen(need))}
          className="shrink-0 cursor-pointer rounded-md px-2 py-0.5 font-medium text-agent transition-colors duration-150 ease-out hover:bg-agent/10"
        >
          {reply ? "Reply" : need.kind === "approval" ? "View" : "Open"}
        </button>
        {need.kind === "question" && (
          <button
            type="button"
            onClick={() => dismiss(need.messageId)}
            aria-label="Dismiss: no answer needed"
            title="No answer needed"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-3.5"
              strokeWidth={2}
            />
          </button>
        )}
      </div>
    </div>
  )
}
