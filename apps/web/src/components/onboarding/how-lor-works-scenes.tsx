import {
  GitBranchIcon,
  RepeatIcon,
  SourceCodeIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { SidebarSessionState } from "@repo/realtime-types"
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import {
  AVATAR_COLOR_STYLES,
  getAvatarInitials,
} from "@repo/utils/avatar-colors"
import { FACE_COLORS, faceRef } from "@repo/utils/faces"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { AgentFace } from "@/components/agent/agent-face"
import { DestinationBar } from "@/components/chat/composer/destination-bar"
import {
  SessionAgentAvatar,
  SessionAgentProvider,
} from "@/components/session/session-agent"
import { SessionStateIndicator } from "@/components/sidebar/channel-panel/channel-activity"
import { TypewriterText } from "@/components/ui/typewriter-text"
import { connectorLogo } from "@/lib/connector-ui"

// Small animated mockups of the app for the How Lor works dialog. Each scene
// plays once when its step opens and holds its last frame.

export type ScenePerson = { name: string; image: string | null }
export type SceneProps = {
  workspaceName: string
  you: ScenePerson
  // Once the scene has played (never under reduced motion): shows Replay.
  onDone?: () => void
}

// DiceBear Lorelei (CC0), downloaded once into public/tour; the phone
// bundles the same files.
const ZOE: ScenePerson = { name: "Zoe Brandt", image: "/tour/zoe.png" }
const RAFAEL: ScenePerson = { name: "Rafael Ortiz", image: "/tour/rafael.png" }
const SESSION_TITLE = "Fix the migration timeout"
const QUESTION = " why did last night's deploy fail?"
// Names Zoe's message from the chat, so the answer shows Lor read it.
const LOR_ANSWER =
  "A migration timed out on the invoices table. Zoe's billing fix adds the missing index."

// A second agent, in a colour of its own (decision 55).
const SCOUT_FACE = faceRef(
  "lor",
  FACE_COLORS.find((item) => item.label === "Orange")?.color
)

// The agent you talk to in these chats: one still purple guy from the logo,
// not the huddle, since it is one agent answering you (Jacob, 11-30).
function LorGuy({ className }: { className?: string }) {
  return (
    <img src="/lor-mark.svg" alt="" className={cn("shrink-0", className)} />
  )
}

const appear = {
  initial: { opacity: 0, y: 6, filter: "blur(2px)" },
  animate: { opacity: 1, y: 0, filter: "blur(0px)" },
  exit: { opacity: 0, transition: { duration: 0.12 } },
  transition: { duration: 0.25, ease: EASE_OUT },
}

// A reaction landing: a soft spring (damping ratio 0.5) with a small
// overshoot, livelier than the app's crisp snaps.
const reactionPop = { type: "spring", stiffness: 400, damping: 20 } as const

// Phase n begins at times[n - 1] ms. Reduced motion shows the last frame.
// Done fires after the last phase settles (typing, cursor travel).
const SCENE_SETTLE_MS = 1200

function usePhase(times: readonly number[], onDone?: () => void) {
  const reduce = useReducedMotion()
  const [phase, setPhase] = useState(() => (reduce ? times.length : 0))
  const onDoneRef = useRef(onDone)
  useEffect(() => {
    onDoneRef.current = onDone
  })
  useEffect(() => {
    if (reduce) {
      setPhase(times.length)
      return
    }
    const timers = times.map((ms, index) =>
      setTimeout(() => setPhase(index + 1), ms)
    )
    timers.push(
      setTimeout(
        () => onDoneRef.current?.(),
        (times.at(-1) ?? 0) + SCENE_SETTLE_MS
      )
    )
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [times, reduce])
  return phase
}

function MiniWindow({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-x-10 top-10 -bottom-px flex overflow-hidden rounded-t-xl border border-b-0 bg-background text-[13px] shadow-lg/5">
      {children}
    </div>
  )
}

function MiniSectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">
      {children}
    </div>
  )
}

