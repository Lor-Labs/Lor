import type { SessionTask as SharedSessionTask } from "@repo/utils/lor-tasks"
import type { LorToolCallView } from "@/lib/api-types"

// Claude Code subagents and background tasks in a reply's trail (LOR-137).
// The rules and wording are shared with mobile in @repo/utils/lor-tasks.
export {
  collectSessionTasks,
  nestToolCalls,
  runningTasksNote,
  settledTaskStatus,
  taskMeta,
  taskStatusLabel,
  taskTitle,
} from "@repo/utils/lor-tasks"

export type LorToolTaskView = NonNullable<LorToolCallView["task"]>
export type SessionTask = SharedSessionTask<LorToolCallView>
