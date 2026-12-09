import { Archive02Icon, DiscordIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import { LOR_USER_ID } from "@repo/db/constants"
import type { AgentNeed } from "@repo/realtime-types"
import { toast } from "@repo/ui/components/toast"
import { isChannelFeatureEnabled } from "@repo/utils/features"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Navigate } from "@tanstack/react-router"
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useDropzone } from "react-dropzone"
import { ChannelAgentProvider } from "@/components/agent/channel-agent"
import { AgentsChatView } from "@/components/chat/agents-chat-view"
import { ChannelChatDock } from "@/components/chat/chat-dock"
import { ChatSkeleton } from "@/components/chat/chat-skeleton"
import { MessageInput } from "@/components/chat/composer/message-input"
import { DropZoneOverlay } from "@/components/chat/drop-zone-overlay"
import { ChatHeader } from "@/components/chat/header"
import {
  CHAT_DOCK_COLUMN,
  MessageList,
  pinMessageForPanelReflow,
  scrollToMessage,
} from "@/components/chat/message-list"
import { AskedComputerProvider } from "@/components/computer/asked-computer"
import { JoinChatBar } from "@/components/sidebar/right-panel/chat-details-panel"
import { useRightSidebar } from "@/components/sidebar/right-panel/right-sidebar-context"
import { VoiceChannelView } from "@/components/voice/voice-channel-view"
import { useSocket } from "@/context/socket-context"
import { useChannelApprovals } from "@/hooks/use-approvals"
import { useAutoMarkRead } from "@/hooks/use-auto-mark-read"
import { useCanManageChannels } from "@/hooks/use-can-manage-channels"
import { useChannelDiscord } from "@/hooks/use-channel-discord"
import { useChannelEntry } from "@/hooks/use-channel-entry"
import { useChannelFilesRealtime } from "@/hooks/use-channel-files"
import { useChannelMessages } from "@/hooks/use-channel-messages"
import { useChatArchive } from "@/hooks/use-chat-archive"
import { useFileUpload } from "@/hooks/use-file-upload"
import { useMarkThreadRead } from "@/hooks/use-mark-thread-read"
import { useMentionCandidates } from "@/hooks/use-mention-candidates"
import { useMessageDeletion } from "@/hooks/use-message-deletion"
import { useMessageEditing } from "@/hooks/use-message-editing"
import { useMessagePinning } from "@/hooks/use-message-pinning"
import { useMessageReactions } from "@/hooks/use-message-reactions"
import {
  useMessageIdNavigation,
  useMessageLocation,
} from "@/hooks/use-message-search-navigation"
import { useMessageSending } from "@/hooks/use-message-sending"
import { useOpenNewSession } from "@/hooks/use-open-new-session"
import { useChannelProposals } from "@/hooks/use-proposals"
import { useRealtimeRoom } from "@/hooks/use-realtime-room"
import { useReplyState } from "@/hooks/use-reply-state"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useThreadActivity } from "@/hooks/use-thread-activity"
import { useThreadPanelUrlSync } from "@/hooks/use-thread-panel-url-sync"
import { useTypingIndicator } from "@/hooks/use-typing-indicator"
import { apiClient } from "@/lib/api-client"
import type { Message } from "@/lib/api-types"
import {
  channelQueryOptions,
  fetchChannelMessagesPage,
} from "@/lib/channel-query"
import { writeLastChannelId } from "@/lib/last-location"
import { canPinMessages } from "@/lib/permissions"
import {
  openTextChannels,
  workspaceChannelsQueryOptions,
} from "@/lib/workspace-channels-query"

