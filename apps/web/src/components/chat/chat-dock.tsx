import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { LOR_USER_ID } from "@repo/db/constants"
import type { AgentTrailStep, AgentWork } from "@repo/realtime-types"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@repo/ui/components/popover"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import { formatWorkTime } from "@repo/utils/date"
import { faceColor } from "@repo/utils/faces"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { type CSSProperties, useEffect, useRef, useState } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import { type ChannelAgent, useAgentOf } from "@/components/agent/channel-agent"
import { type AgentAsk, useAgentAsk } from "@/components/chat/agent-ask"
import { LorToolTrail } from "@/components/chat/lor-tool-trail"
import { UserAvatar } from "@/components/ui/user-avatar"
import type { LorToolCallView } from "@/lib/api-types"

// The dock on a chat's composer: who is at work or typing right now, in the
// row where "is typing" used to be. It sits outside the scrolling thread, so
// a long run is never buried under newer messages. One pile of faces on the
// left (agents first, then people typing) and one line of words; the face
// under the pointer opens out with its own words (useOpenFace). It is the
// one place an agent's face acts out its turn (AgentFace `perform`). Its row
// is always there, so the thread never resizes as people start and stop.

export type DockTyper = {
  userId: string
  // Which agent, when Lor types: agents share Lor's user id.
  agentId?: string | null
  name: string
  work?: AgentWork | null
  steps?: number
  // The tool call running now, in words ("Reading a thread").
  label?: string | null
  // The turn's calls since its last post: the steps a press on it lists.
  trail?: AgentTrailStep[]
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
  label: string | null
  trail: AgentTrailStep[]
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
      label: typer.label ?? null,
      trail: typer.trail ?? [],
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
  // Ticks on the turn's own seconds, so its clock in the dock and the one
  // in its steps panel change together.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const wait = () => {
      const into = (((Date.now() - since) % 1000) + 1000) % 1000
      timer = setTimeout(
        () => {
          setTick((tick) => tick + 1)
          wait()
        },
        1000 - into + 5
      )
    }
    wait()
    return () => clearTimeout(timer)
  }, [since])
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

// An agent's colour for words: pulled toward the text colour, so a pale face
// still reads on a light surface.
function agentInk(agent: ChannelAgent) {
  return `color-mix(in oklab, ${faceColor(agent.creature)} 62%, var(--foreground))`
}

// What one agent is doing: the word in its own colour, and its clock.
function AgentWords({ item }: { item: DockAgent }) {
  return (
    <>
      <span
        className="max-w-[340px] truncate font-medium"
        style={{ color: agentInk(item.agent) }}
      >
        {item.label ?? WORK_WORD[item.work ?? "thinking"]}
      </span>
      <Clock since={item.since} />
    </>
  )
}

// An agent's steps so far, live, in the panel a press on it opens above the
// dock: the rail its answer's "Worked for" fold keeps once it posts
// (AgentPostWork). Between calls the last line is what it is doing.
function AgentSteps({ item }: { item: DockAgent }) {
  const calls = item.trail.map(
    (step): LorToolCallView => ({
      toolCallId: step.id,
      toolName: step.toolName,
      label: step.label,
      ...(step.status ? { status: step.status } : {}),
    })
  )
  const between = item.trail.every((step) => step.status)
  return (
    <div className="w-[280px] max-w-full">
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate font-medium text-[15px] text-foreground">
          {item.agent.name}
        </span>
        <Clock since={item.since} />
      </div>
      <div
        // The running call is lit in the agent's colour.
        className="relative mt-2 pl-4 [&_[data-slot=chain-of-thought-step-title][data-active=true]]:text-(--ink)"
        style={{ "--ink": agentInk(item.agent) } as CSSProperties}
      >
        <span
          aria-hidden
          className="absolute top-0.5 bottom-0.5 left-0.5 w-px bg-foreground/10"
        />
        <LorToolTrail toolCalls={calls} streaming embedded />
        {between && (
          <p
            className={cn("text-sm leading-4.5", calls.length > 0 && "mt-1.5")}
            style={{ color: agentInk(item.agent) }}
          >
            {WORK_WORD[item.work ?? "thinking"]}
          </p>
        )}
      </div>
    </div>
  )
}

