import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { LOR_USER_ID } from "@repo/db/constants"
import type { AgentWork } from "@repo/realtime-types"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import { formatWorkTime } from "@repo/utils/date"
import { faceColor } from "@repo/utils/faces"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useEffect, useRef, useState } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import { type ChannelAgent, useAgentOf } from "@/components/agent/channel-agent"
import { type AgentAsk, useAgentAsk } from "@/components/chat/agent-ask"
import { UserAvatar } from "@/components/ui/user-avatar"

// The dock on a chat's composer: who is at work or typing right now, in the
// row where "is typing" used to be. It sits outside the scrolling thread, so
// a long run is never buried under newer messages. One pile of faces on the
// left (agents first, then people typing) and one line of words. It is the
// one place an agent's face acts out its turn (AgentFace `perform`). Its row
// is always there, so the thread never resizes as people start and stop.

export type DockTyper = {
  userId: string
  // Which agent, when Lor types: agents share Lor's user id.
  agentId?: string | null
  name: string
  work?: AgentWork | null
  steps?: number
  // When the agent's turn began (epoch ms), once the worker says.
  since?: number | null
}

export type DockPerson = {
  name: string
  image: string | null
  avatarColor?: string | null
}

type AgentOf = (agentId: string | null | undefined) => ChannelAgent | null

type DockAgent = {
  agent: ChannelAgent
  work: AgentWork | null
  steps: number
  since: number
}

// The word for what a turn is doing (typing:update `work`).
const WORK_WORD: Record<AgentWork, string> = {
  thinking: "Thinking",
  reading: "Reading",
  writing: "Writing",
  computer: "On its computer",
}

// A finished turn's face stays for its flip; a failed one long enough to
// read (channel-agent.tsx FAILED_FOR_MS).
const DONE_FOR_MS = 900
// How long a face waits, once its typing stops, to hear the turn is over.
const END_GRACE_MS = 700
const FAILED_FOR_MS = 5_000
const MAX_FACES = 5

const SLOT_IN = { duration: 0.18, ease: EASE_OUT }
const SLOT_OUT = { duration: 0.15, ease: EASE_OUT }

function typingText(names: string[]) {
  const [first, second] = names
  if (!first) return ""
  if (names.length === 1) return `${first} is typing`
  if (names.length === 2 && second) return `${first} and ${second} are typing`
  return `${first} and ${names.length - 1} others are typing`
}

type Leaving = DockAgent & {
  phase: "working" | "done" | "failed"
  until: number
}

// The agents the dock shows: the ones typing, and for a moment the ones that
// just stopped, so the face can flip (done) or sag (failed) before it goes.
// A turn is known to be over when the worker says so ("agent:working"
// false, which rests the agent): typing that merely lapses, or stops after
// a post while the turn goes on, fades out with no flip.
function useDockAgents(typers: DockTyper[], agentOf: AgentOf) {
  // When each was first seen at work here: its clock until the signal says.
  const seen = useRef(new Map<string, number>())
  const [left, setLeft] = useState<
    (DockAgent & { leftAt: number; endedAt?: number })[]
  >([])
  const previous = useRef<DockAgent[]>([])
  const [, setTick] = useState(0)

  const working: DockAgent[] = []
  for (const typer of typers) {
    if (typer.userId !== LOR_USER_ID) continue
    const agent = agentOf(typer.agentId)
    // A turn that failed or ended stops here at once; its typing lingers a
    // few seconds.
    if (!agent || agent.failed || agent.state === "asleep") continue
    if (working.some((item) => item.agent.id === agent.id)) continue
    let since = seen.current.get(agent.id)
    if (since === undefined) {
      since = Date.now()
      seen.current.set(agent.id, since)
    }
    working.push({
      agent,
      work: typer.work ?? null,
      steps: typer.steps ?? 0,
      since: typer.since ?? since,
    })
  }

  const workingKey = working.map((item) => item.agent.id).join(",")
  // Runs when who is working changes, and reads the latest list.
  useEffect(() => {
    const gone = previous.current.filter(
      (before) => !working.some((now) => now.agent.id === before.agent.id)
    )
    previous.current = working
    if (gone.length === 0) return
    const leftAt = Date.now()
    for (const item of gone) seen.current.delete(item.agent.id)
    setLeft((list) => [
      ...list.filter(
        (item) =>
          leftAt - item.leftAt < 2 * FAILED_FOR_MS &&
          !gone.some((other) => other.agent.id === item.agent.id)
      ),
      ...gone.map((item) => ({ ...item, leftAt })),
    ])
  }, [workingKey])

  // The moment each one's turn was seen to be over.
  const endedKey = left
    .filter(
      (item) =>
        item.endedAt === undefined && agentOf(item.agent.id)?.state === "asleep"
    )
    .map((item) => item.agent.id)
    .join(",")
  useEffect(() => {
    if (!endedKey) return
    const ids = new Set(endedKey.split(","))
    const endedAt = Date.now()
    setLeft((list) =>
      list.map((item) =>
        ids.has(item.agent.id) && item.endedAt === undefined
          ? { ...item, endedAt }
          : item
      )
    )
  }, [endedKey])

  const now = Date.now()
  const leaving = left.flatMap((item): Leaving[] => {
    if (working.some((other) => other.agent.id === item.agent.id)) return []
    // Read now: the failure can land just after the typing stops.
    const failed = Boolean(agentOf(item.agent.id)?.failed)
    const until = failed
      ? item.leftAt + FAILED_FOR_MS
      : item.endedAt !== undefined
        ? item.endedAt + DONE_FOR_MS
        : item.leftAt + END_GRACE_MS
    if (until <= now) return []
    const phase = failed
      ? "failed"
      : item.endedAt !== undefined
        ? "done"
        : "working"
    return [{ ...item, phase, until }]
  })
  const soonest =
    leaving.length > 0 ? Math.min(...leaving.map((item) => item.until)) : 0
  useEffect(() => {
    if (soonest === 0) return
    const timer = setTimeout(
      () => setTick((tick) => tick + 1),
      Math.max(0, soonest - Date.now()) + 30
    )
    return () => clearTimeout(timer)
  }, [soonest])

  return { working, leaving }
}

