import { formatWorkTime } from "./date"

// Claude Code subagents and background tasks in a reply's trail (LOR-137),
// shared by web and mobile: the call that started one carries `task`, and
// each step a subagent took names that call as its parent.

export type LorTaskKind = "agent" | "command" | "monitor"
export type LorTaskStatus = "running" | "completed" | "failed" | "stopped"

type TaskState = { kind: LorTaskKind; status: LorTaskStatus }
type TaskCall = {
  toolCallId: string
  parentToolCallId?: string | null
  task?: TaskState | null
}

// A reply's calls with every subagent's steps taken out of the top level and
// kept under the top-level call they belong to (a subagent's own subagent
// lists under the first one).
export function nestToolCalls<
  T extends { toolCallId: string; parentToolCallId?: string | null },
>(toolCalls: T[]): { top: T[]; steps: Map<string, T[]> } {
  const byId = new Map(toolCalls.map((call) => [call.toolCallId, call]))
  const rootOf = (call: T): string | null => {
    let parent = call.parentToolCallId
    let root: string | null = null
    const seen = new Set([call.toolCallId])
    // Stop malformed cycles without limiting valid ancestry.
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      const found = byId.get(parent)
      if (!found) break
      root = found.toolCallId
      parent = found.parentToolCallId
    }
    return root
  }
  const top: T[] = []
  const steps = new Map<string, T[]>()
  for (const call of toolCalls) {
    const root = rootOf(call)
    if (!root) {
      top.push(call)
      continue
    }
    const list = steps.get(root)
    if (list) list.push(call)
    else steps.set(root, [call])
  }
  return { top, steps }
}

const LABEL_PREFIXES = ["Ran a subagent: ", "Ran ", "Watched "]

// What the task is for, without the trail label's verb ("Ran a subagent:").
export function taskTitle(call: {
  label: string
  task?: { kind: LorTaskKind } | null
}): string {
  const kind = call.task?.kind
  if (call.label === "Ran a subagent") return "Subagent"
  if (call.label === "Watched a command") return "Monitor"
  const prefix = LABEL_PREFIXES.find((p) => call.label.startsWith(p))
  const title = prefix ? call.label.slice(prefix.length) : call.label
  return title || (kind === "agent" ? "Subagent" : "Command")
}

export function taskStatusLabel(task: TaskState): string {
  switch (task.status) {
    case "running":
      return task.kind === "agent" ? "Working" : "Running"
    case "completed":
      return task.kind === "agent" ? "Done" : "Finished"
    case "failed":
      return "Failed"
    case "stopped":
      return "Stopped"
  }
}

// "12 steps · 1m 20s": what the task has done so far.
export function taskMeta(
  task: { toolUses?: number; durationMs?: number },
  stepCount: number
): string {
  const count = Math.max(task.toolUses ?? 0, stepCount)
  return [
    count > 0 ? `${count} step${count === 1 ? "" : "s"}` : null,
    task.durationMs ? formatWorkTime(task.durationMs) : null,
  ]
    .filter(Boolean)
    .join(" · ")
}

// What a live reply still has running beside the main agent, for its
// "Working for …" line: the turn stays open for these (LOR-137).
export function runningTasksNote(
  toolCalls: { task?: TaskState | null }[] | null | undefined
): string | null {
  let agents = 0
  let commands = 0
  for (const call of toolCalls ?? []) {
    if (call.task?.status !== "running") continue
    if (call.task.kind === "agent") agents++
    else commands++
  }
  const parts = [
    agents > 0 ? `${agents} subagent${agents === 1 ? "" : "s"}` : null,
    commands > 0
      ? `${commands} background command${commands === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean)
  return parts.length > 0 ? `${parts.join(" and ")} running` : null
}

// Every call made under each call, in the reply's order: a subagent's own
// steps and those of the subagents it started in turn.
function callsUnder<
  T extends { toolCallId: string; parentToolCallId?: string | null },
>(toolCalls: T[]): Map<string, T[]> {
  const byId = new Map(toolCalls.map((call) => [call.toolCallId, call]))
  const under = new Map<string, T[]>()
  for (const call of toolCalls) {
    const seen = new Set([call.toolCallId])
    let parent = call.parentToolCallId
    // Stop malformed cycles without limiting valid ancestry.
    while (parent && !seen.has(parent)) {
      const found = byId.get(parent)
      if (!found) break
      seen.add(parent)
      const list = under.get(parent)
      if (list) list.push(call)
      else under.set(parent, [call])
      parent = found.parentToolCallId
    }
  }
  return under
}

// A task's steps over the replies of its turn. A step both replies have (a
// subagent's own subagent, carried over an approval pause) is listed once,
// where it first was, as the newest reply has it.
function mergeSteps<T extends { toolCallId: string }>(
  earlier: T[],
  later: T[]
): T[] {
  const merged = new Map(earlier.map((step) => [step.toolCallId, step]))
  for (const step of later) merged.set(step.toolCallId, step)
  return [...merged.values()]
}

export type SessionTask<T extends TaskCall> = {
  call: T & { task: NonNullable<T["task"]> }
  steps: T[]
  messageId: string
  // The reply it belongs to is still streaming.
  live: boolean
}

// Every subagent and background task in the session's loaded replies, the
// newest first. A task that outlived an approval pause has a row on each
// reply of its turn: it is one entry, with the steps from all of them and
// the newest reply's state.
export function collectSessionTasks<T extends TaskCall>(
  messages: {
    id: string
    createdAt: string
    streaming?: boolean
    status?: string | null
    lorToolCalls?: T[] | null
  }[]
): SessionTask<T>[] {
  const tasks = new Map<string, SessionTask<T>>()
  const ordered = [...messages].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  )
  for (const message of ordered) {
    const calls = message.lorToolCalls ?? []
    if (!calls.some((call) => call.task)) continue
    // Each card lists what ran under its own call: a subagent started by
    // another subagent keeps its steps (nestToolCalls files those under the
    // outer one, for the chat trail).
    const steps = callsUnder(calls)
    for (const call of calls) {
      const task = call.task
      if (!task) continue
      const earlier = tasks.get(call.toolCallId)
      // Deleted first, so it takes the newest reply's place in the order.
      tasks.delete(call.toolCallId)
      tasks.set(call.toolCallId, {
        call: { ...call, task: task as NonNullable<T["task"]> },
        steps: mergeSteps(
          earlier?.steps ?? [],
          steps.get(call.toolCallId) ?? []
        ),
        messageId: message.id,
        live: message.streaming === true || message.status === "pending",
      })
    }
  }
  return [...tasks.values()].reverse()
}

// A task still marked running on a reply that has settled was cut off with
// its turn (an older reply, or one whose end was not recorded).
export function settledTaskStatus(
  task: { status: LorTaskStatus },
  live: boolean
): LorTaskStatus {
  return task.status === "running" && !live ? "stopped" : task.status
}
