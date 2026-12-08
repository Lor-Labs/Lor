import {
  Archive02Icon,
  GitBranchIcon,
  HashtagIcon,
  Link01Icon,
  LockedIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  Settings02Icon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import type { RealtimeAgentSession } from "@repo/realtime-types"
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { Button } from "@repo/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/components/menu"
import { toast } from "@repo/ui/components/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipCreateHandle,
} from "@repo/ui/components/tooltip"
import { useIsMobile } from "@repo/ui/hooks/use-mobile"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import { getAvatarInitials } from "@repo/utils/avatar-colors"
import { timeAgo } from "@repo/utils/date"
import type { FaceRef } from "@repo/utils/faces"
import { isHarnessEnabled } from "@repo/utils/features"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { AnimatePresence, motion } from "motion/react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { AgentAvatar } from "@/components/agent/agent-avatar"
import {
  useChannelAgent,
  WorkspaceAgentsProvider,
} from "@/components/agent/channel-agent"
import { ThreadSubscribers } from "@/components/chat/thread-subscribers"
import { HeaderNavControls } from "@/components/desktop-titlebar"
import { ActWaitingNote } from "@/components/session/act-waiting-note"
import { ArchiveSessionDialog } from "@/components/session/archive-session-dialog"
import { HarnessLogo } from "@/components/session/harness-logo"
import { HARNESS_LABELS } from "@/components/session/harness-picker"
import { SandboxStatusNote } from "@/components/session/sandbox-status-note"
import { SessionAgentProvider } from "@/components/session/session-agent"
import { SessionContextFold } from "@/components/session/session-context-fold"
import { SessionDocument } from "@/components/session/session-document"
import { SessionSetupDialog } from "@/components/session/session-setup-dialog"
import {
  SessionTabBar,
  SessionTabView,
} from "@/components/session/session-tabs"
import { SessionToolProfileLabel } from "@/components/session/tool-profile-picker"
import { ChatgptConnectDialog } from "@/components/settings/chatgpt-connect-dialog"
import { ClaudeConnectDialog } from "@/components/settings/claude-connect-dialog"
import { useRightSidebar } from "@/components/sidebar/right-panel/right-sidebar-context"
import type { SessionPanelView } from "@/components/sidebar/right-panel/right-sidebar-types"
import { RightPanelToggle } from "@/components/sidebar/sidebar-toggle"
import { TypewriterText } from "@/components/ui/typewriter-text"
import { agentModelsQueryOptions } from "@/hooks/use-agent-models"
import {
  type AgentSessionDetail,
  prefetchSession,
  useAgentSession,
  useAgentSessionUpdates,
  useForkSession,
  useRewindSession,
  useUpdateAgentSession,
} from "@/hooks/use-agent-session"
import { agentCreature, useAgentsById } from "@/hooks/use-agents"
import { useChannelApprovals } from "@/hooks/use-approvals"
import { useLorBrowserShow } from "@/hooks/use-lor-browser-show"
import { useChannelPeople } from "@/hooks/use-mention-candidates"
import { usePersonalAccounts } from "@/hooks/use-personal-accounts"
import { useChannelProposals } from "@/hooks/use-proposals"
import {
  type SessionChanges,
  sessionChangesKey,
  sessionChangesQueryOptions,
  useLiveSessionChanges,
} from "@/hooks/use-session-changes"
import {
  parseTabId,
  sessionTabLink,
  useSessionTabs,
} from "@/hooks/use-session-tabs"
import {
  findSidebarSession,
  patchSidebarSession,
} from "@/hooks/use-workspace-activity"
import { clearLastSessionId, writeLastSession } from "@/lib/last-location"
import { readSessionPanel, writeSessionPanel } from "@/lib/session-panel-memory"

