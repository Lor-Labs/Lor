import {
  ArrowRight01Icon,
  ArrowUp02Icon,
  CheckmarkCircle02Icon,
  Comment01Icon,
  GitCommitIcon,
  GitForkIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  HashtagIcon,
  Infinity01Icon,
  Settings02Icon,
  SourceCodeIcon,
  Undo02Icon,
  ZapIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import { APP_USER_ID } from "@repo/db/constants"
import type { TriggerRunPayload } from "@repo/db/schema"
import {
  describeLoopChanges,
  describeLoopSchedule,
  LISTENER_CHANGE_WORDS,
  type ListenerChange,
  type LoopChange,
} from "@repo/realtime-types/loops"
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { HeightTransition } from "@repo/ui/components/height-transition"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@repo/ui/components/preview-card"
import { Skeleton } from "@repo/ui/components/skeleton"
import { cn } from "@repo/ui/lib/utils"
import { getAvatarInitials } from "@repo/utils/avatar-colors"
import { formatDateTime, formatTime, timeAgo } from "@repo/utils/date"
import {
  restoreTriggerMessage,
  triggerMessageContent,
} from "@repo/utils/trigger-message"
import { useQuery } from "@tanstack/react-query"
import { Link, useNavigate, useParams } from "@tanstack/react-router"
import { type ReactNode, useState } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import {
  ChannelAgentProvider,
  useChannelAgentsContext,
} from "@/components/agent/channel-agent"
import { MessageItem } from "@/components/chat/message-item"
import { ChecksCard, isChecksEvent } from "@/components/session/checks"
import { isReviewedEvent, ReviewCard } from "@/components/session/review-card"
import { useOptionalRightSidebar } from "@/components/sidebar/right-panel/right-sidebar-context"
import { PrivateHashIcon } from "@/components/ui/private-hash-icon"
import { UserHoverCard } from "@/components/ui/user-profile-card"
import { agentSessionQueryOptions } from "@/hooks/use-agent-session"
import { agentCreature, useAgentsById } from "@/hooks/use-agents"
import { useLoop } from "@/hooks/use-channel-loops"
import { apiClient } from "@/lib/api-client"
import type { Message } from "@/lib/api-types"

// Channel events ("Jacob created this chat", "Alice was added") — compact
// system rows in the feed, iconless text on the message-content axis. See
// reference/channel-events.md.

// Wire shapes of eventPayload per kind (mirrors @repo/db ChannelEventPayload —
// the union isn't discriminated, so kinds narrow via these).
type CreatedPayload = {
  via?: "proposal"
  originChannelId?: string
  originChannelName?: string
}
type RenamedPayload = { from: string; to: string }
type AddedPayload = { userIds: string[] }
type RemovedPayload = { userId: string }
type LoopPayload = {
  loopId: string
  loopName: string
  // loop_updated: what the agent changed on its own Loop.
  changes?: LoopChange[]
  reason?: "failures" | "out_of_credits" | "agent_left"
  via?: "proposal"
}
// listener_updated: an agent changed which connector event it hears.
type ListenerPayload = {
  source: string
  event: string
  change: ListenerChange
  about?: string | null
}
type AgentSessionStartedPayload = {
  sessionId: string
  title: string
  repoFullName: string | null
}

type SessionContinuedPayload = {
  sessionId: string
  repoFullName: string | null
}
type SessionCommittedPayload = {
  sha: string
  subject: string
  branch: string | null
  fileCount: number
  agentName?: string
  asLor?: boolean
}
type SessionPushedPayload = {
  repoFullName: string
  branch: string
  commitCount: number
  headSha: string
  agentName?: string
  asLor?: boolean
}
type SessionForkedPayload = { sessionId: string; fromMessageId: string }
type SessionPullRequestPayload = {
  pullRequestNumber: number
  pullRequestUrl: string
  title: string
  headBranch: string
  baseBranch: string
  githubLogin: string
  agentName?: string
  asLor?: boolean
}
type SessionSetupChangedPayload = {
  environmentName?: string | null
  sandboxMemoryMb?: number
}
type GithubAccessAllowedPayload = { login: string; cardMessageId: string }
type GithubCommentedPayload = {
  repoFullName: string
  number: number
  url: string
  agentName: string
  asLor?: boolean
}

export type ResolveUserName = (userId: string) => string | undefined

function Name({ children }: { children: ReactNode }) {
  return <span className="font-medium text-foreground/80">{children}</span>
}

const HOVER_NAME_CLASS =
  "cursor-pointer font-medium text-foreground/80 underline-offset-2 hover:underline"

// A user's name in event copy — a 500ms hover opens the profile card
// (Notion-mention style), same card the avatar popover shows.
function UserName({
  userId,
  avatarColor,
  children,
}: {
  userId: string
  avatarColor?: string | null
  children: ReactNode
}) {
  return (
    <UserHoverCard userId={userId} avatarColor={avatarColor}>
      <span className={HOVER_NAME_CLASS}>{children}</span>
    </UserHoverCard>
  )
}

// A loop's name in event copy — a 500ms hover shows the loop's schedule/status,
// resolved from the channel-loops cache (fetch mounts only when the card opens).
function LoopName({
  channelId,
  loopId,
  children,
}: {
  channelId: string
  loopId: string
  children: ReactNode
}) {
  const { workspaceSlug } = useParams({ strict: false })
  const sidebar = useOptionalRightSidebar()
  // Opens the Loop's panel: where one paused because its agent left the
  // chat is handed to another agent.
  const open = () => {
    if (!workspaceSlug || !sidebar) return
    sidebar.setView({ type: "loop", workspaceSlug, channelId, loopId })
    if (sidebar.isCollapsed) sidebar.toggleCollapsed()
  }
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={500}
        closeDelay={100}
        render={
          <button type="button" onClick={open} className={HOVER_NAME_CLASS} />
        }
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" className="w-72">
        <LoopHoverContent channelId={channelId} loopId={loopId} />
      </HoverCardContent>
    </HoverCard>
  )
}

