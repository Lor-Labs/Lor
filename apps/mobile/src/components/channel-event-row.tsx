import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import ArrowUp02Icon from "@hugeicons/core-free-icons/ArrowUp02Icon"
import CancelCircleIcon from "@hugeicons/core-free-icons/CancelCircleIcon"
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon"
import Comment01Icon from "@hugeicons/core-free-icons/Comment01Icon"
import GitCommitIcon from "@hugeicons/core-free-icons/GitCommitIcon"
import GitForkIcon from "@hugeicons/core-free-icons/GitForkIcon"
import GitMergeIcon from "@hugeicons/core-free-icons/GitMergeIcon"
import GitPullRequestIcon from "@hugeicons/core-free-icons/GitPullRequestIcon"
import Infinity01Icon from "@hugeicons/core-free-icons/Infinity01Icon"
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon"
import SourceCodeIcon from "@hugeicons/core-free-icons/SourceCodeIcon"
import Undo02Icon from "@hugeicons/core-free-icons/Undo02Icon"
import ZapIcon from "@hugeicons/core-free-icons/ZapIcon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import { APP_USER_ID } from "@repo/db/constants"
import type { TriggerRunPayload } from "@repo/db/schema"
import {
  restoreTriggerMessage,
  triggerMessageContent,
} from "@repo/utils/trigger-message"
import { router } from "expo-router"
import { useThemeColor } from "heroui-native/hooks"
import { type ReactNode, useState } from "react"
import { Linking, Pressable, Text, View } from "react-native"
import { AgentCreature } from "@/components/agent-creature"
import { MessageRow } from "@/components/message-row"
import { isReviewedEvent, ReviewCard } from "@/components/review-card"
import { useWorkspace } from "@/context/workspace-context"
import { useAgentSession } from "@/hooks/use-agent-session"
import { agentCreature, useAgentsById } from "@/hooks/use-agents"
import { useSessionChannelAgent } from "@/hooks/use-session-agent"
import type { Message } from "@/lib/api-types"

// Channel events ("Jacob created this channel", "Alice was added") — compact
// iconless system rows mirroring web's ChannelEventRow. See
// reference/channel-events.md; keep copy in sync with the web renderer.
// In a session ("document" layout) they carry the event's icon, like web's
// SessionEventRow.

type CreatedPayload = { via?: "proposal"; originChannelName?: string }
type RenamedPayload = { from: string; to: string }
type AddedPayload = { userIds: string[] }
type RemovedPayload = { userId: string }
type LoopPayload = {
  loopId: string
  loopName: string
  reason?: "failures" | "out_of_credits" | "agent_left"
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
type SessionChecksPayload = {
  repoFullName: string
  pullRequestNumber: number
  pullRequestUrl: string
  headSha: string
  outcome: "failed" | "passed"
  total: number
  failed: { name: string; url: string | null }[]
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
  return <Text className="font-semibold text-muted">{children}</Text>
}

// Another session by its current title (renames and Lor's generated title
// show); a tap opens it.
function SessionTitleLink({
  sessionId,
  fallback,
}: {
  sessionId: string
  fallback: string
}) {
  const { data } = useAgentSession(sessionId)
  return (
    <Text
      accessibilityRole="link"
      className="font-semibold text-muted underline"
      onPress={() =>
        router.push({
          pathname: "/session/[sessionId]",
          params: { sessionId },
        })
      }
      suppressHighlighting
    >
      {data?.session.title ?? fallback}
    </Text>
  )
}

function ShortSha({ sha, href }: { sha: string; href?: string }) {
  return (
    <Text
      accessibilityRole={href ? "link" : undefined}
      className={`font-mono text-xs text-muted ${href ? "underline" : ""}`}
      onPress={href ? () => void Linking.openURL(href) : undefined}
      suppressHighlighting
    >
      {sha.slice(0, 7)}
    </Text>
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
    <Name key={id}>{resolveUserName?.(id) ?? "a teammate"}</Name>
  ))
}