export function SessionView({
  workspaceSlug,
  sessionId,
  targetMessageId,
  targetFolder,
  targetPanel,
}: {
  workspaceSlug: string
  sessionId: string
  targetMessageId?: string
  targetFolder?: string
  targetPanel?: "preview"
}) {
  const { data, isPending, isError } = useAgentSession(sessionId)
  // Opened without a row hover (⌘K, a link, a notification): the sidebar row
  // knows the thread, so the transcript loads alongside the session.
  const queryClient = useQueryClient()
  useEffect(() => {
    const listed = findSidebarSession(queryClient, sessionId)
    if (!listed) return
    prefetchSession(queryClient, workspaceSlug, {
      id: sessionId,
      channelId: listed.channelId,
      threadRootId: listed.session.threadRootId,
    })
  }, [queryClient, sessionId, workspaceSlug])
  // A remembered session that no longer opens must not be the landing page.
  useEffect(() => {
    if (isError) clearLastSessionId(workspaceSlug)
  }, [isError, workspaceSlug])

  if (isPending || isError) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <span className="text-sm text-muted-foreground">
          {isPending ? "Loading..." : "Session not found"}
        </span>
      </div>
    )
  }

  return (
    <WorkspaceAgentsProvider
      workspaceSlug={workspaceSlug}
      channelId={data.session.channelId}
    >
      <SessionConversation
        key={data.session.id}
        workspaceSlug={workspaceSlug}
        detail={data}
        targetMessageId={targetMessageId}
        targetFolder={targetFolder}
        targetPanel={targetPanel}
      />
    </WorkspaceAgentsProvider>
  )
}

