import type {
  LorToolCall,
  LorToolCallUpdate,
  LorToolTask,
} from "@repo/db/schema"
import { claudeCodeToolDetail } from "./pi-events"

// Claude Code subagents and background tasks in the run trail (LOR-137). The
// bridge forwards what the main agent's own stream leaves out as raw Claude
// Agent SDK messages: a subagent's messages (they carry parent_tool_use_id,
// the Agent call that started it) and the task_* system messages. Here they
// become trail rows: a subagent's steps nest under its Agent call, and the
// call that started a subagent, background command or monitor carries its
// live state.

type Json = Record<string, unknown>

const asRecord = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : undefined
const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined
const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

// The adapter's names for Claude Code's own tools (its NATIVE_TO_COMMON), so
// a subagent's steps get the labels and details of the main agent's.
const COMMON_NAMES: Record<string, string> = {
  Read: "read",
  Write: "write",
  Edit: "edit",
  Bash: "bash",
  Glob: "glob",
  Grep: "grep",
  WebSearch: "webSearch",
}
const HOST_TOOL_PREFIX = "mcp__harness-tools__"
// A progress line; and a subagent's report or a failed step's error, which
// are read in full.
const MAX_PROGRESS_CHARS = 300
const MAX_REPORT_CHARS = 4_000

// A subagent can take hundreds of steps, and every one is saved on the
// reply: each keeps a shorter result and diff than the main agent's own.
const MAX_STEP_SUMMARY_CHARS = 1_500
const MAX_STEP_PATCH_CHARS = 4_000

function boundStep(
  toolName: string,
  step: ReturnType<typeof claudeCodeToolDetail>
): ReturnType<typeof claudeCodeToolDetail> {
  const summary = step.detail?.summary
  const patch = step.diff?.patch
  const cut = patch ? patch.lastIndexOf("\n", MAX_STEP_PATCH_CHARS) : -1
  return {
    ...step,
    ...(summary && summary.length > MAX_STEP_SUMMARY_CHARS
      ? {
          detail: {
            ...step.detail,
            // A command's end says how it went; a search's start, what it found.
            summary:
              toolName === "bash"
                ? `…${summary.slice(-MAX_STEP_SUMMARY_CHARS)}`
                : `${summary.slice(0, MAX_STEP_SUMMARY_CHARS)}…`,
          },
        }
      : {}),
    ...(step.diff && patch && patch.length > MAX_STEP_PATCH_CHARS
      ? {
          diff: {
            ...step.diff,
            patch: patch.slice(0, cut > 0 ? cut : MAX_STEP_PATCH_CHARS),
            truncated: true,
          },
        }
      : {}),
  }
}

// A tool result's text: one string, or text blocks.
function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => asString(asRecord(block)?.text) ?? "")
    .filter(Boolean)
    .join("\n")
}

function taskKind(
  taskType: string | undefined,
  toolName: string | undefined
): LorToolTask["kind"] | null {
  if (toolName === "Monitor" || taskType?.startsWith("monitor"))
    return "monitor"
  if (taskType === "local_agent" || taskType === "local_workflow")
    return "agent"
  if (taskType === "local_bash") return "command"
  // task_updated and task_notification do not name the type: the call does.
  if (!taskType) {
    return toolName === "Agent"
      ? "agent"
      : toolName === "bash"
        ? "command"
        : null
  }
  return null
}

const ENDED: Record<string, LorToolTask["status"]> = {
  completed: "completed",
  failed: "failed",
  stopped: "stopped",
  killed: "stopped",
}

// The bridge's own notice (Lor's patch): the main agent is idle and only
// background work keeps the turn open, or it works again. Null for any
// other message.
export function backgroundWait(message: unknown): boolean | null {
  const record = asRecord(message)
  if (record?.type !== "system" || record.subtype !== "lor_background_wait") {
    return null
  }
  return record.waiting === true
}

export type ClaudeTaskTrail = {
  // A call of the main agent, so a task it starts knows its tool.
  noteCall: (toolCallId: string, toolName: string) => void
  // One raw SDK message; whether it was a subagent's or a task's.
  observe: (message: unknown) => boolean
  // The turn is over: Claude Code is closed, so what still ran was stopped.
  settle: () => void
}

