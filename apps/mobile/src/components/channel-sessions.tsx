import DiscordIcon from "@hugeicons/core-free-icons/DiscordIcon"
import GitPullRequestIcon from "@hugeicons/core-free-icons/GitPullRequestIcon"
import MessageMultiple01Icon from "@hugeicons/core-free-icons/MessageMultiple01Icon"
import RepeatIcon from "@hugeicons/core-free-icons/RepeatIcon"
import SourceCodeIcon from "@hugeicons/core-free-icons/SourceCodeIcon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import type {
  ChannelActivity,
  SidebarSession,
  SidebarSessionState,
} from "@repo/realtime-types"
import { useQueryClient } from "@tanstack/react-query"
import { router } from "expo-router"
import * as SecureStore from "expo-secure-store"
import { useThemeColor } from "heroui-native/hooks"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { ActivityIndicator, Alert, Text, View } from "react-native"
import Animated from "react-native-reanimated"
import { LineCounts } from "@/components/code-drawer-parts"
import { confirmArchiveSession } from "@/components/session-sheet"
import { TypewriterText } from "@/components/typewriter-text"
import { triggerHaptic } from "@/components/ui/haptics"
import { PressableRow } from "@/components/ui/pressable-row"
import { useWorkspace } from "@/context/workspace-context"
import {
  agentSessionQueryOptions,
  useUpdateAgentSession,
} from "@/hooks/use-agent-session"
import { chatTime } from "@/hooks/use-chats"
import { LIST_REFLOW, ROW_ENTER, ROW_EXIT } from "@/lib/motion"

// Each channel lists at most this many of your sessions; a "N more" row
// expands the rest in place. Mirrors web's channel-sessions.tsx.
const SESSION_CAP = 3

export const SESSION_STATE_LABELS = {
  needs_you: "Needs you",
  running: "Lor is working",
  unread: "Unread",
} as const

const COLLAPSED_KEY = "lor.collapsed-session-channels"

function readCollapsedIds(): Set<string> {
  try {
    return new Set(JSON.parse(SecureStore.getItem(COLLAPSED_KEY) ?? "[]"))
  } catch {
    return new Set()
  }
}

function storeCollapsedIds(ids: Set<string>) {
  try {
    SecureStore.setItem(COLLAPSED_KEY, JSON.stringify([...ids]))
  } catch {
    // Still applies until the app restarts; persistence is best-effort.
  }
}

// Channels whose session rows are hidden, remembered per device. Starting a
// session in a collapsed channel expands it.
export function useSessionCollapse(activity: ChannelActivity[] | undefined) {
  const [collapsed, setCollapsed] = useState(readCollapsedIds)
  const knownIds = useRef<Map<string, Set<string>> | null>(null)
  useEffect(() => {
    if (!activity) return
    const previous = knownIds.current
    knownIds.current = new Map(
      activity.map((channel) => [
        channel.channelId,
        new Set(channel.sessions.map((session) => session.id)),
      ])
    )
    if (!previous) return
    const grown = activity
      .filter((channel) =>
        channel.sessions.some(
          (session) => !previous.get(channel.channelId)?.has(session.id)
        )
      )
      .map((channel) => channel.channelId)
    setCollapsed((current) => {
      if (!grown.some((channelId) => current.has(channelId))) return current
      const next = new Set(current)
      for (const channelId of grown) next.delete(channelId)
      storeCollapsedIds(next)
      return next
    })
  }, [activity])

  const toggle = (channelId: string) => {
    const next = new Set(collapsed)
    if (next.has(channelId)) next.delete(channelId)
    else next.add(channelId)
    storeCollapsedIds(next)
    setCollapsed(next)
  }
  return { collapsed, toggle }
}

// Strongest state among some sessions, for a collapsed channel or the "N
// more" row: alert, then spinner, then dot.
export function strongestSessionState(
  sessions: SidebarSession[]
): SidebarSessionState | undefined {
  return (["needs_you", "running", "unread"] as const).find((state) =>
    sessions.some((session) => session.state === state)
  )
}

