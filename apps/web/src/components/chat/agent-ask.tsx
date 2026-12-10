import {
  Cancel01Icon,
  Loading03Icon,
  Moon02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type {
  AgentNeed,
  ChannelActivity,
  RealtimeMessage,
} from "@repo/realtime-types"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import { formatTime } from "@repo/utils/date"
import { faceColor } from "@repo/utils/faces"
import { useQueryClient } from "@tanstack/react-query"
import { type CSSProperties, useCallback, useEffect, useState } from "react"
import {
  type ChannelAgent,
  useAgentById,
  useChannelAgentContext,
  useChannelAgentNeeds,
  useChannelAgentNeedsWorkspaceId,
} from "@/components/agent/channel-agent"
import {
  BUBBLE_CARD,
  CARD_ACTION,
  CARD_ACTION_QUIET,
} from "@/components/chat/message-bubble"
import { useOpenAskedComputer } from "@/components/computer/asked-computer"
import { useSocket } from "@/context/socket-context"
import {
  useChatComputers,
  useComputerPreview,
} from "@/hooks/use-chat-computers"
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
  threadRootId,
  card,
}: {
  messageId: string
  channelId: string
  agentId: string
  // The thread the ask was made in: "I'm done" answers there.
  threadRootId: string | null
  // Under a bubble it is the computer's card; elsewhere a pill.
  card: boolean
}) {
  const socket = useSocket()
  const dismiss = useDismissQuestion()
  const openComputer = useOpenAskedComputer()
  const [sending, setSending] = useState(false)
  const done = async () => {
    if (!socket?.connected || sending) return
    setSending(true)
    try {
      const result = await socket.timeout(12_000).emitWithAck("message:send", {
        channelId,
        content: `<@${agentId}> I'm done on your computer.`,
        referencedMessageId: messageId,
        ...(threadRootId ? { threadRootId } : {}),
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
  if (card) {
    return (
      <ComputerAsk
        channelId={channelId}
        agentId={agentId}
        sending={sending}
        onOpen={() => openComputer(agentId)}
        onDone={() => void done()}
        onDismiss={() => dismiss(messageId)}
      />
    )
  }
  return (
    <div className="mt-1.5 inline-flex h-7 items-center gap-1 rounded-full border border-agent/25 bg-agent/[0.06] pr-0.5 pl-2.5 text-[12.5px]">
      <span className="size-1.5 shrink-0 rounded-full bg-agent" />
      <span className="ml-1 text-muted-foreground">
        Needs you on its computer
      </span>
      <button
        type="button"
        onClick={() => openComputer(agentId)}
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
    </div>
  )
}

// The ask as the computer's card, under the agent's bubble: its screen, a
// way in, and "I'm done" for the person it waits on. The picture is asked
// for only while the card is on screen and the computer awake.
function ComputerAsk({
  channelId,
  agentId,
  ...actions
}: {
  channelId: string
  agentId: string
  sending: boolean
  onOpen: () => void
  onDone: () => void
  onDismiss: () => void
}) {
  const agent = useAgentById()(agentId)
  const { data: computers } = useChatComputers(channelId)
  const computer = computers?.find((item) => item.agentId === agentId)
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    if (!node) return
    const observer = new IntersectionObserver(([entry]) =>
      setOnScreen(Boolean(entry?.isIntersecting))
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  const awake = computer?.state === "awake"
  const picture = useComputerPreview(channelId, agentId, awake && onScreen)
  return (
    <ComputerAskCard
      ref={setNode}
      name={agent?.name ?? "The agent"}
      color={agent ? faceColor(agent.creature) : undefined}
      state={computer?.state ?? null}
      picture={picture}
      {...actions}
    />
  )
}

// A machine, not a page: the desktop inside a screen ringed in the agent's
// colour, on the card. Open shows the computer across the window.
export function ComputerAskCard({
  ref,
  name,
  color,
  state,
  picture,
  sending,
  onOpen,
  onDone,
  onDismiss,
}: {
  ref?: (node: HTMLElement | null) => void
  name: string
  // The agent's colour, for the screen's ring.
  color?: string
  // Null: it has no computer in this chat any more.
  state: "awake" | "asleep" | "waking" | null
  // A recent picture of its screen, while it is awake.
  picture: string | null
  sending: boolean
  onOpen: () => void
  onDone: () => void
  onDismiss: () => void
}) {
  return (
    <div
      ref={ref}
      className={cn(BUBBLE_CARD, "group/ask relative w-full max-w-[440px] p-2")}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open ${name}'s computer`}
        className="relative block aspect-[16/9] w-full cursor-pointer overflow-hidden rounded-[11px] bg-center bg-cover outline-none ring-1 ring-foreground/15 transition-[scale] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/60 active:scale-[0.99]"
        style={{
          backgroundImage: "url(/computer-wallpaper-small.jpg)",
          ...(color
            ? ({
                "--tw-ring-color": `color-mix(in oklab, ${color} 60%, transparent)`,
              } as CSSProperties)
            : {}),
        }}
      >
        {picture && (
          <img
            src={picture}
            alt=""
            draggable={false}
            className="absolute inset-0 size-full object-cover"
          />
        )}
        {state !== "awake" && state !== null && (
          <span className="absolute inset-0 flex items-center justify-center bg-background/70 text-muted-foreground">
            <HugeiconsIcon
              icon={state === "asleep" ? Moon02Icon : Loading03Icon}
              className={cn(
                "size-5",
                state === "waking" && "motion-safe:animate-spin"
              )}
              strokeWidth={2}
            />
          </span>
        )}
      </button>
      {/* The screen's foot. */}
      <span
        aria-hidden
        className="mx-auto block h-[5px] w-12 rounded-b-[3px] bg-foreground/10"
      />
      <div className="flex items-center gap-2 pt-1.5 pr-0.5 pb-0.5 pl-1.5">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-[14px] leading-5">
            {name}'s computer
          </p>
          <p className="flex items-center gap-1.5 truncate text-[12.5px] text-muted-foreground leading-[18px]">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-agent"
            />
            Needs you
            {state === "asleep"
              ? " · asleep"
              : state === "waking"
                ? " · waking up"
                : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={onDone}
          disabled={sending}
          className={CARD_ACTION_QUIET}
        >
          I'm done
        </button>
        <button type="button" onClick={onOpen} className={CARD_ACTION}>
          Open
        </button>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss: nothing to do"
        title="Nothing to do"
        className="absolute top-3.5 right-3.5 flex size-6 cursor-pointer items-center justify-center rounded-full bg-neutral-950/70 text-white/85 opacity-0 outline-none backdrop-blur transition-opacity duration-150 ease-out hover:text-white focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white/60 group-hover/ask:opacity-100 pointer-coarse:opacity-100"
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

// Under an agent's post that waits on this person's answer. Only they see
// it; it goes once they reply there or dismiss it.
export function AgentAskMarker({
  messageId,
  channelId,
  onReply,
  card = false,
}: {
  messageId: string
  channelId: string
  onReply: () => void
  // The bubble layout: a computer ask is drawn as the computer's card.
  card?: boolean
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
        card={card}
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

// What the chat's dock shows while something waits on this person out of
// view: the question's post or the approval card scrolled away, or in a
// thread. Opening it shows that message; Reply answers a question here.
export type AgentAsk = {
  agent: ChannelAgent | null
  title: string
  text: string
  action: "Reply" | "View" | "Open"
  onOpen: () => void
  onAct: () => void
  onDismiss?: () => void
}

export function useAgentAsk({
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
}): AgentAsk | null {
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
  const reply =
    onReply && need.kind === "question" && !need.threadRootId
      ? () => onReply(need.messageId)
      : null
  const open = () => onOpen(need)
  return {
    agent,
    title:
      need.kind === "approval"
        ? `${name} needs your approval`
        : need.threadRootId
          ? `${name} asked you in a thread`
          : `${name} asked you · ${formatTime(need.createdAt)}`,
    text: need.text,
    action: reply ? "Reply" : need.kind === "approval" ? "View" : "Open",
    onOpen: open,
    onAct: reply ?? open,
    onDismiss:
      need.kind === "question" ? () => dismiss(need.messageId) : undefined,
  }
}