// One face of the pile opens out at a time, with its words beside it: the
// one under the pointer, or the one a tap or keyboard focus chose, or the
// one whose steps are open (`heldId`). The rest stay piled. A short wait
// before the first opens, so passing over the dock on the way to the
// composer does nothing; with one open, the next opens at once. It closes
// when the pointer leaves the dock's row, not the face: the row is `node`.
const OPEN_AFTER_MS = 120
// Faces slide when the open one changes. Until they settle, one that slid
// under a resting pointer must not open in its turn.
const SETTLE_MS = 220

function faceUnder(target: EventTarget | null) {
  return target instanceof Element
    ? (target.closest<HTMLElement>("[data-dock-face]")?.dataset.dockFace ??
        null)
    : null
}

function useOpenFace(enabled: boolean, heldId: string | null) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  // Chosen by a tap or by keyboard focus.
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const [node, setNode] = useState<HTMLElement | null>(null)
  const openId = enabled ? (heldId ?? hoveredId ?? pinnedId) : null
  const openNow = useRef(openId)
  openNow.current = openId
  // A touch on a face that was not open: it opens the face out, and must
  // not also open its steps.
  const tappedShut = useRef(false)
  // Listened to on the element itself: a face redraws its shapes every
  // frame, so the pointer's last target is often gone from the page and
  // React never hears it leave.
  useEffect(() => {
    if (!node || !enabled) return
    let wait: ReturnType<typeof setTimeout> | undefined
    let settle: ReturnType<typeof setTimeout> | undefined
    // Where the pointer last really was, and the face it was over.
    let last: { x: number; y: number } | null = null
    let under: string | null = null
    let quietUntil = 0
    const open = (id: string) => {
      const from = last
      setHoveredId(id)
      quietUntil = performance.now() + SETTLE_MS
      clearTimeout(settle)
      settle = setTimeout(() => {
        if (!last || !from) return
        const now = faceUnder(document.elementFromPoint(last.x, last.y))
        under = now
        // The pointer went on to another face meanwhile: that one opens.
        // One that slid under a pointer at rest waits to be left first.
        const moved = Math.hypot(last.x - from.x, last.y - from.y) > 4
        if (moved && now && now !== id) open(now)
      }, SETTLE_MS)
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return
      // Browsers replay the last move when the page shifts under the
      // pointer: only a real one counts.
      if (last && last.x === event.clientX && last.y === event.clientY) return
      last = { x: event.clientX, y: event.clientY }
      if (performance.now() < quietUntil) return
      const id = faceUnder(event.target)
      if (id === under) return
      under = id
      clearTimeout(wait)
      // Off the faces, the open one stays until the pointer leaves the row.
      if (!id) return
      if (openNow.current) open(id)
      else wait = setTimeout(() => open(id), OPEN_AFTER_MS)
    }
    const leave = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return
      clearTimeout(wait)
      clearTimeout(settle)
      last = null
      under = null
      quietUntil = 0
      setHoveredId(null)
      // And one left open by focus, after Escape closed its steps.
      setPinnedId(null)
    }
    const down = (event: PointerEvent) => {
      tappedShut.current =
        event.pointerType !== "mouse" &&
        faceUnder(event.target) !== openNow.current
    }
    // A tap on a face opens it out; elsewhere on the row, the pile gathers.
    const up = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") setPinnedId(faceUnder(event.target))
    }
    const key = () => {
      tappedShut.current = false
    }
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target)) {
        setPinnedId(null)
      }
    }
    const focus = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        event.target.matches(":focus-visible")
      ) {
        setPinnedId(faceUnder(event.target))
      }
    }
    const blur = (event: FocusEvent) => {
      if (
        !(event.relatedTarget instanceof Node) ||
        !node.contains(event.relatedTarget)
      ) {
        setPinnedId(null)
      }
    }
    node.addEventListener("pointermove", move)
    node.addEventListener("pointerleave", leave)
    node.addEventListener("pointerdown", down, true)
    node.addEventListener("pointerup", up)
    node.addEventListener("keydown", key, true)
    node.addEventListener("focusin", focus)
    node.addEventListener("focusout", blur)
    document.addEventListener("pointerdown", outside, true)
    return () => {
      clearTimeout(wait)
      clearTimeout(settle)
      tappedShut.current = false
      node.removeEventListener("pointermove", move)
      node.removeEventListener("pointerleave", leave)
      node.removeEventListener("pointerdown", down, true)
      node.removeEventListener("pointerup", up)
      node.removeEventListener("keydown", key, true)
      node.removeEventListener("focusin", focus)
      node.removeEventListener("focusout", blur)
      document.removeEventListener("pointerdown", outside, true)
    }
  }, [node, enabled])
  if (!enabled && (hoveredId || pinnedId)) {
    setHoveredId(null)
    setPinnedId(null)
  }
  return { openId, ref: setNode, tappedShut }
}