// The code session a "Continue in Code" event points at.
function SessionLink({
  sessionId,
  children,
}: {
  sessionId: string
  children: ReactNode
}) {
  const { workspaceSlug } = useParams({ strict: false })
  if (!workspaceSlug) return <Name>{children}</Name>
  return (
    <Link
      to="/$workspaceSlug/session/$sessionId"
      params={{ workspaceSlug, sessionId }}
      className={HOVER_NAME_CLASS}
    >
      {children}
    </Link>
  )
}

// Another session by its current title (renames and Lor's generated title
// show), shared with that session's page cache.
function SessionTitleLink({
  sessionId,
  fallback,
}: {
  sessionId: string
  fallback: string
}) {
  const { data } = useQuery(agentSessionQueryOptions(sessionId))
  return (
    <SessionLink sessionId={sessionId}>
      {data?.session.title ?? fallback}
    </SessionLink>
  )
}

// A channel reference in event copy — 500ms hover previews the channel
// (topic, private/archived state); click navigates to it. Shares the channel
// page's ["channel", slug, id] query cache.
function ChannelName({
  channelId,
  children,
}: {
  channelId: string
  children: ReactNode
}) {
  const { workspaceSlug } = useParams({ strict: false })
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={500}
        closeDelay={100}
        render={
          workspaceSlug ? (
            <Link
              to="/$workspaceSlug/$channelId"
              params={{ workspaceSlug, channelId }}
              className={HOVER_NAME_CLASS}
            />
          ) : (
            <span className={HOVER_NAME_CLASS} />
          )
        }
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" className="w-72">
        {workspaceSlug ? (
          <ChannelHoverContent
            workspaceSlug={workspaceSlug}
            channelId={channelId}
          />
        ) : null}
      </HoverCardContent>
    </HoverCard>
  )
}

function ChannelHoverContent({
  workspaceSlug,
  channelId,
}: {
  workspaceSlug: string
  channelId: string
}) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["channel", workspaceSlug, channelId],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].$get({ param: { workspaceSlug, channelId } })
      if (!res.ok) throw new Error("Failed to fetch the chat")
      return res.json()
    },
  })

  if (isPending) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-36 rounded" />
        <Skeleton className="h-3 w-24 rounded" />
      </div>
    )
  }
  if (isError || !data) {
    return (
      <div className="text-sm text-muted-foreground">
        This chat is private or no longer exists.
      </div>
    )
  }

  const isPrivate = data.audience === "members"
  const meta = [
    isPrivate ? "Private chat" : null,
    data.archivedAt ? "Archived" : null,
    `Created ${formatDateTime(data.createdAt)}`,
  ].filter(Boolean)

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        {isPrivate ? (
          <PrivateHashIcon className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <HugeiconsIcon
            icon={HashtagIcon}
            size={15}
            className="shrink-0 text-muted-foreground"
          />
        )}
        <span className="min-w-0 truncate text-sm font-semibold">
          {data.name}
        </span>
      </div>
      {data.topic ? (
        <p className="line-clamp-2 text-xs text-muted-foreground">
          {data.topic}
        </p>
      ) : null}
      <div className="text-xs text-muted-foreground/70">{meta.join(" · ")}</div>
    </div>
  )
}

