import { ReplayIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import { isTauri } from "@repo/auth/tauri-fetch"
import { Button } from "@repo/ui/components/button"
import {
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogTitle,
} from "@repo/ui/components/dialog"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import { useNavigate, useParams, useSearch } from "@tanstack/react-router"
import { AnimatePresence, motion, type Variants } from "motion/react"
import { type ComponentType, useState } from "react"
import { usePageHint } from "@/components/hints/hints-provider"
import {
  AgentScene,
  ChatAnswerScene,
  CodeSessionScene,
  type SceneProps,
  WelcomeScene,
} from "@/components/onboarding/how-lor-works-scenes"

type Step = {
  title: string
  body: string
  Scene: ComponentType<SceneProps>
}

// What Lor is now (reference/agents-and-chats.md, decisions 31, 53 and 56):
// group chats of people and agents, agents as teammates set up once, and
// code sessions apart from the chats. Code comes last, since Finish opens the
// setup checklist, which starts with connecting GitHub.
const STEPS: [Step, ...Step[]] = [
  {
    title: "Welcome to Lor",
    body: "Group chats where your team works with AI agents. Everyone sees the work, and anyone can step in.",
    Scene: WelcomeScene,
  },
  {
    title: "A chat is your team and its agents",
    body: "Mention an agent in a chat and it answers right there. It has read what everyone said, so it knows what's going on.",
    Scene: ChatAnswerScene,
  },
  {
    title: "Agents are teammates",
    body: "Each agent has its own name, face, brief, tools and memory, and brings them to every chat it's in. Give one work on a schedule, or let GitHub, Linear and your other tools wake it.",
    Scene: AgentScene,
  },
  {
    title: "Code sessions",
    body: `For code, start a session: Claude Code or Codex on a branch of your repo, with its own computer. ${isTauri ? "Press ⌘N" : "Click the plus beside Sessions"}, or ask an agent to start one. Anyone can open it, step in and review the changes.`,
    Scene: CodeSessionScene,
  },
]

// direction: 1 moves forward (enter from the right), -1 goes back.
const slide: Variants = {
  enter: (direction: number) => ({
    x: direction * 24,
    opacity: 0,
    filter: "blur(2px)",
  }),
  center: {
    x: 0,
    opacity: 1,
    filter: "blur(0px)",
    transition: { duration: 0.25, ease: EASE_OUT },
  },
  exit: (direction: number) => ({
    x: direction * -24,
    opacity: 0,
    filter: "blur(2px)",
    transition: { duration: 0.15, ease: EASE_OUT },
  }),
}

// The one-time explainer of the workspace model (reference/onboarding.md,
// Step 11b). Opens by itself until dismissed, and from the workspace menu
// through ?intro.
export function HowLorWorksDialog({
  workspaceName,
}: {
  workspaceName: string
}) {
  const navigate = useNavigate()
  const { intro } = useSearch({ strict: false })
  const { workspaceSlug } = useParams({ strict: false })
  const { dismissed, dismiss } = usePageHint("how_lor_works")

  const close = () => {
    dismiss()
    if (intro) {
      void navigate({
        to: ".",
        search: (prev) => ({ ...prev, intro: undefined }),
      })
    }
  }

  return (
    // A stray backdrop click must not lose it for good; X and Escape close it.
    <Dialog
      disablePointerDismissal
      open={!dismissed || intro === true}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogPopup className="overflow-hidden sm:max-w-[640px]">
        <HowLorWorksSteps
          workspaceName={workspaceName}
          onFinish={() => {
            // First run continues to the setup checklist; a replay just closes.
            if (intro) close()
            else {
              dismiss()
              if (workspaceSlug)
                void navigate({
                  to: "/$workspaceSlug/setup",
                  params: { workspaceSlug },
                })
            }
          }}
        />
      </DialogPopup>
    </Dialog>
  )
}

// Unmounted while the dialog is closed, so every open starts at step one.
function HowLorWorksSteps({
  workspaceName,
  onFinish,
}: {
  workspaceName: string
  onFinish: () => void
}) {
  const { data: authSession } = authClient.useSession()
  const [[step, direction], setStep] = useState<[number, number]>([0, 1])
  const go = (next: number) => setStep([next, next > step ? 1 : -1])
  const current = STEPS[step] ?? STEPS[0]
  const last = step === STEPS.length - 1
  const you = {
    name: authSession?.user.name ?? "You",
    image: authSession?.user.image ?? null,
  }
  const { Scene } = current
  // Replay remounts the scene; the button shows once it has played.
  const [replays, setReplays] = useState(0)
  const [playedScene, setPlayedScene] = useState<string | null>(null)
  const sceneKey = `${step}-${replays}`

  return (
    <>
      <div className="relative h-[300px] shrink-0 overflow-hidden border-b bg-muted/50">
        <AnimatePresence initial={false} mode="popLayout" custom={direction}>
          <motion.div
            key={sceneKey}
            custom={direction}
            variants={slide}
            initial="enter"
            animate="center"
            exit="exit"
            className="absolute inset-0"
          >
            <Scene
              workspaceName={workspaceName}
              you={you}
              onDone={() => setPlayedScene(sceneKey)}
            />
          </motion.div>
        </AnimatePresence>
        {playedScene === sceneKey && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => setReplays((count) => count + 1)}
            className="absolute top-3 left-3 z-10 animate-in fade-in duration-200"
          >
            <HugeiconsIcon icon={ReplayIcon} strokeWidth={2} />
            Replay
          </Button>
        )}
      </div>
      <div className="relative h-[124px] shrink-0 overflow-hidden px-6 pt-5">
        <AnimatePresence initial={false} mode="popLayout" custom={direction}>
          <motion.div
            key={step}
            custom={direction}
            variants={slide}
            initial="enter"
            animate="center"
            exit="exit"
          >
            <DialogTitle className="text-lg">{current.title}</DialogTitle>
            <DialogDescription className="mt-2 text-pretty">
              {current.body}
            </DialogDescription>
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="flex items-center justify-between gap-3 px-6 pt-1 pb-6">
        <div className="flex items-center gap-1.5">
          {STEPS.map((item, index) => (
            <button
              key={item.title}
              type="button"
              aria-label={`Step ${index + 1}: ${item.title}`}
              aria-current={index === step ? "step" : undefined}
              onClick={() => go(index)}
              className={cn(
                "h-1.5 cursor-pointer rounded-full transition-[width,background-color] duration-200 ease-out",
                index === step
                  ? "w-5 bg-foreground"
                  : "w-1.5 bg-foreground/20 hover:bg-foreground/40"
              )}
            />
          ))}
        </div>
        <div className="flex gap-2">
          {step > 0 && (
            <Button variant="ghost" onClick={() => go(step - 1)}>
              Back
            </Button>
          )}
          {last ? (
            <Button onClick={onFinish}>Finish</Button>
          ) : (
            <Button onClick={() => go(step + 1)}>Next</Button>
          )}
        </div>
      </div>
    </>
  )
}
