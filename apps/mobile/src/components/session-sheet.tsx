import {
  BottomSheetScrollView,
  BottomSheetTextInput,
} from "@gorhom/bottom-sheet"
import Archive02Icon from "@hugeicons/core-free-icons/Archive02Icon"
import ArchiveRestoreIcon from "@hugeicons/core-free-icons/ArchiveRestoreIcon"
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import BotIcon from "@hugeicons/core-free-icons/BotIcon"
import BrowserIcon from "@hugeicons/core-free-icons/BrowserIcon"
import BubbleChatIcon from "@hugeicons/core-free-icons/BubbleChatIcon"
import ComputerTerminal01Icon from "@hugeicons/core-free-icons/ComputerTerminal01Icon"
import Cursor01Icon from "@hugeicons/core-free-icons/Cursor01Icon"
import GitForkIcon from "@hugeicons/core-free-icons/GitForkIcon"
import HashtagIcon from "@hugeicons/core-free-icons/HashtagIcon"
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon"
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon"
import ViewIcon from "@hugeicons/core-free-icons/ViewIcon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import {
  collectSessionTasks,
  type SessionTask,
  settledTaskStatus,
  taskTitle,
} from "@repo/utils/lor-tasks"
import { useQuery } from "@tanstack/react-query"
import { router } from "expo-router"
import { BottomSheet } from "heroui-native/bottom-sheet"
import { useThemeColor } from "heroui-native/hooks"
import { type ReactNode, useMemo, useState } from "react"
import { Alert, Text, View } from "react-native"
import { KeyboardController } from "react-native-keyboard-controller"
import { FileChip } from "@/components/file-chip"
import { TaskDetail, taskLine } from "@/components/lor-tool-trail"
import { PlanStepList } from "@/components/plan-ui"
import { Button } from "@/components/ui/button"
import { triggerHaptic } from "@/components/ui/haptics"
import { PressableRow } from "@/components/ui/pressable-row"
import { PressableScale } from "@/components/ui/pressable-scale"
import { useWorkspace } from "@/context/workspace-context"
import {
  useAgentSession,
  useUpdateAgentSession,
} from "@/hooks/use-agent-session"
import { usePlanForThread } from "@/hooks/use-plans"
import { api } from "@/lib/api"
import type { AgentSession, Message, SessionFiles } from "@/lib/api-types"
import type { LorToolCall } from "@/lib/lor"
import { fetchMessageLocation, openMessageAt } from "@/lib/message-location"
import { type FileTarget, openFile } from "@/lib/open-file"
import { openSessionBrowser } from "@/lib/session-browser"

type SessionFile = {
  key: string
  name: string
  size: number | null
  target: FileTarget
}

// Archiving a session Lor is working in stops the run, so it asks first.
// Web's archive-session-dialog copy.
export function confirmArchiveSession(
  lorRunning: boolean,
  archive: () => void
) {
  if (!lorRunning) {
    archive()
    return
  }
  Alert.alert(
    "Archive this session?",
    "Lor is still working. Archiving stops it and closes the session for everyone.",
    [
      { style: "cancel", text: "Cancel" },
      { style: "destructive", text: "Archive", onPress: archive },
    ]
  )
}

// Every file the session has (the files API), plus files in loaded messages
// that landed since it was fetched. Messages are walked oldest first, so a
// file Lor rewrote keeps its latest version and moves to the top. Lor's files
// come first, then what people shared. Mirrors web's session-work-panel.
function collectSessionFiles(
  messages: Message[],
  files: SessionFiles | undefined
) {
  const live = new Map<string, SessionFile>()
  const sources = new Map<string, SessionFile>(
    files?.sources.map((file) => [
      file.url,
      {
        key: file.url,
        name: file.filename,
        size: file.size,
        target: { messageId: file.messageId, index: file.index },
      },
    ])
  )
  const oldestFirst = [...messages].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  )
  for (const message of oldestFirst) {
    for (const call of message.lorToolCalls ?? []) {
      for (const file of call.files ?? []) {
        live.delete(file.artifactId)
        live.set(file.artifactId, {
          key: file.artifactId,
          name: file.path,
          size: file.size,
          target: { artifactId: file.artifactId },
        })
      }
    }
    for (const [index, attachment] of (message.attachments ?? []).entries()) {
      if (sources.has(attachment.url)) continue
      sources.set(attachment.url, {
        key: attachment.url,
        name: attachment.filename,
        size: attachment.size,
        target: { messageId: message.id, index },
      })
    }
  }
  const outputs = new Map([...live].reverse())
  for (const file of files?.outputs ?? []) {
    if (outputs.has(file.id)) continue
    outputs.set(file.id, {
      key: file.id,
      name: file.path,
      size: file.size,
      target: { artifactId: file.id },
    })
  }
  return [...outputs.values(), ...sources.values()]
}

