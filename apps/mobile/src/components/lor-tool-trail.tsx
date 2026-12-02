import { BottomSheetScrollView } from "@gorhom/bottom-sheet"
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import BookOpen01Icon from "@hugeicons/core-free-icons/BookOpen01Icon"
import BotIcon from "@hugeicons/core-free-icons/BotIcon"
import BrowserIcon from "@hugeicons/core-free-icons/BrowserIcon"
import Download01Icon from "@hugeicons/core-free-icons/Download01Icon"
import ExternalLinkIcon from "@hugeicons/core-free-icons/ExternalLinkIcon"
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon"
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon"
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon"
import TerminalIcon from "@hugeicons/core-free-icons/TerminalIcon"
import Wrench01Icon from "@hugeicons/core-free-icons/Wrench01Icon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import { browserStep } from "@repo/utils/browser-step"
import {
  settledTaskStatus,
  taskMeta,
  taskStatusLabel,
  taskTitle,
} from "@repo/utils/lor-tasks"
import { BottomSheet } from "heroui-native/bottom-sheet"
import { useThemeColor } from "heroui-native/hooks"
import { type ReactNode, useState } from "react"
import { Image, ScrollView, Text, View } from "react-native"
import {
  ConnectorIcon,
  connectorForTool,
  connectorForUrl,
} from "@/components/connector-icon"
import { FileTypeIcon } from "@/components/file-type-icon"
import { MessageContent } from "@/components/message-content"
import { PressableRow } from "@/components/ui/pressable-row"
import { PressableScale } from "@/components/ui/pressable-scale"
import { API_URL } from "@/lib/auth-client"
import type { LorToolCall } from "@/lib/lor"
import { SCROLL_PRESS_DELAY_MS } from "@/lib/motion"
import { openFile } from "@/lib/open-file"
import { openExternalUrl } from "@/lib/open-url"

function builtinToolIcon(toolName: string): IconSvgElement {
  switch (toolName) {
    case "search_sources":
    case "search_messages":
    case "grep":
    case "find":
    case "glob":
      return Search01Icon
    case "search_web":
    case "fetch_web":
    // Claude Code's own web tools.
    case "webSearch":
    case "WebFetch":
      return Globe02Icon
    case "fetch_source":
    case "export_tool_result":
      return Download01Icon
    case "ls":
    case "read":
    case "view_image":
    case "memory_ls":
    case "memory_read":
      return BookOpen01Icon
    case "bash":
      return TerminalIcon
    case "write":
    case "edit":
    case "NotebookEdit":
    // Codex's patches, one per file.
    case "fileChange":
    case "share_file":
    case "memory_write":
    case "memory_edit":
    case "memory_link":
      return PencilEdit02Icon
    default:
      return Wrench01Icon
  }
}

// What a tool's glyph shows: its connector's mark, or a built-in action
// glyph. Tools of one kind share it.
export function toolKind(toolName: string) {
  return connectorForTool(toolName) ?? builtinToolIcon(toolName)
}

export function ToolGlyph({
  toolName,
  color,
  size = 14,
}: {
  toolName: string
  color: string
  size?: number
}) {
  const connector = connectorForTool(toolName)
  if (connector) {
    return <ConnectorIcon color={color} connector={connector} size={size} />
  }
  return (
    <HugeiconsIcon color={color} icon={builtinToolIcon(toolName)} size={size} />
  )
}

// Web results carry a favicon marker — load the icon through the API's
// /v1/favicon proxy by the result url's hostname (never the third-party
// favicon url directly); fall back to the connector/external-link glyph when
// the url is missing/unparseable or the proxy has no icon.
function ItemGlyph({
  item,
  color,
}: {
  item: { url?: string; favicon?: string }
  color: string
}) {
  const [failed, setFailed] = useState(false)
  let host: string | null = null
  if (item.favicon && item.url && !failed) {
    try {
      host = new URL(item.url).hostname
    } catch {
      host = null
    }
  }
  if (host) {
    return (
      <Image
        onError={() => setFailed(true)}
        source={{ uri: `${API_URL}/v1/favicon/${encodeURIComponent(host)}` }}
        style={{ width: 16, height: 16, borderRadius: 3 }}
      />
    )
  }
  const connector = connectorForUrl(item.url)
  if (connector) {
    return <ConnectorIcon color={color} connector={connector} size={16} />
  }
  return <HugeiconsIcon color={color} icon={ExternalLinkIcon} size={16} />
}