type ChannelSearchParams = {
  msgId?: string
  // Persists the open thread so a refresh reopens the right-panel thread.
  threadId?: string
  // Focuses a reply inside the open thread (for search/deep links).
  threadMessageId?: string
  // Opens a call's transcript at this moment (ms into the call), e.g. from a
  // Lor [[call:…]] citation. Needs threadId (the call's chat root).
  callAt?: number
  // Opens a file in the right panel; shareable — everyone opening the same
  // URL lands on the same file (and, later, in the same live session).
  artifactId?: string
  // Opens an upload in the right panel, as "<messageId>.<index>".
  upload?: string
  // Prefills the composer with "@Lor <draft>" without sending (setup's Ask
  // Lor suggestions). Cleared once applied.
  draft?: string
  // Replies to this message with "@Lor" in the composer (a meeting card's
  // questions); `draft` follows the mention.
  // Cleared once applied.
  about?: string
  // Opens the channel's Sessions list in the right panel (the channel menus'
  // "View Sessions"). Cleared once applied.
  panel?: "sessions"
  // Opens one of the channel's loops in the right panel (the agent dialog's
  // Loops). Cleared once applied.
  loop?: string
  // Shows the chat's agents' own chat in its place, at this agent message
  // ("all": at the newest).
  agents?: string
}

export const Route = createFileRoute(
  "/_authenticated/$workspaceSlug/$channelId"
)({
  component: ChannelRoute,
  validateSearch: (search: Record<string, unknown>): ChannelSearchParams => ({
    msgId: typeof search.msgId === "string" ? search.msgId : undefined,
    threadId: typeof search.threadId === "string" ? search.threadId : undefined,
    threadMessageId:
      typeof search.threadMessageId === "string"
        ? search.threadMessageId
        : undefined,
    callAt:
      typeof search.callAt === "number" &&
      Number.isFinite(search.callAt) &&
      search.callAt >= 0
        ? search.callAt
        : undefined,
    artifactId:
      typeof search.artifactId === "string" ? search.artifactId : undefined,
    upload: typeof search.upload === "string" ? search.upload : undefined,
    draft:
      typeof search.draft === "string" ? search.draft.slice(0, 500) : undefined,
    about: typeof search.about === "string" ? search.about : undefined,
    panel: search.panel === "sessions" ? "sessions" : undefined,
    loop: typeof search.loop === "string" ? search.loop : undefined,
    agents: typeof search.agents === "string" ? search.agents : undefined,
  }),
})

// Resolve the channel type before mounting chat effects for a hidden feature.
// A channel the sidebar list knows as an open text channel mounts at once,
// so its messages load alongside the channel's details.
function ChannelRoute() {
  const { workspaceSlug, channelId } = Route.useParams()
  const { threadId, threadMessageId, callAt, agents } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data, isPending, refetch } = useQuery(
    channelQueryOptions(workspaceSlug, channelId)
  )
  const { data: listedAsText = false } = useQuery({
    ...workspaceChannelsQueryOptions(workspaceSlug),
    select: (channels) =>
      openTextChannels(channels).some((channel) => channel.id === channelId),
  })

  if (isPending) return listedAsText ? <ChannelView /> : <ChatSkeleton />
  if (!data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <p>Could not load this chat.</p>
        <button
          type="button"
          className="underline"
          onClick={() => void refetch()}
        >
          Try again
        </button>
      </div>
    )
  }
  if (data && !isChannelFeatureEnabled(data)) {
    return <Navigate to="/$workspaceSlug" params={{ workspaceSlug }} replace />
  }

  if (data?.type === "voice") {
    return (
      <VoiceChannelView
        key={channelId}
        workspaceSlug={workspaceSlug}
        workspaceId={data.workspaceId ?? undefined}
        channelId={channelId}
        channelName={data.name ?? "Voice"}
        archived={Boolean(data.archivedAt)}
        threadId={threadId}
        threadMessageId={threadMessageId}
        callAt={callAt}
      />
    )
  }
  // The chat's agents' own chat, in the chat's place.
  if (agents && data.type === "text") {
    return (
      <AgentsChatView
        key={channelId}
        workspaceSlug={workspaceSlug}
        channelId={channelId}
        chatName={data.name ?? "the chat"}
        focusId={agents}
        onBack={() =>
          void navigate({
            search: (prev) => ({ ...prev, agents: undefined }),
          })
        }
      />
    )
  }
  return <ChannelView />
}