function LoopHoverContent({
  channelId,
  loopId,
}: {
  channelId: string
  loopId: string
}) {
  // By id when it is not one of this chat's (a Loop that reports elsewhere).
  const { loop, failed } = useLoop(loopId, channelId)

  if (failed) {
    return (
      <div className="text-sm text-muted-foreground">
        Couldn't load this loop.
      </div>
    )
  }
  if (loop === undefined) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-36 rounded" />
        <Skeleton className="h-3 w-24 rounded" />
      </div>
    )
  }
  if (!loop) {
    return (
      <div className="text-sm text-muted-foreground">
        This loop no longer exists.
      </div>
    )
  }

  const scheduleText = describeLoopSchedule(loop.schedule, null)
  const isLive = loop.status === "active" || loop.status === "draft"
  const lead =
    loop.status === "paused"
      ? `Paused · ${scheduleText}`
      : loop.status === "completed"
        ? `Completed · ${scheduleText}`
        : scheduleText

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <HugeiconsIcon
          icon={Infinity01Icon}
          size={15}
          className={cn(
            "shrink-0",
            isLive ? "text-primary" : "text-muted-foreground"
          )}
        />
        <span className="min-w-0 truncate text-sm font-semibold">
          {loop.name}
        </span>
      </div>
      <div className="text-xs text-muted-foreground">{lead}</div>
      {loop.status === "active" && loop.nextRunAt ? (
        <div className="text-xs text-muted-foreground">
          Next run {formatDateTime(loop.nextRunAt)}
        </div>
      ) : null}
      {loop.lastRunAt ? (
        <div className="text-xs text-muted-foreground">
          Last ran {timeAgo(loop.lastRunAt)}
        </div>
      ) : null}
    </div>
  )
}

function joinNodes(nodes: ReactNode[]): ReactNode[] {
  return nodes.flatMap((node, i) => {
    if (i === 0) return [node]
    const sep = i === nodes.length - 1 ? " and " : ", "
    return [sep, node]
  })
}

function memberNames(
  userIds: string[],
  resolveUserName?: ResolveUserName
): ReactNode[] {
  return userIds.map((id) => (
    <UserName key={id} userId={id}>
      {resolveUserName?.(id) ?? "a teammate"}
    </UserName>
  ))
}