function MiniChatRow({ name, active }: { name: string; active?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md px-2 py-1",
        active
          ? "bg-foreground/[0.06] font-medium text-foreground"
          : "text-muted-foreground"
      )}
    >
      <LorGuy className="size-4" />
      {name}
    </div>
  )
}

function MiniSessionRow({
  title,
  state,
  active,
}: {
  title: string
  state: SidebarSessionState
  active?: boolean
}) {
  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      transition={{ duration: 0.25, ease: EASE_OUT }}
      className="overflow-hidden"
    >
      <div
        className={cn(
          "flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px]",
          active
            ? "bg-foreground/[0.06] font-medium text-foreground"
            : "text-muted-foreground"
        )}
      >
        <HugeiconsIcon
          icon={SourceCodeIcon}
          className="size-3.5 shrink-0"
          strokeWidth={2}
        />
        <span className="min-w-0 flex-1 truncate">
          <TypewriterText text={title} animate />
        </span>
        <SessionStateIndicator state={state} />
      </div>
    </motion.div>
  )
}

// The app's sidebar in small: your sessions, then your chats, each under the
// face of its agent (reference/agents-and-chats.md, decisions 33 and 56).
function MiniSidebar({
  workspaceName,
  sessions,
  chatActive = true,
}: {
  workspaceName: string
  sessions?: ReactNode
  // False while a session is open, so its row holds the highlight.
  chatActive?: boolean
}) {
  return (
    <div className="flex w-44 shrink-0 flex-col gap-0.5 border-r bg-sidebar p-2">
      <div className="mb-0.5 flex items-center gap-2 px-1.5 py-1 font-medium">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground text-[10px] font-semibold text-background">
          {getAvatarInitials(workspaceName).slice(0, 1)}
        </span>
        <span className="truncate">{workspaceName}</span>
      </div>
      <MiniSectionLabel>Sessions</MiniSectionLabel>
      {sessions}
      <MiniSectionLabel>Recent</MiniSectionLabel>
      <MiniChatRow name="engineering" active={chatActive} />
      <MiniChatRow name="general" />
      <MiniChatRow name="product" />
      <MiniChatRow name="design" />
    </div>
  )
}

// The agent among people's avatars, in a circle of the same size.
function LorAvatar() {
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted ring-2 ring-background">
      <LorGuy className="size-4" />
    </span>
  )
}

function PersonAvatar({ person }: { person: ScenePerson }) {
  return (
    <Avatar className="size-6 shrink-0 ring-2 ring-background">
      {person.image && <AvatarImage src={person.image} alt="" />}
      <AvatarFallback fallbackSeed={person.name} className="text-[9px]">
        {getAvatarInitials(person.name)}
      </AvatarFallback>
    </Avatar>
  )
}

function MiniMessage({
  person,
  muted,
  children,
}: {
  person: ScenePerson
  muted?: boolean
  children: ReactNode
}) {
  return (
    <motion.div {...appear} className="flex gap-2.5">
      <PersonAvatar person={person} />
      <div className="min-w-0">
        <div className="text-[12px] font-semibold">{person.name}</div>
        <div className={muted ? "text-muted-foreground" : "text-foreground/90"}>
          {children}
        </div>
      </div>
    </motion.div>
  )
}

function MiniComposer({
  toLor,
  children,
  bar,
}: {
  toLor: boolean
  children?: ReactNode
  bar?: ReactNode
}) {
  return (
    <div
      className={cn(
        "relative mx-3 mb-3 rounded-lg border px-3 py-2 transition-colors duration-200",
        toLor ? "border-agent/50" : "border-input"
      )}
    >
      <div className="min-h-5 text-foreground/90">{children}</div>
      {bar && <div className="mt-1.5">{bar}</div>}
    </div>
  )
}

function MentionChip({ name = "Lor" }: { name?: string }) {
  return (
    <span className="rounded bg-primary/15 px-1 py-0.5 font-medium text-primary">
      @{name}
    </span>
  )
}

type CursorColors = { background: string; foreground: string }

