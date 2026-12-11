import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import RFB from "@novnc/novnc/lib/rfb"
import { authClient } from "@repo/auth/client"
import type { ComputerViewEnd, ComputerViewState } from "@repo/realtime-types"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import { faceColor } from "@repo/utils/faces"
import { useQueryClient } from "@tanstack/react-query"
import { motion } from "motion/react"
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { AgentAvatar } from "@/components/agent/agent-avatar"
import { ComputerChannel } from "@/components/computer/computer-channel"
import { ViewerPointers } from "@/components/computer/viewer-pointers"
import { useSocket } from "@/context/socket-context"
import { agentCreature, type WorkspaceAgent } from "@/hooks/use-agents"
import { chatComputersKey } from "@/hooks/use-chat-computers"

// An agent's computer across the whole window (LOR-175, the Paper file
// "Agent computer view"): the live screen in a frame, with the control on a
// tab that hangs from it. The frame and tab take the agent's colour while
// this person has control. Opening it wakes a sleeping computer. The chat's
// other agents with computers are a click away at the top.

const EASE_OUT = [0.23, 1, 0.32, 1] as const
// The frame around the screen while nobody here drives it.
const NEUTRAL = "color-mix(in oklab, var(--foreground) 13%, var(--background))"
const FRAME_PX = 5
// Until the screen reports its own size.
const DEFAULT_ASPECT = 16 / 9

// The screen Chrome is on, shown first.
const BROWSER_SCREEN = "default"

type Phase =
  // `switching`: to another screen of a computer already on show.
  | { at: "opening"; switching: boolean }
  | { at: "live" }
  | { at: "ended"; reason: ComputerViewEnd }
  | { at: "failed"; message: string }

// Where the tab meets the frame: a square with a quarter circle cut out, so
// the two read as one piece.
function Fillet({ side, color }: { side: "left" | "right"; color: string }) {
  return (
    <span
      aria-hidden
      className="size-[18px] shrink-0"
      style={{
        background: `radial-gradient(circle at ${side === "left" ? "0%" : "100%"} 100%, transparent 17.5px, ${color} 18px)`,
      }}
    />
  )
}

