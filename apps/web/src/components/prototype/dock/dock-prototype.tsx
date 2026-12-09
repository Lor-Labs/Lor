import { LOR_USER_ID } from "@repo/db/constants"
import type { AgentWork } from "@repo/realtime-types"
import { faceRef } from "@repo/utils/faces"
import { useCallback, useState } from "react"
import type { ChannelAgent } from "@/components/agent/channel-agent"
import { ChatDock, type DockTyper } from "@/components/chat/chat-dock"

// Dev-only: the lab for the dock on a chat's composer (chat-dock.tsx). The
// dock only shows with a live agent turn or someone typing, so this plays
// those signals by hand: start a turn, change its work, land a step, finish
// or fail it, add a second agent and people typing, and an ask.

const CAST = [
  { id: "rune", name: "Rune", creature: faceRef("lor", "#8e5bff") },
  { id: "sage", name: "Sage", creature: faceRef("ghost", "#12b8a6") },
  { id: "bolt", name: "Bolt", creature: faceRef("automaton", "#2b8bff") },
]
const PEOPLE = [
  { userId: "maya", name: "Maya Kim" },
  { userId: "dana", name: "Dana Ruiz" },
]
const WORKS: AgentWork[] = ["thinking", "reading", "writing", "computer"]

type Turn = { work: AgentWork; steps: number; since: number }

function Chip({
  children,
  onClick,
  on,
}: {
  children: string
  onClick: () => void
  on?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className="cursor-pointer rounded-full border border-border px-3 py-1 text-[13px] text-foreground/80 outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] aria-pressed:bg-foreground/[0.1] aria-pressed:text-foreground"
    >
      {children}
    </button>
  )
}

export function DockPrototype() {
  const [turns, setTurns] = useState<Record<string, Turn>>({})
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  // Typing stopped but the turn goes on (after a post, or a slow worker).
  const [quiet, setQuiet] = useState<string[]>([])
  const [typing, setTyping] = useState<string[]>([])
  const [asking, setAsking] = useState(false)

  const agentOf = useCallback(
    (agentId: string | null | undefined): ChannelAgent | null => {
      const agent = CAST.find((item) => item.id === agentId)
      return agent
        ? {
            ...agent,
            channelId: "lab",
            // Resting once its turn is over, as the worker's signal does.
            state: turns[agent.id] ? "working" : "asleep",
            failed: Boolean(failed[agent.id]),
          }
        : null
    },
    [failed, turns]
  )
  const typers: DockTyper[] = [
    ...Object.entries(turns)
      .filter(([agentId]) => !quiet.includes(agentId))
      .map(([agentId, turn]) => ({
        userId: LOR_USER_ID,
        agentId,
        name: agentId,
        ...turn,
      })),
    ...PEOPLE.filter((person) => typing.includes(person.userId)),
  ]
  const end = (agentId: string, fails: boolean) => {
    setFailed((now) => ({ ...now, [agentId]: fails }))
    setQuiet((now) => now.filter((id) => id !== agentId))
    setTurns(({ [agentId]: _, ...rest }) => rest)
    if (fails) {
      setTimeout(() => setFailed((now) => ({ ...now, [agentId]: false })), 5000)
    }
  }
  const rune = CAST[0]

  return (
    <div className="flex min-h-svh flex-col items-center bg-background px-6 py-16 text-foreground">
      <div className="flex w-full max-w-[776px] flex-col gap-8">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-semibold text-xl">The dock on the composer</h1>
          <p className="text-[14px] text-muted-foreground">
            Who is at work or typing, in the row where "is typing" used to be.
            Start a turn, then change what it does.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          {CAST.map((agent) => {
            const turn = turns[agent.id]
            return (
              <div key={agent.id} className="flex flex-wrap items-center gap-2">
                <span className="w-14 font-medium text-[13px]">
                  {agent.name}
                </span>
                {WORKS.map((work) => (
                  <Chip
                    key={work}
                    on={turn?.work === work}
                    onClick={() =>
                      setTurns((now) => ({
                        ...now,
                        [agent.id]: {
                          steps: now[agent.id]?.steps ?? 0,
                          since: now[agent.id]?.since ?? Date.now(),
                          work,
                        },
                      }))
                    }
                  >
                    {work}
                  </Chip>
                ))}
                <Chip
                  onClick={() =>
                    setTurns((now) => {
                      const current = now[agent.id]
                      return current
                        ? {
                            ...now,
                            [agent.id]: {
                              ...current,
                              steps: current.steps + 1,
                            },
                          }
                        : now
                    })
                  }
                >
                  a step lands
                </Chip>
                <Chip
                  on={quiet.includes(agent.id)}
                  onClick={() =>
                    setQuiet((now) =>
                      now.includes(agent.id)
                        ? now.filter((id) => id !== agent.id)
                        : [...now, agent.id]
                    )
                  }
                >
                  typing stops
                </Chip>
                <Chip onClick={() => end(agent.id, false)}>done</Chip>
                <Chip onClick={() => end(agent.id, true)}>fails</Chip>
              </div>
            )
          })}
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-14 font-medium text-[13px]">People</span>
            {PEOPLE.map((person) => (
              <Chip
                key={person.userId}
                on={typing.includes(person.userId)}
                onClick={() =>
                  setTyping((now) =>
                    now.includes(person.userId)
                      ? now.filter((id) => id !== person.userId)
                      : [...now, person.userId]
                  )
                }
              >
                {`${person.name.split(" ")[0]} types`}
              </Chip>
            ))}
            <Chip on={asking} onClick={() => setAsking((now) => !now)}>
              Rune asked you
            </Chip>
          </div>
        </div>

        <div className="rounded-2xl border border-border/70 bg-background py-3">
          <div className="h-24" />
          <ChatDock
            typers={typers}
            agentOf={agentOf}
            personOf={(userId) => {
              const person = PEOPLE.find((item) => item.userId === userId)
              return person ? { name: person.name, image: null } : undefined
            }}
            ask={
              asking && rune
                ? {
                    agent: agentOf(rune.id),
                    title: "Rune asked you · 10:14 AM",
                    text: "OK to refund 1182?",
                    action: "Reply",
                    onOpen: () => {},
                    onAct: () => setAsking(false),
                    onDismiss: () => setAsking(false),
                  }
                : null
            }
          />
          <div className="px-4">
            <div className="flex h-[50px] items-center rounded-[18px] border border-input bg-card px-4 text-[15px] text-muted-foreground">
              Message product
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