// One event's sentence, payload-driven. Falls back to the server-built plain
// content for unknown kinds / missing payloads (forward compat).
function eventText(
  message: Message,
  resolveUserName?: ResolveUserName,
  // Session rows: the event's icon, between the person and the verb.
  afterActor?: ReactNode
): ReactNode {
  const person = (
    <UserName
      userId={message.authorId}
      avatarColor={message.author.avatarColor}
    >
      {message.author.name}
    </UserName>
  )
  const actor = (
    <>
      {person}
      {afterActor}
    </>
  )
  const payload = message.eventPayload
  // A commit, push or pull request an agent made as the person (LOR-201):
  // "Claude Code pushed … as Jacob"; "as Lor" when it used Lor's GitHub app
  // and no person's account.
  const doneBy = (agentName: string | undefined) =>
    agentName ? (
      <>
        <Name>{agentName}</Name>
        {afterActor}
      </>
    ) : (
      actor
    )
  const doneAs = (p: { agentName?: string; asLor?: boolean }) =>
    p.agentName ? <> as {p.asLor ? <Name>Lor</Name> : person}</> : null

  switch (message.eventType) {
    case "channel_created": {
      const p = (payload ?? {}) as CreatedPayload
      if (p.via === "proposal") {
        return (
          <>
            {actor} created this chat from an approved change proposal
            {p.originChannelName ? (
              <>
                {" in "}
                {p.originChannelId ? (
                  <ChannelName channelId={p.originChannelId}>
                    #{p.originChannelName}
                  </ChannelName>
                ) : (
                  <Name>#{p.originChannelName}</Name>
                )}
              </>
            ) : null}
          </>
        )
      }
      return <>{actor} created this chat</>
    }
    case "channel_renamed": {
      if (!payload) break
      const p = payload as RenamedPayload
      // The old name no longer resolves to anything — plain text; the new
      // name is the channel itself.
      return (
        <>
          {actor} renamed the chat from <Name>{p.from}</Name> to{" "}
          <ChannelName channelId={message.channelId}>{p.to}</ChannelName>
        </>
      )
    }
    case "channel_archived":
      return <>{actor} archived the chat</>
    case "channel_unarchived":
      return <>{actor} unarchived the chat</>
    case "member_added": {
      if (!payload) break
      const p = payload as AddedPayload
      return (
        <>
          {actor} added {joinNodes(memberNames(p.userIds, resolveUserName))}
        </>
      )
    }
    case "member_removed": {
      if (!payload) break
      const p = payload as RemovedPayload
      return (
        <>
          {actor} removed {memberNames([p.userId], resolveUserName)}
        </>
      )
    }
    case "member_left":
      return <>{actor} left the chat</>
    case "loop_created": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          {actor} created the loop{" "}
          <LoopName channelId={message.channelId} loopId={p.loopId}>
            {p.loopName}
          </LoopName>
          {p.via === "proposal" ? " from an approved change proposal" : null}
        </>
      )
    }
    case "listener_updated": {
      if (!payload) break
      const p = payload as ListenerPayload
      return (
        <>
          {actor} {LISTENER_CHANGE_WORDS[p.change]} {p.source}: {p.event}
          {p.about && p.change !== "removed" ? ` (${p.about})` : null}
        </>
      )
    }
    case "loop_updated": {
      if (!payload) break
      const p = payload as LoopPayload
      const { verb, detail } = describeLoopChanges(p.changes)
      return (
        <>
          {actor} {verb} the loop{" "}
          <LoopName channelId={message.channelId} loopId={p.loopId}>
            {p.loopName}
          </LoopName>
          {detail ? `: ${detail}` : null}
        </>
      )
    }
    case "loop_paused": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          The loop{" "}
          <LoopName channelId={message.channelId} loopId={p.loopId}>
            {p.loopName}
          </LoopName>{" "}
          was paused
          {p.reason === "agent_left"
            ? " — its agent is no longer in this chat"
            : p.reason === "out_of_credits"
              ? " — out of credits"
              : " after repeated failures"}
        </>
      )
    }
    case "loop_completed": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          {actor} completed the loop{" "}
          <LoopName channelId={message.channelId} loopId={p.loopId}>
            {p.loopName}
          </LoopName>
        </>
      )
    }
    case "loop_run": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          The loop{" "}
          <LoopName channelId={message.channelId} loopId={p.loopId}>
            {p.loopName}
          </LoopName>{" "}
          ran on schedule
        </>
      )
    }
    case "agent_session_started": {
      if (!payload) break
      const p = payload as AgentSessionStartedPayload
      return (
        <>
          {actor} started the code session{" "}
          <SessionTitleLink sessionId={p.sessionId} fallback={p.title} />
          {p.repoFullName ? (
            <>
              {" "}
              on <Name>{p.repoFullName}</Name>
            </>
          ) : null}
        </>
      )
    }
    case "session_continued": {
      if (!payload) break
      const p = payload as SessionContinuedPayload
      return (
        <>
          {actor} continued this in{" "}
          <SessionTitleLink
            sessionId={p.sessionId}
            fallback={`a code session${p.repoFullName ? ` on ${p.repoFullName}` : ""}`}
          />
        </>
      )
    }
    case "session_committed": {
      if (!payload) break
      const p = payload as SessionCommittedPayload
      return (
        <>
          {doneBy(p.agentName)} committed {p.fileCount}{" "}
          {p.fileCount === 1 ? "file" : "files"}
          {p.branch ? (
            <>
              {" "}
              to <Name>{p.branch}</Name>
            </>
          ) : null}
          {doneAs(p)}: {p.subject}{" "}
          <span className="font-mono text-xs">{p.sha.slice(0, 7)}</span>
        </>
      )
    }
    case "session_pushed": {
      if (!payload) break
      const p = payload as SessionPushedPayload
      return (
        <>
          {doneBy(p.agentName)} pushed {p.commitCount}{" "}
          {p.commitCount === 1 ? "commit" : "commits"} to{" "}
          <Name>{p.branch}</Name>
          {doneAs(p)}{" "}
          <a
            href={`https://github.com/${p.repoFullName}/commit/${p.headSha}`}
            target="_blank"
            rel="noreferrer"
            className={cn(HOVER_NAME_CLASS, "font-mono text-xs")}
          >
            {p.headSha.slice(0, 7)}
          </a>
        </>
      )
    }
    // Someone without a linked GitHub account reads as their GitHub login.
    case "session_pr_opened":
    case "session_pr_merged": {
      if (!payload) break
      const p = payload as SessionPullRequestPayload
      const merged = message.eventType === "session_pr_merged"
      return (
        <>
          {message.authorId === APP_USER_ID && !p.agentName ? (
            <Name>{p.githubLogin}</Name>
          ) : (
            doneBy(p.agentName)
          )}{" "}
          {merged ? "merged" : "opened"}{" "}
          <a
            href={p.pullRequestUrl}
            target="_blank"
            rel="noreferrer"
            className={HOVER_NAME_CLASS}
          >
            #{p.pullRequestNumber} {p.title}
          </a>{" "}
          into <Name>{p.baseBranch}</Name>
          {doneAs(p)}
        </>
      )
    }
    case "github_access_allowed": {
      if (!payload) break
      const p = payload as GithubAccessAllowedPayload
      return (
        <>
          {actor} allowed agents to push, open pull requests and comment as{" "}
          <span className="font-mono text-foreground/80">@{p.login}</span>
        </>
      )
    }
    case "github_commented": {
      if (!payload) break
      const p = payload as GithubCommentedPayload
      return (
        <>
          {doneBy(p.agentName)} commented on{" "}
          <a
            href={p.url}
            target="_blank"
            rel="noreferrer"
            className={HOVER_NAME_CLASS}
          >
            {p.repoFullName}#{p.number}
          </a>
          {doneAs(p)}
        </>
      )
    }
    // The fork's heading links back to the reply it was forked at.
    case "session_forked": {
      if (!payload) break
      const p = payload as SessionForkedPayload
      return (
        <>
          {actor} forked this session into{" "}
          <SessionTitleLink sessionId={p.sessionId} fallback="a new session" />
        </>
      )
    }
    case "session_setup_changed": {
      if (!payload) break
      const p = payload as SessionSetupChangedPayload
      const environment =
        p.environmentName === undefined ? null : p.environmentName ? (
          <>
            set the environment to <Name>{p.environmentName}</Name>
          </>
        ) : (
          "removed the environment"
        )
      const size =
        p.sandboxMemoryMb === undefined ? null : (
          <>
            replaced the sandbox with a{" "}
            <Name>{p.sandboxMemoryMb / 1024} GB</Name> one
          </>
        )
      return (
        <>
          {actor} {environment}
          {environment && size ? " and " : null}
          {size}
        </>
      )
    }
    // Sessions show it right under the reply it went back to, folding the
    // turns after it (rewound-turns.tsx).
    case "session_rewound":
      return <>{actor} rewound to here</>
    // The triggering message is rendered below this attribution line.
    case "trigger_run": {
      const p = payload as TriggerRunPayload | null
      return (
        <>
          <Name>{p?.label ?? "An automation"}</Name> started this session
        </>
      )
    }
  }
  return message.content
}

