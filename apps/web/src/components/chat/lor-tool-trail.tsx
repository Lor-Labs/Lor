import {
  ArrowRight01Icon,
  BookOpen01Icon,
  BotIcon,
  BrowserIcon,
  ComputerTerminal01Icon,
  Download01Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
  Search01Icon,
  ViewIcon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { env } from "@repo/env/client"
import { Button } from "@repo/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@repo/ui/components/collapsible"
import { FileTypeIcon } from "@repo/ui/components/file-type-icon"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtStep,
  ChainOfThoughtStepContent,
  type ChainOfThoughtStepStatus,
  ChainOfThoughtStepTitle,
  ChainOfThoughtTrigger,
} from "@repo/ui/components/nexus-ui/chain-of-thought"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { browserStep } from "@repo/utils/browser-step"
import { type ComponentType, useState } from "react"
import { MessageMarkdown } from "@/components/chat/message-markdown"
import { useOptionalRightSidebar } from "@/components/sidebar/right-panel/right-sidebar-context"
import type { SessionPanelView } from "@/components/sidebar/right-panel/right-sidebar-types"
import { useOpenFile } from "@/hooks/use-file-panel"
import type { LorToolCallView } from "@/lib/api-types"
import {
  connectorForTool,
  connectorForUrl,
  connectorLogo,
  GlobeMark,
} from "@/lib/connector-ui"
import {
  type LorToolTaskView,
  settledTaskStatus,
  taskMeta,
  taskStatusLabel,
  taskTitle,
} from "@/lib/lor-subagents"

// Codex/Cursor-style tool trail: a collapsible summary of the tools Lor used
// to answer, each row drillable into its result. Built on Nexus's Chain of
// Thought, which supplies the timeline rail, per-step status, shimmer while a
// step runs, and auto-open/close as steps change state. Expanded live while
// streaming (so progress shows), collapsed once settled; the root stays
// controlled so history doesn't flash open before auto-closing.

// Brand marks and hugeicons glyphs share one shape here.
type TrailIcon = ComponentType<{ className?: string }>

function glyph(icon: IconSvgElement): TrailIcon {
  return (props: { className?: string }) => (
    <HugeiconsIcon icon={icon} strokeWidth={2} {...props} />
  )
}

const SearchGlyph = glyph(Search01Icon)
const DownloadGlyph = glyph(Download01Icon)
const ReadGlyph = glyph(BookOpen01Icon)
const TerminalGlyph = glyph(ComputerTerminal01Icon)
const WriteGlyph = glyph(PencilEdit02Icon)
const WrenchGlyph = glyph(Wrench01Icon)
const BrowserGlyph = glyph(BrowserIcon)
const ExternalLinkGlyph = glyph(LinkSquare02Icon)
const AgentGlyph = glyph(BotIcon)
const MonitorGlyph = glyph(ViewIcon)

export function toolIcon(toolName: string): TrailIcon {
  // Connector tools wear their brand mark; built-in tools get an action glyph.
  const connector = connectorForTool(toolName)
  if (connector) return connectorLogo(connector)
  switch (toolName) {
    case "search_sources":
    case "search_messages":
    case "grep":
    case "find":
    case "glob":
      return SearchGlyph
    case "search_web":
    case "fetch_web":
    // Claude Code's own web tools.
    case "webSearch":
    case "WebFetch":
      return GlobeMark
    case "fetch_source":
    case "export_tool_result":
      return DownloadGlyph
    case "ls":
    case "read":
    case "view_image":
    case "memory_ls":
    case "memory_read":
      return ReadGlyph
    case "bash":
      return TerminalGlyph
    // Claude Code's subagents and watchers.
    case "Agent":
      return AgentGlyph
    case "Monitor":
      return MonitorGlyph
    case "write":
    case "edit":
    case "NotebookEdit":
    // Codex's patches, one per file.
    case "fileChange":
    case "share_file":
    case "memory_write":
    case "memory_edit":
    case "memory_link":
      return WriteGlyph
    default:
      return WrenchGlyph
  }
}

// Provider logo for a result item, inferred from its url; falls back to a
// generic external-link glyph.
function itemIcon(url?: string): TrailIcon {
  const connector = connectorForUrl(url)
  return connector ? connectorLogo(connector) : ExternalLinkGlyph
}