// A monitor's result is its task's notice: the call itself returned at once.
function resultSummary(toolCall: LorToolCall) {
  if (
    toolCall.task &&
    toolCall.task.status !== "running" &&
    toolCall.task.summary
  ) {
    return toolCall.task.summary
  }
  return toolCall.detail?.summary ?? toolCall.task?.summary
}

function hasDetail(toolCall: LorToolCall) {
  return Boolean(
    resultSummary(toolCall) || (toolCall.detail?.items?.length ?? 0) > 0
  )
}

type DeliveredFile = NonNullable<LorToolCall["files"]>[number]
type FileDiff = NonNullable<LorToolCall["diff"]>
type LorToolTask = NonNullable<LorToolCall["task"]>

// Pi labels read "<Verb> <target>" (piToolLabel); the target shows in mono
// so the verb scans. Mirrors web.
const TARGET_TOOLS = new Set(["read", "write", "edit", "ls", "bash"])
// Pi's sandbox tools as Lor calls them directly (find is exposed as glob).
const SANDBOX_TOOLS = new Set([
  "bash",
  "read",
  "write",
  "edit",
  "grep",
  "glob",
  "ls",
])
// A bash label is "Ran <command>"; Lor's `lor-browser` commands read as
// browser steps instead. Mirrors web.
function splitLabel(toolCall: LorToolCall) {
  const space = toolCall.label.indexOf(" ")
  if (!TARGET_TOOLS.has(toolCall.toolName) || space < 0) {
    return { verb: toolCall.label, target: null, browser: false }
  }
  const target = toolCall.label.slice(space + 1)
  const step = toolCall.toolName === "bash" ? browserStep(target) : null
  if (step) return { ...step, browser: true }
  return { verb: toolCall.label.slice(0, space), target, browser: false }
}

function displayLabel(toolCall: LorToolCall) {
  const { verb, target } = splitLabel(toolCall)
  return target ? `${verb} ${target}` : verb
}

// A sandbox call that wrote one of the files the turn shared (shared paths
// are relative to the work folder).
function deliveredFile(path: string | null, delivered: DeliveredFile[]) {
  if (!path) return undefined
  return delivered.find(
    (file) => path === file.path || path.endsWith(`/${file.path}`)
  )
}

export function diffLineClass(line: string) {
  if (
    line.startsWith("+++") ||
    line.startsWith("---") ||
    line.startsWith("@@")
  ) {
    return "text-muted opacity-60"
  }
  if (line.startsWith("+")) return "bg-success-soft text-success"
  if (line.startsWith("-")) return "bg-danger-soft text-danger"
  return "text-muted"
}

function DiffCounts({ diff }: { diff: FileDiff }) {
  return (
    <Text className="text-[11px] tabular-nums">
      <Text className="text-success">+{diff.additions}</Text>
      {diff.deletions > 0 ? (
        <Text className="text-danger"> −{diff.deletions}</Text>
      ) : null}
    </Text>
  )
}

// The state of a subagent, background command or monitor (LOR-137). A reply
// that has settled cannot have running work, so `live` is whether it still
// streams. Mirrors web's TaskStatus.
export function TaskState({
  task,
  live,
}: {
  task: LorToolTask
  live: boolean
}) {
  const status = settledTaskStatus(task, live)
  const label =
    status === "running" && task.background && task.kind !== "agent"
      ? "In background"
      : taskStatusLabel({ kind: task.kind, status })
  return (
    <View
      className={`rounded-lor-sm px-one ${
        status === "failed"
          ? "bg-danger-soft"
          : status === "running"
            ? "bg-accent-soft"
            : "bg-surface-secondary"
      }`}
    >
      <Text
        className={`text-[11px] ${
          status === "failed"
            ? "font-semibold text-danger"
            : status === "running"
              ? "text-accent"
              : "text-muted"
        }`}
      >
        {label}
      </Text>
    </View>
  )
}