function SessionConversation({
  workspaceSlug,
  detail: { session, channel, source, startedByAgentId },
  targetMessageId,
  targetFolder,
  targetPanel,
}: {
  workspaceSlug: string
  detail: AgentSessionDetail
  targetMessageId?: string
  targetFolder?: string
  targetPanel?: "preview"
}) {
  // Approval and proposal cards render inline in the session; keep them live.
  useChannelApprovals(session.channelId, session.threadRootId)
  useChannelProposals(session.channelId)
  const queryClient = useQueryClient()
  const { data: auth } = authClient.useSession()
  const userId = auth?.user.id
  useEffect(() => {
    writeLastSession(
      workspaceSlug,
      session.id,
      channel.noChat ? null : session.channelId
    )
  }, [workspaceSlug, session.id, session.channelId, channel.noChat])
  // Reading it (SessionDocument decides when) clears the sidebar's unread
  // state now, not after the read marker round trip.
  const markSidebarRead = () =>
    patchSidebarSession(
      queryClient,
      {
        workspaceId: session.workspaceId,
        channelId: session.channelId,
        sessionId: session.id,
        noChat: channel.noChat,
      },
      { state: "idle", from: "unread" }
    )

  // The right panel shows this session's details while the page is open, the
  // way a channel page sets its own panel view. A code session's panel opens
  // on the tab it was left on (Changes at first); its details are the
  // Context tab.
  const {
    view,
    setView,
    openView,
    clearView,
    isHydrated,
    isCollapsed,
    setCollapsed,
  } = useRightSidebar()
  const isMobile = useIsMobile()
  const code = session.mode === "code"
  const workView = useMemo<SessionPanelView>(
    () => ({
      type: code ? "session-changes" : "session-work",
      workspaceSlug,
      channelId: session.channelId,
      sessionId: session.id,
      threadRootId: session.threadRootId,
    }),
    [code, workspaceSlug, session.channelId, session.id, session.threadRootId]
  )
  // A code session this person just started has no files until its first
  // turn clones the repo: the panel stays closed until then, and opens on
  // Files (Changes once there are any). Opened by hand, it shows the wait.
  const [waitingForFiles, setWaitingForFiles] = useState(
    () =>
      code &&
      queryClient.getQueryData<SessionChanges>(sessionChangesKey(session.id))
        ?.state === "preparing"
  )
  const { data: changes } = useQuery({
    ...sessionChangesQueryOptions(session.id),
    enabled: waitingForFiles,
  })
  const openOn = useRef<SessionPanelView["type"] | null>(null)
  const openedByHand =
    view !== null && "sessionId" in view && view.sessionId === session.id
  useEffect(() => {
    if (!waitingForFiles) return
    if (openedByHand) {
      setWaitingForFiles(false)
      return
    }
    if (!changes || changes.state === "preparing") return
    if (changes.state === "ready") {
      openOn.current =
        changes.files.length > 0 ? "session-changes" : "session-files"
    }
    setWaitingForFiles(false)
  }, [waitingForFiles, openedByHand, changes])
  useEffect(() => {
    if (isMobile !== false || waitingForFiles) return
    const type = openOn.current
    openOn.current = null
    const remembered = readSessionPanel(userId, session.id)
    if (remembered.collapsed !== undefined) setCollapsed(remembered.collapsed)
    if (type) openView({ ...workView, type })
    else if (code && remembered.type) {
      setView({ ...workView, type: remembered.type })
    } else setView(workView)
    return () => clearView()
  }, [
    workView,
    isMobile,
    waitingForFiles,
    setView,
    openView,
    clearView,
    setCollapsed,
    code,
    session.id,
    userId,
  ])
  const panelType =
    view && "sessionId" in view && view.sessionId === session.id
      ? view.type
      : null
  useEffect(() => {
    if (panelType) writeSessionPanel(userId, session.id, { type: panelType })
  }, [panelType, session.id, userId])
  // Only changes after open: the first value is the previous page's.
  const lastCollapsed = useRef(isCollapsed)
  useEffect(() => {
    if (isMobile !== false || lastCollapsed.current === isCollapsed) return
    lastCollapsed.current = isCollapsed
    writeSessionPanel(userId, session.id, { collapsed: isCollapsed })
  }, [isCollapsed, isMobile, session.id, userId])

  // Lor showed people the preview: open its tab when the panel is closed.
  // An open panel on another tab stays put; the chat's card has View.
  useLorBrowserShow(session.threadRootId, code && isMobile === false, () => {
    if (isCollapsed) openView({ ...workView, type: "session-browser" })
  })

  // Code sessions: files and diffs open in tabs beside the chat.
  useLiveSessionChanges(session.id, session.threadRootId, code)
  const tabs = useSessionTabs(session.id)
  // A sidebar link carries no ?open: go back to the tab that was active.
  const tabRestored = useRef(false)
  useEffect(() => {
    if (!code || !userId) return
    if (!tabRestored.current) {
      tabRestored.current = true
      const remembered = readSessionPanel(userId, session.id).tab
      // A link to a message opens on the chat.
      if (
        !targetMessageId &&
        !tabs.active &&
        remembered &&
        parseTabId(remembered)
      ) {
        tabs.adopt(remembered)
        tabs.select(remembered)
        return
      }
    }
    writeSessionPanel(userId, session.id, { tab: tabs.active })
  }, [code, session.id, tabs.active, userId])
  const activeTab = code && tabs.active ? parseTabId(tabs.active) : null
  const showTabs = code && (tabs.ids.length > 0 || activeTab !== null)

  useAgentSessionUpdates(session.id)
  const updateSession = useUpdateAgentSession()
  const fork = useForkSession(workspaceSlug)
  const rewind = useRewindSession(session.id)
  const navigate = useNavigate()
  useEffect(() => {
    // On mobile the files panel opens as the right sheet.
    if (!targetFolder || !code || !isHydrated || isMobile === undefined) return
    openView({
      ...workView,
      type: "session-files",
      revealFolder: { id: crypto.randomUUID(), path: targetFolder },
    })
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, folder: undefined, open: undefined }),
      replace: true,
    })
  }, [targetFolder, code, isHydrated, isMobile, workView, openView, navigate])
  // A link to the session's live preview (?side=preview): a teammate's, or
  // an agent's share_preview card.
  useEffect(() => {
    if (targetPanel !== "preview" || !code || !isHydrated) return
    if (isMobile !== false) return
    openView({ ...workView, type: "session-browser" })
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, side: undefined }),
      replace: true,
    })
  }, [targetPanel, code, isHydrated, isMobile, workView, openView, navigate])
  const change = {
    workspaceId: session.workspaceId,
    channelId: session.channelId,
    sessionId: session.id,
  }
  const people = useChannelPeople(workspaceSlug, session.channelId)
  const nameOf = (userId: string | null) =>
    userId === auth?.user.id
      ? "you"
      : (people.find((person) => person.userId === userId)?.name ?? "someone")
  const archivedBy = nameOf(session.archivedById)
  const channelAgent = useChannelAgent(workspaceSlug, session.channelId)
  // The agent that started it, which may not be the chat's first.
  const startingAgent = useAgentsById(workspaceSlug).get(startedByAgentId ?? "")
  const startedBy =
    session.origin === "loop"
      ? "Loop"
      : session.origin === "trigger"
        ? "Started by an automation"
        : session.origin === "agent"
          ? `Started by ${startingAgent?.name ?? channelAgent?.name ?? "an agent"}`
          : `Started by ${nameOf(session.creatorId)}`
  const starter =
    people.find((person) => person.userId === session.creatorId) ?? null
  const starterCreature =
    session.origin !== "agent"
      ? null
      : startingAgent
        ? agentCreature(startingAgent)
        : (channelAgent?.creature ?? null)
  const [renaming, setRenaming] = useState(false)
  // Claude Code and Codex answer only messages from people with their own
  // Claude subscription or ChatGPT plan; the server sends the rest to the
  // session's people (code-sessions-runbook.md chunks 7 and 8f). With no
  // plan, the composer offers only models a workspace AI provider pays for
  // (LOR-190), and those are answered.
  const { data: accounts } = usePersonalAccounts()
  const models = useQuery(
    agentModelsQueryOptions(session.harness, workspaceSlug)
  )
  const [connecting, setConnecting] = useState(false)
  const harnessEnabled = isHarnessEnabled(session.harness)
  const subscription =
    session.harness === "claude_code"
      ? accounts?.claude
      : session.harness === "codex"
        ? accounts?.chatgpt
        : undefined
  const withoutSubscription =
    harnessEnabled &&
    !session.archivedAt &&
    subscription !== undefined &&
    subscription.account == null &&
    !models.isPending &&
    !models.data?.models.some((model) => model.keyProvider !== null)

  return (
    <SessionAgentProvider harness={session.harness}>
      <SessionDocument
        harness={session.harness}
        harnessCommands={session.harnessCommands}
        claudeCode={
          harnessEnabled &&
          session.harness === "claude_code" &&
          !withoutSubscription
        }
        withoutSubscription={withoutSubscription}
        composerNote={
          !harnessEnabled ? (
            <p className="text-sm text-muted-foreground">
              This agent is temporarily unavailable. Messages here go to the
              people in this session. Start a new session to keep working.
            </p>
          ) : withoutSubscription ? (
            <>
              <SubscriptionNote
                harness={session.harness === "codex" ? "codex" : "claude_code"}
                onConnect={() => setConnecting(true)}
              />
              {session.harness === "codex" ? (
                <ChatgptConnectDialog
                  open={connecting}
                  onOpenChange={setConnecting}
                />
              ) : (
                <ClaudeConnectDialog
                  open={connecting}
                  onOpenChange={setConnecting}
                />
              )}
            </>
          ) : (
            <>
              {session.origin === "trigger" ? (
                <ActWaitingNote
                  sessionId={session.id}
                  threadRootId={session.threadRootId}
                />
              ) : null}
              {code && !session.archivedAt ? (
                <SandboxStatusNote sessionId={session.id} />
              ) : null}
            </>
          )
        }
        workspaceSlug={workspaceSlug}
        channelId={session.channelId}
        threadRootId={session.threadRootId}
        sessionId={session.id}
        repoSessionId={code ? session.id : undefined}
        onShowChat={() => tabs.select(null)}
        onRead={markSidebarRead}
        targetMessageId={targetMessageId}
        onFork={
          code
            ? (message) =>
                fork.mutateAsync({
                  sessionId: session.id,
                  messageId: message.id,
                })
            : undefined
        }
        onRewind={
          session.archivedAt || !code
            ? undefined
            : (message) => rewind.mutateAsync(message.id)
        }
        rewindRestoresFiles={code}
        header={({ lorRunning, headingVisible }) => (
          <SessionStrip
            session={session}
            workView={workView}
            lorRunning={lorRunning}
            showTitle={!headingVisible}
            tabBar={
              showTabs ? (
                <SessionTabBar
                  workspaceSlug={workspaceSlug}
                  sessionId={session.id}
                  tabs={tabs}
                />
              ) : null
            }
            onRename={() => setRenaming(true)}
            onArchive={() => {
              updateSession.mutate({ ...change, archived: true })
              // Nothing left to do here; back to its chat, or with none to
              // wherever the workspace lands.
              clearLastSessionId(workspaceSlug)
              void (channel.noChat
                ? navigate({ to: "/$workspaceSlug", params: { workspaceSlug } })
                : navigate({
                    to: "/$workspaceSlug/$channelId",
                    params: { workspaceSlug, channelId: session.channelId },
                  }))
            }}
          />
        )}
        heading={
          <SessionHeading
            session={session}
            channelName={channel.noChat ? null : (channel.name ?? "chat")}
            source={source}
            startedBy={startedBy}
            starter={starter}
            starterCreature={starterCreature}
            renaming={renaming}
            onRenamingChange={setRenaming}
            onRename={(title) => updateSession.mutate({ ...change, title })}
          />
        }
        cover={
          activeTab ? (
            <SessionTabView
              key={activeTab.id}
              sessionId={session.id}
              tab={activeTab}
              onOpen={tabs.open}
              onOpenChange={tabs.openChange}
            />
          ) : undefined
        }
        archivedBar={
          !session.archivedAt && !code ? (
            // Chat sessions are history: questions go to the channel's agent
            // in the chat (reference/always-on-agents.md, step 3.4).
            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-foreground/[0.02] py-1.5 ps-3 pe-1.5 text-[13px] text-muted-foreground">
              <HugeiconsIcon
                icon={LockedIcon}
                className="size-3.5 shrink-0"
                strokeWidth={2}
              />
              <span className="min-w-0 flex-1 truncate">
                Chat sessions are read-only. Ask Lor in{" "}
                {channel.name ?? "the chat"}.
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void navigate({
                    to: "/$workspaceSlug/$channelId",
                    params: { workspaceSlug, channelId: session.channelId },
                  })
                }
              >
                Open chat
              </Button>
            </div>
          ) : session.archivedAt ? (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-foreground/[0.02] py-1.5 ps-3 pe-1.5 text-[13px] text-muted-foreground">
              <HugeiconsIcon
                icon={Archive02Icon}
                className="size-3.5 shrink-0"
                strokeWidth={2}
              />
              <span className="min-w-0 flex-1 truncate">
                Archived by {archivedBy}
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  updateSession.mutate({ ...change, archived: false })
                }
              >
                Unarchive
              </Button>
            </div>
          ) : undefined
        }
      />
    </SessionAgentProvider>
  )
}

