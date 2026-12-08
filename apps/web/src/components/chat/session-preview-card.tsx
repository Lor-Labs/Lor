import { PlayIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@repo/ui/components/button"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useParams } from "@tanstack/react-router"
import { useEffect, useMemo, useRef, useState } from "react"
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
  const where = [page, repo, branch].filter(Boolean).join(" · ")
  const openLink = workspaceSlug
    ? {
        to: "/$workspaceSlug/session/$sessionId" as const,
        params: { workspaceSlug, sessionId: preview.sessionId },
      }
    : null

  if (ended) {
    const merged = state.data?.merged
    return (
      <div className="mt-1 flex w-full max-w-xl items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 font-medium text-muted-foreground text-xs">
              Preview ended
            </span>
            <span className="truncate font-medium text-sm">{title}</span>
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {merged
              ? `Merged into ${merged.baseBranch} as #${merged.number} on ${new Date(merged.at).toLocaleDateString([], { month: "short", day: "numeric" })}`
              : "The session was archived, so there is nothing left to run."}
          </p>
        </div>
        {openLink && (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            render={<Link {...openLink} />}
          >
            Open session
          </Button>
        )}
      </div>
    )
  }

  const showingLive = wantLive && live.connected
  const starting = wantLive && !live.connected
  const asleep = !wantLive
  const watching = showingLive ? watchingLabel(live.people) : null
  const ratio =
    picture && picture.width > 0 && picture.height > 0
      ? `${picture.width} / ${picture.height}`
      : "16 / 10"

  return (
    <div
      ref={ref}
      onPointerMove={() => {
        lastTouch.current = Date.now()
      }}
      className="mt-1 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card"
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
              "absolute inset-0 size-full object-cover object-top transition-[opacity,filter] duration-300",
              asleep && "opacity-55 saturate-50"
            )}
          />
        )}
        {wantLive && (
          <LiveScreen
            sessionId={preview.sessionId}
            threadRootId={preview.threadRootId}
            visible={live.connected}
            onChange={setLive}
          />
        )}
        {openLink && showingLive && (
          <Link
            {...openLink}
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
                onClick={() => {
                  setSlept(false)
                  setWoken(true)
                  setLive((current) => ({
                    ...current,
                    failed: false,
                    paused: false,
                  }))
                }}
                className="flex items-center gap-1.5 rounded-full bg-background/90 px-4 py-2 font-medium text-foreground text-sm shadow-md ring-1 ring-border backdrop-blur transition-transform hover:scale-[1.03] active:scale-[0.98]"
              >
                <HugeiconsIcon icon={PlayIcon} className="size-3.5" />
                Wake preview
              </button>
            ) : null}
            {picture && (
              <span className="rounded-md bg-background/70 px-2 py-0.5 text-foreground/80 text-xs backdrop-blur">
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
        {starting && (
          <span className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-md bg-background/80 px-2 py-1 text-foreground/80 text-xs backdrop-blur">
            <Spinner className="size-3" />
            Waking the preview…
          </span>
        )}
      </div>
      <div className="flex items-center gap-3 border-border border-t px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "flex shrink-0 items-center gap-1.5 font-medium text-xs",
                showingLive ? "text-emerald-500" : "text-muted-foreground"
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  showingLive ? "bg-emerald-500" : "bg-muted-foreground/60"
                )}
              />
              {showingLive ? "Live" : starting ? "Waking" : "Asleep"}
            </span>
            <span className="truncate font-medium text-sm">{title}</span>
          </p>
          {where && (
            <p className="truncate font-mono text-[11px] text-muted-foreground">
              {where}
            </p>
          )}
        </div>
        {watching && (
          <span className="hidden shrink-0 items-center gap-1.5 text-muted-foreground text-xs sm:flex">
            <span
              aria-hidden
              className="flex size-4 items-center justify-center rounded-full font-semibold text-[9px] text-white"
              style={{ backgroundColor: live.people[0]?.color }}
            >
              {live.people[0]?.name.slice(0, 1).toUpperCase()}
            </span>
            {watching}
          </span>
        )}
        {sessionQuery.isError ? (
          <span className="shrink-0 text-muted-foreground text-xs">
            Not available to you
          </span>
        ) : openLink ? (
          <Button
            size="sm"
            variant={showingLive ? "default" : "outline"}
            className="shrink-0"
            render={
              <Link
                {...openLink}
                search={showingLive || starting ? { side: "preview" } : {}}
              />
            }
          >
            {showingLive || starting ? "Open preview" : "Open session"}
          </Button>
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