// How a step ended: its task's state when it started one, else its own.
function StepState({
  toolCall,
  live,
}: {
  toolCall: LorToolCall
  live: boolean
}) {
  if (toolCall.task) return <TaskState live={live} task={toolCall.task} />
  if (toolCall.status === "error") {
    return (
      <View className="rounded-lor-sm bg-danger-soft px-one">
        <Text className="text-[11px] font-semibold text-danger">Failed</Text>
      </View>
    )
  }
  if (toolCall.status === "stopped") {
    return (
      <View className="rounded-lor-sm bg-surface-secondary px-one">
        <Text className="text-[11px] text-muted">Stopped</Text>
      </View>
    )
  }
  return null
}

// A step's opened diff or output. In a bottom sheet it grows with the
// sheet's own scroll (`capped` false): a scroll view inside one fights it.
function OutputBox({
  capped,
  children,
}: {
  capped: boolean
  children: ReactNode
}) {
  const className =
    "mb-one ml-five rounded-lor-sm border border-border bg-surface-secondary"
  return capped ? (
    <ScrollView
      className={className}
      nestedScrollEnabled
      style={{ maxHeight: 256 }}
    >
      {children}
    </ScrollView>
  ) : (
    <View className={className}>{children}</View>
  )
}

// One sandbox call, flat: verb, target (or a chip for a file the turn
// shared, which opens it), diff counts. Tapping the row opens its diff or
// output. Mirrors web's SandboxRow.
function SandboxRow({
  toolCall,
  delivered,
  live = false,
  capped = true,
}: {
  toolCall: LorToolCall
  delivered: DeliveredFile[]
  live?: boolean
  capped?: boolean
}) {
  const muted = useThemeColor("muted")
  const [open, setOpen] = useState(false)
  const { verb, target, browser } = splitLabel(toolCall)
  const diff = toolCall.diff
  const file = deliveredFile(diff?.path ?? target, delivered)
  // A background command's result is its notice ("completed (exit code 0)").
  const output = resultSummary(toolCall)
  const expandable = Boolean(diff?.patch || output)

  return (
    <View>
      <PressableScale
        feedback="dim"
        unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
        accessibilityLabel={displayLabel(toolCall)}
        accessibilityRole={expandable ? "button" : undefined}
        accessibilityState={expandable ? { expanded: open } : undefined}
        className="min-h-7 flex-row items-center gap-two"
        disabled={!expandable}
        quietDisabled
        onPress={() => setOpen((current) => !current)}
      >
        {browser ? (
          <HugeiconsIcon color={muted} icon={BrowserIcon} size={12} />
        ) : (
          <ToolGlyph color={muted} size={12} toolName={toolCall.toolName} />
        )}
        <Text className="text-[11px] text-muted">{verb}</Text>
        {file ? (
          <PressableScale
            scale={0.96}
            unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
            accessibilityHint="Opens the file"
            accessibilityLabel={file.path}
            accessibilityRole="button"
            className="min-w-0 shrink flex-row items-center gap-one rounded-lor-sm bg-surface-secondary px-one py-px"
            onPress={() => openFile({ artifactId: file.artifactId })}
          >
            <FileTypeIcon filename={file.path} size={14} />
            <Text
              className="min-w-0 shrink font-mono text-[11px] text-foreground"
              numberOfLines={1}
            >
              {file.path}
            </Text>
          </PressableScale>
        ) : target ? (
          <Text
            className="min-w-0 shrink font-mono text-[11px] text-muted"
            numberOfLines={1}
          >
            {target}
          </Text>
        ) : null}
        {diff ? <DiffCounts diff={diff} /> : null}
        <StepState live={live} toolCall={toolCall} />
        {expandable ? (
          <HugeiconsIcon
            color={muted}
            icon={ArrowRight01Icon}
            size={12}
            style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}
          />
        ) : null}
      </PressableScale>
      {open ? (
        <OutputBox capped={capped}>
          {diff?.patch ? (
            <View className="py-one">
              {diff.patch.split("\n").map((line, index) => (
                <Text
                  className={`px-two font-mono text-[11px] leading-4 ${diffLineClass(line)}`}
                  // biome-ignore lint/suspicious/noArrayIndexKey: static patch lines
                  key={index}
                >
                  {line || " "}
                </Text>
              ))}
              {diff.truncated ? (
                <Text className="px-two font-mono text-[11px] text-muted opacity-60">
                  … diff truncated
                </Text>
              ) : null}
            </View>
          ) : null}
          {output ? (
            <View
              className={diff?.patch ? "border-t border-border" : undefined}
            >
              <Text
                className="p-two font-mono text-[11px] leading-4 text-muted"
                selectable
              >
                {output}
              </Text>
            </View>
          ) : null}
        </OutputBox>
      ) : null}
    </View>
  )
}

