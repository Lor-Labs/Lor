import {
  Archive02Icon,
  ArchiveRestoreIcon,
  ArrowRight01Icon,
  Delete02Icon,
  DiscordIcon,
  FilterHorizontalIcon,
  Layers01Icon,
  Notification01Icon,
  NotificationOff01Icon,
  PinIcon,
  PinOffIcon,
  PlusSignIcon,
  Settings01Icon,
  SquareLock02Icon,
  WebhookIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import { isTauri } from "@repo/auth/tauri-fetch"
import { LOR_USER_ID } from "@repo/db/constants"
import {
  ACTIVE_BANDS,
  type ActiveBand,
  type AgentNeed,
  isOwnSession,
  sessionBand,
} from "@repo/realtime-types"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubPopup,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@repo/ui/components/context-menu"
import { MentionBadge } from "@repo/ui/components/mention-badge"
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
} from "@repo/ui/components/menu"
import { Skeleton } from "@repo/ui/components/skeleton"
import { cn } from "@repo/ui/lib/utils"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMatch, useNavigate, useParams } from "@tanstack/react-router"
import { LayoutGroup, motion, useReducedMotion } from "motion/react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import {
  useAllChannelActivity,
  useChannelActivity,
} from "@/components/sidebar/channel-panel/channel-activity"
import {
  LIST_SPRING,
  SessionRows,
  type SidebarSessionItem,
} from "@/components/sidebar/channel-panel/channel-sessions"
import { DeleteChannelDialog } from "@/components/sidebar/channel-panel/delete-channel-dialog"
import {
  EditChannelDialog,
  type EditChannelTab,
} from "@/components/sidebar/channel-panel/edit-channel-dialog"
import { ChatAvatar } from "@/components/sidebar/chat-panel/chat-avatar"
import {
  sidebarRowMarkIn,
  sidebarSectionLabel,
} from "@/components/sidebar/sidebar-menu-styles"
import { workspaceDiscordQueryOptions } from "@/components/workspace/discord-connector"
import { useMobileSidebar } from "@/context/mobile-sidebar-context"
import { useUnread } from "@/context/unread-context"
import {
  agentCreature,
  useAgentsById,
  useAgentsUpdates,
  type WorkspaceAgent,
} from "@/hooks/use-agents"
import { useChannelCreated } from "@/hooks/use-channel-created"
import { MUTE_DURATIONS, useChannelMutes } from "@/hooks/use-channel-mutes"
import { useChatArchive } from "@/hooks/use-chat-archive"
import {
  type Chat,
  chatActivityAt,
  chatsKey,
  orderChats,
  useArchivedChats,
  useChatListUpdates,
  useChats,
  usePlaceChats,
  useUpdateChat,
} from "@/hooks/use-chats"
import { useOpenNewSession } from "@/hooks/use-open-new-session"
import { prefetchWorkspaceSessions } from "@/hooks/use-workspace-sessions"
import { apiClient } from "@/lib/api-client"
import type { Channel } from "@/lib/api-types"
import { chatDisplayName } from "@/lib/chat-name"
import { chatTime } from "@/lib/chat-time"
import { canDeleteChannels, canManageChannels } from "@/lib/permissions"
import { workspaceChannelsQueryOptions } from "@/lib/workspace-channels-query"

// The sidebar's chats (reference/agents-and-chats.md, decisions 33, 35 and
// 36): the ones this person pinned, then the rest by last message, each
// with its code sessions under it. A chat is a text channel; its row, name
// and agents come from the channels query, and who is in it, its last
// message and the pin from the chats one. The filter at the top adds the
// archived chats, greyed (decision 52), and the Discord channels agents are
// in (decision 51), among the rest. Between Pinned and Recent, a Sessions
// section lists the sessions that belong to no chat (decision 56) and the
// ones the person started in a chat (LOR-177): Recent has no end, so below
// it they would be out of sight. Its plus is the sidebar's New session, so
// the section shows with no sessions too, and it also lists a session with
// something going on whose chat has no row here (a hidden Discord channel,
// a chat the person left): hiding a chat never hides its work. All / Active
// at the top switches the list for the person's work queue (active-bands.ts).

// What the list shows is this person's choice per workspace, kept across
// reloads: archived chats and places (the Discord channels agents are in)
// added to All, or the Active view.
type ChatFilter = { archived: boolean; places: boolean; active: boolean }
const FILTER_KEYS: Record<keyof ChatFilter, string> = {
  archived: "lor:show-archived-chats",
  places: "lor:show-places",
  active: "lor:sidebar-active-view",
}
const filterKey = (workspaceSlug: string, kind: keyof ChatFilter) =>
  `${FILTER_KEYS[kind]}:${workspaceSlug}`

