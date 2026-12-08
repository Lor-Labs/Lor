import { cn } from "@repo/ui/lib/utils"
import {
  type ActId,
  KRAKEN_TUNE,
  type KrakenTune,
  motionSpec,
  OCTOPUS,
} from "@repo/utils/face-motion"
import { FACES, faceSvg, tintFace } from "@repo/utils/faces"
import { type ReactNode, useEffect, useMemo, useState } from "react"
import { ActedFace } from "@/components/agent/agent-face"

// Dev-only: the lab for how the agents' faces move (the app draws them
// with the same engine, @repo/utils/face-motion). Every act on all four
// offered creatures, one place performing while the others hold still, and
// the kraken's knobs.

type AliveCreature = "lor" | "ghost" | "automaton" | "kraken"

// A face playing an act picked here, not by an agent's state.
function AliveFace({
  creature,
  color,
  act,
  since,
  size,
  quiet = false,
  tune,
}: {
  creature: AliveCreature
  color: string
  act: ActId
  since: number
  size: number
  quiet?: boolean
  tune?: KrakenTune
}) {
  const spec = useMemo(
    () => motionSpec(creature, color, tune),
    [creature, color, tune]
  )
  return (
    <ActedFace spec={spec} act={act} since={since} size={size} quiet={quiet} />
  )
}

const CAST: { id: AliveCreature; label: string; color: string }[] = [
  { id: "lor", label: "Little guy", color: "#8e5bff" },
  { id: "ghost", label: "Ghost", color: "#e9e6f4" },
  { id: "automaton", label: "Clanker", color: "#2b8bff" },
  { id: "kraken", label: "Kraken", color: "#ff6a14" },
]

const ACT_BUTTONS: { id: ActId; label: string }[] = [
  { id: "idle", label: "Idle" },
  { id: "asleep", label: "Asleep" },
  { id: "wakes", label: "Wakes" },
  { id: "thinking", label: "Thinking" },
  { id: "reading", label: "Reading" },
  { id: "writing", label: "Writing" },
  { id: "computer", label: "At its computer" },
  { id: "step", label: "Step lands" },
  { id: "special", label: "Its own move" },
  { id: "needs", label: "Needs you" },
  { id: "done", label: "Done" },
  { id: "failed", label: "Failed" },
]

// One turn of work, start to finish: each act and how long it shows.
const TURN: [ActId, number][] = [
  ["asleep", 1.6],
  ["wakes", 1.2],
  ["thinking", 3.2],
  ["reading", 4.8],
  ["step", 0.8],
  ["thinking", 3.2],
  ["computer", 4.2],
  ["step", 0.8],
  ["writing", 5],
  ["done", 2.4],
  ["idle", 3],
]

// What the working line says beside the face.
const SAYS: Record<ActId, string> = {
  idle: "",
  asleep: "",
  wakes: "On it",
  thinking: "Thinking",
  reading: "Reading packages/utils/src/faces.ts",
  writing: "Writing a reply",
  computer: "Running the build on its computer",
  step: "Step done",
  special: "Halfway there",
  needs: "Needs your OK to send",
  done: "Done",
  failed: "Stopped: the build failed",
}

// The kraken before it was redrawn: the solids phones and Discord still use.
const KRAKEN_BEFORE = `data:image/svg+xml;utf8,${encodeURIComponent(
  faceSvg(tintFace(FACES.kraken, "#ff6a14"), { size: 144 })
)}`
type Show = { act: ActId; since: number }
type Place = "line" | "sidebar" | "header" | "panel" | "all"

const SHAPES: { id: KrakenTune["shape"]; label: string }[] = [
  { id: "octopus", label: "Octopus" },
  { id: "dome", label: "Round head" },
]

const EYE_COLORS: { id: "dark" | "white"; label: string }[] = [
  { id: "white", label: "White" },
  { id: "dark", label: "Dark" },
]

const PLACES: { id: Place; label: string }[] = [
  { id: "line", label: "Working line" },
  { id: "sidebar", label: "Sidebar" },
  { id: "header", label: "Header" },
  { id: "panel", label: "Panel" },
  { id: "all", label: "Everywhere" },
]