// A slim icon strip: the title opens the document instead (SessionHeading),
// and fades in here once the heading scrolls away, like the phone's bar.
function SessionStrip({
  session,
  workView,
  lorRunning,
  showTitle,
  tabBar,
  onRename,
  onArchive,
}: {
  session: RealtimeAgentSession
  workView: SessionPanelView
  lorRunning: boolean
  showTitle: boolean
  // A code session's open tabs take the title's place.
  tabBar: ReactNode
  onRename: () => void
  onArchive: () => void
}) {
  const { workspaceSlug, channelId } = workView
  const navigate = useNavigate()
  const archived = session.archivedAt !== null
  const [tooltipHandle] = useState(() => TooltipCreateHandle<string>())
  const [confirmArchive, setConfirmArchive] = useState(false)
  const [editSetup, setEditSetup] = useState(false)
  const codeSession = session.mode === "code" && Boolean(session.repoFullName)
  // The session itself, without an open tab or highlighted message.
  const copyLink = () =>
    void navigator.clipboard
      .writeText(sessionTabLink(workspaceSlug, session.id, null))
      .then(() => toast.success("Link copied"))

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 px-3">
      <HeaderNavControls className="-ml-1" />
      {tabBar}
      <AnimatePresence initial={false}>
        {showTitle && !tabBar && (
          <motion.span
            key="title"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
            className="min-w-0 truncate px-1 text-[13px] font-medium"
          >
            {session.title}
          </motion.span>
        )}
      </AnimatePresence>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <ThreadSubscribers
          workspaceSlug={workspaceSlug}
          channelId={channelId}
          threadRootId={workView.threadRootId}
          session={session}
          facesOnly
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                aria-label="Session actions"
                className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground data-popup-open:bg-foreground/5 data-popup-open:text-foreground"
              />
            }
          >
            <HugeiconsIcon
              icon={MoreHorizontalIcon}
              className="size-4"
              strokeWidth={2}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="bottom" align="end">
            {!archived && (
              <DropdownMenuItem onClick={onRename}>
                <HugeiconsIcon icon={PencilEdit02Icon} strokeWidth={2} />
                Rename
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() =>
                void navigate({
                  to: "/$workspaceSlug/session/new",
                  params: { workspaceSlug },
                  search: {
                    channelId: session.channelId,
                    continueFrom: session.id,
                  },
                })
              }
            >
              <HugeiconsIcon icon={SourceCodeIcon} strokeWidth={2} />
              Continue in Code
            </DropdownMenuItem>
            {codeSession && !archived && (
              <DropdownMenuItem onClick={() => setEditSetup(true)}>
                <HugeiconsIcon icon={Settings02Icon} strokeWidth={2} />
                Environment & sandbox
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={copyLink}>
              <HugeiconsIcon icon={Link01Icon} strokeWidth={2} />
              Copy link
            </DropdownMenuItem>
            {!archived && (
              <DropdownMenuItem
                onClick={() =>
                  lorRunning ? setConfirmArchive(true) : onArchive()
                }
              >
                <HugeiconsIcon icon={Archive02Icon} strokeWidth={2} />
                Archive
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <RightPanelToggle
          workspaceSlug={workspaceSlug}
          channelId={channelId}
          openView={workView}
          tooltipHandle={tooltipHandle}
        />
        <Tooltip handle={tooltipHandle}>
          {({ payload }) => <TooltipContent>{payload}</TooltipContent>}
        </Tooltip>
      </div>
      <ArchiveSessionDialog
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        onConfirm={onArchive}
      />
      {codeSession && (
        <SessionSetupDialog
          open={editSetup}
          onOpenChange={setEditSetup}
          workspaceSlug={workspaceSlug}
          session={session}
          lorRunning={lorRunning}
        />
      )}
    </div>
  )
}

function SubscriptionNote({
  harness,
  onConnect,
}: {
  harness: "claude_code" | "codex"
  onConnect: () => void
}) {
  const plan = harness === "codex" ? "ChatGPT plan" : "Claude subscription"
  return (
    <div className="mx-4 mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-foreground/[0.02] py-1.5 ps-3 pe-1.5 text-[13px] text-muted-foreground">
      <span className="min-w-0 flex-1">
        {harness === "codex" ? "Codex" : "Claude Code"} answers people on their
        own {plan}. Your messages here go to the people in the session.
      </span>
      <Button size="xs" onClick={onConnect}>
        Connect your {plan}
      </Button>
    </div>
  )
}

// The document's opening: title and metadata, then what Lor started with
// (folded).
function SessionHeading({
  session,
  channelName,
  source,
  startedBy,
  starter,
  starterCreature,
  renaming,
  onRenamingChange,
  onRename,
}: {
  session: RealtimeAgentSession
  // Null: the session belongs to no chat.
  channelName: string | null
  // "Continue in Code" or a fork: the session this one comes from.
  source: { id: string; title: string } | null
  startedBy: string
  // The person who started it; null for loops and automations.
  starter: {
    name: string
    image: string | null
    avatarColor: string | null
  } | null
  // The agent that started it, in place of a person.
  starterCreature: FaceRef | null
  renaming: boolean
  onRenamingChange: (renaming: boolean) => void
  onRename: (title: string) => void
}) {
  const { workspaceSlug } = useParams({ strict: false })
  return (
    <div>
      <SessionTitle
        title={session.title}
        generated={session.titleEditedAt === null}
        readOnly={session.archivedAt !== null}
        editing={renaming}
        onEditingChange={onRenamingChange}
        onRename={onRename}
      />
      <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-sm">
        {workspaceSlug && channelName ? (
          <Link
            to="/$workspaceSlug/$channelId"
            params={{ workspaceSlug, channelId: session.channelId }}
            className="inline-flex items-center gap-0.5 transition-colors hover:text-foreground"
          >
            <HugeiconsIcon
              icon={HashtagIcon}
              className="size-3.5"
              strokeWidth={2}
            />
            {channelName}
          </Link>
        ) : null}
        {session.repoFullName && session.baseBranch && (
          <>
            {channelName && <span aria-hidden="true">·</span>}
            {/* A new branch is on GitHub only after its first push, so the
              link stays on the base. */}
            <a
              href={`https://github.com/${session.repoFullName}/tree/${session.baseBranch}`}
              target="_blank"
              rel="noreferrer"
              title={
                session.newBranch
                  ? `New branch from ${session.baseBranch}`
                  : undefined
              }
              className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
            >
              <HugeiconsIcon
                icon={SourceCodeIcon}
                className="size-3.5"
                strokeWidth={2}
              />
              {session.repoFullName}
              <HugeiconsIcon
                icon={GitBranchIcon}
                className="ml-1 size-3.5"
                strokeWidth={2}
              />
              {session.newBranch ?? session.baseBranch}
            </a>
          </>
        )}
        {session.harness !== "pi" && (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1">
              <HarnessLogo harness={session.harness} className="size-3.5" />
              {HARNESS_LABELS[session.harness]}
            </span>
          </>
        )}
        {workspaceSlug && session.agentProfileId && (
          <SessionToolProfileLabel
            workspaceSlug={workspaceSlug}
            profileId={session.agentProfileId}
          />
        )}
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1.5">
          {starterCreature && (
            <AgentAvatar creature={starterCreature} size={16} />
          )}
          {starter && !starterCreature && (
            <Avatar className="size-4">
              {starter.image && (
                <AvatarImage src={starter.image} alt={starter.name} />
              )}
              <AvatarFallback
                avatarColor={starter.avatarColor}
                fallbackSeed={starter.name}
                className="font-semibold text-[8px]"
              >
                {getAvatarInitials(starter.name)}
              </AvatarFallback>
            </Avatar>
          )}
          {startedBy}
        </span>
        <span aria-hidden="true">·</span>
        <span>{timeAgo(session.createdAt)}</span>
      </p>
      {workspaceSlug && (
        <SessionContextFold
          session={session}
          source={source}
          channelName={channelName ?? "a chat"}
          workspaceSlug={workspaceSlug}
        />
      )}
      <div className="mt-6 border-border/50 border-t" />
    </div>
  )
}

// Click to rename, like a Linear issue title (or Rename in the strip's menu).
// Enter or leaving the field saves; Escape cancels.
function SessionTitle({
  title,
  generated,
  readOnly,
  editing,
  onEditingChange,
  onRename,
}: {
  title: string
  // Lor's title types out; a person's rename shows at once.
  generated: boolean
  readOnly: boolean
  editing: boolean
  onEditingChange: (editing: boolean) => void
  onRename: (title: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])
  const heading = "font-semibold text-[26px] leading-tight tracking-tight"

  if (!editing || readOnly) {
    return (
      <button
        type="button"
        disabled={readOnly}
        onClick={() => onEditingChange(true)}
        className={cn(
          heading,
          "-ml-1.5 block max-w-full cursor-text rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-foreground/[0.06] disabled:cursor-default disabled:hover:bg-transparent"
        )}
      >
        <TypewriterText text={title} animate={generated} />
      </button>
    )
  }

  const commit = () => {
    const next = inputRef.current?.value.trim() ?? ""
    onEditingChange(false)
    if (next && next !== title) onRename(next)
  }
  return (
    <input
      ref={inputRef}
      defaultValue={title}
      maxLength={200}
      aria-label="Session title"
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          commit()
        } else if (event.key === "Escape") {
          event.preventDefault()
          onEditingChange(false)
        }
      }}
      className={cn(
        heading,
        "-ml-1.5 w-full rounded-md bg-foreground/[0.06] px-1.5 py-0.5 outline-none"
      )}
    />
  )
}