// The session screen's "…": its details (the context it started from, plan,
// files) and actions (rename, archive). Web shows the details in the right
// panel and the actions in the session strip.
export function SessionSheet({
  session,
  messages,
  isOpen,
  onOpenChange,
  lorRunning,
  onOpenSetup,
}: {
  session: AgentSession
  // The loaded transcript, for the files Lor made and people attached.
  messages: Message[]
  isOpen: boolean
  onOpenChange: (isOpen: boolean) => void
  lorRunning: boolean
  // A code session: opens its Environment & sandbox sheet.
  onOpenSetup?: () => void
}) {
  const placeholder = useThemeColor("field-placeholder")
  const { workspace } = useWorkspace()
  const updateSession = useUpdateAgentSession()
  const { data: detail } = useAgentSession(session.id)
  const plan = usePlanForThread(session.channelId, session.threadRootId)
  // A code session: repo files are on web's Files tab, and only Lor's own
  // agent makes plans (Claude Code and Codex keep their own task lists).
  const code = session.mode === "code"
  const showPlan = !code || session.harness === "pi"
  const { data: sessionFiles } = useQuery({
    queryKey: ["agent-session-files", session.id],
    enabled: isOpen && !code,
    queryFn: async (): Promise<SessionFiles> => {
      const response = await api.v1.sessions[":sessionId"].files.$get({
        param: { sessionId: session.id },
      })
      if (!response.ok) throw new Error("Couldn't load session files")
      return response.json()
    },
  })
  const [renaming, setRenaming] = useState(false)
  const [title, setTitle] = useState(session.title)
  const archived = session.archivedAt !== null
  const change = {
    workspaceId: session.workspaceId,
    channelId: session.channelId,
    sessionId: session.id,
  }
  const files = useMemo(
    () => collectSessionFiles(messages, sessionFiles),
    [messages, sessionFiles]
  )
  // The subagents Claude Code started and the commands it left running
  // (LOR-137), the ones still working first.
  const tasks = useMemo(() => {
    const all = collectSessionTasks(messages)
    const running = (task: SessionTask<LorToolCall>) =>
      settledTaskStatus(task.call.task, task.live) === "running"
    return [...all.filter(running), ...all.filter((task) => !running(task))]
  }, [messages])
  const steps = plan?.steps ?? []
  const doneCount =
    plan?.status === "completed"
      ? steps.length
      : steps.filter((step) => step.status === "done").length
  const context = detail?.context ?? []
  const newestContext = context.at(-1)
  const source = detail?.source ?? null

  const close = (next: boolean) => {
    if (!next) setRenaming(false)
    onOpenChange(next)
  }
  const saveTitle = () => {
    const next = title.trim()
    close(false)
    if (next && next !== session.title) {
      updateSession.mutate({ ...change, title: next })
    }
  }
  // The messages the session started with, where they were said.
  const openContext = async () => {
    if (!workspace || !newestContext) return
    close(false)
    const location = await fetchMessageLocation(
      workspace.slug,
      newestContext.id
    )
    if (!location) {
      Alert.alert(
        "Couldn't find that conversation",
        "It may have been deleted."
      )
      return
    }
    openMessageAt(location, newestContext.id)
  }

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={close}>
      <BottomSheet.Portal unstable_accessibilityContainerViewIsModal>
        <BottomSheet.Overlay className="bg-neutral-950/50" />
        <BottomSheet.Content
          enableDynamicSizing={false}
          keyboardBehavior="interactive"
          keyboardBlurBehavior="restore"
          // The composer's keyboard would cover the sheet.
          onAnimate={(fromIndex, toIndex) => {
            if (fromIndex !== -1 || toIndex < 0) return
            requestAnimationFrame(() => {
              void KeyboardController.dismiss().catch(() => undefined)
            })
          }}
          snapPoints={["60%", "92%"]}
        >
          <View className="flex-row items-start gap-three px-one pb-four">
            <View className="min-w-0 flex-1 gap-px">
              <BottomSheet.Title numberOfLines={2}>
                {renaming ? "Rename session" : session.title}
              </BottomSheet.Title>
            </View>
            <BottomSheet.Close />
          </View>
          {renaming ? (
            <View className="gap-three px-one pb-six">
              <BottomSheetTextInput
                accessibilityLabel="Session title"
                autoFocus
                className="min-h-12 rounded-lor-sm border border-border bg-surface px-three text-base text-foreground"
                maxLength={200}
                onChangeText={setTitle}
                onSubmitEditing={saveTitle}
                placeholderTextColor={placeholder}
                returnKeyType="done"
                selectTextOnFocus
                value={title}
              />
              <Button isDisabled={!title.trim()} onPress={saveTitle}>
                Save
              </Button>
            </View>
          ) : (
            <BottomSheetScrollView
              contentContainerStyle={{ gap: 24, paddingBottom: 40 }}
              showsVerticalScrollIndicator={false}
            >
              {source ? (
                <Section title="Context">
                  <SourceRow
                    forked={session.forkedFromMessageId !== null}
                    onPress={() => {
                      close(false)
                      router.push({
                        pathname: "/session/[sessionId]",
                        params: session.forkedFromMessageId
                          ? {
                              sessionId: source.id,
                              focusMessageId: session.forkedFromMessageId,
                            }
                          : { sessionId: source.id },
                      })
                    }}
                    title={source.title}
                  />
                </Section>
              ) : newestContext ? (
                <Section title="Context">
                  <ContextRow
                    channelName={detail?.channel.name ?? "channel"}
                    count={context.length}
                    onPress={() => void openContext()}
                  />
                </Section>
              ) : null}
              {showPlan ? (
                <Section
                  meta={
                    steps.length > 0
                      ? `${doneCount}/${steps.length}`
                      : undefined
                  }
                  title="Plan"
                >
                  {steps.length > 0 ? (
                    <PlanStepList items={steps} />
                  ) : (
                    <Empty>No plan yet</Empty>
                  )}
                </Section>
              ) : null}
              {tasks.length > 0 ? (
                <Section meta={String(tasks.length)} title="Agents">
                  <View className="gap-two">
                    {tasks.map((task) => (
                      <AgentTaskCard key={task.call.toolCallId} task={task} />
                    ))}
                  </View>
                </Section>
              ) : null}
              {code && !archived ? (
                <Section title="Preview">
                  <View className="gap-two">
                    <ActionRow
                      detail="See the app as Lor uses it"
                      icon={BrowserIcon}
                      label="Watch the preview"
                      onPress={() => {
                        close(false)
                        void openSessionBrowser(session.id, false)
                      }}
                    />
                    <ActionRow
                      detail="Lor waits until you close it"
                      icon={Cursor01Icon}
                      label="Use the preview"
                      onPress={() => {
                        triggerHaptic("soft")
                        close(false)
                        void openSessionBrowser(session.id, true)
                      }}
                    />
                  </View>
                </Section>
              ) : null}
              {code && !archived && onOpenSetup ? (
                <Section title="Sandbox">
                  <ActionRow
                    detail="The env files and memory this session runs with"
                    icon={Settings02Icon}
                    label="Environment & sandbox"
                    onPress={() => {
                      close(false)
                      onOpenSetup()
                    }}
                  />
                </Section>
              ) : null}
              {code ? null : (
                <Section
                  meta={files.length > 0 ? String(files.length) : undefined}
                  title="Files"
                >
                  {files.length > 0 ? (
                    <View className="gap-one">
                      {files.map((file) => (
                        <FileChip
                          key={file.key}
                          name={file.name}
                          onPress={() => {
                            close(false)
                            openFile(file.target)
                          }}
                          size={file.size}
                        />
                      ))}
                    </View>
                  ) : (
                    <Empty>No files yet</Empty>
                  )}
                </Section>
              )}
              <View className="gap-two border-t border-separator px-one pt-five">
                {archived ? null : (
                  <ActionRow
                    detail="Your title replaces Lor's"
                    icon={PencilEdit02Icon}
                    label="Rename"
                    onPress={() => {
                      setTitle(session.title)
                      setRenaming(true)
                    }}
                  />
                )}
                <ActionRow
                  detail={
                    archived
                      ? "Back under the channel for its subscribers"
                      : "Leaves everyone's Channels tab"
                  }
                  icon={archived ? ArchiveRestoreIcon : Archive02Icon}
                  label={archived ? "Unarchive" : "Archive"}
                  onPress={() => {
                    triggerHaptic("soft")
                    close(false)
                    if (archived) {
                      updateSession.mutate({ ...change, archived: false })
                      return
                    }
                    confirmArchiveSession(lorRunning, () => {
                      updateSession.mutate({ ...change, archived: true })
                      // Nothing left to do here; back to where you came from.
                      if (router.canGoBack()) router.back()
                    })
                  }}
                />
              </View>
            </BottomSheetScrollView>
          )}
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  )
}