// A session's state: alert (needs you), spinner (running), dot (unread).
// Idle shows nothing.
export function SessionStateIndicator({
  state,
}: {
  state: SidebarSessionState
}) {
  const accent = useThemeColor("accent")
  if (state === "idle") return null
  if (state === "running") {
    return (
      <ActivityIndicator
        accessibilityLabel={SESSION_STATE_LABELS.running}
        color={accent}
        size="small"
        style={{ transform: [{ scale: 0.6 }] }}
      />
    )
  }
  if (state === "unread") {
    return (
      <View
        accessibilityLabel={SESSION_STATE_LABELS.unread}
        className="mx-[5px] size-[7px] rounded-full bg-accent"
      />
    )
  }
  return (
    <View
      accessibilityLabel={SESSION_STATE_LABELS.needs_you}
      className="size-[18px] items-center justify-center rounded-full bg-warning-soft"
    >
      <Text className="text-[11px] font-bold leading-[13px] text-warning-soft-foreground">
        !
      </Text>
    </View>
  )
}

// Opening a session row and its long-press archive.
function useSessionRowActions({
  channelId,
  session,
  onOpen,
}: {
  channelId: string
  session: SidebarSession
  onOpen?: () => void
}) {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const updateSession = useUpdateAgentSession()
  const archive = () => {
    if (!workspace) return
    confirmArchiveSession(session.state === "running", () =>
      updateSession.mutate({
        workspaceId: workspace.id,
        channelId,
        sessionId: session.id,
        archived: true,
      })
    )
  }
  return {
    archive,
    // Warm the session's page during the press, so it opens filled.
    prefetch: () =>
      void queryClient.prefetchQuery(agentSessionQueryOptions(session.id)),
    open: () => {
      onOpen?.()
      router.push({
        pathname: "/session/[sessionId]",
        params: { sessionId: session.id },
      })
    },
    promptArchive: () => {
      triggerHaptic("medium")
      Alert.alert(session.title, undefined, [
        { style: "cancel", text: "Cancel" },
        { style: "destructive", text: "Archive", onPress: archive },
      ])
    },
  }
}

// A session's kind as a mark: a loop's runs, a code session, a chat. The
// same three as web's sidebar.
function sessionKindIcon(session: SidebarSession): IconSvgElement {
  return session.loop
    ? RepeatIcon
    : session.code
      ? SourceCodeIcon
      : MessageMultiple01Icon
}

function sessionRowLabel(session: SidebarSession) {
  const stateLabel =
    session.state === "idle" ? "" : `, ${SESSION_STATE_LABELS[session.state]}`
  const linesLabel =
    session.uncommitted?.additions || session.uncommitted?.deletions
      ? `, ${session.uncommitted.additions} lines added, ${session.uncommitted.deletions} removed`
      : ""
  const pullRequestLabel =
    session.openPullRequest !== null
      ? `, pull request #${session.openPullRequest} open`
      : ""
  return `Open session ${session.title}${linesLabel}${pullRequestLabel}${stateLabel}`
}

export type SessionWhere = { name: string; discord: boolean }

// Sessions under a chat or in Home's own/Active sections, newest first.
export function ChannelSessionRows({
  channelId,
  sessions,
  collapsed,
  hint,
  onOpenSession,
  openedSessionId = null,
  queue = false,
  where,
}: {
  // The Home list's own sessions come from several chats, so it passes each
  // row's channel.
  channelId: string | ((session: SidebarSession) => string)
  sessions: SidebarSession[] | undefined
  collapsed: boolean
  // Under the rows: the sessions_intro hint, on the first channel with any.
  hint?: ReactNode
  onOpenSession?: (sessionId: string) => void
  // The session open on top of the list (useOpenedRow).
  openedSessionId?: string | null
  // Active lists every session, with its location and last activity.
  queue?: boolean
  where?: (session: SidebarSession) => SessionWhere | undefined
}) {
  const [expanded, setExpanded] = useState(false)
  const ordered = useMemo(
    () =>
      [...(sessions ?? [])].sort((a, b) =>
        b.lastActivityAt.localeCompare(a.lastActivityAt)
      ),
    [sessions]
  )
  if (ordered.length === 0) return null
  // Rendered while collapsed too, so the rows animate out.
  const visible = collapsed
    ? []
    : queue || expanded
      ? ordered
      : ordered.slice(0, SESSION_CAP)
  const hidden = expanded ? [] : ordered.slice(SESSION_CAP)
  const rollup = strongestSessionState(hidden)

  return (
    // Siblings of the channel rows, not a box of their own: see ChannelList.
    <>
      {visible.map((session) => (
        <Animated.View
          entering={ROW_ENTER}
          exiting={ROW_EXIT}
          key={session.id}
          layout={LIST_REFLOW}
        >
          <SessionRow
            channelId={
              typeof channelId === "string" ? channelId : channelId(session)
            }
            onOpen={onOpenSession}
            selected={openedSessionId === session.id}
            session={session}
            timed={queue}
            where={where?.(session)}
          />
        </Animated.View>
      ))}
      {!collapsed && !queue && ordered.length > SESSION_CAP ? (
        <Animated.View
          entering={ROW_ENTER}
          exiting={ROW_EXIT}
          layout={LIST_REFLOW}
        >
          <PressableRow
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            className="min-h-10 flex-row items-center gap-two pr-two"
            onPress={() => setExpanded((current) => !current)}
          >
            <SessionGutter />
            <Text
              className="min-w-0 flex-1 text-[14px] text-muted"
              numberOfLines={1}
            >
              {expanded ? "Show less" : `${hidden.length} more`}
            </Text>
            {rollup ? <SessionStateIndicator state={rollup} /> : null}
          </PressableRow>
        </Animated.View>
      ) : null}
      {collapsed || !hint ? null : (
        <Animated.View
          entering={ROW_ENTER}
          exiting={ROW_EXIT}
          layout={LIST_REFLOW}
        >
          {hint}
        </Animated.View>
      )}
    </>
  )
}