export function createClaudeTaskTrail(input: {
  label: (toolName: string, input: unknown) => string
  // Where in the answer's text a new row sits.
  at: () => number
  emit: (event: LorToolCallUpdate) => void
  // A subagent's tool ran in the sandbox (the work folder may have changed).
  onSandboxTool?: () => void
  // Calls whose task still ran when the turn paused on an approval. The run
  // that finishes the turn has a reply of its own, so their rows are put on
  // it at once: the steps, state and report that follow name these calls.
  carried?: LorToolCall[]
}): ClaudeTaskTrail {
  // `mainStream`: the call's result arrives on the main stream, not here.
  const calls = new Map<
    string,
    { toolName: string; input?: unknown; mainStream: boolean }
  >()
  // Claude Code's task id to the call that started it.
  const taskCalls = new Map<string, string>()
  const tasks = new Map<string, LorToolTask>()

  const setTask = (toolCallId: string, next: LorToolTask) => {
    const current = tasks.get(toolCallId)
    if (current && JSON.stringify(current) === JSON.stringify(next)) return
    tasks.set(toolCallId, next)
    input.emit({ toolCallId, task: next })
  }

  for (const call of input.carried ?? []) {
    if (!call.task) continue
    calls.set(call.toolCallId, { toolName: call.toolName, mainStream: true })
    tasks.set(call.toolCallId, call.task)
    input.emit({
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      label: call.label,
      at: input.at(),
      task: call.task,
      ...(call.parentToolCallId
        ? { parentToolCallId: call.parentToolCallId }
        : {}),
    })
  }

  const subagentMessage = (message: Json, parent: string) => {
    const content = asRecord(message.message)?.content
    if (!Array.isArray(content)) return
    if (message.type === "assistant") {
      for (const block of content) {
        const use = asRecord(block)
        const id = asString(use?.id)
        const name = asString(use?.name)
        if (use?.type !== "tool_use" || !id || !name) continue
        // Lor's own tools reach the trail through the main stream; here they
        // only learn which subagent called them.
        const host = name.startsWith(HOST_TOOL_PREFIX)
        const toolName = host
          ? name.slice(HOST_TOOL_PREFIX.length)
          : (COMMON_NAMES[name] ?? name)
        calls.set(id, { toolName, input: use.input, mainStream: host })
        input.emit({
          toolCallId: id,
          toolName,
          label: input.label(toolName, use.input),
          at: input.at(),
          parentToolCallId: parent,
        })
      }
      return
    }
    if (message.type !== "user") return
    const results = content.filter(
      (block) => asRecord(block)?.type === "tool_result"
    )
    for (const block of results) {
      const result = asRecord(block)
      const id = asString(result?.tool_use_id)
      const call = id ? calls.get(id) : undefined
      if (!id || !call || call.mainStream) continue
      input.onSandboxTool?.()
      if (result?.is_error) {
        input.emit({
          toolCallId: id,
          status: "error",
          detail: {
            summary: resultText(result.content).slice(0, MAX_REPORT_CHARS),
          },
        })
        continue
      }
      // Claude Code's structured result is on the message when it answers
      // one call; otherwise the result block's own text.
      const output =
        results.length === 1 && message.tool_use_result !== undefined
          ? message.tool_use_result
          : resultText(result?.content)
      input.emit({
        toolCallId: id,
        ...boundStep(
          call.toolName,
          claudeCodeToolDetail(call.toolName, call.input, output)
        ),
      })
    }
  }

  const taskMessage = (message: Json) => {
    if (message.ambient === true || message.skip_transcript === true) return
    const taskId = asString(message.task_id)
    if (!taskId) return
    const named = asString(message.tool_use_id)
    if (named) taskCalls.set(taskId, named)
    const toolCallId = named ?? taskCalls.get(taskId)
    if (!toolCallId) return
    const current = tasks.get(toolCallId)
    const usage = asRecord(message.usage)
    const counts = {
      ...(asNumber(usage?.tool_uses) !== undefined
        ? { toolUses: asNumber(usage?.tool_uses) }
        : {}),
      ...(asNumber(usage?.total_tokens) !== undefined
        ? { tokens: asNumber(usage?.total_tokens) }
        : {}),
      ...(asNumber(usage?.duration_ms) !== undefined
        ? { durationMs: asNumber(usage?.duration_ms) }
        : {}),
    }
    const kind =
      current?.kind ??
      taskKind(asString(message.task_type), calls.get(toolCallId)?.toolName)
    if (!kind) return
    switch (message.subtype) {
      case "task_started": {
        const background = message.is_backgrounded === true
        // Every command Claude Code runs is a task; only one left running
        // in the background is shown as one.
        if (kind !== "agent" && !background) return
        const agentType = asString(message.subagent_type)
        setTask(toolCallId, {
          kind,
          status: "running",
          ...(agentType ? { agentType } : {}),
          ...(background ? { background } : {}),
        })
        return
      }
      case "task_progress": {
        if (!current || current.status !== "running") return
        const summary = asString(message.summary)
        setTask(toolCallId, {
          ...current,
          ...counts,
          ...(summary ? { summary: summary.slice(0, MAX_PROGRESS_CHARS) } : {}),
        })
        return
      }
      case "task_updated": {
        const patch = asRecord(message.patch)
        const status = asString(patch?.status)
        const ended = status ? ENDED[status] : undefined
        // A command or a subagent the main agent stopped waiting for.
        const background = patch?.is_backgrounded === true
        if (!current) {
          if (!background) return
          setTask(toolCallId, { kind, status: ended ?? "running", background })
          return
        }
        if (current.status !== "running") return
        setTask(toolCallId, {
          ...current,
          ...(background ? { background } : {}),
          ...(ended ? { status: ended } : {}),
        })
        return
      }
      case "task_notification": {
        const ended = ENDED[asString(message.status) ?? ""]
        // A command that ran in the foreground has no row to end.
        if (!ended || (!current && kind !== "agent")) return
        // A subagent's summary is its whole report (one started in the
        // background has no other); a command's says how it exited.
        const summary = asString(message.summary)
        setTask(toolCallId, {
          ...(current ?? { kind }),
          ...counts,
          status: ended,
          ...(summary ? { summary: summary.slice(0, MAX_REPORT_CHARS) } : {}),
        })
        return
      }
    }
  }

  return {
    noteCall(toolCallId, toolName) {
      if (!calls.has(toolCallId)) {
        calls.set(toolCallId, { toolName, mainStream: true })
      }
    },
    observe(value) {
      const message = asRecord(value)
      if (!message) return false
      const parent = asString(message.parent_tool_use_id)
      if (parent) {
        subagentMessage(message, parent)
        return true
      }
      if (message.type !== "system") return false
      switch (message.subtype) {
        case "task_started":
        case "task_progress":
        case "task_updated":
        case "task_notification":
          taskMessage(message)
          return true
        default:
          return false
      }
    },
    settle() {
      for (const [toolCallId, task] of tasks) {
        if (task.status === "running") {
          setTask(toolCallId, { ...task, status: "stopped" })
        }
      }
    },
  }
}
