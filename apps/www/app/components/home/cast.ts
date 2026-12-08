import type { CreatureId } from "@repo/utils/bestiary"
import { stillOf, stillSvg } from "@repo/utils/face-stills"
import { faceRef } from "@repo/utils/faces"

// The homepage's example agents at Kestrel, the made-up company in every
// scene. Faces are the app's own creatures in each agent's colour.
export type Agent = { name: string; creature: CreatureId; color: string }

export const RUNE: Agent = { name: "Rune", creature: "lor", color: "#8e5bff" }
export const VESPER: Agent = {
  name: "Vesper",
  creature: "ghost",
  color: "#12b8a6",
}
export const BOLT: Agent = {
  name: "Bolt",
  creature: "automaton",
  color: "#ff6a14",
}
export const ENG_BOT: Agent = {
  name: "Eng bot",
  creature: "kraken",
  color: "#ff4fa0",
}

// The flat still an agent posts with in Discord or Slack (decision 42 in
// reference/agents-and-chats.md), as an image. A negative pad crops in.
export function stillSrc(agent: Agent, pad: number) {
  const svg = stillSvg(stillOf(faceRef(agent.creature, agent.color)), {
    size: 64,
    pad,
  })
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