// Collapsed sentence for a run of same-kind member events ("Jacob added Alice
// and Bob", "Alice and Bob left the chat").
function groupText(
  events: Message[],
  resolveUserName?: ResolveUserName
): ReactNode {
  const first = events[0]
  if (!first) return null
  const kind = first.eventType
  const actorIds = new Set(events.map((e) => e.authorId))
  const sameActor = actorIds.size === 1
  const actor = (
    <UserName userId={first.authorId} avatarColor={first.author.avatarColor}>
      {first.author.name}
    </UserName>
  )

  if (kind === "member_added") {
    const userIds = [
      ...new Set(
        events.flatMap((e) => (e.eventPayload as AddedPayload)?.userIds ?? [])
      ),
    ]
    const names = joinNodes(memberNames(userIds, resolveUserName))
    return sameActor ? (
      <>
        {actor} added {names}
      </>
    ) : (
      <>{names} were added</>
    )
  }
  if (kind === "member_removed") {
    const userIds = events
      .map((e) => (e.eventPayload as RemovedPayload | null)?.userId)
      .filter((id): id is string => typeof id === "string")
    const names = joinNodes(memberNames(userIds, resolveUserName))
    return sameActor ? (
      <>
        {actor} removed {names}
      </>
    ) : (
      <>{names} were removed</>
    )
  }
  // member_left — the actors ARE the subjects.
  const names = joinNodes(
    events.map((e) => (
      <UserName
        key={e.id}
        userId={e.authorId}
        avatarColor={e.author.avatarColor}
      >
        {e.author.name}
      </UserName>
    ))
  )
  return <>{names} left the chat</>
}

// Only membership churn collapses — renames and loop lifecycle stay one row
// each. Keep in sync with the grouping pass in message-list.
export function isCollapsibleChannelEvent(message: Message): boolean {
  return (
    message.type === "event" &&
    (message.eventType === "member_added" ||
      message.eventType === "member_removed" ||
      message.eventType === "member_left")
  )
}

interface ChannelEventRowProps {
  // One or more consecutive same-kind events (only member kinds arrive >1).
  events: Message[]
  resolveUserName?: ResolveUserName
  // A session's document rows have a 28px avatar gutter, chat's 40px.
  // "bubble": a chat's thread, where an event is a centred line.
  layout?: "chat" | "document" | "bubble"
}

// Session events (Jacob 2026-10-24): the person's avatar before their name
// and the event's icon inline before the verb ("tester ⑂ forked…"). Channel
// chat keeps the iconless row.
const SESSION_EVENT_ICONS: Partial<
  Record<NonNullable<Message["eventType"]>, IconSvgElement>
> = {
  session_continued: SourceCodeIcon,
  session_committed: GitCommitIcon,
  session_pushed: ArrowUp02Icon,
  session_forked: GitForkIcon,
  session_rewound: Undo02Icon,
  session_pr_opened: GitPullRequestIcon,
  session_pr_merged: GitMergeIcon,
  session_setup_changed: Settings02Icon,
  github_commented: Comment01Icon,
  loop_run: Infinity01Icon,
  trigger_run: ZapIcon,
}

