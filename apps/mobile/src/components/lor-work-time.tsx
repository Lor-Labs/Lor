import { formatWorkTime } from "@repo/utils/date"
import { useEffect, useState } from "react"
import { Text } from "react-native"
import { Shimmer } from "@/components/shimmer"
import type { Message } from "@/lib/api-types"

// Web lor-work-time.tsx port. A Lor reply's work time runs from its run's
// start (the reply's creation until a worker claims it) to its finish.
export function lorWorkStart(message: Message): string {
  return message.lorRun?.startedAt ?? message.createdAt
}

export function lorWorkedMs(message: Message): number | null {
  const finishedAt = message.lorRun?.finishedAt
  if (!finishedAt) return null
  const ms = Date.parse(finishedAt) - Date.parse(lorWorkStart(message))
  return Number.isFinite(ms) ? ms : null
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
    <Shimmer>
      <Text
        className="mb-one text-xs text-muted"
        numberOfLines={2}
        style={{ fontVariant: ["tabular-nums"] }}
      >
        Working for {formatWorkTime(now - Date.parse(since))}
        {background ? ` · ${background}` : null}
      </Text>
    </Shimmer>
  )
}