function Tabs<T extends string>({
  items,
  value,
  onChange,
}: {
  items: { id: T; label: string }[]
  value: T | null
  onChange: (value: T) => void
}) {
  return (
    <div className="flex w-fit flex-wrap gap-1 rounded-lg bg-muted p-1 text-sm">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={value === item.id}
          onClick={() => onChange(item.id)}
          className={cn(
            "cursor-pointer rounded-md px-3 py-1 transition-colors",
            value === item.id
              ? "bg-background font-medium shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

function Section({
  title,
  note,
  children,
}: {
  title: string
  note: string
  children: ReactNode
}) {
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="font-medium">{title}</h2>
        <p className="max-w-2xl text-pretty text-muted-foreground text-sm">
          {note}
        </p>
      </div>
      {children}
    </section>
  )
}

// A slice of the app with one agent at work. Its face performs in `place`
// only; every other face holds its state's pose.
function AppMock({
  show,
  lead,
  place,
}: {
  show: Show
  lead: AliveCreature
  place: Place
}) {
  const star = CAST.find((item) => item.id === lead) ?? CAST[0]
  if (!star) return null
  const others: ActId[] = ["idle", "needs", "asleep"]
  const rows = [
    { ...star, chat: "product", act: show.act, since: show.since },
    ...CAST.filter((item) => item.id !== lead).map((item, index) => ({
      ...item,
      chat: ["growth", "billing", "infra"][index] ?? "ops",
      act: others[index] ?? "idle",
      since: 0,
    })),
  ]
  const face = (at: Place, size: number) => (
    <AliveFace
      creature={star.id}
      color={star.color}
      act={show.act}
      since={show.since}
      size={size}
      quiet={place !== "all" && place !== at}
    />
  )
  const says = SAYS[show.act]
  return (
    <div className="flex h-[26rem] overflow-hidden rounded-xl border bg-background">
      <div className="w-60 shrink-0 space-y-0.5 border-r bg-sidebar p-2">
        {rows.map((row, index) => (
          <div
            key={row.id}
            className={cn(
              "flex items-center gap-2.5 rounded-lg px-2 py-1.5",
              index === 0 && "bg-sidebar-accent"
            )}
          >
            <span className="flex size-8 shrink-0 items-center justify-center">
              {index === 0 ? (
                face("sidebar", 28)
              ) : (
                <AliveFace
                  creature={row.id}
                  color={row.color}
                  act={row.act}
                  since={row.since}
                  size={28}
                  quiet
                />
              )}
            </span>
            <div className="min-w-0">
              <div className="font-medium text-sm">{row.chat}</div>
              <div className="truncate text-muted-foreground text-xs">
                {index === 0
                  ? says || "Quiet"
                  : row.act === "needs"
                    ? "Needs your OK"
                    : row.act === "asleep"
                      ? "Quiet since 9:40"
                      : "Sent the weekly numbers"}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          {face("header", 24)}
          <span className="font-medium text-sm">product</span>
        </div>
        <div className="flex flex-1 flex-col justify-end gap-4 p-4">
          <div className="flex gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground text-xs">
              J
            </span>
            <div className="text-sm">
              <div className="font-medium">Jacob</div>
              <p className="text-muted-foreground">
                where do the faces get their eyes from?
              </p>
            </div>
          </div>
          <div className="flex h-8 items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center">
              {face("line", 28)}
            </span>
            <span className="truncate text-muted-foreground text-sm">
              {says}
            </span>
          </div>
        </div>
        <div className="flex h-11 shrink-0 items-center border-t px-4 text-muted-foreground text-sm">
          Message product
        </div>
      </div>
      <div className="flex w-52 shrink-0 flex-col items-center gap-2 border-l px-4 py-8">
        {face("panel", 80)}
        <div className="pt-2 font-semibold">{star.label}</div>
        <div className="text-center text-muted-foreground text-xs">
          {says || "Nothing to do"}
        </div>
      </div>
    </div>
  )
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
}) {
  return (
    <label className="flex items-center gap-3 text-sm">
      <span className="w-28 text-muted-foreground">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-48 accent-primary"
      />
      <span className="w-10 text-muted-foreground tabular-nums">{value}</span>
    </label>
  )
}

export function AlivePrototype() {
  const [show, setShow] = useState<Show>(() => ({
    act: "idle",
    since: performance.now(),
  }))
  const [playing, setPlaying] = useState(false)
  const [lead, setLead] = useState<AliveCreature>("kraken")
  const [place, setPlace] = useState<Place>("line")
  const [tune, setTune] = useState<KrakenTune>(KRAKEN_TUNE)

  // "Play a turn" walks the acts in order, over and over.
  useEffect(() => {
    if (!playing) return
    let index = 0
    let timer: ReturnType<typeof setTimeout>
    const next = () => {
      const [act, seconds] = TURN[index % TURN.length] ?? ["idle", 3]
      index += 1
      setShow({ act, since: performance.now() })
      timer = setTimeout(next, seconds * 1000)
    }
    next()
    return () => clearTimeout(timer)
  }, [playing])

  const pick = (act: ActId) => {
    setPlaying(false)
    setShow({ act, since: performance.now() })
  }
  const kraken = CAST.find((item) => item.id === "kraken")

  return (
    <div className="min-h-svh bg-background px-10 py-8 text-foreground">
      <div className="mx-auto max-w-5xl space-y-12">
        <header className="space-y-4">
          <div className="space-y-1">
            <h1 className="font-semibold text-xl">Livelier faces</h1>
            <p className="max-w-2xl text-pretty text-muted-foreground text-sm">
              The lab for the app's faces. Pick what the agent is doing, or play
              a whole turn, and watch all four creatures do it. Click any face
              and it plays its own move, then goes back to what it was doing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setPlaying((value) => !value)}
              className={cn(
                "cursor-pointer rounded-lg px-3 py-2 font-medium text-sm transition-colors",
                playing
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted hover:bg-muted/70"
              )}
            >
              {playing ? "Playing a turn" : "Play a turn"}
            </button>
            <Tabs
              items={ACT_BUTTONS}
              value={show.act}
              onChange={(act) => pick(act)}
            />
          </div>
        </header>

        <Section
          title="All four, the same acts"
          note="One script moves every face. The big one is how it reads in a panel; the small ones are the sizes of a header, a sidebar row and a chat line."
        >
          <div className="grid grid-cols-4 gap-3">
            {CAST.map((item) => (
              <div
                key={item.id}
                className="flex flex-col items-center gap-6 rounded-xl border px-4 pt-10 pb-4"
              >
                <AliveFace
                  creature={item.id}
                  color={item.color}
                  act={show.act}
                  since={show.since}
                  size={112}
                />
                <div className="flex h-10 items-center gap-5">
                  {[40, 24, 16].map((size) => (
                    <AliveFace
                      key={size}
                      creature={item.id}
                      color={item.color}
                      act={show.act}
                      since={show.since}
                      size={size}
                    />
                  ))}
                </div>
                <span className="text-muted-foreground text-xs">
                  {item.label}
                </span>
              </div>
            ))}
          </div>
        </Section>

        <Section
          title="One place performs"
          note="The working agent's face performs in one place. Everywhere else it holds a still pose that reads as its state, and follows the pointer only from very close. Switch the place, or pick Everywhere to see all of them move at once."
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-muted-foreground text-sm">Performs in</span>
            <Tabs items={PLACES} value={place} onChange={setPlace} />
            <span className="pl-3 text-muted-foreground text-sm">Agent</span>
            <Tabs items={CAST} value={lead} onChange={setLead} />
          </div>
          <AppMock show={show} lead={lead} place={place} />
        </Section>

        <Section
          title="The kraken: a ball on legs to an octopus"
          note="Left is the kraken before: a round head on eight straight legs, which phones and Discord still draw. Right is redrawn as an octopus: a taller head that widens into a skirt, white eyes set low, and seven arms that spread out and follow the head late. Move the pointer over them, or press Step lands, Done and Failed."
        >
          <div className="flex flex-wrap items-center gap-12 rounded-xl border p-8">
            <div className="flex flex-col items-center gap-4">
              <img alt="" src={KRAKEN_BEFORE} className="size-36" />
              <span className="text-muted-foreground text-xs">Before</span>
            </div>
            {kraken && (
              <div className="flex flex-col items-center gap-4">
                <AliveFace
                  creature="kraken"
                  color={kraken.color}
                  act={show.act}
                  since={show.since}
                  size={144}
                  tune={tune}
                />
                <span className="text-muted-foreground text-xs">Proposed</span>
              </div>
            )}
            <div className="space-y-3">
              <div className="flex items-center gap-3 text-sm">
                <span className="w-28 text-muted-foreground">Body</span>
                <Tabs
                  items={SHAPES}
                  value={tune.shape}
                  onChange={(shape) =>
                    setTune((value) => ({ ...value, shape }))
                  }
                />
              </div>
              {/* The round head keeps the app's eye colour: only the
                  octopus's can be picked. */}
              {tune.shape === "octopus" && (
                <div className="flex items-center gap-3 text-sm">
                  <span className="w-28 text-muted-foreground">Eyes</span>
                  <Tabs
                    items={EYE_COLORS}
                    value={(tune.look ?? OCTOPUS).darkEyes ? "dark" : "white"}
                    onChange={(eyes) =>
                      setTune((value) => ({
                        ...value,
                        look: { ...OCTOPUS, darkEyes: eyes === "dark" },
                      }))
                    }
                  />
                </div>
              )}
              <Slider
                label="Legs"
                value={tune.legs}
                min={4}
                max={8}
                step={1}
                onChange={(legs) => setTune((value) => ({ ...value, legs }))}
              />
              <Slider
                label="Bend points"
                value={tune.bends}
                min={1}
                max={7}
                step={1}
                onChange={(bends) => setTune((value) => ({ ...value, bends }))}
              />
              <Slider
                label="Stiffness"
                value={tune.stiff}
                min={0}
                max={1}
                step={0.02}
                onChange={(stiff) => setTune((value) => ({ ...value, stiff }))}
              />
              <Slider
                label="Own curl"
                value={tune.wave}
                min={0}
                max={0.6}
                step={0.02}
                onChange={(wave) => setTune((value) => ({ ...value, wave }))}
              />
            </div>
          </div>
        </Section>

        <Section
          title="Three kinds of part"
          note="A creature is a list of parts, and each part is one of three kinds. Only the soft kind is new. Whoever designs a creature, a person or a model, says what a part is; how it moves comes with the kind."
        >
          <div className="grid grid-cols-3 gap-3">
            {(
              [
                [
                  "lor",
                  "Rigid",
                  "Balls, limbs and boxes that turn with the head. The little guy is one rigid box.",
                  "{ box: [12, 12.6, 0], half: [3.8, 4, 2.2] }",
                ],
                [
                  "automaton",
                  "Soft, springy",
                  "A strand that holds its shape and wobbles when the body stops: Clanker's antenna.",
                  "{ strand: [...3 points], r: [0.8, 0.8], knob: 1.4, stiff: 0.9 }",
                ],
                [
                  "kraken",
                  "Soft, limp",
                  "A strand that trails and curls: the kraken's tentacles, the ghost's hem.",
                  "{ strand: [...5 points], r: [2.2, 0.9], stiff: 0.44, wave: 0.12 }",
                ],
              ] as const
            ).map(([id, title, text, code]) => {
              const item = CAST.find((entry) => entry.id === id)
              return (
                <div key={id} className="space-y-3 rounded-xl border p-4">
                  <div className="flex h-24 items-center justify-center">
                    {item && (
                      <AliveFace
                        creature={item.id}
                        color={item.color}
                        act={show.act}
                        since={show.since}
                        size={72}
                      />
                    )}
                  </div>
                  <div className="font-medium text-sm">{title}</div>
                  <p className="text-pretty text-muted-foreground text-sm">
                    {text}
                  </p>
                  <code className="block text-pretty font-mono text-muted-foreground text-xs">
                    {code}
                  </code>
                </div>
              )
            })}
          </div>
        </Section>
      </div>
    </div>
  )
}