function Clock({ since }: { since: number }) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <span className="font-mono text-[11.5px] text-muted-foreground tabular-nums">
      {formatWorkTime(Date.now() - since)}
    </span>
  )
}

// An agent's face in the pile. It arrives asleep for one frame, so the face
// plays its wake as the turn starts; leaving, it flips or sags.
function DockFace({
  item,
  phase,
  performs,
}: {
  item: DockAgent
  phase: "working" | "done" | "failed"
  performs: boolean
}) {
  const [awake, setAwake] = useState(false)
  useEffect(() => setAwake(true), [])
  return (
    <AgentCreature
      creature={item.agent.creature}
      size={34}
      state={phase === "working" ? (awake ? "working" : "asleep") : "idle"}
      perform={performs && phase === "working"}
      work={item.work}
      steps={item.steps}
      failed={phase === "failed"}
      label={item.agent.name}
      className="-m-[3px]"
    />
  )
}

// What one agent is doing: the word in its own colour, and its clock.
function AgentWords({ item }: { item: DockAgent }) {
  return (
    <>
      <span
        className="truncate font-medium"
        // Pulled toward the text colour, so a pale face still reads on a
        // light surface.
        style={{
          color: `color-mix(in oklab, ${faceColor(item.agent.creature)} 62%, var(--foreground))`,
        }}
      >
        {WORK_WORD[item.work ?? "thinking"]}
      </span>
      <Clock since={item.since} />
    </>
  )
}

// The pile spreads apart while the pointer rests on it, each face with its
// own words. A short wait first, so passing over it on the way to the
// composer does nothing; a tap or keyboard focus opens it at once.
const SPREAD_AFTER_MS = 120

function useSpread(enabled: boolean) {
  const [spread, setSpread] = useState(false)
  const [node, setNode] = useState<HTMLElement | null>(null)
  // Listened to on the element itself: a face redraws its shapes every
  // frame, so the pointer's last target is often gone from the page and
  // React never hears it leave.
  useEffect(() => {
    if (!node || !enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return
      clearTimeout(timer)
      timer = setTimeout(() => setSpread(true), SPREAD_AFTER_MS)
    }
    const leave = (event: PointerEvent) => {
      clearTimeout(timer)
      if (event.pointerType === "mouse") setSpread(false)
    }
    const up = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") setSpread((now) => !now)
    }
    const focus = () => {
      if (node.matches(":focus-visible")) setSpread(true)
    }
    const blur = () => setSpread(false)
    node.addEventListener("pointerenter", enter)
    node.addEventListener("pointerleave", leave)
    node.addEventListener("pointerup", up)
    node.addEventListener("focus", focus)
    node.addEventListener("blur", blur)
    return () => {
      clearTimeout(timer)
      node.removeEventListener("pointerenter", enter)
      node.removeEventListener("pointerleave", leave)
      node.removeEventListener("pointerup", up)
      node.removeEventListener("focus", focus)
      node.removeEventListener("blur", blur)
    }
  }, [node, enabled])
  if (!enabled && spread) setSpread(false)
  return { spread: enabled && spread, ref: setNode }
}

