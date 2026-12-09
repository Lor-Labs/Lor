import { Loading03Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { formatWorkTime } from "@repo/utils/date"
import { useEffect, useState } from "react"
import type { Message } from "@/lib/api-types"

// A Lor reply's work time runs from its run's start (the reply's creation
// until a worker claims it) to its finish.
export function lorWorkStart(
  message: Pick<Message, "createdAt" | "lorRun">
): string {
  return message.lorRun?.startedAt ?? message.createdAt
}

export function lorWorkedMs(
  message: Pick<Message, "createdAt" | "lorRun" | "lorToolCalls">
): number | null {
  const finishedAt = message.lorRun?.finishedAt
  if (!finishedAt) return agentPostWorkedMs(message)
  const ms = Date.parse(finishedAt) - Date.parse(lorWorkStart(message))
  return Number.isFinite(ms) ? ms : null
}

// An agent's post in a chat carries the tool calls made since its previous
// post: it worked from the first of them until it posted.
function agentPostWorkedMs(
  message: Pick<Message, "createdAt" | "lorToolCalls">
): number | null {
  const first = (message.lorToolCalls ?? [])
    .flatMap((call) => (call.startedAt ? [Date.parse(call.startedAt)] : []))
    .sort((a, b) => a - b)[0]
  if (first === undefined) return null
  const ms = Date.parse(message.createdAt) - first
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

// "Working for 1m 12s" above an in-flight Lor reply, ticking each second.
// `background` says what else still runs (a subagent, a background command),
// so a turn that is only waiting on it does not read as stuck.
export function LorWorkingFor({
  since,
  background = null,
}: {
  since: string
  background?: string | null
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  return (
    <div className="mb-2 flex items-center gap-2 text-[13px] text-muted-foreground">
      <HugeiconsIcon
        icon={Loading03Icon}
        className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
        strokeWidth={2}
      />
      <span className="tabular-nums">
        Working for {formatWorkTime(now - Date.parse(since))}
      </span>
      {background && (
        <span className="min-w-0 truncate text-muted-foreground/70">
          · {background}
        </span>
      )}
    </div>
  )
}
