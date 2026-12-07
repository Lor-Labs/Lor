import {
  ArrowExpand01Icon,
  ArrowShrink02Icon,
  CursorEdit02Icon,
  Delete02Icon,
  Loading03Icon,
  SentIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import type { LorToolEventPayload } from "@repo/realtime-types"
import { Button } from "@repo/ui/components/button"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import { browserStep, needsBrowserControl } from "@repo/utils/browser-step"
import { useMutation } from "@tanstack/react-query"
import { AnimatePresence, motion } from "motion/react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { SessionBrowserAnnotations } from "@/components/sidebar/right-panel/session-browser-annotations"
import { useSocket } from "@/context/socket-context"
import { apiClient } from "@/lib/api-client"

// The session browser's live view (reference/planned/sandbox-browser-runbook.md
// §4): Selkies' page from the sandbox's gateway in an iframe, filling the
// panel, with who drives on it and one Take control / Hand back toggle under
// it. The person in control's view sizes the sandbox's display. The gateway's
// bridge script in the page posts who has control and the controller's input
// (Lor's idle hand-back), and reloads the page when its role changes. A
// hidden page unloads, since live traffic keeps the sandbox awake and
// billed. Lor's `lor-browser` commands show as a live caption.
// Sandboxes with the collab gateway (§7) also say who is watching, which page
// is on screen and everyone's annotations; pointers are drawn in the page.

export type BrowserController = { userId: string; name: string } | null

export type BrowserPerson = {
  userId: string
  name: string
  color: string
  role: "control" | "watch"
}

export type BrowserComment = {
  id: string
  number: number
  color: string
  by: { userId: string; name: string }
  note: string
  // Its author is still writing it.
  open: boolean
  element: {
    selector: string
    tag: string
    role: string | null
    name: string | null
    text: string
    html: string
    url: string
    // The highlighted text, for a note on a selection.
    quote: string | null
  }
}

export type BrowserCommentExport = BrowserComment & { image: string | null }

type BridgeMessage = { source: "lor-browser" } & (
  | {
      type: "control"
      role: "control" | "watch"
      controller: BrowserController
    }
  | { type: "freeze"; image: string | null }
  | { type: "input" | "disconnected" | "expired" | "picture" | "asleep" }
  | { type: "hello"; version: number }
  | { type: "presence"; people: BrowserPerson[]; watching?: number }
  | { type: "page"; url: string; title: string }
  | { type: "comments"; items: BrowserComment[] }
  | { type: "annotating"; on: boolean; writing: boolean }
  | { type: "exported"; id: string; items: BrowserCommentExport[] }
)

// To the bridge script in the live view's page.
type PanelMessage =
  | { type: "annotate"; on: boolean }
  | { type: "export"; id: string }
  | { type: "clear"; ids?: string[] }

const RETRY_MS = [300, 1000, 2000, 5000, 10_000]
const HIDDEN_PAUSE_MS = 2 * 60_000
// The page never reported in: load it again with a new grant.
const LOAD_TIMEOUT_MS = 30_000
// How long Lor's last browser step stays on the caption after it finished.
const STEP_FRESH_MS = 8_000
// Give up on showing "Switching control…" if the reload never lands.
const SWITCH_TIMEOUT_MS = 10_000
// A switch that lands sooner shows no "Switching control…" at all.
const SWITCH_NOTICE_MS = 700
// The last picture covers the page's reload until its first frame, at most this.
const FREEZE_MAX_MS = 8_000
// Lor asked for the browser: the controller's idle time before it goes back.
const IDLE_HAND_BACK_MS = 15_000
// lor-browser gives up waiting for control after CONTROL_WAIT_SECONDS (45 s):
// a request whose finish never arrived lapses just after.
const LOR_WAIT_MS = 50_000
const EXPORT_TIMEOUT_MS = 10_000
const NOT_ANNOTATING = { on: false, writing: false }
// A public preview link with nobody signed in watching: ask again this often.
const ASLEEP_RETRY_MS = 20_000
// A signed-in viewer's open view says so this often (the API lets a public
// link's signed-out visitors watch alongside).
const SEEN_MS = 60_000
// After this viewer's notes settle, the API stores the page's annotations.
const STORE_AFTER_MS = 2_000
const STORE_RETRY_MS = 15_000

type BrowserViewResult =
  | {
      status: "ready"
      url: string
      role: "control" | "watch"
      controller: BrowserController
    }
  | { status: "unavailable" }
  | { status: "asleep" }

// Where a live view comes from: the session's own routes in the app, a
// preview link's outside it (reference/planned/sandbox-browser-runbook.md §8).
export type BrowserViewSource = {
  // A new grant for this viewer. Throws with the API's message.
  open: () => Promise<BrowserViewResult>
  // The view is open; `annotations`: this viewer's notes changed. Throws
  // when the API didn't record it.
  seen: (annotations: boolean) => Promise<void>
  // Whether this viewer may take the browser's mouse and keyboard.
  canControl: boolean
}

function sessionSource(sessionId: string, watch = false): BrowserViewSource {
  return {
    canControl: !watch,
    open: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].browser.$post({
        param: { sessionId },
        query: watch ? { watch: "true" } : {},
      })
      if (!res.ok) {
        throw new Error(await errorMessage(res, "Couldn't open the preview"))
      }
      return res.json()
    },
    seen: async (annotations) => {
      const res = await apiClient.v1.sessions[":sessionId"].browser.seen.$post({
        param: { sessionId },
        json: { annotations },
      })
      if (!res.ok) throw new Error(await errorMessage(res, "Not recorded"))
    },
  }
}