export function ComputerOverlay({
  channelId,
  agents,
  agentId,
  onAgentChange,
  onClose,
  origin,
}: {
  channelId: string
  // The chat's agents that have a computer.
  agents: WorkspaceAgent[]
  agentId: string
  onAgentChange: (agentId: string) => void
  onClose: () => void
  // The preview it was opened from: it grows out of there and shrinks back.
  origin: { x: number; y: number } | null
}) {
  const socket = useSocket()
  const queryClient = useQueryClient()
  const { data: auth } = authClient.useSession()
  const me = auth?.user.id
  const agent = agents.find((item) => item.id === agentId) ?? agents[0]
  const screenRef = useRef<HTMLDivElement>(null)
  const rfbRef = useRef<RFB | null>(null)
  const [phase, setPhase] = useState<Phase>({ at: "opening", switching: false })
  const [view, setView] = useState<ComputerViewState | null>(null)
  // The screen picked, for the agent it was picked on: another agent's
  // computer opens at its browser.
  const [picked, setPicked] = useState<{ agentId: string; screen: string }>()
  const screenId =
    picked && picked.agentId === agent?.id ? picked.screen : BROWSER_SCREEN
  // The agent whose computer is on show, and whether its screen has come.
  const shown = useRef<{ agentId: string; live: boolean } | null>(null)
  const [aspect, setAspect] = useState(DEFAULT_ASPECT)
  // Raised to open the view again (after it went to sleep, or a lost link).
  const [attempt, setAttempt] = useState(0)
  // A dropped link is opened again once, quietly, until a screen shows.
  const retried = useRef(false)

  const mine = Boolean(me && view?.controller?.userId === me)
  const mineRef = useRef(mine)
  mineRef.current = mine

  // Another computer or screen gets a quiet retry of its own.
  const showing = `${agent?.id}:${screenId}`
  useEffect(() => {
    if (showing) retried.current = false
  }, [showing])

  // `attempt` is here to open the view again.
  useEffect(() => {
    const target = screenRef.current
    if (!socket || !target || !agent) return
    let closed = false
    // Who has control and the screens stay up through a change of screen.
    const sameAgent = shown.current?.agentId === agent.id
    if (!sameAgent) {
      shown.current = { agentId: agent.id, live: false }
      setView(null)
    }
    setPhase({ at: "opening", switching: Boolean(shown.current?.live) })
    // The chat's composer would keep the keyboard otherwise.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    const channel = new ComputerChannel(socket)
    const onState = (state: ComputerViewState) => {
      if (!closed) setView(state)
    }
    const onEnded = ({ reason }: { reason: ComputerViewEnd }) => {
      if (closed) return
      if (reason !== "asleep" && !retried.current) {
        retried.current = true
        setAttempt((n) => n + 1)
        return
      }
      if (shown.current) shown.current.live = false
      setPhase({ at: "ended", reason })
    }
    // The server closes the view of a socket that drops, and says nothing:
    // shown as opening until the socket is back, then opened again.
    const onDisconnect = () => {
      if (closed) return
      if (shown.current) shown.current.live = false
      setPhase({ at: "opening", switching: true })
    }
    const onReconnect = () => {
      if (!closed) setAttempt((n) => n + 1)
    }
    socket.on("disconnect", onDisconnect)
    socket.on("connect", onReconnect)
    socket.on("computer:view:state", onState)
    socket.on("computer:view:ended", onEnded)
    socket.emit(
      "computer:view:open",
      {
        channelId,
        agentId: agent.id,
        ...(screenId === BROWSER_SCREEN ? {} : { screen: screenId }),
      },
      (result) => {
        if (closed) return
        void queryClient.invalidateQueries({
          queryKey: chatComputersKey(channelId),
        })
        if (!result.ok) {
          if (shown.current) shown.current.live = false
          setPhase({ at: "failed", message: result.error })
          return
        }
        setView(result.state)
        const rfb = new RFB(target, channel)
        rfb.scaleViewport = true
        rfb.viewOnly = !mineRef.current
        rfb.focusOnClick = true
        rfb.background = "transparent"
        rfb.addEventListener("connect", () => {
          if (closed) return
          const canvas = target.querySelector("canvas")
          if (canvas && canvas.width > 0 && canvas.height > 0) {
            setAspect(canvas.width / canvas.height)
          }
          if (shown.current) shown.current.live = true
          retried.current = false
          setPhase({ at: "live" })
        })
        // The client gave up by itself (a handshake that went wrong).
        rfb.addEventListener("disconnect", () => onEnded({ reason: "lost" }))
        rfbRef.current = rfb
        channel.open()
      }
    )
    return () => {
      closed = true
      socket.off("disconnect", onDisconnect)
      socket.off("connect", onReconnect)
      socket.off("computer:view:state", onState)
      socket.off("computer:view:ended", onEnded)
      socket.emit("computer:view:close")
      try {
        rfbRef.current?.disconnect()
      } catch {
        // Never connected.
      }
      rfbRef.current = null
      channel.close()
      target.replaceChildren()
    }
  }, [socket, channelId, agent?.id, screenId, attempt, queryClient])

  // The server drops a watcher's input anyway; this stops the local client
  // from grabbing the keyboard and showing a hand it does not have.
  useEffect(() => {
    const rfb = rfbRef.current
    if (!rfb) return
    rfb.viewOnly = !mine
    if (mine) rfb.focus()
    else rfb.blur()
  }, [mine])

  // Escape closes it, except while this person drives: then it is the
  // computer's key.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !mineRef.current) onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])

  if (!agent) return null
  const color = faceColor(agentCreature(agent))
  const frame = mine ? color : NEUTRAL
  const controller = view?.controller ?? null
  const others = (view?.viewers ?? []).filter((person) => person.userId !== me)
  const screens = view?.screens ?? []
  const switching = phase.at === "opening" && phase.switching

  const control = (take: boolean) => {
    socket?.emit("computer:control", { take }, (result) => {
      if (!result.ok) toast.error(result.error)
    })
    // Shown at once; the server's word follows.
    setView((state) =>
      state && auth
        ? {
            ...state,
            controller: take
              ? { userId: auth.user.id, name: auth.user.name }
              : null,
          }
        : state
    )
  }

  const live = phase.at === "live"
  const asleep = phase.at === "ended" && phase.reason === "asleep"

  return createPortal(
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={`${agent.name}'s computer`}
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground"
      style={{
        transformOrigin: origin ? `${origin.x}px ${origin.y}px` : "center",
      }}
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.16 } }}
      transition={{ duration: 0.26, ease: EASE_OUT }}
    >
      <div className="flex h-16 shrink-0 items-center justify-between gap-3 px-5">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-[38px] items-center gap-0.5 rounded-[13px] border bg-card p-[3px]">
            {agents.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === agent.id}
                onClick={() => onAgentChange(item.id)}
                className={cn(
                  "flex h-[30px] cursor-pointer items-center gap-2 rounded-[10px] pr-3 pl-1.5 text-[13px] outline-none transition-[background-color,color,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97]",
                  item.id === agent.id
                    ? "bg-foreground/[0.1] font-medium"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <AgentAvatar creature={agentCreature(item)} size={18} />
                {item.name}
              </button>
            ))}
          </div>
          {/* The browser's screen, and one per chat with desktop apps open. */}
          {screens.length > 1 && (
            <div className="flex h-[38px] min-w-0 items-center gap-0.5 overflow-x-auto rounded-[13px] border bg-card p-[3px]">
              {screens.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={item.id === screenId}
                  onClick={() =>
                    setPicked({ agentId: agent.id, screen: item.id })
                  }
                  className={cn(
                    "flex h-[30px] max-w-40 shrink-0 cursor-pointer items-center truncate rounded-[10px] px-3 text-[13px] outline-none transition-[background-color,color,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97]",
                    item.id === screenId
                      ? "bg-foreground/[0.1] font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3">
          {others.length > 0 && (
            <span className="truncate text-muted-foreground text-xs">
              {others.length === 1
                ? `${others[0]?.name} is watching`
                : `${others.length} others are watching`}
            </span>
          )}
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-[38px] cursor-pointer items-center justify-center rounded-[13px] border bg-card text-muted-foreground outline-none transition-[color,transform] duration-150 ease-out hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.96]"
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              className="size-4"
              strokeWidth={2}
            />
          </button>
        </div>
      </div>

      {/* The frame keeps the screen's shape inside whatever room there is. */}
      <div
        className="flex min-h-0 flex-1 flex-col items-center px-8"
        style={{ containerType: "size" }}
      >
        <div
          className="relative overflow-hidden rounded-[14px] bg-black"
          style={{
            width: `min(100cqw - ${FRAME_PX * 2}px, (100cqh - 76px) * ${aspect})`,
            aspectRatio: String(aspect),
            boxShadow: `0 0 0 ${FRAME_PX}px ${frame}, 0 30px 90px rgb(0 0 0 / 0.5)`,
            transition: "box-shadow 200ms ease",
            // The viewers' pointers are placed in fractions of it.
            containerType: "size",
          }}
        >
          <div
            ref={screenRef}
            className={cn(
              "absolute inset-0 transition-opacity duration-300",
              live ? "opacity-100" : "opacity-0"
            )}
          />
          <ViewerPointers socket={socket} screenRef={screenRef} active={live} />
          {!live && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-6 bg-center bg-cover"
              style={{
                backgroundImage:
                  "linear-gradient(rgb(10 9 9 / 0.7), rgb(10 9 9 / 0.78)), url(/computer-wallpaper.jpg)",
              }}
            >
              {!switching && (
                <AgentAvatar
                  creature={agentCreature(agent)}
                  state={asleep ? "asleep" : "working"}
                  still={false}
                  size={80}
                />
              )}
              <div
                className={cn(
                  "flex flex-col items-center gap-2 px-6 text-center text-white",
                  switching && "hidden"
                )}
              >
                <div className="font-semibold text-[26px] leading-8 tracking-[-0.025em]">
                  {phase.at === "failed"
                    ? `${agent.name}'s computer can't be shown`
                    : asleep
                      ? `${agent.name}'s computer went to sleep`
                      : phase.at === "ended"
                        ? "The view was lost"
                        : `Waking ${agent.name}'s computer`}
                </div>
                <div className="max-w-md text-[15px] text-white/65 leading-[22px]">
                  {phase.at === "failed"
                    ? phase.message
                    : phase.at === "ended"
                      ? "Open it again to carry on."
                      : `Everything is where ${agent.name} left it.`}
                </div>
              </div>
              {phase.at === "opening" ? (
                <div className="h-1 w-[220px] overflow-hidden rounded-full bg-white/15">
                  <div className="h-full w-2/5 animate-[computer-waking_1.4s_ease-in-out_infinite] rounded-full bg-white motion-reduce:animate-none" />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    retried.current = false
                    setAttempt((n) => n + 1)
                  }}
                  className="flex h-9 cursor-pointer items-center rounded-full bg-white px-4 font-semibold text-[#0a0909] text-sm outline-none transition-transform duration-150 ease-out focus-visible:ring-2 focus-visible:ring-white/50 active:scale-[0.97]"
                >
                  {asleep ? "Wake it" : "Try again"}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-start pt-1">
          <Fillet side="left" color={frame} />
          <div
            className={cn(
              "flex h-14 items-center gap-4 rounded-b-[22px] pr-2.5 pb-1 pl-[18px] text-sm",
              mine ? "text-white" : "text-foreground"
            )}
            style={{ background: frame, transition: "background 200ms ease" }}
          >
            {!live ? (
              <span
                className={cn(
                  "pr-2 font-medium",
                  mine ? "text-white/80" : "text-muted-foreground"
                )}
              >
                {switching
                  ? "Opening"
                  : phase.at === "opening"
                    ? "Waking up, about a minute"
                    : asleep
                      ? "Asleep"
                      : "Not connected"}
              </span>
            ) : mine ? (
              <>
                <span className="font-medium">You have control</span>
                <button
                  type="button"
                  onClick={() => control(false)}
                  className="flex h-9 cursor-pointer items-center rounded-full bg-black/25 px-4 font-semibold outline-none transition-transform duration-150 ease-out focus-visible:ring-2 focus-visible:ring-white/60 active:scale-[0.97]"
                >
                  Hand back
                </button>
              </>
            ) : (
              <>
                <span className="flex items-center gap-2 font-medium">
                  {controller ? (
                    `${controller.name} has control`
                  ) : (
                    <>
                      <AgentAvatar creature={agentCreature(agent)} size={20} />
                      {agent.name} is driving
                    </>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => control(true)}
                  className="flex h-9 cursor-pointer items-center rounded-full bg-foreground px-4 font-semibold text-background outline-none transition-transform duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97]"
                >
                  {controller ? "Take over" : "Take control"}
                </button>
              </>
            )}
          </div>
          <Fillet side="right" color={frame} />
        </div>
      </div>
    </motion.div>,
    document.body
  )
}