function faceId(
  face:
    | { kind: "agent"; item: DockAgent }
    | { kind: "person"; typer: DockTyper }
) {
  return face.kind === "agent" ? face.item.agent.id : face.typer.userId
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
  panel = false,
}: {
  typers: DockTyper[]
  // A typing person's picture, from the chat's people.
  personOf: (userId: string) => DockPerson | undefined
  // A question or approval waiting on this person, out of view: it takes
  // the row ahead of work and typing.
  ask?: AgentAsk | null
  // The lab's agents (/prototype/dock); a chat's come from its provider.
  agentOf?: AgentOf
  // In the thread panel: its faces line up with the panel's own rows, not
  // with a chat's centred column.
  panel?: boolean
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
  const lastShown = shown.at(-1)
  const more = faces.length - shown.length
  const lastPerson = [...shown].reverse().find((face) => face.kind === "person")
  const performer = working[0]?.agent.id
  // The agent whose steps are open, while it is still at work in view.
  const [stepsId, setStepsId] = useState<string | null>(null)
  if (stepsId && (ask || !working.some((item) => item.agent.id === stepsId))) {
    setStepsId(null)
  }
  const {
    openId,
    ref: rowRef,
    tappedShut,
  } = useOpenFace(faces.length > 1, stepsId)
  // A lone agent has no pile: its words sit beside its face, and the two
  // are the button that opens its steps.
  const solo = faces.length === 1 && working.length === 1
  const reducedMotion = useReducedMotion()
  // No bounce: nothing was thrown. Reduced motion keeps only the fades.
  const slideMotion = reducedMotion
    ? { duration: 0 }
    : { type: "spring" as const, duration: openId ? 0.2 : 0.15, bounce: 0 }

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
    <div className={cn("relative h-8 shrink-0", panel ? "px-4" : "px-7")}>
      <AnimatePresence initial={false}>
        {ask ? (
          <motion.div
            key="ask"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: SLOT_IN }}
            exit={{ opacity: 0, transition: SLOT_OUT }}
            className={cn(
              "absolute bottom-0 flex h-8 items-center gap-2 text-[13.5px]",
              panel ? "inset-x-4" : "inset-x-7"
            )}
          >
            <button
              type="button"
              onClick={ask.onOpen}
              title="Show the message"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span className="pointer-events-none flex size-7 shrink-0 items-center justify-center">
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
            className={cn(
              "absolute bottom-0 flex h-8 items-center",
              panel ? "inset-x-4" : "inset-x-7"
            )}
          >
            <output className="sr-only">{sentence}</output>
            {/* biome-ignore lint/a11y/useSemanticElements: a row of faces, not a form's fieldset */}
            <div
              role="group"
              aria-label="Who is working and typing"
              ref={rowRef}
              // The whole row: the open face stays open while the pointer
              // is anywhere on it.
              className="flex h-8 w-full min-w-0 items-center"
            >
              <AnimatePresence initial={false} mode="popLayout">
                {shown.map((face, index) => {
                  const agent = face.kind === "agent" ? face : null
                  const id = faceId(face)
                  // Opened out: its words and clock beside it.
                  const open = solo || id === openId
                  const before = shown[index - 1]
                  const afterOpen = before && faceId(before) === openId
                  const picture = (
                    // Not a pointer target: a face redraws its shapes every
                    // frame, and a press that began on a shape since
                    // removed never becomes a click on its button.
                    <span className="pointer-events-none relative flex size-7 items-center justify-center">
                      {agent ? (
                        <DockFace
                          item={agent.item}
                          phase={agent.phase}
                          // The open one acts out its own turn too.
                          performs={id === performer || id === openId}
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
                          {(id === openId || face === lastPerson) && (
                            <TypingDots />
                          )}
                        </>
                      ) : null}
                    </span>
                  )
                  const words = open ? (
                    <motion.span
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1, transition: SLOT_IN }}
                      className={cn(
                        "relative flex items-baseline gap-1.5 whitespace-nowrap pr-2.5 text-[13.5px]",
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
                  ) : null
                  return (
                    <motion.span
                      key={id}
                      layout="position"
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1, transition: SLOT_IN }}
                      exit={{ opacity: 0, scale: 0.9, transition: SLOT_OUT }}
                      transition={{ layout: slideMotion }}
                      data-dock-face={id}
                      className={cn(
                        "relative flex h-7 shrink-0 items-center",
                        // Piled on the one before. The open one steps clear
                        // of the pile, and the one after it of its words.
                        index > 0 &&
                          !afterOpen &&
                          (id === openId ? "ml-2" : "-ml-[9px]")
                      )}
                      // In front while it slides out.
                      style={{
                        zIndex:
                          id === openId
                            ? shown.length + 1
                            : shown.length - index,
                      }}
                    >
                      <span
                        className={cn(
                          "flex h-7 items-center transition-opacity duration-150 ease-out",
                          open && "mr-2.5",
                          // The others step back from the one whose steps
                          // are open.
                          stepsId && stepsId !== id && "opacity-45"
                        )}
                      >
                        {agent?.phase === "working" ? (
                          <Popover
                            open={stepsId === id}
                            onOpenChange={(next) => {
                              if (next && tappedShut.current) return
                              setStepsId(next ? id : null)
                            }}
                          >
                            <PopoverTrigger
                              render={
                                <button
                                  type="button"
                                  data-dock-steps
                                  aria-label={`${agent.item.agent.name}'s steps`}
                                  className={cn(
                                    "relative flex h-7 cursor-pointer items-center rounded-full text-left outline-none transition-[scale] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.98]",
                                    open &&
                                      "before:absolute before:inset-y-0 before:right-0 before:-left-1 before:rounded-full before:bg-foreground/[0.06] before:opacity-0 before:transition-opacity before:duration-150 before:ease-out hover:before:opacity-100 data-popup-open:before:opacity-100"
                                  )}
                                />
                              }
                            >
                              {picture}
                              {words}
                            </PopoverTrigger>
                            <PopoverContent
                              side="top"
                              align="start"
                              sideOffset={10}
                              alignOffset={-4}
                              className="rounded-2xl"
                              viewportClassName="px-4 pt-3.5 pb-4"
                            >
                              <AgentSteps item={agent.item} />
                            </PopoverContent>
                          </Popover>
                        ) : (
                          <>
                            {picture}
                            {words}
                          </>
                        )}
                      </span>
                    </motion.span>
                  )
                })}
              </AnimatePresence>
              {more > 0 && (
                <span
                  className={cn(
                    "relative flex size-7 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--foreground)_14%,var(--background))] font-medium text-[11px] text-foreground/80 ring-2 ring-background",
                    !(lastShown && faceId(lastShown) === openId) && "-ml-[9px]"
                  )}
                >
                  +{more}
                </span>
              )}
              {!solo && openId === null && (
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
            </div>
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