function eventText(
  message: Message,
  resolveUserName?: ResolveUserName
): ReactNode {
  const actor = <Name>{message.author.name}</Name>
  const payload = message.eventPayload
  // A commit, push or pull request an agent made as the person (LOR-201):
  // "Claude Code pushed … as Jacob".
  const doneBy = (agentName: string | undefined) =>
    agentName ? <Name>{agentName}</Name> : actor
  const doneAs = (p: { agentName?: string; asLor?: boolean }) =>
    p.agentName ? <> as {p.asLor ? <Name>Lor</Name> : actor}</> : null

  switch (message.eventType) {
    case "channel_created": {
      const p = (payload ?? {}) as CreatedPayload
      if (p.via === "proposal") {
        return (
          <>
            {actor} created this channel from an approved change proposal
            {p.originChannelName ? ` in #${p.originChannelName}` : null}
          </>
        )
      }
      return <>{actor} created this channel</>
    }
    case "channel_renamed": {
      if (!payload) break
      const p = payload as RenamedPayload
      return (
        <>
          {actor} renamed the channel from <Name>#{p.from}</Name> to{" "}
          <Name>#{p.to}</Name>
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
      return <>{actor} left the channel</>
    case "loop_created": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          {actor} created the loop <Name>{p.loopName}</Name>
        </>
      )
    }
    case "loop_paused": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          The loop <Name>{p.loopName}</Name> was paused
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
          {actor} completed the loop <Name>{p.loopName}</Name>
        </>
      )
    }
    case "loop_run": {
      if (!payload) break
      const p = payload as LoopPayload
      return (
        <>
          The loop <Name>{p.loopName}</Name> ran on schedule
        </>
      )
    }
    case "agent_session_started": {
      if (!payload) break
      const p = payload as AgentSessionStartedPayload
      return (
        <>
          {actor} started the code session{" "}
          <SessionTitleLink fallback={p.title} sessionId={p.sessionId} />
          {p.repoFullName ? ` on ${p.repoFullName}` : null}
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
            fallback={`a code session${p.repoFullName ? ` on ${p.repoFullName}` : ""}`}
            sessionId={p.sessionId}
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
          {doneAs(p)}: {p.subject} <ShortSha sha={p.sha} />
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
          <ShortSha
            href={`https://github.com/${p.repoFullName}/commit/${p.headSha}`}
            sha={p.headSha}
          />
        </>
      )
    }
    // Someone without a linked GitHub account reads as their GitHub login.
    case "session_pr_opened":
    case "session_pr_merged": {
      if (!payload) break
      const p = payload as SessionPullRequestPayload
      return (
        <>
          {message.authorId === APP_USER_ID ? (
            <Name>{p.githubLogin}</Name>
          ) : (
            doneBy(p.agentName)
          )}{" "}
          {message.eventType === "session_pr_merged" ? "merged" : "opened"}{" "}
          <Text
            accessibilityRole="link"
            className="font-semibold text-muted underline"
            onPress={() => void Linking.openURL(p.pullRequestUrl)}
            suppressHighlighting
          >
            #{p.pullRequestNumber} {p.title}
          </Text>{" "}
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
          {actor} allowed agents to push, open and merge pull requests and
          comment as <Name>@{p.login}</Name>
        </>
      )
    }
    case "plan_access_allowed": {
      if (!payload) break
      const p = payload as {
        agentName: string
        provider: "claude" | "chatgpt"
      }
      return (
        <>
          {actor} allowed <Name>{p.agentName}</Name> to run code sessions on
          their {p.provider === "claude" ? "Claude Code" : "Codex"} plan
        </>
      )
    }
    case "github_commented": {
      if (!payload) break
      const p = payload as GithubCommentedPayload
      return (
        <>
          {doneBy(p.agentName)} commented on{" "}
          <Text
            accessibilityRole="link"
            className="font-semibold text-muted underline"
            onPress={() => void Linking.openURL(p.url)}
            suppressHighlighting
          >
            {p.repoFullName}#{p.number}
          </Text>
          {doneAs(p)}
        </>
      )
    }
    // The full card (Fix with Lor) is web only for now.
    case "session_checks": {
      if (!payload) break
      const p = payload as SessionChecksPayload
      return (
        <>
          {p.outcome === "failed"
            ? `Checks failed (${p.failed.map((check) => check.name).join(", ")}) on `
            : `All ${p.total} checks passed on `}
          <Text
            accessibilityRole="link"
            className="font-semibold text-muted underline"
            onPress={() => void Linking.openURL(p.pullRequestUrl)}
            suppressHighlighting
          >
            #{p.pullRequestNumber}
          </Text>{" "}
          <ShortSha
            href={`https://github.com/${p.repoFullName}/commit/${p.headSha}`}
            sha={p.headSha}
          />
        </>
      )
    }
    case "session_forked": {
      if (!payload) break
      const p = payload as SessionForkedPayload
      return (
        <>
          {actor} forked this session into{" "}
          <SessionTitleLink fallback="a new session" sessionId={p.sessionId} />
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
    // A session folds the turns after it under the "Previous history" row
    // (thread-message-list.tsx); this line shows only outside one.
    case "session_rewound":
      return <>{actor} rewound to here</>
    // The channel agent's brief to a session it runs.
    case "agent_task": {
      const p = payload as {
        channelName?: string | null
        agentName?: string
      } | null
      return (
        <>
          <Name>
            {p?.agentName ??
              (p?.channelName
                ? `#${p.channelName}'s agent`
                : "The channel's agent")}
          </Name>
          : {message.content}
        </>
      )
    }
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

function groupText(
  events: Message[],
  resolveUserName?: ResolveUserName
): ReactNode {
  const kind = events[0]?.eventType
  const sameActor = new Set(events.map((e) => e.authorId)).size === 1
  const actor = <Name>{events[0]?.author.name}</Name>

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
  const names = joinNodes(
    events.map((e) => <Name key={e.id}>{e.author.name}</Name>)
  )
  return <>{names} left the channel</>
}

// Only membership churn collapses — keep in sync with web's message-list pass.
export function isCollapsibleChannelEvent(message: Message): boolean {
  return (
    message.type === "event" &&
    (message.eventType === "member_added" ||
      message.eventType === "member_removed" ||
      message.eventType === "member_left")
  )
}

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
  session_checks: CancelCircleIcon,
  session_setup_changed: Settings02Icon,
  github_access_allowed: CheckmarkCircle02Icon,
  plan_access_allowed: CheckmarkCircle02Icon,
  github_commented: Comment01Icon,
  loop_run: Infinity01Icon,
  trigger_run: ZapIcon,
}

// One event in a session's transcript: its icon, then the sentence, on the
// messages' content axis (a session's gutter is narrower than chat's).
function SessionEventRow({
  message,
  icon,
  resolveUserName,
}: {
  message: Message
  icon: IconSvgElement
  resolveUserName?: ResolveUserName
}) {
  const muted = useThemeColor("muted")
  return (
    <View className="mt-one flex-row items-start gap-three px-four py-one">
      <View className="w-7" />
      <View className="min-w-0 flex-1 flex-row gap-two">
        <View className="pt-[2px]">
          <HugeiconsIcon color={muted} icon={icon} size={13} strokeWidth={2} />
        </View>
        <Text className="min-w-0 flex-1 text-xs text-muted">
          {eventText(message, resolveUserName)}
        </Text>
      </View>
    </View>
  )
}

// The channel agent's brief or follow-up in a session it runs, shown as a
// message from it under its own name and face, beside the coding agent's
// replies (reference/always-on-agents.md §6). Mirrors web.
function AgentTaskMessage({ message }: { message: Message }) {
  const channelAgent = useSessionChannelAgent()
  const { workspace } = useWorkspace()
  const agentsById = useAgentsById(workspace?.slug)
  const payload = message.eventPayload as {
    channelName?: string | null
    agentId?: string
    agentName?: string
  } | null
  // An agent brought into the session writes as itself (decision 57); one
  // not loaded (or since deleted) goes by its saved name, with no face.
  const joined = payload?.agentId ? agentsById.get(payload.agentId) : undefined
  const agent = payload?.agentId
    ? joined
      ? { name: joined.name, creature: agentCreature(joined) }
      : payload.agentName
        ? { name: payload.agentName, creature: null }
        : null
    : channelAgent
  const name =
    agent?.name ??
    (payload?.channelName
      ? `#${payload.channelName}'s agent`
      : "The channel's agent")
  return (
    <View className="mt-three flex-row gap-three px-four">
      <View className="w-7 pt-px">
        {agent?.creature ? (
          <AgentCreature creature={agent.creature} size={28} still />
        ) : null}
      </View>
      <View className="min-w-0 flex-1 gap-[2px]">
        <Text className="text-sm font-semibold text-foreground">{name}</Text>
        <Text className="text-[15px] leading-[22px] text-foreground" selectable>
          {message.content}
        </Text>
      </View>
    </View>
  )
}

export function ChannelEventRow({
  events,
  resolveUserName,
  layout = "chat",
}: {
  events: Message[]
  resolveUserName?: ResolveUserName
  layout?: "chat" | "document"
}) {
  const [expanded, setExpanded] = useState(false)
  const first = events[0]
  if (!first) return null

  if (first.eventType === "trigger_run" && events.length === 1) {
    return <TriggerMessage message={first} />
  }
  if (first.eventType === "agent_task" && events.length === 1) {
    return <AgentTaskMessage message={first} />
  }

  if (layout === "document" && events.length === 1 && isReviewedEvent(first)) {
    return <ReviewCard message={first} />
  }
  const passedChecks =
    first.eventType === "session_checks" &&
    (first.eventPayload as { outcome?: string } | null)?.outcome === "passed"
  const sessionIcon = passedChecks
    ? CheckmarkCircle02Icon
    : first.eventType
      ? SESSION_EVENT_ICONS[first.eventType]
      : undefined
  if (layout === "document" && sessionIcon && events.length === 1) {
    return (
      <SessionEventRow
        icon={sessionIcon}
        message={first}
        resolveUserName={resolveUserName}
      />
    )
  }

  const collapsed = events.length > 1 && !expanded
  const rows = collapsed ? [events] : events.map((event) => [event])

  return (
    <View>
      {rows.map((row) => {
        const message = row[0]
        if (!message) return null
        const text =
          row.length > 1
            ? groupText(row, resolveUserName)
            : eventText(message, resolveUserName)
        return (
          <View
            className="my-two flex-row items-center gap-three px-four py-one"
            key={message.id}
          >
            {/* Empty gutter keeps the text on the message-content axis. */}
            <View className="min-w-10" />
            <Text className="min-w-0 flex-1 text-xs text-muted">
              {text}
              {collapsed ? (
                <Text
                  className="text-xs text-muted underline"
                  onPress={() => setExpanded(true)}
                  suppressHighlighting
                >
                  {"  show each"}
                </Text>
              ) : null}
            </Text>
          </View>
        )
      })}
    </View>
  )
}

function TriggerMessage({ message }: { message: Message }) {
  const [expanded, setExpanded] = useState(true)
  const muted = useThemeColor("muted")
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
    return <SessionEventRow icon={ZapIcon} message={message} />
  }
  return (
    <View className="my-four rounded-xl border border-border bg-surface-secondary">
      <Pressable
        onPress={() => setExpanded(!expanded)}
        accessibilityRole="button"
        accessibilityLabel={
          expanded ? "Hide automation messages" : "View automation messages"
        }
        accessibilityState={{ expanded }}
        className="min-h-11 flex-row items-center gap-two py-two pr-four"
      >
        <View className="min-w-0 flex-1">
          <SessionEventRow icon={ZapIcon} message={message} />
        </View>
        <View className="flex-row items-center gap-one">
          <Text className="text-xs text-muted">
            {expanded ? "Hide" : "View"}
          </Text>
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            color={muted}
            size={14}
            strokeWidth={2}
            style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}
          />
        </View>
      </Pressable>
      {expanded ? (
        <View className="border-t border-border pt-one pb-three">
          {originals.map((original) => (
            <MessageRow
              key={original.id}
              message={original}
              showHeader
              layout="chat"
            />
          ))}
          {(payload?.omittedMessages ?? 0) > 0 ? (
            <Text className="px-four pt-two text-xs text-muted">
              {payload?.omittedMessages} additional messages not shown
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