// The events whose sentence starts with the person who did it.
const ACTOR_EVENTS: ReadonlySet<string> = new Set([
  "session_continued",
  "session_committed",
  "session_pushed",
  "session_forked",
  "session_rewound",
  "session_setup_changed",
])

// Actor rows when the person's linked GitHub account did it.
const PULL_REQUEST_EVENTS: ReadonlySet<string> = new Set([
  "session_pr_opened",
  "session_pr_merged",
])

export function SessionEventRow({
  message,
  icon = message.eventType ? SESSION_EVENT_ICONS[message.eventType] : undefined,
  resolveUserName,
  trailing,
}: {
  message: Message
  icon?: IconSvgElement
  resolveUserName?: ResolveUserName
  // After the sentence, before the time (the folded turns' "Show").
  trailing?: ReactNode
}) {
  const { author } = message
  const byPerson = Boolean(
    message.eventType &&
      (ACTOR_EVENTS.has(message.eventType) ||
        (PULL_REQUEST_EVENTS.has(message.eventType) &&
          message.authorId !== APP_USER_ID))
  )
  // After a name the sentence's own space follows; leading, it needs one.
  const inlineIcon = icon ? (
    <HugeiconsIcon
      icon={icon}
      size={13}
      strokeWidth={2}
      className={cn("inline align-[-2px]", byPerson ? "ml-1" : "mr-1")}
    />
  ) : null
  return (
    <div className="group/event mt-1 flex items-center gap-3 px-4 py-0.5">
      {/* Empty gutter: the row starts on the message-content axis. */}
      <div className="w-7 shrink-0" />
      <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
        {byPerson && (
          <Avatar className="size-4 shrink-0">
            {author.image && <AvatarImage src={author.image} alt="" />}
            <AvatarFallback
              avatarColor={author.avatarColor}
              fallbackSeed={author.name}
              className="font-semibold text-[7px]"
            >
              {getAvatarInitials(author.name)}
            </AvatarFallback>
          </Avatar>
        )}
        <span className="min-w-0">
          {!byPerson && inlineIcon}
          {eventText(
            message,
            resolveUserName,
            byPerson ? inlineIcon : undefined
          )}
          {trailing}
          <span className="ml-1.5 text-[11px] text-muted-foreground/50 opacity-0 transition-opacity group-hover/event:opacity-100">
            {formatTime(message.createdAt)}
          </span>
        </span>
      </div>
    </div>
  )
}

export function ChannelEventRow({
  events,
  resolveUserName,
  layout = "chat",
}: ChannelEventRowProps) {
  const [expanded, setExpanded] = useState(false)
  const first = events[0]
  if (!first) return null

  if (first.eventType === "trigger_run" && events.length === 1) {
    return <TriggerMessage message={first} />
  }
  if (first.eventType === "agent_task" && events.length === 1) {
    return <AgentTaskMessage message={first} />
  }
  if (first.eventType === "agent_messaged") {
    return <AgentMessagedLine message={first} />
  }
  if (first.eventType === "github_access_allowed") {
    return (
      <GithubAllowedLine
        message={first}
        resolveUserName={resolveUserName}
        layout={layout}
      />
    )
  }

  if (layout === "document" && events.length === 1 && isReviewedEvent(first)) {
    return <ReviewCard message={first} />
  }
  if (layout === "document" && events.length === 1 && isChecksEvent(first)) {
    return <ChecksCard message={first} />
  }
  const sessionIcon = first.eventType
    ? SESSION_EVENT_ICONS[first.eventType]
    : undefined
  if (layout === "document" && sessionIcon && events.length === 1) {
    return (
      <SessionEventRow
        message={first}
        icon={sessionIcon}
        resolveUserName={resolveUserName}
      />
    )
  }

  const collapsed = events.length > 1 && !expanded
  const rows = collapsed ? [events] : events.map((event) => [event])

  return (
    <HeightTransition contentKey={collapsed ? "grouped" : "each"} fadeIn>
      {rows.map((row) => {
        const message = row[0]
        if (!message) return null
        const text =
          row.length > 1
            ? groupText(row, resolveUserName)
            : eventText(message, resolveUserName)
        const time = formatTime(row[row.length - 1]?.createdAt ?? "")
        const expandHint = collapsed ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="cursor-pointer text-muted-foreground/60 underline-offset-2 hover:underline"
          >
            show each
          </button>
        ) : null

        // Empty gutter keeps the text on the message-content axis (locked
        // 2026-09-05: gutter layout, no icon).
        return (
          <div
            key={message.id}
            className={cn(
              "group/event flex items-center gap-3 px-4 py-1",
              layout === "document"
                ? "mt-3"
                : layout === "bubble"
                  ? "mt-3 justify-center text-center"
                  : "my-2 hover:bg-muted/40"
            )}
          >
            {layout !== "bubble" && (
              <div
                className={cn(
                  "shrink-0",
                  layout === "document" ? "w-7" : "w-10"
                )}
              />
            )}
            <div className="relative min-w-0 text-xs text-muted-foreground">
              {text} {expandHint}
              <span
                className={cn(
                  "text-[11px] text-muted-foreground/50 opacity-0 transition-opacity group-hover/event:opacity-100",
                  // Out of the flow, so the line stays centred.
                  layout === "bubble"
                    ? "absolute top-0 left-full ml-1.5 whitespace-nowrap"
                    : "ml-1.5"
                )}
              >
                {time}
              </span>
            </div>
          </div>
        )
      })}
    </HeightTransition>
  )
}