// The column under the channel's icon: each session's kind, drawn smaller
// than the channel's own mark so the rows read as its children. The same
// three marks as web's sidebar. As wide as a channel row's padding, icon box
// and gap, so session titles line up with channel names.
function SessionGutter({ icon }: { icon?: IconSvgElement }) {
  const muted = useThemeColor("muted")
  return (
    <View className="w-[36px] items-center justify-center pl-two">
      {icon ? (
        <HugeiconsIcon color={muted} icon={icon} size={14} strokeWidth={2} />
      ) : null}
    </View>
  )
}

function SessionRow({
  channelId,
  onOpen,
  selected,
  session,
  timed,
  where,
}: {
  channelId: string
  onOpen?: (sessionId: string) => void
  selected: boolean
  session: SidebarSession
  timed: boolean
  where?: SessionWhere
}) {
  const actions = useSessionRowActions({
    channelId,
    session,
    onOpen: onOpen ? () => onOpen(session.id) : undefined,
  })
  const emphasized = session.state === "unread" || session.state === "needs_you"
  const muted = useThemeColor("muted")
  const detailed = Boolean(where) || timed
  const contextLabel = [
    where?.name,
    where?.discord ? "in Discord" : null,
    timed ? chatTime(session.lastActivityAt) : null,
  ]
    .filter(Boolean)
    .join(", ")

  return (
    <PressableRow
      accessibilityActions={[{ label: "Archive", name: "archive" }]}
      accessibilityLabel={[sessionRowLabel(session), contextLabel]
        .filter(Boolean)
        .join(", ")}
      accessibilityRole="button"
      className={`flex-row items-center gap-two pr-two ${detailed ? "min-h-14 py-two" : "min-h-10"}`}
      delayLongPress={350}
      onAccessibilityAction={actions.archive}
      onLongPress={actions.promptArchive}
      onPress={actions.open}
      onPressIn={actions.prefetch}
      selected={selected}
    >
      <SessionGutter icon={sessionKindIcon(session)} />
      <View className="min-w-0 flex-1 gap-px">
        <Text
          className={`text-[15px] leading-5 ${
            emphasized ? "font-medium text-foreground" : "text-muted"
          }`}
          numberOfLines={1}
        >
          <TypewriterText animate={!session.titleEdited} text={session.title} />
        </Text>
        {detailed ? (
          <View className="flex-row items-center gap-one">
            {where?.discord ? (
              <HugeiconsIcon color={muted} icon={DiscordIcon} size={12} />
            ) : null}
            {where ? (
              <Text className="shrink text-xs text-muted" numberOfLines={1}>
                {where.name}
              </Text>
            ) : null}
            {where && timed ? (
              <Text className="text-xs text-muted">·</Text>
            ) : null}
            {timed ? (
              <Text
                className="text-xs text-muted"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {chatTime(session.lastActivityAt)}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
      {session.uncommitted ? <LineCounts {...session.uncommitted} /> : null}
      {session.openPullRequest !== null ? (
        <HugeiconsIcon color={muted} icon={GitPullRequestIcon} size={14} />
      ) : null}
      <SessionStateIndicator state={session.state} />
    </PressableRow>
  )
}