// A step that is not a sandbox call, outside the trail's own timeline (a
// subagent's steps): its label, opening its result. Mirrors web's PlainRow.
function PlainRow({
  toolCall,
  live,
}: {
  toolCall: LorToolCall
  live: boolean
}) {
  const muted = useThemeColor("muted")
  const [open, setOpen] = useState(false)
  const summary = resultSummary(toolCall)
  const hasResult = hasDetail(toolCall)
  const accent = useThemeColor("accent")
  return (
    <View>
      <PressableScale
        feedback="dim"
        unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
        accessibilityLabel={toolCall.label}
        accessibilityRole={hasResult ? "button" : undefined}
        accessibilityState={hasResult ? { expanded: open } : undefined}
        className="min-h-7 flex-row items-center gap-two"
        disabled={!hasResult}
        quietDisabled
        onPress={() => setOpen((current) => !current)}
      >
        <ToolGlyph color={muted} size={12} toolName={toolCall.toolName} />
        <Text
          className="min-w-0 shrink text-[11px] text-muted"
          numberOfLines={1}
        >
          {toolCall.label}
        </Text>
        <StepState live={live} toolCall={toolCall} />
        {hasResult ? (
          <HugeiconsIcon
            color={muted}
            icon={ArrowRight01Icon}
            size={12}
            style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}
          />
        ) : null}
      </PressableScale>
      {open && summary ? (
        <OutputBox capped={false}>
          <Text
            className="p-two font-mono text-[11px] leading-4 text-muted"
            selectable
          >
            {summary}
          </Text>
        </OutputBox>
      ) : null}
      {open &&
        toolCall.detail?.items?.map((item, index) => (
          <PressableRow
            highlightClassName="rounded-lor-sm bg-surface-tertiary"
            key={`${item.url ?? item.title}:${index}`}
            accessibilityRole={item.url ? "link" : undefined}
            accessibilityHint={item.url ? "Opens in the browser" : undefined}
            className="min-h-11 flex-row items-center gap-three rounded-lor-sm bg-default px-three py-two"
            disabled={!item.url}
            onPress={() => {
              if (item.url) openExternalUrl(item.url)
            }}
          >
            <ItemGlyph color={accent} item={item} />
            <Text
              className="min-w-0 flex-1 text-sm font-medium text-accent"
              numberOfLines={2}
            >
              {item.title}
            </Text>
          </PressableRow>
        ))}
    </View>
  )
}

// A long run shows its latest steps first; the earlier ones open on request.
const RECENT_STEPS = 8

