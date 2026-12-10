import {
  ArrowRight01Icon,
  PlayIcon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useParams } from "@tanstack/react-router"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { BUBBLE_CARD } from "@/components/chat/message-bubble"
import {
  type BrowserPerson,
  useSessionBrowserLive,
  watchOnlySource,
} from "@/components/sidebar/right-panel/session-browser-live-view"
import { agentSessionQueryOptions } from "@/hooks/use-agent-session"
import { sessionPreviewQueryOptions } from "@/hooks/use-session-preview"
import type { Message } from "@/lib/api-types"
import { sessionFromUrl } from "@/lib/repo-file-reference"

type Embed = Message["embeds"][number]
type Picture = NonNullable<NonNullable<Embed["preview"]>["picture"]>
type LiveState = {
  connected: boolean
  people: BrowserPerson[]
  failed: boolean
  // The stream stopped after the tab was hidden a while; it stays stopped
  // until the card is woken again.
  paused: boolean
}

// A code session's live preview an agent shared in a chat (share_preview,
// LOR-201): the app itself, running, for the people who have the card on
// screen. A session's sandbox costs money while it is awake, so the card
// plays live only while someone is watching anyway, just after the share or
// when a person wakes it, and stops after a few minutes nobody touches it.
// Otherwise it shows the latest picture, dimmed. "Preview", never
// "browser": it may be a simulator later.

// A picture this new means someone was watching: the sandbox is awake.
const FRESH_MS = 10 * 60_000
// Live in a chat for this long without a pointer over the card, then back to
// the picture so the sandbox can sleep.
const LIVE_IDLE_MS = 5 * 60_000

function pictureTime(at: string) {
  const date = new Date(at)
  const today = new Date().toDateString() === date.toDateString()
  return date.toLocaleString([], {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  })
}