function TypingDots() {
  return (
    <span
      aria-hidden
      className="absolute -right-[9px] -bottom-1 flex h-[10px] items-center gap-[2px] rounded-full bg-[color-mix(in_oklab,var(--foreground)_24%,var(--background))] px-[3px] ring-2 ring-background"
    >
      {[0, 160, 320].map((delay) => (
        <span
          key={delay}
          className="size-[2.5px] rounded-full bg-foreground/80 motion-safe:animate-pulse"
          style={{ animationDelay: `${delay}ms`, animationDuration: "1s" }}
        />
      ))}
    </span>
  )
}

export function ChatDock({
  typers,
  personOf,
  ask,
  agentOf,
}: {
  typers: DockTyper[]
  // A typing person's picture, from the chat's people.
  personOf: (userId: string) => DockPerson | undefined
  // A question or approval waiting on this person, out of view: it takes
  // the row ahead of work and typing.
  ask?: AgentAsk | null
  // The lab's agents (/prototype/dock); a chat's come from its provider.
  agentOf?: AgentOf
}) {
  const chatAgentOf = useAgentOf()
  const { working, leaving } = useDockAgents(typers, agentOf ?? chatAgentOf)
  const people = typers.filter((typer) => typer.userId !== LOR_USER_ID)

  const agents = [
    ...working.map((item) => ({ item, phase: "working" as const })),
    ...leaving.map((item) => ({ item, phase: item.phase })),
  ].sort((a, b) => a.item.since - b.item.since)
  const faces = [
    ...agents.map((entry) => ({ kind: "agent" as const, ...entry })),
    ...people.map((typer) => ({ kind: "person" as const, typer })),
  ]
  const shown = faces.slice(0, MAX_FACES)
  const more = faces.length - shown.length
  const lastPerson = [...shown].reverse().find((face) => face.kind === "person")
  const performer = working[0]?.agent.id
  const { spread, ref: spreadRef } = useSpread(faces.length > 1)
  const reducedMotion = useReducedMotion()
  // No bounce: nothing was thrown. Reduced motion keeps only the fades.
  const spreadMotion = reducedMotion
    ? { duration: 0 }
    : { type: "spring" as const, duration: spread ? 0.2 : 0.15, bounce: 0 }

  const failed = leaving.filter((item) => item.phase === "failed")
  const names = people.map((typer) => typer.name.split(" ")[0] ?? typer.name)
  const only = working.length === 1 ? working[0] : undefined
  const sentence =
    failed.length > 0
      ? `${failed.map((item) => item.agent.name).join(" and ")} couldn't finish`
      : only
        ? `${only.agent.name} is ${WORK_WORD[only.work ?? "thinking"].toLowerCase()}`
        : working.length === 2
          ? `${working[0]?.agent.name} and ${working[1]?.agent.name} are working`
          : working.length > 2
            ? `${working.length} agents working`
            : typingText(names)

  return (
    <div className="relative h-8 shrink-0 px-7">
      <AnimatePresence initial={false}>
        {ask ? (
          <motion.div
            key="ask"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: SLOT_IN }}
            exit={{ opacity: 0, transition: SLOT_OUT }}
            className="absolute inset-x-7 bottom-0 flex h-8 items-center gap-2 text-[13.5px]"
          >
            <button
              type="button"
              onClick={ask.onOpen}
              title="Show the message"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span className="flex size-7 shrink-0 items-center justify-center">
                {ask.agent && (
                  <AgentCreature
                    creature={ask.agent.creature}
                    size={34}
                    state="needs_you"
                    className="-m-[3px]"
                  />
                )}
              </span>
              <span className="shrink-0 font-medium text-foreground">
                {ask.title}
              </span>
              {ask.text && (
                <span className="truncate text-muted-foreground">
                  {ask.text}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={ask.onAct}
              className="shrink-0 cursor-pointer rounded-full bg-agent/12 px-2.5 py-0.5 font-medium text-[13px] text-agent outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-agent/20 focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97]"
            >
              {ask.action}
            </button>
            {ask.onDismiss && (
              <button
                type="button"
                onClick={ask.onDismiss}
                aria-label="Dismiss: no answer needed"
                title="No answer needed"
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <HugeiconsIcon
                  icon={Cancel01Icon}
                  className="size-3.5"
                  strokeWidth={2}
                />
              </button>
            )}
          </motion.div>
        ) : faces.length > 0 ? (
          <motion.div
            key="activity"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: SLOT_IN }}
            exit={{ opacity: 0, transition: SLOT_OUT }}
            className="absolute inset-x-7 bottom-0 flex h-8 items-center"
          >
            <output className="sr-only">{sentence}</output>
            <button
              type="button"
              aria-label="Who is working and typing"
              tabIndex={faces.length > 1 ? 0 : -1}
              aria-expanded={spread}
              ref={spreadRef}
              className={cn(
                "flex h-8 min-w-0 max-w-full items-center rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                faces.length > 1 ? "cursor-default" : "pointer-events-none"
              )}
            >
              <AnimatePresence initial={false} mode="popLayout">
                {shown.map((face, index) => {
                  const agent = face.kind === "agent" ? face : null
                  return (
                    <motion.span
                      key={
                        face.kind === "agent"
                          ? face.item.agent.id
                          : face.typer.userId
                      }
                      layout="position"
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1, transition: SLOT_IN }}
                      exit={{ opacity: 0, scale: 0.9, transition: SLOT_OUT }}
                      transition={{ layout: spreadMotion }}
                      className={cn(
                        "relative flex h-7 shrink-0 items-center",
                        !spread && index > 0 && "-ml-[9px]"
                      )}
                      style={{ zIndex: shown.length - index }}
                    >
                      <span className="relative flex size-7 items-center justify-center">
                        {agent ? (
                          <DockFace
                            item={agent.item}
                            phase={agent.phase}
                            // Spread apart, each acts out its own turn.
                            performs={
                              spread || agent.item.agent.id === performer
                            }
                          />
                        ) : face.kind === "person" ? (
                          <>
                            <UserAvatar
                              size="sm"
                              name={face.typer.name}
                              src={personOf(face.typer.userId)?.image}
                              avatarColor={
                                personOf(face.typer.userId)?.avatarColor
                              }
                              className="size-7 text-[11px] ring-2 ring-background"
                            />
                            {(spread || face === lastPerson) && <TypingDots />}
                          </>
                        ) : null}
                      </span>
                      {spread && (
                        <motion.span
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1, transition: SLOT_IN }}
                          className={cn(
                            "flex items-baseline gap-1.5 whitespace-nowrap pr-5 text-[13.5px]",
                            agent ? "pl-2" : "pl-3.5"
                          )}
                        >
                          {agent ? (
                            agent.phase === "working" ? (
                              <AgentWords item={agent.item} />
                            ) : agent.phase === "failed" ? (
                              <span className="text-muted-foreground">
                                couldn't finish
                              </span>
                            ) : null
                          ) : face.kind === "person" ? (
                            <span className="text-muted-foreground">
                              {face.typer.name.split(" ")[0]} is typing
                            </span>
                          ) : null}
                        </motion.span>
                      )}
                    </motion.span>
                  )
                })}
              </AnimatePresence>
              {more > 0 && (
                <span className="relative -ml-[9px] flex size-7 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--foreground)_14%,var(--background))] font-medium text-[11px] text-foreground/80 ring-2 ring-background">
                  +{more}
                </span>
              )}
              {!spread && (
                <span
                  className={cn(
                    "flex min-w-0 items-baseline gap-2 text-[13.5px]",
                    // Past the last person's dots.
                    lastPerson ? "pl-4" : "pl-2.5"
                  )}
                >
                  {failed.length > 0 ? (
                    <span className="truncate text-muted-foreground">
                      {sentence}
                    </span>
                  ) : only ? (
                    <AgentWords item={only} />
                  ) : (
                    <span className="truncate font-medium text-foreground/80">
                      {sentence}
                    </span>
                  )}
                </span>
              )}
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

// A chat's dock, with what waits on the person there. Under
// ChannelAgentProvider, which the needs come from.
export function ChannelChatDock({
  typers,
  personOf,
  askable,
  ...asking
}: {
  typers: DockTyper[]
  personOf: (userId: string) => DockPerson | undefined
  // The chat has a composer to answer in.
  askable: boolean
} & Parameters<typeof useAgentAsk>[0]) {
  const ask = useAgentAsk(asking)
  return (
    <ChatDock typers={typers} personOf={personOf} ask={askable ? ask : null} />
  )
}