// What a subagent or background task did, for a bottom sheet (LOR-137): a
// subagent's steps as it takes them, then what it reported back; a command's
// or monitor's notice. Mirrors web's SubagentSteps.
export function TaskDetail({
  toolCall,
  steps,
  live,
  delivered = [],
}: {
  toolCall: LorToolCall
  steps: LorToolCall[]
  live: boolean
  delivered?: DeliveredFile[]
}) {
  const [showAll, setShowAll] = useState(false)
  const task = toolCall.task
  const running =
    task !== undefined && settledTaskStatus(task, live) === "running"
  const note = "text-xs text-muted opacity-70"

  if (task && task.kind !== "agent") {
    // Its output went to a file Claude Code reads; the notice is what is kept.
    const output = resultSummary(toolCall)
    return output ? (
      <View className="rounded-lor-sm border border-border bg-surface-secondary">
        <Text
          className="p-two font-mono text-[11px] leading-4 text-muted"
          selectable
        >
          {output}
        </Text>
      </View>
    ) : (
      <Text className={note}>
        {running ? "Still running." : "No output was kept."}
      </Text>
    )
  }

  const hidden = showAll ? 0 : Math.max(steps.length - RECENT_STEPS, 0)
  const report = resultSummary(toolCall)
  return (
    <View className="gap-one">
      {hidden > 0 ? (
        <PressableScale
          feedback="dim"
          unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
          accessibilityRole="button"
          className="min-h-7 justify-center self-start"
          hitSlop={6}
          onPress={() => setShowAll(true)}
        >
          <Text className="text-xs font-medium text-muted">
            Show {hidden} earlier step{hidden === 1 ? "" : "s"}
          </Text>
        </PressableScale>
      ) : null}
      {steps
        .slice(hidden)
        .map((step) =>
          SANDBOX_TOOLS.has(step.toolName) ? (
            <SandboxRow
              capped={false}
              delivered={delivered}
              key={step.toolCallId}
              live={live}
              toolCall={step}
            />
          ) : (
            <PlainRow key={step.toolCallId} live={live} toolCall={step} />
          )
        )}
      {steps.length === 0 && running ? (
        <Text className={note}>Starting…</Text>
      ) : null}
      {report && !running ? (
        <View className="mt-one rounded-lor-sm border border-border bg-surface-secondary p-three">
          <MessageContent content={report} mentions={[]} />
        </View>
      ) : null}
      {steps.length === 0 && !report && !running ? (
        <Text className={note}>Nothing was kept from this run.</Text>
      ) : null}
    </View>
  )
}

// "Working · Explore · 12 steps · 1m 20s": a task's state in one line.
export function taskLine(
  toolCall: LorToolCall & { task: LorToolTask },
  stepCount: number,
  live: boolean
) {
  const { task } = toolCall
  return [
    taskStatusLabel({ kind: task.kind, status: settledTaskStatus(task, live) }),
    task.agentType,
    taskMeta(task, stepCount),
  ]
    .filter(Boolean)
    .join(" · ")
}

// A Claude Code subagent in the trail: what it is for and its state, with
// the step it is on while it works. Tapping opens its steps and report.
function SubagentRow({
  toolCall,
  steps,
  live,
  onOpen,
}: {
  toolCall: LorToolCall
  steps: LorToolCall[]
  live: boolean
  onOpen: () => void
}) {
  const muted = useThemeColor("muted")
  const task = toolCall.task
  const running =
    task !== undefined && settledTaskStatus(task, live) === "running"
  const latest = steps.at(-1)
  // Under the title, so a phone's width goes to what the subagent is for:
  // the step it is on while it works, then what it was and how much it did.
  const under =
    running && latest
      ? displayLabel(latest)
      : [task?.agentType, task ? taskMeta(task, steps.length) : ""]
          .filter(Boolean)
          .join(" · ")
  return (
    <PressableScale
      feedback="dim"
      unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
      accessibilityHint="Opens the subagent's steps and report"
      accessibilityLabel={toolCall.label}
      accessibilityRole="button"
      className="min-h-8 justify-center py-one"
      onPress={onOpen}
    >
      <View className="flex-row items-center gap-two">
        <HugeiconsIcon color={muted} icon={BotIcon} size={14} />
        <Text
          className="min-w-0 flex-1 text-xs text-foreground"
          numberOfLines={1}
        >
          {taskTitle(toolCall)}
        </Text>
        <StepState live={live} toolCall={toolCall} />
        <HugeiconsIcon color={muted} icon={ArrowRight01Icon} size={13} />
      </View>
      {under ? (
        <Text
          className="ml-five text-[11px] text-muted opacity-70"
          numberOfLines={1}
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {under}
        </Text>
      ) : null}
    </PressableScale>
  )
}