function Section({
  title,
  meta,
  children,
}: {
  title: string
  meta?: string
  children: ReactNode
}) {
  return (
    <View className="gap-two px-one">
      <Text className="text-xs font-medium text-muted">
        {title}
        {meta ? <Text className="text-muted opacity-70"> {meta}</Text> : null}
      </Text>
      {children}
    </View>
  )
}

const TASK_ICON = {
  agent: BotIcon,
  command: ComputerTerminal01Icon,
  monitor: ViewIcon,
} as const

// A subagent or background task in the session's Agents list: its state,
// opening to its own steps as it takes them, then what it reported back.
// Web's Agents tab (session-agents-panel.tsx).
function AgentTaskCard({ task }: { task: SessionTask<LorToolCall> }) {
  const muted = useThemeColor("muted")
  const [open, setOpen] = useState(false)
  const { call, steps, live } = task
  const running = settledTaskStatus(call.task, live) === "running"
  const latest = steps.at(-1)
  return (
    <View className="rounded-lor-sm bg-surface-secondary">
      <PressableRow
        highlightClassName="rounded-lor-sm bg-surface-tertiary"
        accessibilityLabel={taskTitle(call)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="min-h-14 flex-row items-center gap-three px-three py-two"
        onPress={() => setOpen((current) => !current)}
      >
        <HugeiconsIcon
          color={muted}
          icon={TASK_ICON[call.task.kind]}
          size={16}
        />
        <View className="min-w-0 flex-1 gap-px">
          <Text className="text-sm text-foreground" numberOfLines={1}>
            {taskTitle(call)}
          </Text>
          <Text className="text-xs text-muted" numberOfLines={1}>
            {taskLine(call, steps.length, live)}
          </Text>
          {!open && running && latest ? (
            <Text
              className="text-[11px] text-muted opacity-70"
              numberOfLines={1}
            >
              {latest.label}
            </Text>
          ) : null}
        </View>
        <HugeiconsIcon
          color={muted}
          icon={ArrowRight01Icon}
          size={13}
          style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}
        />
      </PressableRow>
      {open ? (
        <View className="border-t border-border px-three py-two">
          <TaskDetail live={live} steps={steps} toolCall={call} />
        </View>
      ) : null}
    </View>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <Text className="text-sm text-muted opacity-70">{children}</Text>
}

// A link to where the session's background was said, rather than a copy.
function ContextRow({
  channelName,
  count,
  onPress,
}: {
  channelName: string
  count: number
  onPress: () => void
}) {
  const muted = useThemeColor("muted")
  return (
    <PressableScale
      feedback="dim"
      accessibilityHint="Opens the messages the session started from"
      accessibilityRole="link"
      className="min-h-9 flex-row items-center gap-one self-start rounded-lor-sm"
      onPress={onPress}
    >
      <HugeiconsIcon color={muted} icon={HashtagIcon} size={14} />
      <Text className="text-sm text-foreground">{channelName}</Text>
      <Text className="text-xs text-muted">
        {count} {count === 1 ? "message" : "messages"}
      </Text>
    </PressableScale>
  )
}

// "Continue in Code" or a fork: the session this one comes from.
function SourceRow({
  title,
  forked,
  onPress,
}: {
  title: string
  forked: boolean
  onPress: () => void
}) {
  const muted = useThemeColor("muted")
  return (
    <PressableScale
      feedback="dim"
      accessibilityRole="link"
      className="min-h-9 flex-row items-center gap-one self-start rounded-lor-sm"
      onPress={onPress}
    >
      <HugeiconsIcon
        color={muted}
        icon={forked ? GitForkIcon : BubbleChatIcon}
        size={14}
      />
      <Text className="text-xs text-muted">
        {forked ? "Forked from" : "Continued from"}
      </Text>
      <Text className="shrink text-sm text-foreground" numberOfLines={1}>
        {title}
      </Text>
    </PressableScale>
  )
}

function ActionRow({
  detail,
  icon,
  label,
  onPress,
}: {
  detail: string
  icon: IconSvgElement
  label: string
  onPress: () => void
}) {
  const foreground = useThemeColor("foreground")
  return (
    <PressableRow
      highlightClassName="rounded-lor-sm bg-surface-tertiary"
      accessibilityLabel={label}
      accessibilityRole="button"
      className="min-h-14 flex-row items-center gap-three rounded-lor-sm bg-surface-secondary px-three py-three"
      onPress={onPress}
    >
      <View className="size-9 items-center justify-center rounded-lor-sm bg-surface-tertiary">
        <HugeiconsIcon color={foreground} icon={icon} size={19} />
      </View>
      <View className="min-w-0 flex-1 gap-px">
        <Text className="text-[15px] font-semibold text-foreground">
          {label}
        </Text>
        <Text className="text-xs leading-4 text-muted" numberOfLines={1}>
          {detail}
        </Text>
      </View>
    </PressableRow>
  )
}