function useChatFilter(workspaceSlug: string | undefined) {
  const [filter, setFilter] = useState<ChatFilter>({
    archived: false,
    places: false,
    active: false,
  })
  useEffect(() => {
    if (!workspaceSlug) return
    const read = (kind: keyof ChatFilter) => {
      try {
        return localStorage.getItem(filterKey(workspaceSlug, kind)) === "1"
      } catch {
        return false
      }
    }
    setFilter({
      archived: read("archived"),
      places: read("places"),
      active: read("active"),
    })
  }, [workspaceSlug])
  const set = (kind: keyof ChatFilter, on: boolean) => {
    setFilter((prev) => ({ ...prev, [kind]: on }))
    if (!workspaceSlug) return
    try {
      if (on) localStorage.setItem(filterKey(workspaceSlug, kind), "1")
      else localStorage.removeItem(filterKey(workspaceSlug, kind))
    } catch {}
  }
  return [filter, set] as const
}

type MuteControls = ReturnType<typeof useChannelMutes>

function ChatListSkeleton() {
  return (
    <div className="space-y-1 pt-2">
      {["a", "b", "c", "d", "e"].map((key) => (
        <div key={key} className="flex items-center gap-2.5 px-2 py-1.5">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-24 rounded" />
            <Skeleton className="h-3 w-40 rounded" />
          </div>
        </div>
      ))}
    </div>
  )
}

// All or Active, at the top of the list. The pressed pill slides between
// them (layoutId, inside the list's LayoutGroup).
function ViewChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean
  onClick: () => void
  children: ReactNode
}) {
  const reduced = useReducedMotion()
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="relative flex h-6 cursor-pointer items-center gap-1.5 rounded-full px-2.5 font-medium text-[12px] text-muted-foreground outline-none transition-[transform,background-color,color] duration-150 ease-out after:absolute after:-inset-y-1.5 after:inset-x-0 not-aria-pressed:hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] aria-pressed:text-foreground motion-reduce:transition-none motion-reduce:active:scale-100"
    >
      {pressed && (
        <motion.span
          layoutId="view-chip-pill"
          transition={
            reduced
              ? { duration: 0 }
              : { type: "spring", bounce: 0, duration: 0.3 }
          }
          className="absolute inset-0 rounded-full bg-foreground/[0.09]"
        />
      )}
      <span className="relative flex items-center gap-1.5">{children}</span>
    </button>
  )
}

