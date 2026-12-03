import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import { getAvatarInitials } from "@repo/utils/avatar-colors"
import { AnimatePresence, motion } from "motion/react"
import type { ReactNode, RefObject } from "react"
import { AgentAvatar } from "@/components/agent/agent-avatar"
import { useAgentById } from "@/components/agent/channel-agent"
import { HarnessLogo } from "@/components/session/harness-logo"
import { useSessionAgent } from "@/components/session/session-agent"

// Where the composer's message goes: @Lor in channel chat or a human thread
// wakes the channel agent, which answers there; inside a session a message
// goes to Lor or to people; the New session view always starts one.
export type ComposerDestination = "channel" | "thread" | "session" | "new"

export type PingedPerson = { id: string; name: string; image: string | null }

export type SubscriberFace = PingedPerson & { avatarColor: string | null }

const MAX_SUBSCRIBER_FACES = 3

// The pill swaps between the coding agent and people states in the toolbar
// row under the editor, so the text field never moves while someone types.
const swap = {
  initial: { opacity: 0, y: 4, filter: "blur(2px)" },
  animate: { opacity: 1, y: 0, filter: "blur(0px)" },
  exit: { opacity: 0, y: -4, filter: "blur(2px)" },
  transition: { duration: 0.16, ease: EASE_OUT },
}

// Only a session names who a message goes to: its coding agent or its
// subscribers, switched from the pill. In chat and threads a mention speaks
// for itself, so nothing shows.
export function DestinationBar({
  destination,
  toLor,
  pinged,
  subscribers = [],
  onSwitch,
  leadingTools,
  lorPillRef,
}: {
  destination: ComposerDestination
  toLor: boolean
  pinged: PingedPerson[]
  // Session only: who a message to people reaches, without you.
  subscribers?: SubscriberFace[]
  // Session only, when nothing in the message decides the destination.
  onSwitch?: () => void
  // New session's controls (Claude Code's mode; its channel is in the page's
  // headline, so it has no pill).
  leadingTools?: ReactNode
  // Anchors the session_reply hint on the coding agent pill. Only that state
  // takes it: the people state's exit would clear the ref after the swap.
  lorPillRef?: RefObject<HTMLSpanElement | null>
}) {
  // A code session's messages go to its coding agent, Claude or Codex.
  const sessionAgent = useSessionAgent()
  if (destination === "new") {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        {leadingTools}
      </div>
    )
  }
  if (destination !== "session") return null
  // A session message reaches its subscribers, and the people it mentions
  // follow once it sends: mentioned first, so "+N" never hides them.
  const reached: SubscriberFace[] = [
    ...pinged.map(
      (person) =>
        subscribers.find((subscriber) => subscriber.id === person.id) ?? {
          ...person,
          avatarColor: null,
        }
    ),
    ...subscribers.filter(
      (subscriber) => !pinged.some((person) => person.id === subscriber.id)
    ),
  ]

  return (
    <div className="relative flex min-w-0 items-center">
      <AnimatePresence mode="popLayout" initial={false}>
        {toLor ? (
          <motion.div
            key="lor"
            {...swap}
            className="flex min-w-0 items-center text-xs"
          >
            <span ref={lorPillRef} className="flex shrink-0">
              <DestinationPill
                onSwitch={onSwitch}
                className="text-muted-foreground hover:text-foreground"
              >
                {sessionAgent ? (
                  <HarnessLogo
                    harness={sessionAgent.harness}
                    className="size-3.5"
                  />
                ) : (
                  <img src="/lor-mark.svg" alt="" className="size-3.5" />
                )}
                To {sessionAgent?.name ?? "Lor"}
              </DestinationPill>
            </span>
          </motion.div>
        ) : (
          <motion.div
            key="people"
            {...swap}
            className="flex min-w-0 items-center text-xs text-muted-foreground"
          >
            <DestinationPill onSwitch={onSwitch}>
              {reached.length > 0 ? (
                <>
                  To
                  <Faces people={reached.slice(0, MAX_SUBSCRIBER_FACES)} />
                  {reached.length > MAX_SUBSCRIBER_FACES &&
                    `+${reached.length - MAX_SUBSCRIBER_FACES}`}
                  <span className="sr-only">
                    {reached.map((person) => person.name).join(", ")}
                  </span>
                </>
              ) : (
                "To subscribers"
              )}
            </DestinationPill>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function DestinationPill({
  onSwitch,
  className,
  children,
}: {
  onSwitch?: () => void
  className?: string
  children: ReactNode
}) {
  const base = "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1"
  if (!onSwitch) {
    return <span className={cn(base, className)}>{children}</span>
  }
  return (
    <button
      type="button"
      // Switching mid-draft keeps the caret in the input line.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onSwitch}
      title="Switch who this message goes to"
      className={cn(
        base,
        "cursor-pointer transition-opacity hover:opacity-80",
        className
      )}
    >
      {children}
    </button>
  )
}

// Names are always in text beside the faces, so the images stay unlabeled.
function Faces({
  people,
}: {
  people: (PingedPerson & { avatarColor?: string | null })[]
}) {
  // An agent following a session is one of the people a message reaches.
  const agentById = useAgentById()
  return (
    <span className="flex shrink-0 -space-x-1">
      {people.map((person) => {
        const agent = agentById(person.id)
        return agent ? (
          <AgentAvatar key={person.id} creature={agent.creature} size={16} />
        ) : (
          <Avatar key={person.id} className="size-4 ring-2 ring-background">
            {person.image && <AvatarImage src={person.image} alt="" />}
            <AvatarFallback
              avatarColor={person.avatarColor}
              fallbackSeed={person.name}
              className="text-[8px]"
            >
              {getAvatarInitials(person.name)}
            </AvatarFallback>
          </Avatar>
        )
      })}
    </span>
  )
}