// A chat's preview card (LOR-201) only watches: it never takes the mouse
// and keyboard, and its view is opened as watch-only, so it is never the
// controlling page, even for the person who has control in another view.
export function watchOnlySource(sessionId: string): BrowserViewSource {
  return sessionSource(sessionId, true)
}

async function errorMessage(res: Response, fallback: string) {
  const body = (await res.json().catch(() => null)) as {
    message?: string
  } | null
  return body?.message ?? fallback
}

// "Ran lor-browser open http://localhost:3000" → "Opened localhost:3000".
function lorBrowserCaption(label: string): string | null {
  if (!label.startsWith("Ran ")) return null
  const step = browserStep(label.slice(4))
  if (!step) return null
  return step.target ? `${step.verb} ${step.target}` : step.verb
}

export function useSessionBrowserLive(
  sessionId: string,
  threadRootId: string,
  enabled: boolean,
  // A preview link's page passes its own; stable for the page's life.
  from?: BrowserViewSource
) {
  const own = useMemo(() => sessionSource(sessionId), [sessionId])
  const source = useRef(from ?? own)
  source.current = from ?? own
  const canControl = source.current.canControl
  const socket = useSocket()
  const { data: auth } = authClient.useSession()
  const myId = auth?.user.id ?? null
  const frame = useRef<HTMLIFrameElement | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [everConnected, setEverConnected] = useState(false)
  const [paused, setPaused] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [role, setRole] = useState<"control" | "watch">("watch")
  const [controller, setController] = useState<BrowserController>(null)
  // Counts controller updates from the API, the page and the socket, so a
  // failed switch rolls back only if none came in meanwhile.
  const controllerUpdates = useRef(0)
  const learnController = (next: BrowserController) => {
    controllerUpdates.current += 1
    setController(next)
  }
  const [switching, setSwitching] = useState(false)
  const [slowSwitch, setSlowSwitch] = useState(false)
  // The picture from before a role-change reload, shown over the page.
  const [frozen, setFrozen] = useState<string | null>(null)
  const [lorStep, setLorStep] = useState<{
    text: string
    running: boolean
  } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const failures = useRef(0)
  // Lor's running command that waits for a person to hand the browser back.
  const [lorWaiting, setLorWaiting] = useState<string | null>(null)
  const [kept, setKept] = useState<string | null>(null)
  const [handBackIn, setHandBackIn] = useState<number | null>(null)
  // Annotating: the idle hand-back waits until the notes are sent or discarded.
  const [held, setHeld] = useState(false)
  const lastInputAt = useRef(Date.now())
  // The collab gateway's page said hello: it shares presence and annotations.
  const [collab, setCollab] = useState(false)
  const [people, setPeople] = useState<BrowserPerson[]>([])
  // Signed-out viewers of a public preview link.
  const [watching, setWatching] = useState(0)
  const [asleep, setAsleep] = useState(false)
  const [page, setPage] = useState<{ url: string; title: string } | null>(null)
  const [comments, setComments] = useState<BrowserComment[]>([])
  const [annotating, setAnnotating] = useState(NOT_ANNOTATING)
  const origin = useRef("*")
  const exports = useRef(
    new Map<string, (items: BrowserCommentExport[]) => void>()
  )

  useEffect(() => {
    setCollab(false)
    setPage(null)
    setComments([])
  }, [sessionId])

  // Each load asks the API for a new grant; the page then reconnects on its
  // own until the grant lapses.
  useEffect(() => {
    if (!enabled || paused || unavailable || failed) return
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | null = null
    const retryLater = (message: string) => {
      const delay = RETRY_MS[failures.current]
      failures.current += 1
      if (delay === undefined) setFailed(message)
      else retry = setTimeout(() => setAttempt((n) => n + 1), delay)
    }
    const load = async () => {
      const view = await source.current.open()
      if (cancelled) return
      if (view.status === "unavailable") {
        setUnavailable(true)
        return
      }
      if (view.status === "asleep") {
        setAsleep(true)
        retry = setTimeout(() => setAttempt((n) => n + 1), ASLEEP_RETRY_MS)
        return
      }
      setAsleep(false)
      setRole(view.role)
      learnController(view.controller)
      origin.current = new URL(view.url).origin
      setUrl(view.url)
      retry = setTimeout(
        () => retryLater("The live view didn't load"),
        LOAD_TIMEOUT_MS
      )
    }
    load().catch((err: unknown) => {
      if (cancelled) return
      retryLater(err instanceof Error ? err.message : "Couldn't open it")
    })
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return
      const msg = event.data as BridgeMessage
      if (msg?.source !== "lor-browser") return
      if (msg.type === "control") {
        if (retry) clearTimeout(retry)
        failures.current = 0
        setRole(msg.role)
        learnController(msg.controller)
        setConnected(true)
        setEverConnected(true)
        setSwitching(false)
      } else if (msg.type === "freeze") {
        if (msg.image) setFrozen(msg.image)
      } else if (msg.type === "picture") {
        setFrozen(null)
      } else if (msg.type === "input") {
        lastInputAt.current = Date.now()
      } else if (msg.type === "disconnected") {
        setConnected(false)
      } else if (msg.type === "expired") {
        setConnected(false)
        setAttempt((n) => n + 1)
      } else if (msg.type === "asleep") {
        // The gateway dropped this signed-out viewer: nobody signed in is
        // here. Asking again at once could wake the sandbox for nothing.
        setConnected(false)
        setAsleep(true)
        if (retry) clearTimeout(retry)
        retry = setTimeout(() => setAttempt((n) => n + 1), ASLEEP_RETRY_MS)
      } else if (msg.type === "hello") {
        setCollab(msg.version >= 2)
      } else if (msg.type === "presence") {
        if (Array.isArray(msg.people)) setPeople(msg.people)
        setWatching(typeof msg.watching === "number" ? msg.watching : 0)
      } else if (msg.type === "page") {
        setPage({ url: String(msg.url), title: String(msg.title ?? "") })
      } else if (msg.type === "comments") {
        if (Array.isArray(msg.items)) setComments(msg.items)
      } else if (msg.type === "annotating") {
        setAnnotating({ on: msg.on === true, writing: msg.writing === true })
      } else if (msg.type === "exported") {
        const done = exports.current.get(msg.id)
        exports.current.delete(msg.id)
        done?.(Array.isArray(msg.items) ? msg.items : [])
      }
    }
    window.addEventListener("message", onMessage)
    return () => {
      cancelled = true
      if (retry) clearTimeout(retry)
      window.removeEventListener("message", onMessage)
      setUrl(null)
      setConnected(false)
      setFrozen(null)
      setPeople([])
      setWatching(0)
      setAnnotating(NOT_ANNOTATING)
    }
  }, [enabled, paused, unavailable, failed, attempt, sessionId])

  useEffect(() => {
    if (!connected || !myId) return
    const timer = setInterval(
      () => void source.current.seen(false).catch(() => {}),
      SEEN_MS
    )
    return () => clearInterval(timer)
  }, [connected, myId])

  // Only the author's page asks, so one change is stored once.
  const mine = JSON.stringify(
    comments
      .filter((comment) => comment.by.userId === myId && !comment.open)
      .map((comment) => [comment.id, comment.note])
  )
  const storedMine = useRef(mine)
  // Bumped after a failed store, so the same notes are tried again.
  const [storeRetry, setStoreRetry] = useState(0)
  useEffect(() => {
    if (!collab || !myId || storedMine.current === mine) return
    let cancelled = false
    let retry: ReturnType<typeof setTimeout> | null = null
    const timer = setTimeout(() => {
      source.current.seen(true).then(
        () => {
          storedMine.current = mine
        },
        () => {
          if (cancelled) return
          retry = setTimeout(() => setStoreRetry((n) => n + 1), STORE_RETRY_MS)
        }
      )
    }, STORE_AFTER_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
      if (retry) clearTimeout(retry)
    }
  }, [collab, myId, mine, storeRetry])

  const post = (message: PanelMessage) => {
    const target = frame.current?.contentWindow
    if (!target) return false
    target.postMessage({ source: "lor-panel", ...message }, origin.current)
    return true
  }

  // Every annotation with its screenshot, for Send to Lor.
  const exportComments = () =>
    new Promise<BrowserCommentExport[]>((resolve, reject) => {
      const id = crypto.randomUUID()
      exports.current.set(id, resolve)
      const failed = () => {
        if (exports.current.delete(id)) {
          reject(new Error("The preview didn't answer. Try again"))
        }
      }
      if (post({ type: "export", id })) setTimeout(failed, EXPORT_TIMEOUT_MS)
      else failed()
    })

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const onVisibility = () => {
      if (timer) clearTimeout(timer)
      timer = document.hidden
        ? setTimeout(() => setPaused(true), HIDDEN_PAUSE_MS)
        : null
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [])

  useEffect(() => {
    if (!socket) return
    const onControl = (payload: {
      sessionId: string
      controller: BrowserController
    }) => {
      if (payload.sessionId === sessionId) learnController(payload.controller)
    }
    socket.on("session:browser:control", onControl)
    return () => {
      socket.off("session:browser:control", onControl)
    }
  }, [socket, sessionId])

  // Lor's browser steps, live: shown while one runs and briefly after.
  useEffect(() => {
    if (!socket) return
    let fade: ReturnType<typeof setTimeout> | null = null
    const onTool = (payload: LorToolEventPayload) => {
      if (payload.threadRootId !== threadRootId) return
      if (payload.toolCall.toolName !== "bash") return
      const text = lorBrowserCaption(payload.toolCall.label)
      if (!text) return
      const running = !payload.toolCall.status
      setLorStep({ text, running })
      if (fade) clearTimeout(fade)
      fade = running ? null : setTimeout(() => setLorStep(null), STEP_FRESH_MS)
      const { toolCallId, label } = payload.toolCall
      if (running && needsBrowserControl(label.slice(4))) {
        setLorWaiting(toolCallId)
      } else if (!running) {
        setLorWaiting((current) => (current === toolCallId ? null : current))
      }
    }
    // A finish missed while disconnected would leave Lor waiting forever.
    const onDisconnect = () => setLorWaiting(null)
    socket.on("lor:tool", onTool)
    socket.on("disconnect", onDisconnect)
    return () => {
      if (fade) clearTimeout(fade)
      socket.off("lor:tool", onTool)
      socket.off("disconnect", onDisconnect)
    }
  }, [socket, threadRootId])

  useEffect(() => {
    if (!lorWaiting) return
    const timer = setTimeout(
      () =>
        setLorWaiting((current) => (current === lorWaiting ? null : current)),
      LOR_WAIT_MS
    )
    return () => clearTimeout(timer)
  }, [lorWaiting])

  useEffect(() => {
    if (!switching) return
    const timer = setTimeout(() => setSwitching(false), SWITCH_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [switching])

  useEffect(() => {
    if (!frozen) return
    const timer = setTimeout(() => setFrozen(null), FREEZE_MAX_MS)
    return () => clearTimeout(timer)
  }, [frozen])

  const control = useMutation({
    mutationFn: async (take: boolean) => {
      const res = await apiClient.v1.sessions[
        ":sessionId"
      ].browser.control.$post({ param: { sessionId }, json: { take } })
      if (!res.ok) {
        throw new Error(await errorMessage(res, "Couldn't change control"))
      }
      return res.json()
    },
    // Optimistic: the panel shows the new controller at once; the view
    // follows when the page reloads in its new role.
    onMutate: (take) => {
      setSwitching(true)
      const previous = controller
      setController(
        take && myId ? { userId: myId, name: auth?.user.name ?? "You" } : null
      )
      return { previous, updates: controllerUpdates.current }
    },
    onSuccess: (result) => setController(result.controller),
    onError: (err, _take, context) => {
      setSwitching(false)
      if (context && context.updates === controllerUpdates.current) {
        setController(context.previous)
      }
      toast.error(err.message)
    },
  })

  const switchingNow = switching || control.isPending
  useEffect(() => {
    if (!switchingNow) {
      setSlowSwitch(false)
      return
    }
    const timer = setTimeout(() => setSlowSwitch(true), SWITCH_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [switchingNow])

  // Right after taking control the view is still reconnecting as a viewer;
  // right after handing back it is still a controller until it reloads.
  const youControl =
    (myId !== null && controller?.userId === myId) ||
    (role === "control" && !switchingNow)
  const lorWants =
    lorWaiting !== null && controller !== null && kept !== lorWaiting

  // Lor asked: hand back after the controller has been idle 15 s, counting
  // from at least 5 s after the request so the notice is seen.
  useEffect(() => {
    // A watch-only view (a chat's preview card) never hands back: it sees no
    // input, so it would end the control the person is using elsewhere.
    if (!canControl || !youControl || !lorWants || held) {
      setHandBackIn(null)
      return
    }
    lastInputAt.current = Math.max(
      lastInputAt.current,
      Date.now() - IDLE_HAND_BACK_MS + 5_000
    )
    let handedBack = false
    const tick = () => {
      const left = IDLE_HAND_BACK_MS - (Date.now() - lastInputAt.current)
      if (left > 0) {
        setHandBackIn(Math.ceil(left / 1000))
      } else if (!handedBack) {
        handedBack = true
        control.mutate(false)
      }
    }
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }, [canControl, youControl, lorWants, held])

  return {
    frame,
    url,
    connected,
    everConnected,
    paused,
    unavailable,
    failed,
    controller,
    youControl,
    otherControls: controller !== null && !youControl,
    switching: switchingNow,
    // Only a switch that takes a while says so.
    slowSwitch,
    frozen,
    lorStep,
    expanded,
    setExpanded,
    takeControl: () => control.mutate(true),
    takeControlAsync: async () => {
      await control.mutateAsync(true)
    },
    handBack: () => control.mutate(false),
    // Lor is waiting for the browser while a person has control.
    lorWants,
    handBackIn,
    keep: () => setKept(lorWaiting),
    hold: setHeld,
    myId,
    canControl,
    asleep,
    watching,
    // After Send to Lor cleared everyone's notes.
    store: () => void source.current.seen(true).catch(() => {}),
    collab,
    people,
    page,
    comments,
    annotating,
    post,
    exportComments,
    resume: () => {
      failures.current = 0
      setPaused(false)
      setFailed(null)
      setAttempt((n) => n + 1)
    },
  }
}

export type SessionBrowserLive = ReturnType<typeof useSessionBrowserLive>

export function SessionBrowserLiveView({
  live,
  annotations,
  page = false,
  watchingNote,
}: {
  live: SessionBrowserLive
  annotations?: SessionBrowserAnnotations
  // The view is the page itself (a preview link): nothing to expand into.
  page?: boolean
  // The status line while this viewer only watches, instead of "Watching".
  watchingNote?: string
}) {
  const { expanded, setExpanded, youControl } = live

  useEffect(() => {
    if (!expanded) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [expanded, setExpanded])

  const center = live.paused ? (
    <FrameMessage text="Paused while this tab was hidden, so the sandbox can sleep. The app keeps running.">
      <Button size="sm" variant="outline" onClick={live.resume}>
        Resume
      </Button>
    </FrameMessage>
  ) : live.failed ? (
    <FrameMessage text={live.failed}>
      <Button size="sm" variant="outline" onClick={live.resume}>
        Reconnect
      </Button>
    </FrameMessage>
  ) : live.asleep ? (
    <FrameMessage
      text="This preview is asleep"
      detail="It wakes when someone on the team opens it. This page checks again on its own."
    />
  ) : !live.everConnected ? (
    <FrameMessage
      text="Starting the preview…"
      detail="The first start takes a few seconds."
      spinner
    />
  ) : null
  const corner = live.slowSwitch
    ? "Switching control…"
    : live.everConnected && !live.connected && !live.paused && !live.failed
      ? "Reconnecting…"
      : null

  // The same nodes in both sizes, so the iframe keeps its page; the display
  // follows the controller's frame size.
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes the expanded view (window listener above); the backdrop click is a mouse shortcut for it
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-2.5",
        expanded
          ? "fade-in fixed inset-0 z-50 animate-in bg-black/60 p-6 backdrop-blur-sm duration-200"
          : "p-3"
      )}
      onClick={(event) => {
        // Clicking around the view closes it, except while you drive.
        if (expanded && !youControl && event.target === event.currentTarget) {
          setExpanded(false)
        }
      }}
    >
      <div className="relative flex min-h-0 flex-1">
        <div
          className={cn(
            "relative flex-1 overflow-hidden rounded-lg border border-border/70 bg-muted/40 shadow-xs transition-shadow duration-200",
            youControl && "ring-2 ring-primary"
          )}
        >
          {live.url && (
            // biome-ignore lint/a11y/useIframeTitle: named by aria-label; Safari shows a title as a tooltip over the whole view
            <iframe
              ref={live.frame}
              src={live.url}
              aria-label="Session preview"
              allow="clipboard-read; clipboard-write"
              className="absolute inset-0 size-full border-0"
            />
          )}
          <AnimatePresence>
            {live.frozen && (
              <motion.img
                key="frozen"
                src={live.frozen}
                alt=""
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="pointer-events-none absolute inset-0 size-full"
              />
            )}
          </AnimatePresence>
          {center}
          {corner && (
            <FramePill className="absolute top-2 left-2">
              <HugeiconsIcon
                icon={Loading03Icon}
                className="size-3 animate-spin motion-reduce:animate-none"
                strokeWidth={2}
              />
              {corner}
            </FramePill>
          )}
          {!page && (
            <button
              type="button"
              // While you drive, Esc goes to the page (the iframe takes it).
              title={expanded ? "Shrink" : "Expand"}
              aria-label={
                expanded ? "Shrink the preview" : "Expand the preview"
              }
              onClick={() => setExpanded(!expanded)}
              className="absolute top-2 right-2 flex size-7 cursor-pointer items-center justify-center rounded-md bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <HugeiconsIcon
                icon={expanded ? ArrowShrink02Icon : ArrowExpand01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
          )}
          <DriverPill live={live} />
        </div>
      </div>
      <SessionBrowserFooter
        live={live}
        annotations={annotations}
        watchingNote={watchingNote}
      />
    </div>
  )
}

// Under the frame: who drives and the control toggle, or the annotate bar
// while annotating and while the page has notes.
export function SessionBrowserFooter({
  live,
  annotations,
  watchingNote,
}: {
  live: SessionBrowserLive
  annotations?: SessionBrowserAnnotations
  watchingNote?: string
}) {
  return annotations &&
    (annotations.phase !== "off" || annotations.count > 0) ? (
    <AnnotateBar live={live} annotations={annotations} />
  ) : (
    <BrowserFooter
      live={live}
      annotations={annotations}
      watchingNote={watchingNote}
    />
  )
}

// Who drives, on the frame: you (primary), someone else, or Lor at work.
function DriverPill({ live }: { live: SessionBrowserLive }) {
  if (live.youControl) {
    return (
      <span className="absolute right-2 bottom-2 rounded-full bg-primary px-2.5 py-1 font-medium text-[11px] text-primary-foreground shadow-sm">
        You have control
      </span>
    )
  }
  const text = live.controller
    ? `${live.controller.name} has control`
    : live.lorStep
      ? "Lor"
      : null
  if (!text) return null
  return (
    <FramePill className="absolute right-2 bottom-2">
      {!live.controller && <LiveDot />}
      {text}
    </FramePill>
  )
}

const footerClass = (expanded: boolean) =>
  cn(
    "flex shrink-0 items-center gap-2",
    expanded &&
      "mx-auto w-full max-w-3xl rounded-lg bg-popover px-3 py-2 text-popover-foreground shadow-lg"
  )

function ControlToggle({ live }: { live: SessionBrowserLive }) {
  if (!live.canControl) return null
  return (
    <Button
      size="sm"
      variant={live.youControl ? "default" : "outline"}
      disabled={live.switching || live.unavailable || !live.everConnected}
      onClick={live.youControl ? live.handBack : live.takeControl}
    >
      {live.youControl
        ? "Hand back"
        : live.otherControls
          ? "Take over"
          : "Take control"}
    </Button>
  )
}

// The status line, Annotate and the one control toggle under the frame.
function BrowserFooter({
  live,
  annotations,
  watchingNote = "Watching",
}: {
  live: SessionBrowserLive
  annotations?: SessionBrowserAnnotations
  watchingNote?: string
}) {
  const asking = live.youControl && live.lorWants
  const status = live.slowSwitch
    ? "Switching control…"
    : asking
      ? `Lor wants the preview. It goes back in ${live.handBackIn ?? 15} s unless you keep using it.`
      : live.youControl
        ? "You have control. Lor waits until you hand it back."
        : live.controller && live.lorWants
          ? `Lor is waiting for ${live.controller.name} to hand the preview back.`
          : live.controller
            ? `${live.controller.name} has control.`
            : live.lorStep
              ? `Lor is using the preview · ${live.lorStep.text}`
              : watchingNote
  return (
    <div className={footerClass(live.expanded)}>
      {((live.lorStep && !live.controller && !live.youControl) ||
        live.lorWants) && <LiveDot />}
      <p
        className={cn(
          "min-w-0 flex-1 truncate text-xs",
          asking ? "font-medium text-foreground" : "text-muted-foreground"
        )}
        title={status}
      >
        {status}
      </p>
      {asking && (
        <Button size="sm" variant="ghost" onClick={live.keep}>
          Keep
        </Button>
      )}
      {annotations && !asking && (
        <Button
          size="sm"
          variant="outline"
          title={
            annotations.shared
              ? "Leave notes on the page for Lor. Everyone here sees them, and you don't need control"
              : "Pin notes to elements on the page, for Lor and everyone watching"
          }
          disabled={live.switching || live.unavailable || !live.connected}
          onClick={annotations.start}
        >
          <HugeiconsIcon
            icon={CursorEdit02Icon}
            className="size-3.5"
            strokeWidth={2}
          />
          Annotate
        </Button>
      )}
      <ControlToggle live={live} />
    </div>
  )
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`

// Replaces the footer while annotating or while the page has notes: what to
// do on the page, Done (or Annotate to add more), Discard and Send to Lor.
// The notes themselves are on the page.
function AnnotateBar({
  live,
  annotations,
}: {
  live: SessionBrowserLive
  annotations: SessionBrowserAnnotations
}) {
  const { phase, sending, count, mine, shared } = annotations
  const active = phase !== "off"
  const others = count - mine
  // Before shared annotations the idle hand-back is held while annotating,
  // so say Lor is waiting.
  const asking = !shared && live.youControl && live.lorWants
  const status = asking
    ? count > 0
      ? "Lor wants the preview. Send or discard your notes to hand it back."
      : "Lor wants the preview. Select Done to hand it back."
    : phase === "starting"
      ? "Taking control…"
      : phase === "picking"
        ? shared
          ? "Click an element, or drag over text, to leave a note"
          : "Click an element on the page to annotate it"
        : phase === "writing"
          ? "Type your note on the page. Enter saves it"
          : shared && others > 0
            ? mine > 0
              ? `${plural(count, "note")} on the page, ${mine} yours`
              : `${plural(count, "note")} on the page from others`
            : `${plural(count, "note")} on the page`
  return (
    <div className={footerClass(live.expanded)}>
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full transition-colors",
          active
            ? "bg-primary text-primary-foreground"
            : "bg-foreground/[0.06] text-foreground"
        )}
      >
        {phase === "starting" ? (
          <HugeiconsIcon
            icon={Loading03Icon}
            className="size-3 animate-spin motion-reduce:animate-none"
            strokeWidth={2}
          />
        ) : count > 0 && !active ? (
          <span className="font-medium text-[11px] tabular-nums">{count}</span>
        ) : (
          <HugeiconsIcon
            icon={CursorEdit02Icon}
            className="size-3"
            strokeWidth={2}
          />
        )}
      </span>
      <p
        className={cn(
          "min-w-0 flex-1 truncate text-xs",
          active || asking
            ? "font-medium text-foreground"
            : "text-muted-foreground"
        )}
        title={status}
      >
        {status}
      </p>
      {!active && mine > 0 && (
        <button
          type="button"
          title={shared ? "Discard your notes" : "Discard"}
          aria-label={shared ? "Discard your notes" : "Discard"}
          disabled={sending}
          onClick={annotations.discard}
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
        >
          <HugeiconsIcon
            icon={Delete02Icon}
            className="size-3.5"
            strokeWidth={2}
          />
        </button>
      )}
      {active ? (
        <Button size="sm" variant="outline" onClick={annotations.done}>
          Done
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={sending || live.switching || !live.connected}
          onClick={annotations.start}
        >
          <HugeiconsIcon
            icon={CursorEdit02Icon}
            className="size-3.5"
            strokeWidth={2}
          />
          {count > 0 ? "Add" : "Annotate"}
        </Button>
      )}
      {count > 0 && annotations.send && (
        <Button size="sm" disabled={sending} onClick={annotations.send}>
          <HugeiconsIcon icon={SentIcon} className="size-3.5" strokeWidth={2} />
          {sending ? "Sending…" : "Send to Lor"}
        </Button>
      )}
      {shared && !active && <ControlToggle live={live} />}
    </div>
  )
}

// Who has the live view open, the person in control first.
export function BrowserPresence({
  people,
  myId,
}: {
  people: BrowserPerson[]
  myId: string | null
}) {
  if (people.length === 0) return null
  const shown = people.slice(0, 4)
  const more = people.length - shown.length
  const label = (person: BrowserPerson) =>
    `${person.userId === myId ? `${person.name} (you)` : person.name}${person.role === "control" ? " has control" : ""}`
  return (
    <div
      className="flex shrink-0 items-center"
      title={people.map(label).join(", ")}
    >
      <span className="sr-only">
        In the preview: {people.map(label).join(", ")}
      </span>
      {shown.map((person) => (
        <span
          key={person.userId}
          aria-hidden="true"
          style={{ backgroundColor: person.color }}
          className={cn(
            "-ml-1 flex size-6 items-center justify-center rounded-full font-medium text-[10px] text-white ring-2 ring-background first:ml-0",
            person.role === "control" && "ring-primary"
          )}
        >
          {person.name.trim().charAt(0).toUpperCase() || "?"}
        </span>
      ))}
      {more > 0 && (
        <span
          aria-hidden="true"
          className="-ml-1 flex size-6 items-center justify-center rounded-full bg-muted font-medium text-[10px] text-muted-foreground ring-2 ring-background"
        >
          +{more}
        </span>
      )}
    </div>
  )
}

function FramePill({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 font-medium text-[11px] text-white backdrop-blur-sm",
        className
      )}
    >
      {children}
    </span>
  )
}

function LiveDot() {
  return (
    <span
      aria-hidden="true"
      className="size-1.5 shrink-0 animate-pulse rounded-full bg-success motion-reduce:animate-none"
    />
  )
}

function FrameMessage({
  text,
  detail,
  spinner,
  children,
}: {
  text: string
  detail?: string
  spinner?: boolean
  children?: React.ReactNode
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/85 px-8 text-center">
      <div className="space-y-1">
        <p className="flex items-center justify-center gap-2 font-medium text-sm">
          {spinner && (
            <HugeiconsIcon
              icon={Loading03Icon}
              className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none"
              strokeWidth={2}
            />
          )}
          {text}
        </p>
        {detail && <p className="text-muted-foreground text-xs">{detail}</p>}
      </div>
      {children}
    </div>
  )
}