// Web results carry a favicon marker — badge them Codex-style, loading the
// icon through our /v1/favicon proxy by the result url's hostname (never the
// third-party favicon url directly). Everything else, and any result whose
// url is missing/unparseable or whose favicon fails to load, keeps the
// connector/external-link glyph.
function ItemGlyph({ item }: { item: { url?: string; favicon?: string } }) {
  const [failed, setFailed] = useState(false)
  const Icon = itemIcon(item.url)
  let host: string | null = null
  if (item.favicon && item.url && !failed) {
    try {
      host = new URL(item.url).hostname
    } catch {
      host = null
    }
  }
  if (!host) return <Icon className="size-3 shrink-0" />
  return (
    <img
      src={`${env.NEXT_PUBLIC_API_URL}/v1/favicon/${encodeURIComponent(host)}`}
      alt=""
      loading="lazy"
      className="size-3 shrink-0 rounded-[3px] object-contain"
      onError={() => setFailed(true)}
    />
  )
}

function hasDetail(t: LorToolCallView): boolean {
  return Boolean(t.detail?.summary || (t.detail?.items?.length ?? 0) > 0)
}

function diffLineClass(line: string): string {
  if (
    line.startsWith("+++") ||
    line.startsWith("---") ||
    line.startsWith("@@")
  ) {
    return "text-muted-foreground/60"
  }
  if (line.startsWith("+")) return "bg-success/10 text-success"
  if (line.startsWith("-")) return "bg-destructive/10 text-destructive"
  return "text-muted-foreground/80"
}

function DiffCounts({ diff }: { diff: NonNullable<LorToolCallView["diff"]> }) {
  return (
    <span className="shrink-0 tabular-nums">
      <span className="text-success">+{diff.additions}</span>
      {diff.deletions > 0 && (
        <span className="ml-1 text-destructive">−{diff.deletions}</span>
      )}
    </span>
  )
}

type DeliveredFile = NonNullable<LorToolCallView["files"]>[number]

// Pi labels read "<Verb> <target>" (piToolLabel); the target shows in mono
// so the verb scans.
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
// browser steps instead.
function splitLabel(toolCall: LorToolCallView) {
  const space = toolCall.label.indexOf(" ")
  if (!TARGET_TOOLS.has(toolCall.toolName) || space < 0) {
    return { verb: toolCall.label, target: null, browser: false, show: false }
  }
  const target = toolCall.label.slice(space + 1)
  const step = toolCall.toolName === "bash" ? browserStep(target) : null
  if (step) return { ...step, browser: true, show: step.show === true }
  return {
    verb: toolCall.label.slice(0, space),
    target,
    browser: false,
    show: false,
  }
}