// Where an agent's GitHub card was: the person allowed it, and the agent
// goes on (LOR-201).
function GithubAllowedLine({
  message,
  resolveUserName,
  layout,
}: {
  message: Message
  resolveUserName?: ResolveUserName
  layout: ChannelEventRowProps["layout"]
}) {
  return (
    <div
      className={cn(
        "group/event flex items-center gap-3 px-4 py-1",
        layout === "bubble" && "mt-3 justify-center"
      )}
    >
      {layout !== "bubble" && (
        <div
          className={cn("shrink-0", layout === "document" ? "w-7" : "w-10")}
        />
      )}
      <div className="flex min-w-0 items-center gap-2 text-[13px] text-muted-foreground">
        <HugeiconsIcon
          icon={CheckmarkCircle02Icon}
          size={16}
          strokeWidth={2}
          className="shrink-0 text-emerald-500"
        />
        <span className="relative min-w-0">
          {eventText(message, resolveUserName)}
          <span
            className={cn(
              "text-[11px] text-muted-foreground/50 opacity-0 transition-opacity group-hover/event:opacity-100",
              layout === "bubble"
                ? "absolute top-0 left-full ml-1.5 whitespace-nowrap"
                : "ml-1.5"
            )}
          >
            {formatTime(message.createdAt)}
          </span>
        </span>
      </div>
    </div>
  )
}

function agentTaskAuthor(message: Message): string {
  const payload = message.eventPayload as {
    channelName?: string | null
    agentName?: string
  } | null
  if (payload?.agentName) return payload.agentName
  return payload?.channelName
    ? `${payload.channelName}'s agent`
    : "The chat's agent"
}

// The channel agent's brief or follow-up in a session it runs, shown as a
// message from it with its own name and creature, beside the coding agent's
// replies (reference/always-on-agents.md §6).
function AgentTaskMessage({ message }: { message: Message }) {
  const { data: auth } = authClient.useSession()
  const { workspaceSlug } = useParams({ strict: false })
  return (
    <ChannelAgentProvider
      workspaceSlug={workspaceSlug}
      channelId={message.channelId}
    >
      <MessageItem
        message={{
          ...message,
          type: "default",
          eventType: null,
          eventPayload: null,
          // Until the channel loads.
          overrideName: agentTaskAuthor(message),
        }}
        showHeader
        wrapContentAroundAvatar
        layout="chat"
        currentUserId={auth?.user.id}
        readOnly
      />
    </ChannelAgentProvider>
  )
}