// People take avatar palette colors; Lor takes the agent color.
const COLOR_ROSE: CursorColors = {
  background: AVATAR_COLOR_STYLES.rose.backgroundColor,
  foreground: AVATAR_COLOR_STYLES.rose.foregroundColor,
}
const COLOR_EMERALD: CursorColors = {
  background: AVATAR_COLOR_STYLES.emerald.backgroundColor,
  foreground: AVATAR_COLOR_STYLES.emerald.foregroundColor,
}
const COLOR_BLUE: CursorColors = {
  background: AVATAR_COLOR_STYLES.blue.backgroundColor,
  foreground: AVATAR_COLOR_STYLES.blue.foregroundColor,
}
const LOR_CURSOR: CursorColors = {
  background: "var(--agent)",
  foreground: "var(--agent-foreground)",
}

// A named cursor whose tip glides to `at` (px from the doc's top-left).
function SceneCursor({
  name,
  colors,
  at,
}: {
  name: string
  colors: CursorColors
  at: readonly [number, number]
}) {
  return (
    <motion.div
      aria-hidden="true"
      initial={false}
      animate={{ x: at[0], y: at[1] }}
      transition={{ duration: 0.8, ease: EASE_OUT }}
      className="pointer-events-none absolute top-0 left-0 z-10"
    >
      <svg
        aria-hidden="true"
        width="16"
        height="20"
        viewBox="0 0 16 20"
        className="block drop-shadow-sm"
      >
        <path
          d="M1 1V15.5L4.8 11.9L7.4 18L9.9 16.9L7.4 10.9H12.6L1 1Z"
          style={{ fill: colors.background }}
          className="stroke-background"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
      <span
        style={{ backgroundColor: colors.background, color: colors.foreground }}
        className="absolute top-4 left-3 whitespace-nowrap rounded-full px-1.5 py-0.5 font-medium text-[10px]"
      >
        {name}
      </span>
    </motion.div>
  )
}

const WELCOME_ASK = " draft the launch post for Thursday"
const WELCOME_DRAFT =
  "Here's a draft for announcements: shared sessions ship Thursday, for every team."
const WELCOME_TIMES = [
  400, 1300, 2900, 3800, 5200, 6200, 6700, 7200, 8300,
] as const