function displayLabel(toolCall: LorToolCallView) {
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

// One sandbox call, flat: verb, target (or a chip for a file the turn
// shared, which opens it), diff counts. The whole row opens its diff or
// output once.
function SandboxRow({
  toolCall,
  delivered,
  streaming,
}: {
  toolCall: LorToolCallView
  delivered: DeliveredFile[]
  streaming?: boolean
}) {
  const openFile = useOpenFile()
  const sidebar = useOptionalRightSidebar()
  const [open, setOpen] = useState(false)
  const { verb, target, browser, show } = splitLabel(toolCall)
  // A browser step opens the session's Browser panel, when a session panel
  // (whose ids it needs) is open.
  const sessionView =
    browser && sidebar?.view && "sessionId" in sidebar.view
      ? sidebar.view
      : null
  const Icon = browser ? BrowserGlyph : toolIcon(toolCall.toolName)
  const diff = toolCall.diff
  const file = deliveredFile(diff?.path ?? target, delivered)
  // A background command that kept no output still has its task's notice
  // (how it ended).
  const summary = toolCall.detail?.summary ?? toolCall.task?.summary
  const expandable = Boolean(diff?.patch || summary)

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 w-full">
      <div className="relative flex min-w-0 items-center gap-1.5 rounded-sm text-muted-foreground text-xs hover:text-foreground">
        {expandable && (
          <CollapsibleTrigger
            aria-label={displayLabel(toolCall)}
            className="absolute inset-0 cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
        <Icon className="size-3 shrink-0" />
        <span className="shrink-0">{verb}</span>
        {file ? (
          <button
            type="button"
            title={`Open ${file.path}`}
            onClick={() => openFile(file.artifactId)}
            className="relative z-10 inline-flex min-w-0 cursor-pointer items-center gap-1 rounded bg-muted px-1 py-px font-mono text-[11px] text-foreground transition-colors hover:bg-accent"
          >
            <FileTypeIcon filename={file.path} className="size-3.5" />
            <span className="truncate">{file.path}</span>
          </button>
        ) : target ? (
          <span className="min-w-0 truncate font-mono text-[11px]">
            {target}
          </span>
        ) : null}
        {sessionView &&
          sidebar &&
          !show &&
          sessionView.type !== "session-browser" && (
            <button
              type="button"
              title="Open the session's browser"
              onClick={() =>
                sidebar.setView({
                  type: "session-browser",
                  workspaceSlug: sessionView.workspaceSlug,
                  channelId: sessionView.channelId,
                  sessionId: sessionView.sessionId,
                  threadRootId: sessionView.threadRootId,
                })
              }
              className="relative z-10 shrink-0 cursor-pointer rounded bg-muted px-1 py-px text-[11px] text-foreground transition-colors hover:bg-accent"
            >
              Open browser
            </button>
          )}
        {diff && <DiffCounts diff={diff} />}
        {toolCall.status === "error" && (
          <span className="shrink-0 rounded bg-destructive/10 px-1 text-destructive">
            Failed
          </span>
        )}
        {toolCall.status === "stopped" && <StoppedBadge />}
        {toolCall.task && (
          <TaskStatus task={toolCall.task} live={Boolean(streaming)} />
        )}
        {expandable && (
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={cn(
              "size-3 shrink-0 transition-transform duration-150 ease-out",
              open && "rotate-90"
            )}
            strokeWidth={2}
          />
        )}
      </div>
      {show && toolCall.status === "ok" && (
        <BrowserShowCard target={target} sessionView={sessionView} />
      )}
      {expandable && (
        <CollapsibleContent>
          <div className="mt-1 mb-1 ml-4.5 max-h-64 overflow-auto rounded-md border border-border/50 bg-muted/30 font-mono text-[11px] leading-4">
            {diff?.patch && (
              <pre className="py-1.5">
                {diff.patch.split("\n").map((line, i) => (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: static patch lines
                    key={i}
                    className={`whitespace-pre-wrap break-all px-2 ${diffLineClass(line)}`}
                  >
                    {line || " "}
                  </div>
                ))}
                {diff.truncated && (
                  <div className="px-2 text-muted-foreground/60">
                    … diff truncated
                  </div>
                )}
              </pre>
            )}
            {summary && (
              <pre
                className={cn(
                  "whitespace-pre-wrap p-2 [overflow-wrap:anywhere]",
                  diff?.patch && "border-border/50 border-t"
                )}
              >
                {summary}
              </pre>
            )}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

// Lor's `lor-browser show` (LOR-134): what it showed, with View for the
// session's Browser tab. The session page opens that tab on its own for people
// whose panel was closed or already on it (useLorBrowserShow).
function BrowserShowCard({
  target,
  sessionView,
}: {
  target: string | null
  sessionView: SessionPanelView | null
}) {
  const sidebar = useOptionalRightSidebar()
  const showing =
    sidebar !== null &&
    !sidebar.isCollapsed &&
    sessionView?.type === "session-browser"
  return (
    <div className="my-1.5 flex min-w-0 items-center gap-2.5 rounded-lg border border-border/70 bg-muted/30 py-2 pr-2 pl-3">
      <BrowserGlyph className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1 truncate text-foreground text-xs">
        {target ? (
          <>
            Lor opened <span className="font-mono text-[11px]">{target}</span>{" "}
            in the browser
          </>
        ) : (
          "Lor is showing you the browser"
        )}
      </p>
      {sessionView && sidebar && !showing && (
        <Button
          size="sm"
          variant="outline"
          className="h-7 shrink-0"
          onClick={() =>
            sidebar.openView({
              type: "session-browser",
              workspaceSlug: sessionView.workspaceSlug,
              channelId: sessionView.channelId,
              sessionId: sessionView.sessionId,
              threadRootId: sessionView.threadRootId,
            })
          }
        >
          View
        </Button>
      )}
    </div>
  )
}

// A call the person's Stop cut short: neutral, not a failure.
function StoppedBadge() {
  return (
    <span className="shrink-0 rounded bg-muted px-1 text-muted-foreground">
      Stopped
    </span>
  )
}

// `status` is absent while a call is in flight. During streaming that means
// "running"; on a settled message it's a legacy row from before status was
// recorded, so it must not sit forever as pending.
function stepStatus(
  t: LorToolCallView,
  streaming?: boolean
): ChainOfThoughtStepStatus {
  if (t.status === "error") return "error"
  if (t.status === "ok") return "completed"
  return streaming ? "active" : "completed"
}

// A background task's state on the row of the call that started it: a
// subagent, or a command or monitor left running (LOR-137).
export function TaskStatus({
  task,
  live,
}: {
  task: LorToolTaskView
  // The reply is still streaming; a settled one cannot have running work.
  live: boolean
}) {
  const status = settledTaskStatus(task, live)
  const label =
    status === "running" && task.background && task.kind !== "agent"
      ? "In background"
      : taskStatusLabel({ ...task, status })
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded px-1 text-[11px]",
        status === "failed"
          ? "bg-destructive/10 text-destructive"
          : status === "running"
            ? "bg-info/10 text-info"
            : "bg-muted text-muted-foreground"
      )}
    >
      {status === "running" && <Spinner className="size-2.5" />}
      {label}
    </span>
  )
}

// A step that is not a sandbox call, outside the trail's own timeline (a
// subagent's steps, the Agents panel): its label, opening its result.
function PlainRow({
  toolCall,
  streaming,
}: {
  toolCall: LorToolCallView
  streaming?: boolean
}) {
  const [open, setOpen] = useState(false)
  const Icon = toolIcon(toolCall.toolName)
  const summary =
    toolCall.task?.status !== "running"
      ? (toolCall.task?.summary ?? toolCall.detail?.summary)
      : (toolCall.detail?.summary ?? toolCall.task?.summary)
  const hasResult = Boolean(summary || toolCall.detail?.items?.length)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 w-full">
      <div className="relative flex min-w-0 items-center gap-1.5 rounded-sm text-muted-foreground text-xs hover:text-foreground">
        {hasResult && (
          <CollapsibleTrigger
            aria-label={toolCall.label}
            className="absolute inset-0 cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
        <Icon className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{toolCall.label}</span>
        {toolCall.status === "error" && (
          <span className="shrink-0 rounded bg-destructive/10 px-1 text-destructive">
            Failed
          </span>
        )}
        {toolCall.status === "stopped" && <StoppedBadge />}
        {toolCall.task && (
          <TaskStatus task={toolCall.task} live={Boolean(streaming)} />
        )}
        {hasResult && (
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={cn(
              "size-3 shrink-0 transition-transform duration-150 ease-out",
              open && "rotate-90"
            )}
            strokeWidth={2}
          />
        )}
      </div>
      {hasResult && (
        <CollapsibleContent>
          {summary && (
            <pre className="mt-1 mb-1 ml-4.5 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border/50 bg-muted/30 p-2 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">
              {summary}
            </pre>
          )}
          <div className="ml-4.5 flex flex-col gap-1">
            {toolCall.detail?.items?.map((item) =>
              item.url ? (
                <a
                  key={item.url}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex min-w-0 items-center gap-1 text-primary text-xs hover:text-primary/80"
                >
                  <ItemGlyph item={item} />
                  <span className="truncate underline-offset-2 hover:underline">
                    {item.title}
                  </span>
                </a>
              ) : (
                <span
                  key={item.title}
                  className="inline-flex min-w-0 items-center gap-1 text-muted-foreground text-xs"
                >
                  <ItemGlyph item={item} />
                  <span className="truncate">{item.title}</span>
                </span>
              )
            )}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

// The steps a subagent took, as it takes them, then what it reported back.
// A long run shows its latest steps first; the earlier ones open on request.
const RECENT_STEPS = 8

export function SubagentSteps({
  toolCall,
  steps,
  delivered = [],
  streaming,
  all = false,
}: {
  toolCall: LorToolCallView
  steps: LorToolCallView[]
  delivered?: DeliveredFile[]
  streaming?: boolean
  // Every step from the start (the Agents panel).
  all?: boolean
}) {
  const [showAll, setShowAll] = useState(all)
  const hidden = showAll ? 0 : Math.max(steps.length - RECENT_STEPS, 0)
  const report = toolCall.detail?.summary ?? toolCall.task?.summary
  const running =
    toolCall.task !== undefined &&
    settledTaskStatus(toolCall.task, Boolean(streaming)) === "running"
  return (
    <div className="min-w-0 space-y-1.5">
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="cursor-pointer rounded-sm text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Show {hidden} earlier step{hidden === 1 ? "" : "s"}
        </button>
      )}
      {steps
        .slice(hidden)
        .map((step) =>
          SANDBOX_TOOLS.has(step.toolName) ? (
            <SandboxRow
              key={step.toolCallId}
              toolCall={step}
              delivered={delivered}
              streaming={streaming}
            />
          ) : (
            <PlainRow
              key={step.toolCallId}
              toolCall={step}
              streaming={streaming}
            />
          )
        )}
      {steps.length === 0 && running && (
        <p className="text-[11px] text-muted-foreground/70">Starting…</p>
      )}
      {report && !running && (
        <div className="max-h-80 overflow-y-auto rounded-md border border-border/50 bg-muted/30 px-2 py-1.5">
          <MessageMarkdown
            content={report}
            mentions={[]}
            className="text-muted-foreground text-xs [&_*]:!text-xs"
          />
        </div>
      )}
    </div>
  )
}

// A Claude Code subagent in the trail: what it is for, its state, and its own
// steps inside. Closed, a working one still shows the step it is on.
function SubagentRow({
  toolCall,
  steps,
  delivered,
  streaming,
}: {
  toolCall: LorToolCallView
  steps: LorToolCallView[]
  delivered: DeliveredFile[]
  streaming?: boolean
}) {
  const sidebar = useOptionalRightSidebar()
  const [open, setOpen] = useState(false)
  const task = toolCall.task
  const running =
    task !== undefined &&
    settledTaskStatus(task, Boolean(streaming)) === "running"
  const latest = steps.at(-1)
  const meta = task ? taskMeta(task, steps.length) : ""
  const sessionView =
    sidebar?.view && "sessionId" in sidebar.view ? sidebar.view : null
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 w-full">
      <div className="relative flex min-w-0 items-center gap-1.5 rounded-sm text-muted-foreground text-xs hover:text-foreground">
        <CollapsibleTrigger
          aria-label={toolCall.label}
          className="absolute inset-0 cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <AgentGlyph className="size-3 shrink-0" />
        <span className="min-w-0 truncate text-foreground/90">
          {taskTitle(toolCall)}
        </span>
        {task?.agentType && (
          <span className="shrink-0 rounded bg-muted px-1 text-[11px]">
            {task.agentType}
          </span>
        )}
        {meta && <span className="shrink-0 tabular-nums">{meta}</span>}
        {task ? (
          <TaskStatus task={task} live={Boolean(streaming)} />
        ) : (
          toolCall.status === "error" && (
            <span className="shrink-0 rounded bg-destructive/10 px-1 text-destructive">
              Failed
            </span>
          )
        )}
        {sessionView && sidebar && sessionView.type !== "session-agents" && (
          <button
            type="button"
            title="Open in the Agents tab"
            onClick={() =>
              sidebar.openView({
                type: "session-agents",
                workspaceSlug: sessionView.workspaceSlug,
                channelId: sessionView.channelId,
                sessionId: sessionView.sessionId,
                threadRootId: sessionView.threadRootId,
                focus: toolCall.toolCallId,
              })
            }
            className="relative z-10 shrink-0 cursor-pointer rounded bg-muted px-1 py-px text-[11px] text-foreground transition-colors hover:bg-accent"
          >
            View
          </button>
        )}
        <HugeiconsIcon
          icon={ArrowRight01Icon}
          className={cn(
            "size-3 shrink-0 transition-transform duration-150 ease-out",
            open && "rotate-90"
          )}
          strokeWidth={2}
        />
      </div>
      {!open && running && latest && (
        <p className="ml-4.5 truncate text-[11px] text-muted-foreground/70">
          {displayLabel(latest)}
        </p>
      )}
      <CollapsibleContent>
        <div className="mt-1.5 mb-1 ml-1.5 border-border/60 border-l pl-3">
          <SubagentSteps
            toolCall={toolCall}
            steps={steps}
            delivered={delivered}
            streaming={streaming}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function LorToolTrail({
  toolCalls,
  steps,
  streaming,
  embedded = false,
}: {
  toolCalls: LorToolCallView[]
  // Each subagent's own steps, by the call that started it (nestToolCalls).
  steps?: Map<string, LorToolCallView[]>
  streaming?: boolean
  embedded?: boolean
}) {
  const [open, setOpen] = useState(false)
  if (toolCalls.length === 0) return null
  // Files Lor shared this turn; a sandbox row that wrote one shows its chip.
  const shared = toolCalls.flatMap((t) => t.files ?? [])

  // Force open while streaming so live progress is visible; collapse to a
  // summary once the answer settles (the user can re-open).
  const expanded = embedded || open || Boolean(streaming)
  const last = toolCalls[toolCalls.length - 1]
  const summary = streaming
    ? last
      ? displayLabel(last)
      : "Working…"
    : `Used ${toolCalls.length} tool${toolCalls.length === 1 ? "" : "s"}`

  return (
    <ChainOfThought className="mt-1" open={expanded} onOpenChange={setOpen}>
      {!embedded && <ChainOfThoughtTrigger>{summary}</ChainOfThoughtTrigger>}
      <ChainOfThoughtContent className="mt-1.5 space-y-1.5">
        {toolCalls.map((t) => {
          const own = steps?.get(t.toolCallId)
          if (t.task?.kind === "agent" || (own && own.length > 0)) {
            return (
              <SubagentRow
                key={t.toolCallId}
                toolCall={t}
                steps={own ?? []}
                delivered={shared}
                streaming={streaming}
              />
            )
          }
          // Lor's sandbox work reads as flat rows (session-files-runbook.md
          // decision 5).
          if (SANDBOX_TOOLS.has(t.toolName)) {
            return (
              <SandboxRow
                key={t.toolCallId}
                toolCall={t}
                delivered={shared}
                streaming={streaming}
              />
            )
          }
          // A monitor left running reads as a flat row too, with its state.
          if (t.task) {
            return (
              <PlainRow key={t.toolCallId} toolCall={t} streaming={streaming} />
            )
          }
          const Icon = toolIcon(t.toolName)
          const drillable = hasDetail(t)
          return (
            <ChainOfThoughtStep
              key={t.toolCallId}
              status={stepStatus(t, streaming)}
              hasContent={drillable}
              // Nexus opens steps by default; the trail is a summary, so rows
              // start closed and only auto-open while one is running.
              defaultOpen={false}
              autoCloseOnComplete
            >
              <ChainOfThoughtStepTitle icon={<Icon className="size-3.5" />}>
                {t.label}
                {t.status === "stopped" && (
                  <span className="ml-1.5 text-[11px]">
                    <StoppedBadge />
                  </span>
                )}
              </ChainOfThoughtStepTitle>
              {drillable && (
                <ChainOfThoughtStepContent className="space-y-1">
                  {t.detail?.summary && (
                    // Full output, markdown parsed but kept dim and small so it
                    // reads as detail under the step; scrollable so the user can
                    // read everything.
                    <div className="max-h-80 overflow-y-auto">
                      <MessageMarkdown
                        content={t.detail.summary}
                        mentions={[]}
                        className="text-muted-foreground/80 text-xs [&_*]:!text-xs"
                      />
                    </div>
                  )}
                  {t.detail?.items?.map((it) => {
                    const key = `${t.toolCallId}:${it.url ?? it.title}`
                    return it.url ? (
                      <a
                        key={key}
                        href={it.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex cursor-pointer items-center gap-1 text-primary text-xs hover:text-primary/80"
                      >
                        <ItemGlyph item={it} />
                        <span className="truncate underline-offset-2 hover:underline">
                          {it.title}
                        </span>
                      </a>
                    ) : (
                      <span
                        key={key}
                        className="inline-flex items-center gap-1 text-muted-foreground text-xs"
                      >
                        <ItemGlyph item={it} />
                        <span className="truncate">{it.title}</span>
                      </span>
                    )
                  })}
                </ChainOfThoughtStepContent>
              )}
            </ChainOfThoughtStep>
          )
        })}
      </ChainOfThoughtContent>
    </ChainOfThought>
  )
}