function TriggerMessage({ message }: { message: Message }) {
  const [expanded, setExpanded] = useState(true)
  const { data: auth } = authClient.useSession()
  const payload = message.eventPayload as TriggerRunPayload | null
  const label = payload?.label ?? "An automation"
  const sources = payload?.sourceMessages ?? []
  const originals = sources.length
    ? sources.map((source) => restoreTriggerMessage(message, source))
    : [
        restoreTriggerMessage(message, {
          content: triggerMessageContent(message.content),
          author: { id: APP_USER_ID, name: label, image: null },
          overrideName: label,
        }),
      ]
  if (
    !originals.some((original) =>
      Boolean(
        original.content?.trim() ||
          original.embeds.length ||
          original.attachments?.length
      )
    )
  ) {
    return <SessionEventRow message={message} />
  }
  return (
    <div className="my-4 rounded-xl border border-border/70 bg-muted/35">
      <div className="relative flex items-center justify-between gap-2 py-2 pr-4">
        <div className="min-w-0">
          <SessionEventRow message={message} />
        </div>
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md text-muted-foreground text-xs outline-none transition-colors after:absolute after:inset-0 after:rounded-xl hover:text-foreground focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
          {expanded ? "Hide" : "View"}
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={cn(
              "size-3.5 transition-transform duration-200 ease-out motion-reduce:transition-none",
              expanded && "rotate-90"
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
        </button>
      </div>
      {expanded && (
        <div className="fade-in-0 animate-in border-border/70 border-t pt-1 pb-3 duration-200 ease-out motion-reduce:animate-none">
          {originals.map((original) => (
            <MessageItem
              key={original.id}
              message={original}
              showHeader
              wrapContentAroundAvatar
              layout="chat"
              currentUserId={auth?.user.id}
              readOnly
            />
          ))}
          {(payload?.omittedMessages ?? 0) > 0 && (
            <p className="px-4 pt-2 text-muted-foreground text-xs">
              {payload?.omittedMessages} additional messages not shown
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// Where one of a chat's agents messaged another
// (reference/agents-and-chats.md, decision 39): a quiet line of its own, not
// a message and not hung under one. It opens the agents' chat at that
// message.
function AgentMessagedLine({ message }: { message: Message }) {
  const { workspaceSlug } = useParams({ strict: false })
  const navigate = useNavigate()
  const agents = useAgentsById(workspaceSlug)
  const payload = message.eventPayload as {
    fromAgentId?: string
    toAgentId?: string
    agentMessageId?: string
    agentIds?: string[]
    senderIds?: string[]
    room?: boolean
    everyone?: boolean
    roomIds?: string[]
  } | null
  // The room is the chat's agents. A line from before it carried them falls
  // back to the agents in the chat now.
  const inChat = useChannelAgentsContext()
  const ids = payload?.agentIds ?? [
    payload?.fromAgentId ?? "",
    payload?.toAgentId ?? "",
  ]
  const senderIds = payload?.senderIds ?? [payload?.fromAgentId ?? ""]
  const involved = ids.flatMap((id) => agents.get(id) ?? [])
  const senders = involved.filter((agent) => senderIds.includes(agent.id))
  const others = involved.filter((agent) => !senderIds.includes(agent.id))
  // One writer posting to the whole room, naming nobody or all agents.
  const toRoom = Boolean(payload?.room) && senders.length === 1
  const room = toRoom
    ? (payload?.roomIds ?? inChat.map((agent) => agent.id))
        .filter((id) => !senderIds.includes(id))
        .flatMap((id) => agents.get(id) ?? [])
    : []
  // An agent since deleted: the line keeps the words it was written with.
  if (
    !workspaceSlug ||
    senders.length === 0 ||
    (!toRoom && involved.length < 2)
  ) {
    return (
      <div className="flex justify-center py-1 text-[13px] text-muted-foreground">
        {message.content}
      </div>
    )
  }
  // Faces sit by their names: "Quill messaged Inky and Rusty", or past one
  // writer "Quill, Inky and Rusty talked". A post to the room shows the
  // faces of the agents in it: "Quill messaged the room", or "all agents".
  const names = (list: typeof involved) =>
    list.map((agent, index) => (
      <span key={agent.id} className="flex items-center gap-1">
        {index > 0 && <span>{index === list.length - 1 ? " and" : ","}</span>}
        <AgentCreature creature={agentCreature(agent)} size={16} still />
        {agent.name}
      </span>
    ))
  return (
    <div className="flex justify-center py-1">
      <button
        type="button"
        title="See what they said"
        onClick={() =>
          void navigate({
            to: "/$workspaceSlug/$channelId",
            params: { workspaceSlug, channelId: message.channelId },
            search: { agents: payload?.agentMessageId ?? "all" },
          })
        }
        className="flex h-7 max-w-full cursor-pointer items-center gap-1.5 truncate rounded-full px-2.5 text-[13px] text-muted-foreground outline-none transition-[background-color,color,transform] duration-150 ease-out hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100"
      >
        {senders.length > 1 ? (
          <>
            {names(involved)}
            <span>talked</span>
          </>
        ) : toRoom ? (
          <>
            {names(senders)}
            <span>
              messaged {payload?.everyone ? "all agents" : "the room"}
            </span>
            <span
              className="flex items-center -space-x-1"
              title={room.map((agent) => agent.name).join(", ")}
            >
              {room.map((agent) => (
                <span
                  key={agent.id}
                  className="flex rounded-full ring-[1.5px] ring-background"
                >
                  <AgentCreature
                    creature={agentCreature(agent)}
                    size={16}
                    still
                  />
                </span>
              ))}
            </span>
          </>
        ) : (
          <>
            {names(senders)}
            <span>messaged</span>
            {names(others)}
          </>
        )}
        <span className="pl-1 text-[11px] text-muted-foreground/70 tabular-nums">
          {new Date(message.createdAt).toLocaleTimeString(undefined, {
            hour: "numeric",
            minute: "2-digit",
          })}
        </span>
      </button>
    </div>
  )
}