// The tour's first step: a team working with an agent in one chat. Zoe asks,
// Lor drafts while its cursor writes, Rafael reacts, then you approve the
// post (one cursor at a time, so each action reads on its own).
// Lor has no live cursors yet; this shows the idea. Rows have fixed heights
// so each cursor's tip (px from the card's top-left, per phase) lands on its
// target. Off-stage starts clear the name label too, which hangs to the
// cursor's right.
export function WelcomeScene({ you, onDone }: SceneProps) {
  const phase = usePhase(WELCOME_TIMES, onDone)
  const asking = phase >= 1 && phase < 3
  // The approval card waits for Rafael's reaction.
  const asked = phase >= 7
  const approved = phase >= 9
  const zoe: readonly [number, number] =
    phase >= 3 ? [380, 70] : phase >= 1 ? [28, 222] : [-300, 230]
  const lor: readonly [number, number] = approved
    ? [390, 150]
    : phase >= 4
      ? [330, 112]
      : phase >= 3
        ? [40, 92]
        : [520, 20]
  const rafael: readonly [number, number] =
    phase >= 8 ? [-60, 120] : phase >= 5 ? [52, 140] : [-300, 60]
  const yours: readonly [number, number] = phase >= 8 ? [317, 174] : [240, 330]
  return (
    <div className="absolute top-1/2 left-1/2 w-[360px] -translate-x-1/2 -translate-y-1/2">
      <div className="relative rounded-xl border bg-background p-3 text-[12px] shadow-lg/5">
        <div className="flex h-8 items-center gap-2 border-b pb-1">
          <span className="min-w-0 flex-1 truncate font-semibold text-[13px]">
            Launch post
          </span>
          <div className="flex -space-x-1.5">
            <LorAvatar />
            <PersonAvatar person={ZOE} />
            <PersonAvatar person={RAFAEL} />
            <PersonAvatar person={you} />
          </div>
        </div>
        <div className="mt-2 h-[148px] space-y-1">
          <div className="h-7">
            {phase >= 3 && (
              <motion.div {...appear} className="flex items-center gap-2">
                <PersonAvatar person={ZOE} />
                <span className="text-foreground/90">
                  <MentionChip />
                  {WELCOME_ASK}
                </span>
              </motion.div>
            )}
          </div>
          <div className="flex h-10 gap-2">
            {phase >= 3 && (
              <>
                <LorGuy className="mt-0.5 size-5" />
                <p className="text-foreground/90">
                  <TypewriterText
                    text={phase >= 4 ? WELCOME_DRAFT : ""}
                    animate
                  />
                </p>
              </>
            )}
          </div>
          <div className="h-6 pl-7">
            {/* The app's reaction chip (message-item.tsx), popping in. */}
            {phase >= 6 && (
              <motion.span
                initial={{ scale: 0.4, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={reactionPop}
                className="inline-flex origin-left items-center gap-1 rounded-full border border-border/70 bg-background px-2 py-0.5 text-muted-foreground text-xs"
              >
                <motion.span
                  initial={{ scale: 0.6, rotate: -20 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ ...reactionPop, delay: 0.06 }}
                >
                  👍
                </motion.span>
                1
              </motion.span>
            )}
          </div>
          <div className="h-9">
            {asked && (
              <motion.div
                {...appear}
                className="flex h-full items-center gap-2 rounded-lg border pr-1 pl-2.5"
              >
                {approved ? (
                  <span className="flex flex-1 items-center gap-1.5 text-muted-foreground">
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      className="size-3.5"
                      strokeWidth={2}
                    />
                    Approved by you
                  </span>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate">
                      Post to announcements?
                    </span>
                    <span className="rounded-md px-2 py-1 text-[11px] text-muted-foreground">
                      Reject
                    </span>
                    <span className="rounded-md bg-foreground px-2 py-1 font-medium text-[11px] text-background">
                      Approve
                    </span>
                  </>
                )}
              </motion.div>
            )}
          </div>
        </div>
        <div className="mt-2 flex h-8 items-center rounded-lg border px-3">
          {asking ? (
            <span className="text-foreground/90">
              <MentionChip />
              <TypewriterText text={phase >= 2 ? WELCOME_ASK : ""} animate />
            </span>
          ) : (
            <span className="text-muted-foreground">Reply…</span>
          )}
        </div>
        <SceneCursor name="Zoe" colors={COLOR_ROSE} at={zoe} />
        <SceneCursor name="Lor" colors={LOR_CURSOR} at={lor} />
        <SceneCursor name="Rafael" colors={COLOR_EMERALD} at={rafael} />
        <SceneCursor
          name={you.name.split(" ")[0] ?? "You"}
          colors={COLOR_BLUE}
          at={yours}
        />
      </div>
    </div>
  )
}

// An agent is a teammate set up once (reference/agents-and-chats.md): its
// own name and face, the tools it may use (decision 53) and a Loop that
// wakes it on a schedule (decision 48). The lead-finding Loop is the
// positioning's first example: it drafts, a person approves before anything
// is sent.
const AGENT_LOOP =
  "Find startups hiring a first designer and draft intros. Never send without approval."
// Null is the built-in web search (the globe).
const AGENT_TOOLS = [
  { key: null, name: "Web search" },
  { key: "attio", name: "Attio" },
  { key: "notion", name: "Notion" },
] as const
const AGENT_TIMES = [400, 800, 1200, 1900, 3500] as const

function MiniSwitch({ on }: { on: boolean }) {
  return (
    <span
      className={cn(
        "relative h-3.5 w-6 shrink-0 rounded-full transition-colors duration-200",
        on ? "bg-agent" : "bg-foreground/15"
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 left-0.5 size-2.5 rounded-full bg-background transition-transform duration-200",
          on && "translate-x-2.5"
        )}
      />
    </span>
  )
}

// A second agent's own page: its tools switch on, then a Loop gives it work
// on a schedule, and it says where it reports.
export function AgentScene({ onDone }: SceneProps) {
  const phase = usePhase(AGENT_TIMES, onDone)
  return (
    <div className="absolute top-1/2 left-1/2 w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-background p-3 text-[12px] shadow-lg/5">
      <div className="flex items-center gap-2 border-b pb-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">
          <AgentFace creature={SCOUT_FACE} still size={20} />
        </span>
        <span className="font-semibold text-[13px]">Scout</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          Finds leads for the GTM team
        </span>
      </div>
      <div className="mt-2.5 text-[11px] text-muted-foreground">Tools</div>
      <div className="mt-1 divide-y rounded-md border">
        {AGENT_TOOLS.map((tool, index) => {
          const Logo = connectorLogo(tool.key)
          const on = phase >= 1 + index
          return (
            <div key={tool.name} className="flex h-7 items-center gap-2 px-2">
              <Logo
                className={cn(
                  "size-3.5 transition-opacity duration-200",
                  !on && "opacity-50"
                )}
              />
              <span
                className={cn(
                  "flex-1 transition-colors duration-200",
                  !on && "text-muted-foreground"
                )}
              >
                {tool.name}
              </span>
              <MiniSwitch on={on} />
            </div>
          )
        })}
      </div>
      <div className="mt-2.5 flex h-4 items-center justify-between text-[11px] text-muted-foreground">
        Loop
        {phase >= 4 && (
          <motion.span {...appear} className="flex items-center gap-1">
            <HugeiconsIcon
              icon={RepeatIcon}
              className="size-3"
              strokeWidth={2}
            />
            Weekdays at 9:00
          </motion.span>
        )}
      </div>
      <p className="mt-1 min-h-12 rounded-md border px-2 py-1.5 text-foreground/90">
        <TypewriterText text={phase >= 4 ? AGENT_LOOP : ""} animate />
      </p>
      <div className="mt-2.5 h-5">
        {phase >= 5 && (
          <motion.div
            {...appear}
            className="flex items-center gap-1.5 text-muted-foreground"
          >
            <AgentFace creature={SCOUT_FACE} still size={16} />
            Reports in the GTM chat
          </motion.div>
        )}
      </div>
    </div>
  )
}

// You mention the agent in a chat: the question posts like any message, the
// agent reads the conversation around it (the highlight), shows as typing,
// and answers right there as itself.
const ANSWER_TIMES = [500, 800, 2100, 2700, 4600] as const

export function ChatAnswerScene({ workspaceName, you, onDone }: SceneProps) {
  const phase = usePhase(ANSWER_TIMES, onDone)
  const drafting = phase >= 1 && phase < 3
  const asked = phase >= 3
  const reading = phase === 4
  const answered = phase >= 5
  return (
    <MiniWindow>
      <MiniSidebar
        workspaceName={workspaceName}
        sessions={<MiniSessionRow title="Pricing page copy" state="unread" />}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-semibold">
            engineering
          </span>
          <div className="flex -space-x-1.5">
            <LorAvatar />
            <PersonAvatar person={ZOE} />
            <PersonAvatar person={RAFAEL} />
            <PersonAvatar person={you} />
          </div>
        </div>
        <div className="flex flex-1 flex-col justify-end gap-3 overflow-hidden px-1.5 pb-1 [mask-image:linear-gradient(to_bottom,transparent,black_28px)]">
          <div
            className={cn(
              "flex flex-col gap-3 rounded-lg px-1.5 py-1.5 ring-1 transition-[background-color,box-shadow] duration-500",
              reading ? "bg-agent/8 ring-agent/25" : "ring-transparent"
            )}
          >
            <MiniMessage person={ZOE}>
              Deploy is green. Shipping the billing fix after lunch.
            </MiniMessage>
            <MiniMessage person={RAFAEL}>
              Nice, I'll keep an eye on error rates.
            </MiniMessage>
          </div>
          <div className="flex flex-col gap-3 px-1.5">
            {asked && (
              <MiniMessage person={you}>
                <MentionChip />
                {QUESTION}
              </MiniMessage>
            )}
            {answered && (
              <motion.div {...appear} className="flex gap-2.5">
                <LorGuy className="size-6" />
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold">Lor</div>
                  <p className="text-foreground/90">{LOR_ANSWER}</p>
                </div>
              </motion.div>
            )}
          </div>
        </div>
        <div className="h-4 px-4 text-[11px] text-muted-foreground">
          {asked && !answered && "Lor is typing…"}
        </div>
        <MiniComposer
          toLor={drafting}
          bar={
            drafting && (
              <DestinationBar destination="channel" toLor pinged={[]} />
            )
          }
        >
          {drafting ? (
            <>
              <MentionChip />
              <TypewriterText text={phase >= 2 ? QUESTION : ""} animate />
            </>
          ) : (
            <span className="text-muted-foreground">Message engineering</span>
          )}
        </MiniComposer>
      </div>
    </MiniWindow>
  )
}

// A code session: a coding agent on a branch of the repo, listed under
// Sessions and in no chat (decision 56). It reports its change, a teammate
// opens the session and writes to you, and you answer the people in it: that
// turn stays muted and the coding agent does not answer it.
const CODE_TIMES = [600, 1500, 2700, 3700] as const
// One line, so the changes row under it fits the stage.
const CODE_REPORT = "Added the missing index. Migration takes 4s now."
const PEOPLE_REPLY = "Looks good to me, let's ship it."
const CLAUDE = { harness: "claude_code", name: "Claude" } as const

export function CodeSessionScene({ workspaceName, you, onDone }: SceneProps) {
  const phase = usePhase(CODE_TIMES, onDone)
  const drafting = phase >= 2 && phase < 4
  return (
    // The composer's own pill then reads "To Claude", as in a real session.
    <SessionAgentProvider harness={CLAUDE.harness}>
      <MiniWindow>
        <MiniSidebar
          workspaceName={workspaceName}
          chatActive={false}
          sessions={
            <MiniSessionRow title={SESSION_TITLE} state="idle" active />
          }
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-semibold">
              {SESSION_TITLE}
            </span>
            <div className="flex -space-x-1.5">
              <PersonAvatar person={you} />
              <AnimatePresence>
                {phase >= 1 && (
                  <motion.div {...appear}>
                    <PersonAvatar person={RAFAEL} />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
          <div className="flex flex-1 flex-col justify-end gap-3 px-3 pb-3">
            <div className="flex gap-2.5">
              <SessionAgentAvatar agent={CLAUDE} className="mt-0.5 size-5" />
              <div className="min-w-0">
                <p className="text-foreground/90">{CODE_REPORT}</p>
                {/* What the session's header and Changes panel show. */}
                <div className="mt-1.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <HugeiconsIcon
                      icon={GitBranchIcon}
                      className="size-3"
                      strokeWidth={2}
                    />
                    lor/riverwood
                  </span>
                  <span>2 files</span>
                  <span>
                    <span className="text-success">+14</span>{" "}
                    <span className="text-destructive">−2</span>
                  </span>
                </div>
              </div>
            </div>
            {phase >= 1 && (
              // Mentions you, not the coding agent: a turn for people, so
              // it's muted.
              <MiniMessage person={RAFAEL} muted>
                <MentionChip name={you.name.split(" ")[0] || "you"} /> can you
                check staging too?
              </MiniMessage>
            )}
            {phase >= 4 && (
              <MiniMessage person={you} muted>
                {PEOPLE_REPLY}
              </MiniMessage>
            )}
          </div>
          <MiniComposer
            toLor={false}
            bar={
              drafting && (
                <DestinationBar
                  destination="session"
                  toLor={phase < 3}
                  pinged={[]}
                  subscribers={[{ id: "rafael", ...RAFAEL, avatarColor: null }]}
                />
              )
            }
          >
            {/* Mounted empty first, so the reply types out when it arrives. */}
            {phase < 4 && (
              <TypewriterText
                text={drafting ? PEOPLE_REPLY : ""}
                animate
                className={cn(
                  "transition-colors",
                  phase >= 3 && "text-muted-foreground"
                )}
              />
            )}
            {!drafting && <span className="text-muted-foreground">Reply…</span>}
          </MiniComposer>
        </div>
      </MiniWindow>
    </SessionAgentProvider>
  )
}