export function LorToolTrail({
  toolCalls,
  steps,
  streaming = false,
  live = streaming,
}: {
  toolCalls: LorToolCall[]
  // Each subagent's own steps, by the call that started it (nestToolCalls).
  steps?: Map<string, LorToolCall[]>
  // These calls are the ones being made now: the trail stays open.
  streaming?: boolean
  // The reply still streams, so a task these calls started may still run.
  live?: boolean
}) {
  const [muted, foreground, accent] = useThemeColor([
    "muted",
    "foreground",
    "accent",
  ])
  const [isOpen, setIsOpen] = useState(false)
  // Track only the id — the drawer re-derives its tool from the prop so it
  // keeps updating while the call streams in more detail.
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null)
  if (toolCalls.length === 0) return null
  // Files Lor shared this turn; a sandbox row that wrote one shows its chip.
  const shared = toolCalls.flatMap((toolCall) => toolCall.files ?? [])

  const selectedTool = selectedToolId
    ? (toolCalls.find((toolCall) => toolCall.toolCallId === selectedToolId) ??
      null)
    : null

  // A subagent or command still working keeps its row in view after the
  // main agent has moved on.
  const working =
    live && toolCalls.some((toolCall) => toolCall.task?.status === "running")
  const expanded = isOpen || streaming || working
  const isSubagent = (toolCall: LorToolCall) =>
    toolCall.task?.kind === "agent" ||
    (steps?.get(toolCall.toolCallId)?.length ?? 0) > 0
  const last = toolCalls.at(-1)
  const summary = streaming
    ? last
      ? displayLabel(last)
      : "Working…"
    : `Used ${toolCalls.length} tool${toolCalls.length === 1 ? "" : "s"}`

  return (
    <View className="mt-one">
      <PressableScale
        feedback="dim"
        unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
        accessibilityLabel={summary}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="min-h-8 flex-row items-center gap-one self-start"
        onPress={() => setIsOpen((current) => !current)}
      >
        <HugeiconsIcon
          color={muted}
          icon={ArrowRight01Icon}
          size={13}
          style={{ transform: [{ rotate: expanded ? "90deg" : "0deg" }] }}
        />
        <Text className="max-w-[280px] text-xs text-muted" numberOfLines={1}>
          {summary}
        </Text>
      </PressableScale>
      {expanded ? (
        <View className="ml-one gap-one border-l border-border pl-three">
          {toolCalls.map((toolCall) => {
            if (isSubagent(toolCall)) {
              return (
                <SubagentRow
                  key={toolCall.toolCallId}
                  live={live}
                  onOpen={() => setSelectedToolId(toolCall.toolCallId)}
                  steps={steps?.get(toolCall.toolCallId) ?? []}
                  toolCall={toolCall}
                />
              )
            }
            // Lor's own sandbox work reads as flat rows (mirrors web).
            if (SANDBOX_TOOLS.has(toolCall.toolName)) {
              return (
                <SandboxRow
                  delivered={shared}
                  key={toolCall.toolCallId}
                  live={live}
                  toolCall={toolCall}
                />
              )
            }
            const drillable = hasDetail(toolCall)
            return (
              <PressableScale
                feedback="dim"
                unstable_pressDelay={SCROLL_PRESS_DELAY_MS}
                accessibilityHint={
                  drillable ? "Opens the tool result drawer" : undefined
                }
                accessibilityLabel={toolCall.label}
                accessibilityRole={drillable ? "button" : undefined}
                className="min-h-8 flex-row items-center gap-two py-one"
                disabled={!drillable}
                quietDisabled
                key={toolCall.toolCallId}
                onPress={() => setSelectedToolId(toolCall.toolCallId)}
              >
                <ToolGlyph color={muted} toolName={toolCall.toolName} />
                <Text
                  className="min-w-0 flex-1 text-xs text-muted"
                  numberOfLines={1}
                >
                  {toolCall.label}
                </Text>
                {/* A monitor this call started (LOR-137) shows its own
                    state, since the call itself returned at once. */}
                {toolCall.task ? (
                  <TaskState live={live} task={toolCall.task} />
                ) : toolCall.status === "error" ? (
                  <Text className="text-xs font-semibold text-danger">
                    failed
                  </Text>
                ) : toolCall.status === "stopped" ? (
                  <Text className="text-xs text-muted">stopped</Text>
                ) : null}
                {drillable ? (
                  <HugeiconsIcon
                    color={muted}
                    icon={ArrowRight01Icon}
                    size={13}
                  />
                ) : null}
              </PressableScale>
            )
          })}
        </View>
      ) : null}

      <BottomSheet
        isOpen={selectedTool !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedToolId(null)
        }}
      >
        <BottomSheet.Portal unstable_accessibilityContainerViewIsModal>
          <BottomSheet.Overlay />
          <BottomSheet.Content snapPoints={["72%"]}>
            {selectedTool && isSubagent(selectedTool) ? (
              <BottomSheetScrollView
                contentContainerStyle={{ gap: 16, paddingBottom: 32 }}
              >
                <View className="flex-row items-start gap-three px-one">
                  <View className="mt-one size-9 items-center justify-center rounded-lor-sm bg-default">
                    <HugeiconsIcon
                      color={foreground}
                      icon={BotIcon}
                      size={18}
                    />
                  </View>
                  <View className="min-w-0 flex-1 gap-one">
                    <BottomSheet.Title>
                      {taskTitle(selectedTool)}
                    </BottomSheet.Title>
                    <BottomSheet.Description>
                      {selectedTool.task
                        ? taskLine(
                            { ...selectedTool, task: selectedTool.task },
                            steps?.get(selectedTool.toolCallId)?.length ?? 0,
                            live
                          )
                        : "Subagent"}
                    </BottomSheet.Description>
                  </View>
                  <BottomSheet.Close />
                </View>
                <View className="px-one">
                  <TaskDetail
                    delivered={shared}
                    live={live}
                    steps={steps?.get(selectedTool.toolCallId) ?? []}
                    toolCall={selectedTool}
                  />
                </View>
              </BottomSheetScrollView>
            ) : selectedTool ? (
              <BottomSheetScrollView
                contentContainerStyle={{ gap: 16, paddingBottom: 32 }}
              >
                <View className="flex-row items-start gap-three px-one">
                  <View className="mt-one size-9 items-center justify-center rounded-lor-sm bg-default">
                    <ToolGlyph
                      color={foreground}
                      size={18}
                      toolName={selectedTool.toolName}
                    />
                  </View>
                  <View className="min-w-0 flex-1 gap-one">
                    <BottomSheet.Title>{selectedTool.label}</BottomSheet.Title>
                    <BottomSheet.Description>
                      {selectedTool.status === "error"
                        ? "Tool call failed"
                        : selectedTool.status === "stopped"
                          ? "Stopped before it finished"
                          : "Tool call result"}
                    </BottomSheet.Description>
                  </View>
                  <BottomSheet.Close />
                </View>
                {resultSummary(selectedTool) ? (
                  <View className="rounded-lor-sm border border-border bg-surface-secondary p-three">
                    <MessageContent
                      content={resultSummary(selectedTool) ?? ""}
                      mentions={[]}
                    />
                  </View>
                ) : null}
                {selectedTool.detail?.items?.map((item) => {
                  return (
                    <PressableRow
                      highlightClassName="rounded-lor-sm bg-surface-tertiary"
                      accessibilityHint={
                        item.url ? "Opens in the browser" : undefined
                      }
                      accessibilityRole={item.url ? "link" : undefined}
                      className="min-h-11 flex-row items-center gap-three rounded-lor-sm bg-default px-three py-two"
                      disabled={!item.url}
                      key={`${selectedTool.toolCallId}:${item.url ?? item.title}`}
                      onPress={() => {
                        if (item.url) openExternalUrl(item.url)
                      }}
                    >
                      <ItemGlyph color={accent} item={item} />
                      <Text
                        className="min-w-0 flex-1 text-sm font-medium text-accent"
                        numberOfLines={2}
                      >
                        {item.title}
                      </Text>
                    </PressableRow>
                  )
                })}
                {selectedTool.status === "error" ? (
                  <Text className="text-sm text-danger">
                    This tool did not complete successfully.
                  </Text>
                ) : null}
              </BottomSheetScrollView>
            ) : null}
          </BottomSheet.Content>
        </BottomSheet.Portal>
      </BottomSheet>
    </View>
  )
}
