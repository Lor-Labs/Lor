import {
  ArrowRight01Icon,
  BotIcon,
  ComputerTerminal01Icon,
  ViewIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@repo/ui/components/collapsible"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import { useEffect, useRef, useState } from "react"
import { SubagentSteps, TaskStatus } from "@/components/chat/lor-tool-trail"
import { RightPanelHeader } from "@/components/sidebar/right-panel/right-panel-header"
import type { SessionAgentsSidebarView } from "@/components/sidebar/right-panel/right-sidebar-types"
import { SessionPanelTabs } from "@/components/sidebar/right-panel/session-panel-tabs"
import { useMessageIdNavigation } from "@/hooks/use-message-search-navigation"
import { useSessionTasks } from "@/hooks/use-session-tasks"
import {
  type SessionTask,
  settledTaskStatus,
  taskMeta,
  taskTitle,
} from "@/lib/lor-subagents"

const KIND_ICON = {
  agent: BotIcon,
  command: ComputerTerminal01Icon,
  monitor: ViewIcon,
} as const

// A code session's Agents tab (LOR-137): the subagents Claude Code started
// and the commands and monitors it left running, the ones still working
// first. Each opens to its own steps as it takes them, then what it reported
// back. The turn stays open while one works, so Stop in the composer ends
// them with it.
export function SessionAgentsPanel({
  view,
}: {
  view: SessionAgentsSidebarView
}) {
  const { tasks } = useSessionTasks(view)
  const isRunning = (task: SessionTask) =>
    settledTaskStatus(task.call.task, task.live) === "running"
  const working = tasks.filter(isRunning)
  const finished = tasks.filter((task) => !isRunning(task))
  // Which cards are open, by task: kept above the two sections so a card
  // stays as it was when its task moves from Working to Finished.
  const [open, setOpen] = useState<Record<string, boolean>>(() =>
    view.focus ? { [view.focus]: true } : {}
  )
  // Opened from a reply's trail: show that one.
  useEffect(() => {
    const focus = view.focus
    if (focus) setOpen((current) => ({ ...current, [focus]: true }))
  }, [view.focus])
  const onOpenChange = (id: string, next: boolean) =>
    setOpen((current) => ({ ...current, [id]: next }))
  const sections = { focus: view.focus, open, onOpenChange }

  return (
    <div className="flex h-full w-full flex-col">
      <RightPanelHeader
        title={<SessionPanelTabs view={view} />}
        workspaceSlug={view.workspaceSlug}
        channelId={view.channelId}
        hideBack
      />
      {tasks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <HugeiconsIcon
            icon={BotIcon}
            className="size-5 text-muted-foreground/60"
            strokeWidth={1.75}
          />
          <p className="text-sm text-muted-foreground">No agents yet</p>
          <p className="max-w-56 text-muted-foreground/70 text-xs">
            Subagents and background commands show here while they work, with
            each step they take.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
          {working.length > 0 && (
            <TaskSection title="Working" tasks={working} {...sections} />
          )}
          {finished.length > 0 && (
            <TaskSection title="Finished" tasks={finished} {...sections} />
          )}
        </div>
      )}
    </div>
  )
}

function TaskSection({
  title,
  tasks,
  focus,
  open,
  onOpenChange,
}: {
  title: string
  tasks: SessionTask[]
  focus: string | undefined
  open: Record<string, boolean>
  onOpenChange: (id: string, open: boolean) => void
}) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex items-center gap-1.5 px-1 font-medium text-muted-foreground text-xs">
        {title}
        <span className="text-muted-foreground/70 tabular-nums">
          {tasks.length}
        </span>
      </h3>
      {tasks.map((task) => (
        <TaskCard
          key={task.call.toolCallId}
          task={task}
          focused={focus === task.call.toolCallId}
          open={open[task.call.toolCallId] ?? false}
          onOpenChange={(next) => onOpenChange(task.call.toolCallId, next)}
        />
      ))}
    </section>
  )
}

function TaskCard({
  task,
  focused,
  open,
  onOpenChange,
}: {
  task: SessionTask
  focused: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { call, steps, live } = task
  const ref = useRef<HTMLDivElement>(null)
  // Opened from a reply's trail: bring it into view.
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "nearest" })
  }, [focused])
  const goToMessage = useMessageIdNavigation()
  const meta = taskMeta(call.task, steps.length)
  const running = settledTaskStatus(call.task, live) === "running"
  const latest = steps.at(-1)
  // A background command's result is its notice ("completed (exit code 0)"):
  // its output went to a file Claude Code reads.
  const output =
    call.task.kind === "agent"
      ? null
      : (call.detail?.summary ?? call.task.summary)

  return (
    <Collapsible
      ref={ref}
      open={open}
      onOpenChange={onOpenChange}
      className="min-w-0 rounded-lg border border-border/70 bg-card"
    >
      <CollapsibleTrigger className="flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <HugeiconsIcon
            icon={KIND_ICON[call.task.kind]}
            className="size-3.5 shrink-0 text-muted-foreground"
            strokeWidth={2}
          />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm",
              call.task.kind !== "agent" && "font-mono text-xs"
            )}
          >
            {taskTitle(call)}
          </span>
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none",
              open && "rotate-90"
            )}
            strokeWidth={2}
          />
        </span>
        <span className="flex w-full min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
          <TaskStatus task={call.task} live={live} />
          {call.task.agentType && (
            <span className="min-w-0 truncate">{call.task.agentType}</span>
          )}
          {meta && <span className="shrink-0 tabular-nums">{meta}</span>}
        </span>
        {!open && running && latest && (
          <span className="w-full truncate text-[11px] text-muted-foreground/70">
            {latest.label}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-2 border-border/60 border-t px-2.5 py-2">
          {call.task.kind === "agent" ? (
            <SubagentSteps toolCall={call} steps={steps} streaming={live} all />
          ) : output ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border/50 bg-muted/30 p-2 font-mono text-[11px] leading-4 [overflow-wrap:anywhere]">
              {output}
            </pre>
          ) : (
            <p className="text-muted-foreground/70 text-xs">
              {running ? "Still running." : "No output was kept."}
            </p>
          )}
          <button
            type="button"
            onClick={() =>
              void goToMessage(task.messageId)
                .then((found) => {
                  if (!found) toast.error("Couldn't find that reply")
                })
                .catch(() => toast.error("Couldn't open that reply"))
            }
            className="cursor-pointer self-start rounded-sm text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            Show in the chat
          </button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
