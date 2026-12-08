import type { AgentWork } from "@repo/realtime-types"
import { cn } from "@repo/ui/lib/utils"
import type { CreatureState } from "@repo/utils/bestiary"
import type { FaceRef } from "@repo/utils/faces"
import { AgentCreature } from "@/components/agent/agent-creature"

// An agent's face where a person's round avatar would be. A creature fills
// about five eighths of its box, so it is drawn a fifth larger than the slot
// and overhangs it: beside a photo of the same `size` the two read as one
// size (the chat's 48px face in a 40px avatar column).
export function AgentAvatar({
  creature,
  size,
  state,
  still = true,
  perform,
  work,
  steps,
  failed,
  label,
  title,
  className,
}: {
  creature: FaceRef
  // The person's avatar it stands in for, in px.
  size: number
  state?: CreatureState
  still?: boolean
  // The one place that performs what the agent is doing (AgentFace).
  perform?: boolean
  // What its turn is doing, tool calls landed, and whether it failed
  // (AgentFace).
  work?: AgentWork | null
  steps?: number
  failed?: boolean
  label?: string
  title?: string
  className?: string
}) {
  return (
    <span
      title={title}
      className={cn("flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <AgentCreature
        creature={creature}
        size={Math.round(size * 1.2)}
        state={state}
        still={still}
        perform={perform}
        work={work}
        steps={steps}
        failed={failed}
        label={label}
      />
    </span>
  )
}