export function ChatList({ workspaceId }: { workspaceId?: string }) {
  const {
    workspaceSlug,
    channelId: activeChannelId,
    sessionId: openSessionId,
  } = useParams({ strict: false })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const reduced = useReducedMotion()
  const { setOpen: closeMobileSidebar } = useMobileSidebar()
  const { data: session } = authClient.useSession()
  const me = session?.user.id

  const { data: chats, isPending } = useChats(workspaceSlug)
  const [filter, setFilter] = useChatFilter(workspaceSlug)
  const { data: archivedChats } = useArchivedChats(
    workspaceSlug,
    filter.archived
  )
  const { unarchive } = useChatArchive(workspaceSlug ?? "")
  const { data: discord } = useQuery({
    ...workspaceDiscordQueryOptions(workspaceSlug ?? ""),
    enabled: Boolean(workspaceSlug),
  })
  // No Discord server linked: nothing to filter in, so the switch is hidden.
  const hasDiscord = (discord?.servers.length ?? 0) > 0
  const { data: channelData } = useQuery(
    workspaceChannelsQueryOptions(workspaceSlug ?? "")
  )
  const agentsById = useAgentsById(workspaceSlug)
  const muteControls = useChannelMutes()
  const updateChat = useUpdateChat(workspaceSlug)
  useChatListUpdates(workspaceSlug, workspaceId)
  // Chats made elsewhere, and agents renamed or moved, show live.
  useChannelCreated(workspaceSlug)
  useAgentsUpdates(workspaceSlug)

  const channels = useMemo(
    () =>
      new Map(
        channelData
          ? [
              ...channelData.uncategorized,
              ...channelData.categories.flatMap((cat) => cat.channels),
            ].map((channel) => [channel.id, channel])
          : []
      ),
    [channelData]
  )
  // A chat made, deleted or archived changes the channels: the list follows.
  const channelIds = useMemo(
    () => [...channels.keys()].sort().join(","),
    [channels]
  )
  useEffect(() => {
    if (!workspaceSlug || !channelIds) return
    void queryClient.invalidateQueries({ queryKey: chatsKey(workspaceSlug) })
  }, [channelIds, workspaceSlug, queryClient])

  const activity = useAllChannelActivity()
  const chatsById = useMemo(
    () => new Map((chats ?? []).map((chat) => [chat.id, chat])),
    [chats]
  )
  // Work in a channel neither the channel list nor the chats know is in a
  // Discord channel: its name comes with the places, loaded then even while
  // they are hidden.
  const placeWork = useMemo(() => {
    if (!chats) return false
    for (const [channelId, entry] of activity) {
      if (entry.noChat || channels.has(channelId) || chatsById.has(channelId))
        continue
      if (entry.sessions.length + entry.agentNeeds.length > 0) return true
    }
    return false
  }, [activity, channels, chats, chatsById])
  const { data: placeChats } = usePlaceChats(
    workspaceSlug,
    filter.places || placeWork
  )

  const { data: activeMember } = useQuery({
    queryKey: ["active-workspace-member", workspaceSlug],
    queryFn: async (): Promise<{ userId: string; role: string } | null> => {
      const res = await authClient.organization.getActiveMember()
      return res.data
        ? {
            userId: res.data.userId as string,
            role: res.data.role as string,
          }
        : null
    },
    enabled: !!workspaceSlug,
  })
  const { data: workspaceMembersData } = useQuery({
    queryKey: ["workspace-members", workspaceSlug],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].members.$get({
        param: { workspaceSlug: workspaceSlug as string },
      })
      if (!res.ok) throw new Error("Failed to fetch workspace members")
      return res.json()
    },
    enabled: !!workspaceSlug,
  })
  const permissionCtx =
    activeMember && workspaceMembersData?.ownerId
      ? {
          actor: activeMember,
          workspace: { ownerId: workspaceMembersData.ownerId },
        }
      : null
  const canManage = permissionCtx
    ? canManageChannels(permissionCtx.actor, permissionCtx.workspace)
    : false
  const canDelete = permissionCtx
    ? canDeleteChannels(permissionCtx.actor, permissionCtx.workspace)
    : false

  const openNewSession = useOpenNewSession()
  const newSessionOpen = useMatch({
    from: "/_authenticated/$workspaceSlug/session/new",
    shouldThrow: false,
  })
  const allSessionsOpen = useMatch({
    from: "/_authenticated/$workspaceSlug/sessions",
    shouldThrow: false,
  })
  const { getUnreadCount, getMentionCount } = useUnread()
  // Every session the person follows, with the chat it lives in. `own`: one
  // with no chat, or one they started in a chat.
  const sessionItems = useMemo(() => {
    const places = new Map((placeChats ?? []).map((chat) => [chat.id, chat]))
    const items: (SidebarSessionItem & { own: boolean })[] = []
    for (const [channelId, entry] of activity) {
      const channel = channels.get(channelId)
      const place = places.get(channelId)
      // The chat list names a chat while the channel list is missing.
      const chat = chatsById.get(channelId)
      // An archived chat's sessions are not listed, as under its row; nor
      // are those of a channel with no name to give.
      if (channel?.archivedAt || chat?.archivedAt) continue
      if (!entry.noChat && !channel && !place && !chat) continue
      const where = entry.noChat
        ? undefined
        : {
            name: chatDisplayName(
              channel?.name ?? place?.name ?? chat?.name,
              Boolean(place)
            ),
            discord: Boolean(place),
          }
      for (const session of entry.sessions) {
        items.push({
          channelId,
          session,
          noChat: entry.noChat,
          where,
          own: entry.noChat || isOwnSession(session, me),
        })
      }
    }
    return items
  }, [activity, channels, placeChats, chatsById, me])

  const { pinned, recent } = useMemo(
    () =>
      orderChats([
        ...(chats ?? []),
        ...(filter.archived ? (archivedChats ?? []) : []),
        ...(filter.places ? (placeChats ?? []) : []),
      ]),
    [chats, archivedChats, placeChats, filter]
  )

  // All's Sessions section: the person's own, and a session with something
  // going on whose chat has no row in the list, named by its chat.
  const listedChatIds = new Set([...pinned, ...recent].map((chat) => chat.id))
  const sectionSessions = sessionItems.flatMap((item) => {
    if (item.own) return { ...item, where: undefined }
    if (listedChatIds.has(item.channelId)) return []
    return sessionBand(item.session) || item.session.id === openSessionId
      ? item
      : []
  })

  // The Active view's bands.
  const chatBand = (chat: Chat): ActiveBand | null => {
    if (chat.archivedAt) return null
    if (activity.get(chat.id)?.agentNeeds.length) return "needs"
    if (activity.get(chat.id)?.agentsWorking?.length) return "working"
    // A Discord channel is read in Discord: nothing in it is unread here.
    if (chat.place) return null
    // A muted chat only when it mentions the person.
    return getMentionCount(chat.id) > 0 ||
      (getUnreadCount(chat.id) > 0 && !muteControls.getMute(chat.id))
      ? "review"
      : null
  }
  const queueChats = [...(chats ?? []), ...(placeChats ?? [])]
  const queued = new Set<string>()
  for (const { session } of sessionItems) {
    if (sessionBand(session)) queued.add(session.id)
  }
  for (const chat of queueChats) {
    if (chatBand(chat)) queued.add(chat.id)
  }
  // The open session or chat stays listed once it has been in the queue, so
  // reading it doesn't take it from under the person: under To review when
  // nothing else holds it, until they open something else. It no longer
  // counts. Opening can clear what queued it at once, hence the last render.
  const openId = openSessionId ?? activeChannelId
  const lastQueued = useRef(queued)
  const [opened, setOpened] = useState<{ id?: string; kept: boolean }>({
    kept: false,
  })
  const openQueued = openId !== undefined && queued.has(openId)
  if (opened.id !== openId) {
    setOpened({
      id: openId,
      kept:
        openQueued || (openId !== undefined && lastQueued.current.has(openId)),
    })
  } else if (openQueued && !opened.kept) {
    setOpened({ id: openId, kept: true })
  }
  useEffect(() => {
    lastQueued.current = queued
  })
  const keptId = opened.id === openId && opened.kept ? openId : undefined
  const listedIn = (id: string, band: ActiveBand | null) =>
    band ?? (id === keptId ? "review" : null)
  const band = (name: ActiveBand) => ({
    sessions: sessionItems.filter(
      ({ session }) => listedIn(session.id, sessionBand(session)) === name
    ),
    chats: queueChats
      .filter((chat) => listedIn(chat.id, chatBand(chat)) === name)
      .sort((a, b) => chatActivityAt(b).localeCompare(chatActivityAt(a))),
  })
  const bands = {
    needs: band("needs"),
    working: band("working"),
    review: band("review"),
    pr: band("pr"),
  }
  // The count beside Active: what needs the person and what is new to them.
  // A read session kept for its uncommitted lines or an open pull request is
  // listed, not counted, so the count clears once everything has been looked
  // at.
  const waitingCount =
    bands.needs.sessions.length +
    bands.needs.chats.length +
    bands.review.sessions.filter(
      ({ session }) => session.state === "unread" && session.id !== openId
    ).length +
    bands.review.chats.filter((chat) => chat.id !== openId).length
  const working =
    bands.working.sessions.length > 0 || bands.working.chats.length > 0
  const activeEmpty = ACTIVE_BANDS.every(
    ({ band: name }) =>
      bands[name].sessions.length + bands[name].chats.length === 0
  )

  if (isPending || !workspaceSlug) return <ChatListSkeleton />

  const layout = reduced ? false : ("position" as const)
  const filtering = filter.archived || (hasDiscord && filter.places)
  const filterMenu = (
    <Menu>
      <MenuTrigger
        aria-label="Filter chats"
        title="Filter chats"
        data-filtering={filtering || undefined}
        className="relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-[transform,background-color,color] duration-150 ease-out after:absolute after:-inset-1.5 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.94] data-filtering:bg-foreground/[0.09] data-filtering:text-foreground data-popup-open:bg-foreground/[0.09] motion-reduce:transition-none motion-reduce:active:scale-100"
      >
        <HugeiconsIcon
          icon={FilterHorizontalIcon}
          className="size-3.5"
          strokeWidth={2}
        />
      </MenuTrigger>
      <MenuPopup align="end" className="w-52">
        <MenuGroup>
          <MenuGroupLabel>Also show</MenuGroupLabel>
          <MenuCheckboxItem
            variant="switch"
            checked={filter.archived}
            onCheckedChange={(on) => setFilter("archived", on)}
          >
            <span className="flex items-center gap-2">
              <HugeiconsIcon
                icon={Archive02Icon}
                className="size-4 text-muted-foreground"
                strokeWidth={2}
              />
              Archived chats
            </span>
          </MenuCheckboxItem>
          {hasDiscord ? (
            <MenuCheckboxItem
              variant="switch"
              checked={filter.places}
              onCheckedChange={(on) => setFilter("places", on)}
            >
              <span className="flex items-center gap-2">
                <HugeiconsIcon
                  icon={DiscordIcon}
                  className="size-4 text-muted-foreground"
                  strokeWidth={2}
                />
                Discord channels
              </span>
            </MenuCheckboxItem>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  )
  const label = (text: string) => (
    <motion.div
      key={`label-${text}`}
      layout={layout}
      transition={LIST_SPRING}
      className={cn(
        sidebarSectionLabel,
        "px-2 pt-3 pb-1 hover:text-muted-foreground"
      )}
    >
      {text}
    </motion.div>
  )
  // A chat that gets a message moves to the top of Recent; a pinned one
  // keeps its place.
  const row = (chat: Chat) => (
    <motion.div key={chat.id} layout={layout} transition={LIST_SPRING}>
      <ChatRow
        chat={chat}
        channel={channels.get(chat.id)}
        agentsById={agentsById}
        me={me}
        active={chat.id === activeChannelId}
        bare={filter.active}
        canManage={canManage}
        canDelete={canDelete}
        muteControls={muteControls}
        onOpen={() => {
          void navigate({
            to: "/$workspaceSlug/$channelId",
            params: { workspaceSlug, channelId: chat.id },
          })
          closeMobileSidebar(false)
        }}
        onOpenNeed={(need) => {
          void navigate({
            to: "/$workspaceSlug/$channelId",
            params: { workspaceSlug, channelId: chat.id },
            search: need.threadRootId
              ? { threadId: need.threadRootId, threadMessageId: need.messageId }
              : { msgId: need.messageId },
          })
          closeMobileSidebar(false)
        }}
        onPin={() =>
          updateChat.mutate({ channelId: chat.id, pinned: !chat.pinnedAt })
        }
        onUnarchive={() => unarchive.mutate({ channelId: chat.id })}
      />
    </motion.div>
  )

  const newSessionButton = (
    <button
      type="button"
      onClick={openNewSession}
      aria-label="New session"
      aria-current={newSessionOpen ? "page" : undefined}
      title={isTauri ? "New session ⌘N" : "New session"}
      className="relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-[transform,background-color,color] duration-150 ease-out after:absolute after:-inset-1.5 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.94] aria-[current=page]:bg-foreground/[0.09] aria-[current=page]:text-foreground motion-reduce:transition-none motion-reduce:active:scale-100"
    >
      <HugeiconsIcon icon={PlusSignIcon} className="size-3.5" strokeWidth={2} />
    </button>
  )
  // The Sessions label opens the All sessions page (LOR-205): everyone's,
  // open and archived. The sidebar only lists the open ones a person follows.
  const openAllSessions = () => {
    void navigate({ to: "/$workspaceSlug/sessions", params: { workspaceSlug } })
    closeMobileSidebar(false)
  }

  return (
    <LayoutGroup id="chat-list">
      <nav aria-label="Chats" className="pb-2">
        <div className="flex items-center gap-0.5 px-2 pt-1">
          <ViewChip
            pressed={!filter.active}
            onClick={() => setFilter("active", false)}
          >
            All
          </ViewChip>
          <ViewChip
            pressed={filter.active}
            onClick={() => setFilter("active", true)}
          >
            Active
            {working && (
              <span
                role="img"
                aria-label="Work in progress"
                title="Work in progress"
                className="size-2.5 shrink-0 rounded-full border-[1.5px] border-agent/20 border-t-agent motion-safe:animate-spin"
              />
            )}
            {waitingCount > 0 && (
              <span className="text-[11px] text-primary tabular-nums">
                {waitingCount}
              </span>
            )}
          </ViewChip>
          <span className="flex-1" />
          {/* The filter adds chats to All; Active has no Sessions label to
            carry New session, so it sits here. */}
          {filter.active ? newSessionButton : filterMenu}
        </div>
        {/* One keyed list for both views, so a chat in both glides to its
          place on All / Active instead of being remounted. */}
        {filter.active
          ? [
              ...ACTIVE_BANDS.flatMap(({ band: name, label: text }) => {
                const { sessions, chats: rows } = bands[name]
                if (sessions.length + rows.length === 0) return []
                return [
                  label(text),
                  <motion.div
                    key={`sessions-${name}`}
                    layout={layout}
                    transition={LIST_SPRING}
                  >
                    <SessionRows items={sessions} queue />
                  </motion.div>,
                  ...rows.map(row),
                ]
              }),
              activeEmpty && (
                <motion.div
                  key="caught-up"
                  layout={layout}
                  transition={LIST_SPRING}
                  className="px-2 py-6 text-center text-[13px] text-muted-foreground"
                >
                  <p>You're all caught up.</p>
                  <button
                    type="button"
                    onClick={() => setFilter("active", false)}
                    className="mt-1 cursor-pointer rounded text-foreground/80 underline decoration-foreground/25 underline-offset-2 outline-none transition-colors duration-150 ease-out hover:text-foreground hover:decoration-foreground/50 focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    Show all chats
                  </button>
                </motion.div>
              ),
            ]
          : [
              pinned.length > 0 && label("Pinned"),
              ...pinned.map(row),
              <motion.section
                key="own-sessions"
                aria-label="Your sessions"
                layout={layout}
                transition={LIST_SPRING}
              >
                <div
                  className={cn(
                    sidebarSectionLabel,
                    "flex items-center justify-between px-2 pt-3 pb-1 hover:text-muted-foreground"
                  )}
                >
                  <button
                    type="button"
                    onClick={openAllSessions}
                    onPointerEnter={() =>
                      prefetchWorkspaceSessions(queryClient, workspaceSlug)
                    }
                    aria-current={allSessionsOpen ? "page" : undefined}
                    title="All sessions"
                    className="group/all -ml-1 flex cursor-pointer items-center gap-0.5 rounded px-1 outline-none transition-colors duration-150 ease-out hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-[current=page]:text-foreground"
                  >
                    Sessions
                    <HugeiconsIcon
                      icon={ArrowRight01Icon}
                      className="size-3 -translate-x-0.5 opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/all:translate-x-0 group-hover/all:opacity-100 group-focus-visible/all:translate-x-0 group-focus-visible/all:opacity-100 motion-reduce:transition-none"
                      strokeWidth={2}
                    />
                  </button>
                  <span className="-my-1 flex">{newSessionButton}</span>
                </div>
                <SessionRows items={sectionSessions} own />
                {sectionSessions.length === 0 && (
                  <p className="px-2 py-[5px] text-[13px] text-muted-foreground/70">
                    No sessions yet
                  </p>
                )}
              </motion.section>,
              recent.length > 0 && label("Recent"),
              ...recent.map(row),
              pinned.length + recent.length === 0 && (
                <motion.div
                  key="no-chats"
                  layout={layout}
                  transition={LIST_SPRING}
                  className="px-2 py-6 text-center text-[13px] text-muted-foreground"
                >
                  <p>No chats yet.</p>
                </motion.div>
              ),
            ]}
      </nav>
    </LayoutGroup>
  )
}

// The line under a chat's name: who spoke last and what they said.
function Preview({
  chat,
  agent,
  me,
  unread,
  question,
  working,
}: {
  chat: Chat
  // The agent that wrote the last message, when one did.
  agent: WorkspaceAgent | undefined
  me: string | undefined
  unread: boolean
  // An agent's question waiting on this person replaces the last message.
  question?: string
  // Who is working here, in the dock's own words: it replaces the last
  // message too, until the answer lands.
  working?: string
}) {
  const last = chat.lastMessage
  const mine = last?.authorId === me
  // Alone with one agent there is nobody else to name.
  const direct = chat.agentIds.length === 1 && chat.peopleCount === 1
  if (question !== undefined) {
    return (
      <span className="min-w-0 flex-1 truncate text-[13px] text-agent">
        Asked you: {question}
      </span>
    )
  }
  if (working) {
    return (
      <span className="min-w-0 flex-1 truncate text-[13px] text-agent">
        {working}
      </span>
    )
  }
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1.5 text-[13px]",
        unread ? "text-foreground/85" : "text-muted-foreground"
      )}
    >
      {last && agent && !direct && (
        <AgentCreature creature={agentCreature(agent)} size={14} still />
      )}
      <span className="truncate">
        {last
          ? `${mine ? "You: " : !agent && !direct ? `${last.authorName.split(" ")[0]}: ` : ""}${last.preview}`
          : "No messages yet"}
      </span>
    </span>
  )
}