function ChannelView() {
  const { workspaceSlug, channelId } = Route.useParams()
  const { msgId, threadId, threadMessageId, draft, about, panel, loop } =
    Route.useSearch()
  const navigate = Route.useNavigate()
  // A pending `about` question belongs to the channel it was asked in.
  const [askDraft, setAskDraft] = useState<{
    id: string
    text: string
    channelId: string
  }>()
  const composerDraft = useMemo(
    () =>
      (askDraft?.channelId === channelId ? askDraft : undefined) ??
      (draft && !about ? { id: draft, text: draft } : undefined),
    [askDraft, channelId, draft, about]
  )
  const consumeComposerDraft = useCallback(() => {
    setAskDraft(undefined)
    void navigate({
      search: (prev) => ({ ...prev, draft: undefined }),
      replace: true,
    })
  }, [navigate])
  const socket = useSocket()
  const entry = useChannelEntry(workspaceSlug, channelId)
  useAutoMarkRead(entry.ready ? channelId : undefined)
  const queryClient = useQueryClient()
  const { view, setView, isCollapsed, toggleCollapsed, panelWidth } =
    useRightSidebar()
  const { data: session } = authClient.useSession()
  const currentUserId = session?.user.id
  useChannelFilesRealtime(channelId)

  useEffect(() => {
    if (!workspaceSlug || !channelId) return
    writeLastChannelId(workspaceSlug, channelId)
  }, [workspaceSlug, channelId])

  useThreadPanelUrlSync({
    workspaceSlug,
    channelId,
    threadId,
    threadMessageId,
    panel,
    loopId: loop,
  })

  const { data, isPending, isError, error } = useQuery(
    channelQueryOptions(workspaceSlug, channelId)
  )
  // Someone archived or unarchived this chat for everyone: the composer and
  // the archived bar swap for whoever has it open.
  useEffect(() => {
    if (!socket) return
    const onCreated = (message: {
      channelId: string
      eventType?: string | null
    }) => {
      if (
        message.channelId !== channelId ||
        (message.eventType !== "channel_archived" &&
          message.eventType !== "channel_unarchived")
      )
        return
      void queryClient.invalidateQueries({
        queryKey: channelQueryOptions(workspaceSlug, channelId).queryKey,
      })
      void queryClient.invalidateQueries({
        queryKey: workspaceChannelsQueryOptions(workspaceSlug).queryKey,
      })
    }
    socket.on("message:created", onCreated)
    return () => {
      socket.off("message:created", onCreated)
    }
  }, [socket, queryClient, workspaceSlug, channelId])
  // The sidebar's list already knows a text channel, so its messages load
  // alongside the channel's details instead of after them. Voice channels
  // still wait: they show a lobby, not a feed.
  const { data: listedAsText = false } = useQuery({
    ...workspaceChannelsQueryOptions(workspaceSlug),
    select: (channels) =>
      openTextChannels(channels).some((channel) => channel.id === channelId),
  })

  const fetchMessagesPage = useCallback(
    (params: Parameters<typeof fetchChannelMessagesPage>[2]) =>
      fetchChannelMessagesPage(workspaceSlug, channelId, params),
    [workspaceSlug, channelId]
  )

  // Keeps the channel agent's approval cards live in the chat.
  useChannelApprovals(channelId)
  useChannelProposals(channelId)
  // `@Lor` here wakes the channel agent, which answers in the chat. Sessions
  // start from New session.
  const { handleSend, pendingNonces } = useMessageSending({
    socket,
    queryClient,
    channelId,
    currentUser: session?.user,
  })

  const {
    messages,
    isLoading: messagesLoading,
    isAnchorMissing,
    isAnchorWindowLoaded,
    fetchOlder,
    fetchNewer,
    hasOlder,
    hasNewer,
    isFetchingOlder,
    isFetchingNewer,
    isAtPresent,
    pendingCount,
    clearPending,
  } = useChannelMessages({
    channelId,
    anchor: msgId ?? entry.anchor,
    anchorReady: Boolean(msgId) || entry.ready,
    fetchPage: fetchMessagesPage,
    enabled: !!data || listedAsText,
    socket,
    pendingNoncesRef: pendingNonces,
  })

  useEffect(() => {
    // The entry message can be deleted between resolving it and loading history.
    if (entry.anchor && !msgId && isAnchorMissing) {
      entry.jumpToPresent()
    }
  }, [entry.anchor, entry.jumpToPresent, msgId, isAnchorMissing])

  const handleJumpToPresent = useCallback(() => {
    entry.jumpToPresent()
    clearPending()
    void navigate({ search: {}, replace: true })
  }, [clearPending, navigate, entry.jumpToPresent])

  // Resolve the message's channel and thread (it may live elsewhere — e.g. a
  // Lor citation to another channel or a thread reply) and navigate there.
  const navigateToMessageId = useMessageIdNavigation()
  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      void navigateToMessageId(messageId).then(
        (found) => {
          if (!found) void navigate({ search: { msgId: messageId } })
        },
        () => toast.error("Couldn't load that message")
      )
    },
    [navigate, navigateToMessageId]
  )

  // Lor threads from before sessions were backfilled into sessions, so they
  // open on the session page; only threads Lor took part in need the lookup.
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const { resolve: resolveMessageLocation } = useMessageLocation()
  const handleOpenThread = useCallback(
    (rootMessageId: string) => {
      const openPanel = () => {
        setView({
          type: "thread",
          workspaceSlug,
          channelId,
          threadRootId: rootMessageId,
        })
        if (isCollapsed) toggleCollapsed()
      }
      const root = messagesRef.current.find((m) => m.id === rootMessageId)
      const lorTookPart = root?.threadSummary?.participants.some(
        (participant) => participant.id === LOR_USER_ID
      )
      if (!lorTookPart) {
        openPanel()
        return
      }
      void resolveMessageLocation(rootMessageId)
        .then((location) => {
          if (!location?.sessionId) return openPanel()
          void navigate({
            to: "/$workspaceSlug/session/$sessionId",
            params: { workspaceSlug, sessionId: location.sessionId },
          })
        })
        .catch(openPanel)
    },
    [
      setView,
      workspaceSlug,
      channelId,
      isCollapsed,
      toggleCollapsed,
      resolveMessageLocation,
      navigate,
    ]
  )

  // Opening, closing, or collapsing the thread panel animates the channel
  // width, re-wrapping every message row. Pin the thread's root message (the
  // card the user is working with) through that reflow so it stays put on
  // screen. Gate on the panel's effective width: switching between threads
  // keeps the panel where it is, so pinning there would only yank the scroller
  // out of follow-output. Layout effect: the pin must start before the first
  // animation frame.
  const openThreadRootRef = useRef<string | null>(null)
  const panelReflowWidthRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    const currentRoot =
      view?.type === "thread" && !isCollapsed ? view.threadRootId : null
    const previousRoot = openThreadRootRef.current
    openThreadRootRef.current = currentRoot
    const effectiveWidth = view && !isCollapsed ? panelWidth : 0
    const previousWidth = panelReflowWidthRef.current
    panelReflowWidthRef.current = effectiveWidth
    if (previousWidth === null || previousWidth === effectiveWidth) return
    const anchorRoot = previousRoot ?? currentRoot
    if (anchorRoot) pinMessageForPanelReflow(anchorRoot)
  }, [view, isCollapsed, panelWidth])

  // MessageItem is memoized — forward a stable callback identity so route
  // re-renders don't re-render every message row.
  const handleReplyInThread = useCallback(
    (msg: Message) => handleOpenThread(msg.id),
    [handleOpenThread]
  )
  const openNewSession = useOpenNewSession()

  const { data: workspaceMembersData } = useQuery({
    queryKey: ["workspace-members", workspaceSlug],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].members.$get({
        param: { workspaceSlug },
      })
      if (!res.ok) throw new Error("Failed to fetch workspace members")
      return res.json()
    },
  })

  useRealtimeRoom(socket, "channel", channelId)

  const { handleReact } = useMessageReactions({
    socket,
    queryClient,
    channelId,
    currentUserId,
    currentUserName: session?.user.name,
  })

  const { handleDelete } = useMessageDeletion({
    socket,
    queryClient,
    channelId,
  })

  const { handleEdit, editLastOwnMessage } = useMessageEditing({
    socket,
    queryClient,
    channelId,
  })

  const { data: activeMember } = useQuery({
    queryKey: ["active-workspace-member", workspaceSlug],
    queryFn: async () => {
      const res = await authClient.organization.getActiveMember()
      if (res.error) return null
      return res.data
    },
  })

  const activeMemberCtx =
    typeof activeMember?.role === "string" &&
    typeof activeMember.userId === "string" &&
    workspaceMembersData?.ownerId
      ? {
          actor: { userId: activeMember.userId, role: activeMember.role },
          workspace: { ownerId: workspaceMembersData.ownerId },
        }
      : null

  const canPin = activeMemberCtx
    ? canPinMessages(activeMemberCtx.actor, activeMemberCtx.workspace)
    : false

  const { handleTogglePin } = useMessagePinning({
    socket,
    queryClient,
    channelId,
    workspaceSlug,
  })

  const { replyingTo, setReplyingTo, clearReply } = useReplyState()
  // The ask bar's Reply on a question not loaded yet: replied to once the
  // feed has loaded around it (LOR-180).
  const [pendingReplyId, setPendingReplyId] = useState<string | null>(null)

  // Clear reply state when switching channels. Runs before the `about`
  // effect below so it never clears the target that effect sets. The ask
  // draft goes too: it is a question about the reply target.
  useEffect(() => {
    clearReply()
    setAskDraft(undefined)
    setPendingReplyId(null)
  }, [channelId, clearReply])

  useEffect(() => {
    if (!pendingReplyId || messagesLoading) return
    const target = messages.find((message) => message.id === pendingReplyId)
    if (target) {
      setPendingReplyId(null)
      setReplyingTo(target)
    } else if (isAnchorMissing) {
      setPendingReplyId(null)
    }
  }, [
    pendingReplyId,
    messages,
    messagesLoading,
    isAnchorMissing,
    setReplyingTo,
  ])

  useEffect(() => {
    if (!about || messagesLoading) return
    const target = messages.find((message) => message.id === about)
    // Not on the loaded page: load around it first, so the mention keeps it
    // as the reply target. Once that window has loaded, go on either way.
    if (!target && msgId !== about) {
      void navigate({
        search: (prev) => ({ ...prev, msgId: about }),
        replace: true,
      })
      return
    }
    if (!target && !isAnchorMissing && !isAnchorWindowLoaded) return
    setReplyingTo(target ?? null)
    setAskDraft({ id: crypto.randomUUID(), text: draft ?? "", channelId })
    void navigate({
      search: (prev) => ({ ...prev, about: undefined, draft: undefined }),
      replace: true,
    })
  }, [
    about,
    draft,
    messages,
    messagesLoading,
    msgId,
    isAnchorMissing,
    isAnchorWindowLoaded,
    setReplyingTo,
    navigate,
    channelId,
  ])

  const { data: threadActivityData } = useQuery({
    queryKey: ["thread-activity", channelId],
    enabled: !!data,
    // Seed on channel open; don't resurrect dismissed cards on tab refocus.
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ]["thread-activity"].$get({
        param: { workspaceSlug, channelId },
      })
      if (!res.ok) throw new Error("Failed to fetch thread activity")
      return res.json()
    },
  })

  // On leaving a channel, drop its cached thread activity so a just-read card
  // doesn't flash on return — the next visit refetches fresh from the server.
  useEffect(() => {
    return () => {
      queryClient.removeQueries({ queryKey: ["thread-activity", channelId] })
    }
  }, [channelId, queryClient])

  const threadActivitySeed = useMemo(
    () =>
      threadActivityData?.data.map((item) => ({
        threadRootId: item.threadRootId,
        replyCount: item.replyCount,
        newReplyCount: item.newReplyCount,
        lastReplyAt: item.lastReplyAt,
        participants: item.participants,
        lastReply: {
          content: item.lastReply.content,
          authorName: item.lastReply.author.name,
          hasAttachments: item.lastReply.hasAttachments,
          mentions: item.lastReply.mentions,
        },
      })),
    [threadActivityData]
  )

  const { activities: threadActivities, dismiss: dismissThreadActivity } =
    useThreadActivity({
      socket,
      channelId,
      seed: threadActivitySeed,
      suppressThreadRootId: view?.type === "thread" ? view.threadRootId : null,
    })

  const markThreadRead = useMarkThreadRead(workspaceSlug, channelId)

  const handleOpenThreadActivity = useCallback(
    (threadRootId: string) => {
      handleOpenThread(threadRootId)
      dismissThreadActivity(threadRootId)
      markThreadRead(threadRootId)
      // Bring the root into view in the main feed too, so the thread is seen
      // in its original context. Scroll in place when it's loaded; otherwise
      // anchor the feed on it via ?msgId (the channel refetches around it).
      if (!scrollToMessage(threadRootId)) {
        void navigate({
          search: (prev) => ({ ...prev, msgId: threadRootId }),
        })
      }
    },
    [handleOpenThread, dismissThreadActivity, markThreadRead, navigate]
  )

  // Any reply target picked supersedes a question still loading.
  const selectReply = useCallback(
    (message: Parameters<typeof setReplyingTo>[0]) => {
      setPendingReplyId(null)
      setReplyingTo(message)
    },
    [setReplyingTo]
  )

  const replyToAsk = useCallback(
    (messageId: string) => {
      const target = messages.find((message) => message.id === messageId)
      if (target) {
        setReplyingTo(target)
        return
      }
      setPendingReplyId(messageId)
      void navigate({ search: (prev) => ({ ...prev, msgId: messageId }) })
    },
    [messages, setReplyingTo, navigate]
  )

  const openAsk = useCallback(
    (need: AgentNeed) => {
      // An agent's question is in a human thread, never a Lor session: the
      // panel opens at the question itself.
      if (need.threadRootId) {
        setView({
          type: "thread",
          workspaceSlug,
          channelId,
          threadRootId: need.threadRootId,
          targetMessageId: need.messageId,
        })
        if (isCollapsed) toggleCollapsed()
        return
      }
      if (!scrollToMessage(need.messageId)) {
        void navigate({
          search: (prev) => ({ ...prev, msgId: need.messageId }),
        })
      }
    },
    [setView, workspaceSlug, channelId, isCollapsed, toggleCollapsed, navigate]
  )

  const handleDismissThreadActivity = useCallback(
    (threadRootId: string) => {
      dismissThreadActivity(threadRootId)
      markThreadRead(threadRootId)
    },
    [dismissThreadActivity, markThreadRead]
  )

  const { typingUsers, emitTyping } = useTypingIndicator({
    socket,
    channelId,
    currentUserId,
  })

  const fileUpload = useFileUpload(channelId)
  // A chat that lives in Discord is read-only here (decision 22). The
  // composer shows only once Lor knows the chat isn't linked: loading or a
  // failed check is not "unlinked".
  const discordEnabled = data?.type === "text"
  const discordQuery = useChannelDiscord(
    workspaceSlug,
    channelId,
    discordEnabled
  )
  const discord = discordQuery.data
  const discordUnknown = discordEnabled && !discord

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length > 0) {
        void fileUpload.addFiles(acceptedFiles)
      }
    },
    [fileUpload.addFiles]
  )

  const { getRootProps, isDragActive } = useDropzone({
    onDrop,
    noClick: true,
    noKeyboard: true,
    // Only while a composer is there to take the files.
    noDrag:
      Boolean(data?.archivedAt) || discordUnknown || Boolean(discord?.link),
  })

  const mentionCandidates = useMentionCandidates(workspaceSlug, channelId)
  // A typing person's picture, for the dock's pile.
  const typingPersonOf = useCallback(
    (userId: string) => {
      const person = mentionCandidates.find((item) => item.id === userId)
      return person
        ? { name: person.name ?? person.label, image: person.image ?? null }
        : undefined
    },
    [mentionCandidates]
  )

  const channelName = data?.name ?? channelId
  const channelTopic = data?.topic ?? undefined
  // Standalone private channels wear the hash+lock glyph in the header;
  // project channels don't (the project boundary communicates the audience).
  const isPrivateChannel =
    data?.audience === "members" && data?.parentId === null
  const context = useMemo(
    () => ({
      type: "channel" as const,
      name: channelName,
      topic: channelTopic,
      isPrivate: isPrivateChannel,
    }),
    [channelName, channelTopic, isPrivateChannel]
  )
  // Stable props for the memoized composer, so the channel's re-renders (new
  // messages, typing, thread activity) don't reach it.
  const onComposerSend = useStableCallback(
    (content: string, options?: Parameters<typeof handleSend>[1]) =>
      handleSend(content, {
        mentions: [],
        ...options,
      })
  )

  if (isPending) {
    return <ChatSkeleton />
  }

  if (isError) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <span className="text-sm text-muted-foreground">
          {error instanceof Error ? error.message : "Failed to load chat"}
        </span>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <span className="text-sm text-muted-foreground">Chat not found</span>
      </div>
    )
  }

  return (
    <div
      {...getRootProps()}
      className="relative flex h-full flex-col overflow-hidden"
    >
      <ChannelAgentProvider workspaceSlug={workspaceSlug} channelId={channelId}>
        <AskedComputerProvider
          workspaceSlug={workspaceSlug}
          channelId={channelId}
        >
          <DropZoneOverlay isDragActive={isDragActive} />
          <ChatHeader context={context} channelId={channelId} />
          <MessageList
            key={channelId}
            context={context}
            messages={messages}
            hasOlder={hasOlder}
            onLoadOlder={() => fetchOlder()}
            isFetchingOlder={isFetchingOlder}
            hasNewer={hasNewer}
            onLoadNewer={() => fetchNewer()}
            isFetchingNewer={isFetchingNewer}
            pendingCount={pendingCount}
            onJumpToPresent={isAtPresent ? undefined : handleJumpToPresent}
            scrollTargetId={msgId ?? entry.anchor}
            firstUnreadMessageId={entry.firstUnreadMessageId}
            highlightScrollTarget={Boolean(msgId)}
            onJumpToMessage={handleJumpToMessage}
            onReplyInThread={handleReplyInThread}
            onNewSession={
              data.type === "text" && !data.archivedAt
                ? openNewSession
                : undefined
            }
            onOpenThread={handleOpenThread}
            threadActivities={threadActivities}
            onOpenThreadActivity={handleOpenThreadActivity}
            onDismissThreadActivity={handleDismissThreadActivity}
            replyingToId={replyingTo?.id ?? null}
            currentUserId={currentUserId}
            onReact={handleReact}
            onReply={selectReply}
            onDelete={handleDelete}
            onEdit={handleEdit}
            onTogglePin={handleTogglePin}
            canPin={canPin}
            mentionCandidates={mentionCandidates}
            isLoading={messagesLoading}
          />
          <div className={CHAT_DOCK_COLUMN}>
            <ChannelChatDock
              typers={typingUsers}
              personOf={typingPersonOf}
              askable={!data.archivedAt && !discordUnknown && !discord?.link}
              channelId={channelId}
              currentUserId={currentUserId}
              messagesVersion={`${messages.length}:${messages[0]?.id ?? ""}:${messages.at(-1)?.id ?? ""}`}
              replyingToId={replyingTo?.id ?? null}
              onOpen={openAsk}
              onReply={replyToAsk}
            />
            {data.archivedAt ? (
              <ArchivedChatBar
                workspaceSlug={workspaceSlug}
                channelId={channelId}
                archivedAt={data.archivedAt}
              />
            ) : discordUnknown ? (
              discordQuery.isError ? (
                <div className="px-4 pt-1 pb-5">
                  <div className="flex items-center gap-3 rounded-xl border bg-muted/40 px-4 py-3 text-muted-foreground text-sm">
                    <span className="min-w-0 flex-1">
                      Couldn't check whether this chat lives in Discord.
                    </span>
                    <button
                      type="button"
                      disabled={discordQuery.isFetching}
                      onClick={() => void discordQuery.refetch()}
                      className="shrink-0 cursor-pointer font-medium text-primary underline-offset-2 hover:underline disabled:cursor-default disabled:opacity-60"
                    >
                      Try again
                    </button>
                  </div>
                </div>
              ) : (
                <div className="h-[72px]" />
              )
            ) : discord?.link ? (
              <div className="px-4 pt-1 pb-5">
                {/* Wraps the link under the text when the chat is narrow. */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border bg-muted/40 px-4 py-3 text-sm">
                  <HugeiconsIcon
                    icon={DiscordIcon}
                    className="size-5 shrink-0 text-[#5865F2]"
                    strokeWidth={2}
                  />
                  <span className="min-w-[10rem] flex-1 text-muted-foreground">
                    This chat lives in Discord, in #
                    {discord.link.channelName ?? "channel"}
                    {discord.link.guildName
                      ? ` on ${discord.link.guildName}`
                      : ""}
                    . Write there.
                  </span>
                  <a
                    href={discord.link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 whitespace-nowrap font-medium text-primary underline-offset-2 hover:underline"
                  >
                    Open in Discord
                  </a>
                </div>
              </div>
            ) : (
              <>
                {data.type === "text" && (
                  <JoinChatBar
                    workspaceSlug={workspaceSlug}
                    channelId={channelId}
                    me={currentUserId}
                  />
                )}
                <MessageInput
                  // One editor, draft and undo history per channel. Prefixed: the
                  // sibling MessageList is keyed by the same id, and duplicate keys
                  // leave every visited channel's message list mounted.
                  key={`composer:${channelId}`}
                  draftKey={`channel:${channelId}`}
                  composerDraft={composerDraft}
                  onComposerDraftConsumed={consumeComposerDraft}
                  lorIntro
                  destination="channel"
                  context={context}
                  channelId={channelId}
                  onSend={onComposerSend}
                  currentUserId={currentUserId}
                  mentionCandidates={mentionCandidates}
                  replyingTo={replyingTo}
                  onCancelReply={clearReply}
                  pendingAttachments={fileUpload.attachments}
                  addFiles={fileUpload.addFiles}
                  removeAttachment={fileUpload.removeAttachment}
                  clearAttachments={fileUpload.clearAttachments}
                  getUploadedAttachments={fileUpload.getUploadedAttachments}
                  isUploading={fileUpload.isUploading}
                  onTyping={emitTyping}
                  onEditLast={editLastOwnMessage}
                />
              </>
            )}
          </div>
        </AskedComputerProvider>
      </ChannelAgentProvider>
    </div>
  )
}

// An archived chat has no composer: the bar says when it closed, and
// someone who manages chats can open it again (decision 52).
function ArchivedChatBar({
  workspaceSlug,
  channelId,
  archivedAt,
}: {
  workspaceSlug: string
  channelId: string
  archivedAt: string
}) {
  const canManage = useCanManageChannels(workspaceSlug)
  const { unarchive } = useChatArchive(workspaceSlug)
  const date = new Date(archivedAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
  return (
    <div className="px-4 pt-1 pb-5">
      <div className="flex min-h-11 items-center gap-2.5 rounded-xl bg-foreground/[0.04] py-2 pr-2 pl-3.5 text-[13px] text-muted-foreground">
        <HugeiconsIcon
          icon={Archive02Icon}
          className="size-4 shrink-0"
          strokeWidth={2}
        />
        <span className="min-w-0 flex-1">
          Archived {date}. Nobody can post here.
        </span>
        {canManage && (
          <button
            type="button"
            disabled={unarchive.isPending}
            onClick={() => unarchive.mutate({ channelId })}
            className="h-7 shrink-0 cursor-pointer rounded-full bg-foreground/[0.08] px-3 font-medium text-foreground outline-none transition-[background-color,transform] duration-150 ease-out hover:bg-foreground/[0.12] focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] disabled:opacity-60"
          >
            Unarchive
          </button>
        )}
      </div>
    </div>
  )
}