// The node is state, not a ref: the card swaps its tree when a session is
// archived and back, and the observer must follow the node on screen.
function useOnScreen() {
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    if (!node) {
      setOnScreen(false)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => setOnScreen(Boolean(entry?.isIntersecting)),
      { threshold: 0.35 }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return [setNode, onScreen] as const
}

function watchingLabel(people: BrowserPerson[]) {
  const [first, ...rest] = people
  if (!first) return null
  const name = first.name.split(" ")[0] ?? first.name
  return rest.length === 0
    ? `${name} is watching`
    : `${name} and ${rest.length} ${rest.length === 1 ? "other" : "others"} are watching`
}

export function SessionPreviewCard({
  embed,
  sharedAt,
}: {
  embed: Embed
  sharedAt: string
}) {
  const preview = embed.preview
  const sessionId = preview?.sessionId ?? ""
  const params = useParams({ strict: false })
  const client = useQueryClient()
  const sessionQuery = useQuery({
    ...agentSessionQueryOptions(sessionId),
    enabled: Boolean(preview),
    retry: false,
  })
  const [ref, onScreen] = useOnScreen()
  const state = useQuery({
    ...sessionPreviewQueryOptions(sessionId),
    enabled: Boolean(preview),
    // A card on screen learns that someone started watching, or of a newer
    // picture. Reading this never wakes the sandbox.
    refetchInterval: onScreen ? 60_000 : false,
  })
  const [woken, setWoken] = useState(false)
  const [slept, setSlept] = useState(false)
  const [live, setLive] = useState<LiveState>({
    connected: false,
    people: [],
    failed: false,
    paused: false,
  })
  const lastTouch = useRef(Date.now())

  const session = sessionQuery.data?.session
  const ended = Boolean(session?.archivedAt)
  const canView = state.data?.canView === true
  const picture: Picture | null =
    state.data?.picture ?? preview?.picture ?? null
  const fresh =
    Date.now() - Date.parse(picture?.capturedAt ?? sharedAt) < FRESH_MS
  const wantLive =
    !ended &&
    canView &&
    onScreen &&
    !slept &&
    !live.failed &&
    !live.paused &&
    (woken || state.data?.watched === true || fresh)

  // Back to the picture after a while nobody touched the card.
  useEffect(() => {
    if (!wantLive || !live.connected) return
    lastTouch.current = Date.now()
    const timer = setInterval(() => {
      if (Date.now() - lastTouch.current > LIVE_IDLE_MS) setSlept(true)
    }, 15_000)
    return () => clearInterval(timer)
  }, [wantLive, live.connected])

  // Stopping live: the picture the watching just refreshed.
  const wasLive = useRef(false)
  useEffect(() => {
    if (wasLive.current && !wantLive) {
      void client.invalidateQueries({
        queryKey: sessionPreviewQueryOptions(sessionId).queryKey,
      })
    }
    wasLive.current = wantLive
  }, [wantLive, client, sessionId])

  if (!preview) return null
  const workspaceSlug =
    params.workspaceSlug ??
    (embed.url ? sessionFromUrl(embed.url)?.workspaceSlug : undefined)
  const title = session?.title || embed.title || "Code session"
  const branch = session?.newBranch ?? session?.baseBranch ?? preview.branch
  const repo = session?.repoFullName ?? preview.repoFullName
  const page = picture?.page ?? preview.page
  const showingLive = wantLive && live.connected
  return (
    <SessionPreviewCardView
      ref={ref}
      onTouch={() => {
        lastTouch.current = Date.now()
      }}
      state={
        ended ? "ended" : showingLive ? "live" : wantLive ? "waking" : "asleep"
      }
      title={title}
      where={[page, repo, branch].filter(Boolean).join(" · ")}
      picture={picture}
      canView={canView}
      unavailable={sessionQuery.isError}
      watching={showingLive ? live.people : []}
      merged={state.data?.merged ?? null}
      open={
        workspaceSlug
          ? {
              to: "/$workspaceSlug/session/$sessionId",
              params: { workspaceSlug, sessionId: preview.sessionId },
            }
          : null
      }
      onWake={() => {
        setSlept(false)
        setWoken(true)
        setLive((current) => ({ ...current, failed: false, paused: false }))
      }}
      screen={
        wantLive ? (
          <LiveScreen
            sessionId={preview.sessionId}
            threadRootId={preview.threadRootId}
            visible={live.connected}
            onChange={setLive}
          />
        ) : null
      }
    />
  )
}

// The violet code mark: the work lives in a session.
function CodeMark({ live, quiet }: { live?: boolean; quiet?: boolean }) {
  return (
    <span
      className={cn(
        "relative flex shrink-0",
        quiet ? "text-muted-foreground" : "text-agent"
      )}
    >
      <HugeiconsIcon icon={SourceCodeIcon} className="size-4" strokeWidth={2} />
      {live && (
        <span
          aria-hidden
          className="absolute -right-1 -bottom-0.5 size-[7px] rounded-full bg-emerald-500 ring-2 ring-card"
        />
      )}
    </span>
  )
}

// The card as drawn, for each of its four states: the page edge to edge
// with one quiet line under it (the code mark, the session's name, the way
// in). Ended, the picture goes and it is one row saying where the work went.
export function SessionPreviewCardView({
  ref,
  onTouch,
  state,
  title,
  where,
  picture,
  canView,
  unavailable,
  watching,
  merged,
  open,
  onWake,
  screen,
}: {
  ref?: (node: HTMLElement | null) => void
  onTouch?: () => void
  state: "live" | "waking" | "asleep" | "ended"
  title: string
  // The page, repository and branch: the name's tooltip.
  where: string
  picture: Picture | null
  canView: boolean
  // The session is not this person's to open.
  unavailable: boolean
  watching: BrowserPerson[]
  merged: { baseBranch: string; number: number; at: string } | null
  open: {
    to: "/$workspaceSlug/session/$sessionId"
    params: { workspaceSlug: string; sessionId: string }
  } | null
  onWake: () => void
  // The live page, while it plays.
  screen?: ReactNode
}) {
  const way =
    "shrink-0 cursor-pointer rounded-sm font-medium text-[13px] outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50"
  if (state === "ended") {
    return (
      <div
        className={cn(
          BUBBLE_CARD,
          "flex w-full items-center gap-3 px-3.5 py-3"
        )}
      >
        <CodeMark quiet />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-[14px] leading-5">{title}</p>
          <p className="text-[12.5px] text-muted-foreground leading-[18px]">
            Preview ended.{" "}
            {merged
              ? `Merged into ${merged.baseBranch} as #${merged.number}.`
              : "The session was archived."}
          </p>
        </div>
        {open && !unavailable && (
          <Link
            {...open}
            className={cn(way, "text-foreground/80 hover:text-foreground")}
          >
            Open session
          </Link>
        )}
      </div>
    )
  }

  const live = state === "live"
  const waking = state === "waking"
  const asleep = state === "asleep"
  const ratio =
    picture && picture.width > 0 && picture.height > 0
      ? `${picture.width} / ${picture.height}`
      : "16 / 10"
  const label = watchingLabel(watching)
  return (
    <div
      ref={ref}
      onPointerMove={onTouch}
      className={cn(BUBBLE_CARD, "w-full overflow-hidden")}
    >
      <div
        className="relative w-full overflow-hidden bg-muted/40"
        style={{ aspectRatio: ratio }}
      >
        {picture && (
          <img
            src={picture.url}
            alt={`The preview of ${title}`}
            className={cn(
              "absolute inset-0 size-full object-cover object-top transition-[opacity,filter] duration-300 ease-out",
              // The last picture, dimmed, until the page is back.
              !live && "opacity-55 saturate-50"
            )}
          />
        )}
        {screen}
        {open && live && (
          <Link
            {...open}
            search={{ side: "preview" }}
            aria-label={`Open the preview of ${title}`}
            className="absolute inset-0"
          />
        )}
        {asleep && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
            {canView ? (
              <button
                type="button"
                onClick={onWake}
                className="flex cursor-pointer items-center gap-2 rounded-full bg-neutral-950/85 px-4 py-2 font-medium text-[13.5px] text-white shadow-lg outline-none ring-1 ring-white/10 backdrop-blur transition-[scale,background-color] duration-150 ease-out hover:bg-neutral-950 focus-visible:ring-2 focus-visible:ring-white/60 active:scale-[0.97]"
              >
                <HugeiconsIcon icon={PlayIcon} className="size-3.5" />
                Wake preview
              </button>
            ) : null}
            {picture && (
              <span className="rounded-md bg-neutral-950/75 px-2 py-0.5 text-[11.5px] text-white/85 backdrop-blur">
                Picture from {pictureTime(picture.capturedAt)}
              </span>
            )}
            {!picture && !canView && (
              <span className="text-muted-foreground text-xs">
                No picture yet
              </span>
            )}
          </div>
        )}
        {waking && (
          <span className="absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg bg-neutral-950/85 px-2.5 py-1.5 text-[12.5px] text-white/90 backdrop-blur">
            <Spinner className="size-3" />
            Waking the preview
          </span>
        )}
      </div>
      <div className="flex h-11 items-center gap-2.5 px-3.5">
        <CodeMark live={live} quiet={asleep} />
        <span
          title={where || undefined}
          className="min-w-0 flex-1 truncate font-medium text-[14px]"
        >
          {title}
        </span>
        {label && (
          <span title={label} className="flex shrink-0 -space-x-1">
            <span className="sr-only">{label}</span>
            {watching.slice(0, 3).map((person) => (
              <span
                key={person.userId}
                aria-hidden
                className="flex size-[18px] items-center justify-center rounded-full font-semibold text-[9px] text-white ring-2 ring-card"
                style={{ backgroundColor: person.color }}
              >
                {person.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
          </span>
        )}
        {unavailable ? (
          <span className="shrink-0 text-[12.5px] text-muted-foreground">
            Not available to you
          </span>
        ) : open ? (
          <Link
            {...open}
            search={asleep ? {} : { side: "preview" }}
            className={cn(
              way,
              "flex items-center gap-1",
              asleep
                ? "text-muted-foreground hover:text-foreground"
                : "text-agent hover:text-agent/80"
            )}
          >
            {asleep ? "Open session" : "Open preview"}
            {!asleep && (
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            )}
          </Link>
        ) : null}
      </div>
    </div>
  )
}

// The live stream, mounted only while the card plays: an idle card opens no
// connection. Watch-only, and no input reaches it.
function LiveScreen({
  sessionId,
  threadRootId,
  visible,
  onChange,
}: {
  sessionId: string
  threadRootId: string
  visible: boolean
  onChange: React.Dispatch<React.SetStateAction<LiveState>>
}) {
  const source = useMemo(() => watchOnlySource(sessionId), [sessionId])
  const live = useSessionBrowserLive(sessionId, threadRootId, true, source)
  const others = live.people.filter((person) => person.userId !== live.myId)
  const peopleKey = others.map((person) => person.userId).join(",")
  const failed = Boolean(live.failed || live.unavailable)
  useEffect(() => {
    onChange({
      connected: live.connected,
      people: others,
      failed,
      paused: live.paused,
    })
  }, [live.connected, peopleKey, failed, live.paused, onChange])
  // A failure or a pause stays, so the card shows the picture instead of
  // retrying; waking it mounts this again.
  useEffect(
    () => () =>
      onChange((current) => ({ ...current, connected: false, people: [] })),
    [onChange]
  )
  if (!live.url) return null
  return (
    // biome-ignore lint/a11y/useIframeTitle: named by aria-label
    <iframe
      ref={live.frame}
      src={live.url}
      aria-label="Live preview"
      tabIndex={-1}
      className={cn(
        "pointer-events-none absolute inset-0 size-full border-0 transition-opacity duration-500",
        visible ? "opacity-100" : "opacity-0"
      )}
    />
  )
}