function ChatRow({
  bare,
  chat,
  channel,
  agentsById,
  me,
  active,
  canManage,
  canDelete,
  muteControls,
  onOpen,
  onOpenNeed,
  onPin,
  onUnarchive,
}: {
  // In the Active view, where sessions are items of their own.
  bare: boolean
  chat: Chat
  // The channel row: its settings dialogs need it. Missing for a moment
  // after a chat is made elsewhere.
  channel: Channel | undefined
  agentsById: Map<string, WorkspaceAgent>
  me: string | undefined
  active: boolean
  canManage: boolean
  canDelete: boolean
  muteControls: MuteControls
  onOpen: () => void
  // Opens the chat at the message that waits on the person.
  onOpenNeed: (need: AgentNeed) => void
  onPin: () => void
  onUnarchive: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editTab, setEditTab] = useState<EditChannelTab>("overview")
  const [deleteOpen, setDeleteOpen] = useState(false)
  const openEdit = (tab: EditChannelTab) => {
    setEditTab(tab)
    setEditOpen(true)
  }
  // Whoever made a chat may rename it.
  const canEdit =
    canManage || (!!channel?.creatorId && channel.creatorId === me)

  const { getUnreadCount, getMentionCount } = useUnread()
  const { getMute, muteChannel, unmuteChannel } = muteControls
  // Shown greyed while the list shows archived chats: nothing in it is
  // unread, pinned or running, and its menu only unarchives or deletes.
  const archived = Boolean(chat.archivedAt)
  // A Discord channel agents are in: people read it in Discord, so nothing
  // here is unread, and it has no pin, hide or mute of its own.
  const place = chat.place
  const quiet = archived || Boolean(place)
  const mute = quiet ? undefined : getMute(chat.id)
  const unread = !quiet && !active && getUnreadCount(chat.id) > 0
  const mentionCount = active || quiet ? 0 : getMentionCount(chat.id)
  const activity = useChannelActivity(chat.id)
  // The person's own are in the Sessions section, not under the chat.
  const sessions = useMemo<SidebarSessionItem[]>(
    () =>
      archived || bare
        ? []
        : (activity?.sessions ?? [])
            .filter((session) => !isOwnSession(session, me))
            .map((session) => ({ session, channelId: chat.id })),
    [archived, bare, activity, me, chat.id]
  )
  // An approval waiting on this person: once the chat is read nothing else
  // in the list says an agent is still blocked, so the row keeps a mark
  // until it is decided (the sidebar's "Needs you" group, removed
  // 2026-11-26, used to list these).
  const approval = archived
    ? undefined
    : activity?.agentNeeds.find((need) => need.kind === "approval")
  // A question an agent asked this person, until they answer it there: a
  // "?" mark, and the question in place of the last message (LOR-180).
  const question =
    archived || approval
      ? undefined
      : activity?.agentNeeds.find((need) => need.kind === "question")
  const running = archived ? 0 : (activity?.runningSessions ?? 0)
  // Agents in a turn someone asked for here, named on the row so the list
  // still says so once the person has left the chat (and its dock).
  const workingAgents = useMemo(
    () =>
      archived
        ? []
        : (activity?.agentsWorking ?? []).flatMap(
            (id) => agentsById.get(id) ?? []
          ),
    [archived, activity?.agentsWorking, agentsById]
  )
  const workingIds = useMemo(
    () => new Set(workingAgents.map((agent) => agent.id)),
    [workingAgents]
  )
  const workingText =
    workingAgents.length === 0
      ? undefined
      : workingAgents.length === 1
        ? `${workingAgents[0]?.name} is working`
        : workingAgents.length === 2
          ? `${workingAgents[0]?.name} and ${workingAgents[1]?.name} are working`
          : `${workingAgents.length} agents working`
  const runningLabel = `${running} ${running === 1 ? "session" : "sessions"} running`

  const name = chatDisplayName(channel?.name ?? chat.name, Boolean(place))
  const agentIds = channel?.agentIds ?? chat.agentIds
  const agents = agentIds.flatMap((id) => agentsById.get(id) ?? [])
  const others = chat.people.filter((person) => person.id !== me)
  // Nobody else and no agent: the chat wears your own face.
  const people = others.length + agents.length > 0 ? others : chat.people
  // Lor's own line in a chat (a session it started) is the first agent's.
  const lastAgent = chat.lastMessage
    ? (agentsById.get(chat.lastMessage.authorId) ??
      (chat.lastMessage.authorId === LOR_USER_ID ? agents[0] : undefined))
    : undefined

  return (
    <>
      <ContextMenu
        onOpenChange={setMenuOpen}
        disabled={archived && !canManage && !(channel && canDelete)}
      >
        <ContextMenuTrigger
          className={cn(
            "group/chat relative flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors duration-150 ease-out has-[[data-open]:active]:bg-foreground/[0.09]",
            active || menuOpen
              ? "bg-foreground/[0.07]"
              : "hover:bg-foreground/[0.04]"
          )}
        >
          <span className={cn("flex shrink-0", archived && "opacity-50")}>
            <ChatAvatar
              agents={agents}
              people={people}
              working={workingIds}
              // The person is in every chat here but some archived ones.
              total={
                agents.length +
                Math.max(
                  chat.peopleCount - (chat.joined ? 1 : 0),
                  people.length
                )
              }
            />
          </span>
          {/* The whole row opens the chat, under the button that pins it. */}
          <button
            type="button"
            data-open
            onClick={onOpen}
            aria-current={active ? "page" : undefined}
            className={cn(
              "min-w-0 flex-1 cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/50",
              archived ? "opacity-55" : "active:opacity-100"
            )}
          >
            <span className="flex items-baseline gap-1.5">
              <span
                className={cn(
                  "min-w-0 truncate text-[14px]",
                  unread ? "font-semibold" : "font-medium"
                )}
              >
                {name}
              </span>
              {chat.private && (
                <HugeiconsIcon
                  icon={SquareLock02Icon}
                  aria-label="Private"
                  className="size-3 shrink-0 self-center text-muted-foreground"
                  strokeWidth={2}
                />
              )}
              {mute && (
                <HugeiconsIcon
                  icon={NotificationOff01Icon}
                  aria-label="Muted"
                  className="size-3 shrink-0 self-center text-muted-foreground"
                  strokeWidth={2}
                />
              )}
              {place && (
                <HugeiconsIcon
                  icon={DiscordIcon}
                  aria-label="In Discord"
                  className="size-3 shrink-0 self-center text-muted-foreground"
                  strokeWidth={2}
                />
              )}
              {archived && (
                <HugeiconsIcon
                  icon={Archive02Icon}
                  aria-label="Archived"
                  className="size-3 shrink-0 self-center text-muted-foreground"
                  strokeWidth={2}
                />
              )}
              <span className="flex-1" />
              <span
                className={cn(
                  "shrink-0 text-[11px] text-muted-foreground tabular-nums",
                  // The pin button takes the time's place on hover.
                  !quiet &&
                    "group-hover/chat:invisible group-has-[[data-pin]:focus-visible]/chat:invisible"
                )}
              >
                {chatTime(chatActivityAt(chat))}
              </span>
            </span>
            <span
              className={cn(
                "mt-0.5 flex items-center gap-2",
                (approval || question) && "pr-6"
              )}
            >
              <Preview
                chat={chat}
                agent={lastAgent}
                me={me}
                unread={unread}
                question={question?.text}
                working={workingText}
              />
              {running > 0 && (
                <span
                  role="img"
                  aria-label={runningLabel}
                  title={runningLabel}
                  className="flex shrink-0 items-center gap-1 text-agent text-xs tabular-nums"
                >
                  <span className="size-3 shrink-0 rounded-full border-[1.5px] border-agent/20 border-t-agent motion-safe:animate-spin" />
                  {running}
                </span>
              )}
              <MentionBadge count={mentionCount} />
              {unread && mentionCount === 0 && (
                <span
                  role="img"
                  aria-label="Unread"
                  className={cn(
                    sidebarRowMarkIn,
                    "size-2 shrink-0 rounded-full bg-primary"
                  )}
                />
              )}
            </span>
          </button>
          {approval && (
            <button
              type="button"
              onClick={() => onOpenNeed(approval)}
              aria-label={`Waiting on your approval in ${name}`}
              title="Waiting on your approval"
              className="absolute right-2 bottom-1.5 z-10 flex size-[18px] cursor-pointer items-center justify-center rounded-full bg-warning/15 font-semibold text-[11px] text-warning-foreground outline-none transition-[transform,background-color] duration-150 ease-out hover:bg-warning/25 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.92]"
            >
              !
            </button>
          )}
          {question && (
            <button
              type="button"
              onClick={() => onOpenNeed(question)}
              aria-label={`Asked you a question in ${name}`}
              title="Asked you a question"
              className="absolute right-2 bottom-1.5 z-10 flex size-[18px] cursor-pointer items-center justify-center rounded-full bg-agent/12 font-semibold text-[11px] text-agent outline-none transition-[transform,background-color] duration-150 ease-out hover:bg-agent/20 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.92]"
            >
              ?
            </button>
          )}
          {!quiet && (
            <button
              type="button"
              data-pin
              onClick={onPin}
              aria-label={chat.pinnedAt ? `Unpin ${name}` : `Pin ${name}`}
              title={chat.pinnedAt ? "Unpin" : "Pin"}
              className="absolute top-1 right-1 z-10 flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-[transform,background-color,color,opacity] duration-150 ease-out hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.94] group-hover/chat:opacity-100"
            >
              <HugeiconsIcon
                icon={chat.pinnedAt ? PinOffIcon : PinIcon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
          )}
        </ContextMenuTrigger>
        <ContextMenuPopup align="start">
          {place ? (
            <ContextMenuItem
              render={
                // biome-ignore lint/a11y/useAnchorContent: the item renders its label inside
                <a href={place.url} target="_blank" rel="noreferrer" />
              }
            >
              <HugeiconsIcon icon={DiscordIcon} strokeWidth={2} />
              Open in Discord
            </ContextMenuItem>
          ) : archived ? (
            canManage && (
              <ContextMenuItem onClick={onUnarchive}>
                <HugeiconsIcon icon={ArchiveRestoreIcon} strokeWidth={2} />
                Unarchive Chat
              </ContextMenuItem>
            )
          ) : (
            <>
              <ContextMenuItem onClick={onPin}>
                <HugeiconsIcon
                  icon={chat.pinnedAt ? PinOffIcon : PinIcon}
                  strokeWidth={2}
                />
                {chat.pinnedAt ? "Unpin Chat" : "Pin Chat"}
              </ContextMenuItem>
              {mute ? (
                <ContextMenuItem onClick={() => unmuteChannel(chat.id)}>
                  <HugeiconsIcon icon={Notification01Icon} strokeWidth={2} />
                  Unmute Chat
                </ContextMenuItem>
              ) : (
                <ContextMenuSub>
                  <ContextMenuSubTrigger>
                    <HugeiconsIcon
                      icon={NotificationOff01Icon}
                      strokeWidth={2}
                    />
                    Mute Chat
                  </ContextMenuSubTrigger>
                  <ContextMenuSubPopup>
                    {MUTE_DURATIONS.map((duration) => (
                      <ContextMenuItem
                        key={duration.label}
                        onClick={() =>
                          muteChannel({
                            channelId: chat.id,
                            minutes: duration.minutes,
                          })
                        }
                      >
                        {duration.label}
                      </ContextMenuItem>
                    ))}
                  </ContextMenuSubPopup>
                </ContextMenuSub>
              )}
              {channel && canEdit && (
                <>
                  <ContextMenuSeparator />
                  <ContextMenuItem onClick={() => openEdit("overview")}>
                    <HugeiconsIcon icon={Settings01Icon} strokeWidth={2} />
                    Edit Chat
                  </ContextMenuItem>
                </>
              )}
              {channel && canEdit && canManage && (
                <>
                  <ContextMenuItem onClick={() => openEdit("agent")}>
                    <HugeiconsIcon icon={Layers01Icon} strokeWidth={2} />
                    Agents
                  </ContextMenuItem>
                  <ContextMenuItem onClick={() => openEdit("webhooks")}>
                    <HugeiconsIcon icon={WebhookIcon} strokeWidth={2} />
                    Webhooks
                  </ContextMenuItem>
                </>
              )}
            </>
          )}
          {channel && canDelete && (
            <>
              {!(archived && !canManage) && <ContextMenuSeparator />}
              <ContextMenuItem
                variant="destructive"
                onClick={() => setDeleteOpen(true)}
              >
                <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} />
                Delete Chat
              </ContextMenuItem>
            </>
          )}
        </ContextMenuPopup>
      </ContextMenu>
      {/* Under the chat's name, as sessions sat under a channel. */}
      {sessions.length > 0 && (
        <div className="mb-1 pl-[26px]">
          <SessionRows items={sessions} />
        </div>
      )}
      {channel && canEdit && (
        <EditChannelDialog
          channel={channel}
          open={editOpen}
          onOpenChange={setEditOpen}
          overviewOnly={!canManage}
          initialTab={editTab}
        />
      )}
      {channel && canDelete && (
        <DeleteChannelDialog
          channel={channel}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
        />
      )}
    </>
  )
}
