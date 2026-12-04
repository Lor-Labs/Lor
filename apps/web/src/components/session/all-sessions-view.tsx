import {
  Archive02Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  MessageMultiple01Icon,
  PlusSignIcon,
  RepeatIcon,
  Search01Icon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui/components/alert-dialog"
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/avatar"
import { Button } from "@repo/ui/components/button"
import { Checkbox } from "@repo/ui/components/checkbox"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@repo/ui/components/tooltip"
import { EASE_OUT } from "@repo/ui/lib/motion"
import { cn } from "@repo/ui/lib/utils"
import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { type ReactNode, useEffect, useMemo, useState } from "react"
import { HeaderNavControls } from "@/components/desktop-titlebar"
import { ArchiveSessionDialog } from "@/components/session/archive-session-dialog"
import { LIST_SPRING } from "@/components/sidebar/channel-panel/channel-sessions"
import {
  prefetchSession,
  useUpdateAgentSession,
} from "@/hooks/use-agent-session"
import { useOpenNewSession } from "@/hooks/use-open-new-session"
import {
  prefetchWorkspaceSessions,
  useBulkArchiveSessions,
  useWorkspaceSessions,
  type WorkspaceSession,
  type WorkspaceSessionsFilter,
} from "@/hooks/use-workspace-sessions"
import { chatDisplayName } from "@/lib/chat-name"

type Scope = WorkspaceSessionsFilter["scope"]
type Status = WorkspaceSessionsFilter["status"]

const SCOPES: { value: Scope; label: string; title: string }[] = [
  { value: "mine", label: "Mine", title: "Sessions you started or follow" },
  {
    value: "all",
    label: "All",
    title: "Every session you can see in the workspace, yours included",
  },
]
const STATUSES: { value: Status; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "archived", label: "Archived" },
  { value: "all", label: "All" },
]

const SEARCH_DEBOUNCE_MS = 150

// The sidebar session rows' motion (channel-sessions.tsx).
const ROW_MOTION = {
  layout: "position",
  initial: { height: 0, opacity: 0 },
  animate: { height: "auto", opacity: 1 },
  exit: { height: 0, opacity: 0 },
  transition: { duration: 0.2, ease: EASE_OUT, layout: LIST_SPRING },
} as const

const plural = (n: number) => `${n} ${n === 1 ? "session" : "sessions"}`

const DAY_MS = 86_400_000
const TIME = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})
const DATE = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
})
const MONTH = new Intl.DateTimeFormat(undefined, { month: "long" })
const MONTH_YEAR = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
})

// How long ago a session was active (or archived), as the list's date groups
// say it, and the time beside its row: the hour within Today and Yesterday,
// else the date.
function dated(iso: string) {
  const at = new Date(iso)
  const today = new Date()
  // Calendar days apart, not elapsed hours: a DST day is 23 or 25 hours.
  const days = Math.round(
    (Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) -
      Date.UTC(at.getFullYear(), at.getMonth(), at.getDate())) /
      DAY_MS
  )
  if (days <= 0) return { group: "Today", time: TIME.format(at) }
  if (days === 1) return { group: "Yesterday", time: TIME.format(at) }
  const time = DATE.format(at)
  if (days < 7) return { group: "Previous 7 days", time }
  if (days < 30) return { group: "Previous 30 days", time }
  return {
    group:
      at.getFullYear() === today.getFullYear()
        ? MONTH.format(at)
        : MONTH_YEAR.format(at),
    time,
  }
}

// Pills like the sidebar's All / Active: the pressed one slides.
function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { value: T; label: string; title?: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const reduced = useReducedMotion()
  return (
    <fieldset aria-label={label} className="flex items-center gap-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className="relative flex h-7 cursor-pointer items-center rounded-full px-3 font-medium text-[13px] text-muted-foreground outline-none transition-[transform,background-color,color] duration-150 ease-out not-aria-pressed:hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] aria-pressed:text-foreground motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          {value === option.value && (
            <motion.span
              layoutId={`sessions-chip-${label}`}
              transition={
                reduced
                  ? { duration: 0 }
                  : { type: "spring", bounce: 0, duration: 0.3 }
              }
              className="absolute inset-0 rounded-full bg-foreground/[0.09]"
            />
          )}
          <span className="relative">{option.label}</span>
        </button>
      ))}
    </fieldset>
  )
}

// The All sessions page (LOR-205): every session the person can see in the
// workspace, theirs or everyone's, open or archived, wherever it lives (a
// chat, or none). The one place to find a past session and to archive stale
// ones, which shuts down their sandboxes. Scope and status live in the URL.
export function AllSessionsView({
  workspaceSlug,
  workspaceId,
  scope,
  status,
  onFilter,
}: {
  workspaceSlug: string
  workspaceId: string | undefined
  scope: Scope
  status: Status
  onFilter: (next: { scope: Scope; status: Status }) => void
}) {
  const openNewSession = useOpenNewSession()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState("")
  // The server is asked once typing pauses; meanwhile the rows on screen are
  // narrowed here, so every keystroke shows.
  const [q, setQ] = useState("")
  useEffect(() => {
    const next = search.trim()
    if (!next) {
      setQ("")
      return
    }
    const timer = setTimeout(() => setQ(next), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])
  const {
    data,
    isPending,
    isError,
    hasNextPage,
    fetchNextPage,
    isFetching,
    refetch,
  } = useWorkspaceSessions(workspaceSlug, { scope, status, q })
  // Every filter's first page, so switching shows rows at once.
  useEffect(() => {
    prefetchWorkspaceSessions(
      queryClient,
      workspaceSlug,
      SCOPES.flatMap((s) =>
        STATUSES.map((t) => ({ scope: s.value, status: t.value }))
      )
    )
  }, [queryClient, workspaceSlug])
  const settled = q === search.trim()
  const archivedView = status === "archived"
  const total = data?.pages.at(-1)?.total ?? 0
  // Pages are cut by offset from an order that moves with activity: a
  // session that slid down between two requests comes twice. It is listed
  // once, and the pages are fetched again so none is skipped either.
  const { rows: loaded, shifted } = useMemo(() => {
    const seen = new Set<string>()
    const rows: WorkspaceSession[] = []
    for (const row of data?.pages.flatMap((page) => page.sessions) ?? []) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      rows.push(row)
    }
    const fetched = data?.pages.reduce((n, p) => n + p.sessions.length, 0) ?? 0
    return { rows, shifted: rows.length < fetched }
  }, [data])
  useEffect(() => {
    if (shifted && !isFetching) void refetch()
  }, [shifted, isFetching, refetch])
  const sessions = useMemo(() => {
    const rows = loaded
    const needle = search.trim().toLowerCase()
    return needle
      ? rows.filter(
          (row) =>
            row.title.toLowerCase().includes(needle) ||
            row.creator?.name.toLowerCase().includes(needle)
        )
      : rows
  }, [loaded, search])
  // The list arrives newest first, so each date group is one run of rows.
  const groups = useMemo(() => {
    const runs: {
      label: string
      rows: { session: WorkspaceSession; time: string }[]
    }[] = []
    for (const session of sessions) {
      const { group, time } = dated(
        archivedView
          ? (session.archivedAt ?? session.lastActivityAt)
          : session.lastActivityAt
      )
      const last = runs.at(-1)
      if (last?.label === group) last.rows.push({ session, time })
      else runs.push({ label: group, rows: [{ session, time }] })
    }
    return runs
  }, [sessions])

  // Picks only count while their rows are listed: a filter or search change
  // never leaves an action aimed at rows out of sight.
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const selected = sessions.filter((session) => picked.has(session.id))
  const selecting = selected.length > 0
  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  useEffect(() => {
    if (!selecting) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPicked(new Set())
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [selecting])

  const bulk = useBulkArchiveSessions(workspaceId)
  const [confirmBulk, setConfirmBulk] = useState(false)
  // With All, a selection can hold both: archive the open ones, or
  // unarchive when every pick is archived.
  const unarchiving = selected.every((session) => session.archivedAt !== null)
  const targets = selected.filter(
    (session) => (session.archivedAt !== null) === unarchiving
  )
  const runningSelected = targets.filter((session) => session.running).length
  const applyBulk = () => {
    bulk.mutate({ sessions: targets, archived: !unarchiving })
    setPicked(new Set())
  }

  let empty: ReactNode = null
  if (!isPending && !isError && settled && sessions.length === 0) {
    empty = q ? (
      <p>
        No {status === "all" ? "" : `${status} `}sessions match “{q}”.
      </p>
    ) : archivedView ? (
      <p>Nothing archived yet.</p>
    ) : (
      <>
        <p>
          {scope === "mine"
            ? `You have no ${status === "all" ? "" : "open "}sessions.`
            : `No ${status === "all" ? "" : "open "}sessions in the workspace.`}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={openNewSession}
        >
          New session
        </Button>
      </>
    )
  }

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-border border-b px-4">
        <HeaderNavControls className="-ml-2" withDivider />
        <span className="font-semibold">Sessions</span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={openNewSession}>
          <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} />
          New session
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-3xl px-4 pt-8 pb-24 sm:px-6">
          <label className="relative flex items-center">
            <HugeiconsIcon
              icon={Search01Icon}
              className="pointer-events-none absolute left-3.5 size-4 text-muted-foreground"
              strokeWidth={2}
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search sessions by title or person"
              aria-label="Search sessions"
              maxLength={200}
              className="h-11 w-full rounded-xl border border-border bg-foreground/[0.02] pr-10 pl-10 text-sm outline-none transition-[border-color,background-color] duration-150 ease-out placeholder:text-muted-foreground/70 focus-visible:border-foreground/20 focus-visible:bg-transparent"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-2.5 flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <HugeiconsIcon
                  icon={Cancel01Icon}
                  className="size-3.5"
                  strokeWidth={2}
                />
              </button>
            )}
          </label>

          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 px-0.5">
            <Chips
              label="Whose sessions"
              options={SCOPES}
              value={scope}
              onChange={(next) => onFilter({ scope: next, status })}
            />
            <span aria-hidden className="h-4 w-px bg-border" />
            <Chips
              label="Status"
              options={STATUSES}
              value={status}
              onChange={(next) => onFilter({ scope, status: next })}
            />
            <span className="flex-1" />
            {!isPending && settled && sessions.length > 0 && (
              <span className="hidden pr-2 text-[12px] text-muted-foreground tabular-nums sm:block">
                {plural(total)}
              </span>
            )}
          </div>

          {/* Rows that stay glide to their new place while the others fold
            away, as in the sidebar's lists: a search narrowing, an archive.
            A filter switch is another list, swapped with no motion. */}
          <div key={`${scope}:${status}`}>
            <AnimatePresence initial={false}>
              {groups.flatMap((group) => [
                <motion.div
                  key={`label-${group.label}`}
                  {...ROW_MOTION}
                  className="overflow-hidden"
                >
                  <h2 className="px-2.5 pt-6 pb-1.5 font-medium text-[12px] text-muted-foreground">
                    {group.label}
                  </h2>
                </motion.div>,
                ...group.rows.map(({ session, time }) => (
                  <motion.div
                    key={session.id}
                    {...ROW_MOTION}
                    className="overflow-hidden"
                  >
                    <SessionRow
                      session={session}
                      time={time}
                      workspaceSlug={workspaceSlug}
                      workspaceId={workspaceId}
                      selected={picked.has(session.id)}
                      selecting={selecting}
                      showArchived={status === "all"}
                      onSelect={() => toggle(session.id)}
                    />
                  </motion.div>
                )),
              ])}
            </AnimatePresence>
          </div>
          {isPending && <ListSkeleton />}
          {isError && (
            <div className="py-20 text-center text-muted-foreground text-sm">
              <p>Couldn't load sessions.</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={isFetching}
                onClick={() => void refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {empty && (
            <div className="py-20 text-center text-muted-foreground text-sm">
              {empty}
            </div>
          )}
          {hasNextPage && settled && (
            <div className="flex justify-center pt-4">
              <Button
                variant="ghost"
                size="sm"
                disabled={isFetching}
                onClick={() => void fetchNextPage()}
              >
                {isFetching
                  ? "Loading…"
                  : `Show ${total - sessions.length} more`}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* The action on a selection floats over the list, wherever it is
        scrolled to. */}
      {selecting && (
        <div className="pointer-events-none absolute inset-x-0 bottom-6 z-20 flex justify-center px-4">
          <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border bg-popover py-1 pr-1 pl-4 text-[13px] shadow-lg transition-[translate,opacity] duration-200 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none">
            <span className="pr-2 font-medium tabular-nums">
              {selected.length} selected
            </span>
            {selected.length < sessions.length && (
              <Button
                variant="ghost"
                size="xs"
                className="rounded-full"
                onClick={() =>
                  setPicked(new Set(sessions.map((session) => session.id)))
                }
              >
                Select all
              </Button>
            )}
            <Button
              size="xs"
              className="rounded-full"
              disabled={bulk.isPending}
              onClick={() =>
                !unarchiving && runningSelected > 0
                  ? setConfirmBulk(true)
                  : applyBulk()
              }
            >
              <HugeiconsIcon
                icon={unarchiving ? ArchiveRestoreIcon : Archive02Icon}
                strokeWidth={2}
              />
              {unarchiving ? "Unarchive" : "Archive"}
            </Button>
            <button
              type="button"
              aria-label="Clear selection"
              title="Clear selection (Esc)"
              onClick={() => setPicked(new Set())}
              className="flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <HugeiconsIcon
                icon={Cancel01Icon}
                className="size-3.5"
                strokeWidth={2}
              />
            </button>
          </div>
        </div>
      )}

      <AlertDialog open={confirmBulk} onOpenChange={setConfirmBulk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Archive {plural(targets.length)}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Lor is still working in {runningSelected} of them. Archiving stops
              it and closes the sessions for everyone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              Cancel
            </AlertDialogClose>
            <Button
              onClick={() => {
                setConfirmBulk(false)
                applyBulk()
              }}
            >
              Archive
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div aria-hidden className="pt-12">
      {["w-1/2", "w-2/3", "w-2/5", "w-3/5", "w-1/2"].map((width, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
          key={index}
          className="flex h-10 items-center gap-3 px-2.5"
        >
          <span className="size-4 rounded bg-foreground/[0.06]" />
          <span className={cn("h-3 rounded bg-foreground/[0.07]", width)} />
        </div>
      ))}
    </div>
  )
}

// One line per session: what it is, where it lives, who started it, when.
// Hovering swaps the kind icon for a checkbox and the time for archive; once
// anything is picked every row shows its checkbox.
function SessionRow({
  session,
  time,
  workspaceSlug,
  workspaceId,
  selected,
  selecting,
  showArchived,
  onSelect,
}: {
  session: WorkspaceSession
  time: string
  // Marks archived rows in the mixed All list.
  showArchived: boolean
  workspaceSlug: string
  workspaceId: string | undefined
  selected: boolean
  selecting: boolean
  onSelect: () => void
}) {
  const queryClient = useQueryClient()
  const updateSession = useUpdateAgentSession()
  const [confirmArchive, setConfirmArchive] = useState(false)
  const archived = session.archivedAt !== null
  const setArchived = (next: boolean) => {
    if (!workspaceId) return
    updateSession.mutate({
      workspaceId,
      channelId: session.channelId,
      sessionId: session.id,
      archived: next,
    })
  }
  const prefetch = () => prefetchSession(queryClient, workspaceSlug, session)
  const where = [
    session.chat && chatDisplayName(session.chat.name, session.chat.place),
    session.repoFullName,
  ].filter(Boolean)
  const creator = session.loop ? null : session.creator

  return (
    <div
      data-selected={selected || undefined}
      className="group/row relative flex h-10 items-center gap-3 rounded-lg px-2.5 transition-colors duration-150 ease-out hover:bg-foreground/[0.04] data-selected:bg-foreground/[0.06]"
    >
      <span className="relative z-[1] flex size-4.5 shrink-0 items-center justify-center sm:size-4">
        <HugeiconsIcon
          icon={
            session.loop
              ? RepeatIcon
              : session.code
                ? SourceCodeIcon
                : MessageMultiple01Icon
          }
          className={cn(
            "size-4 text-muted-foreground transition-opacity duration-100",
            selecting
              ? "opacity-0"
              : "group-focus-within/row:opacity-0 group-hover/row:opacity-0 pointer-coarse:opacity-0"
          )}
          strokeWidth={2}
        />
        <Checkbox
          aria-label={`Select ${session.title}`}
          checked={selected}
          onCheckedChange={onSelect}
          className={cn(
            "absolute inset-0 transition-opacity duration-100",
            !selecting &&
              "opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100"
          )}
        />
      </span>
      <Link
        to="/$workspaceSlug/session/$sessionId"
        params={{ workspaceSlug, sessionId: session.id }}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        className="flex min-w-0 flex-1 items-center gap-3 self-stretch outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
      >
        <span
          className={cn(
            "min-w-0 truncate text-sm",
            archived ? "text-foreground/75" : "text-foreground"
          )}
        >
          {session.title}
        </span>
        {archived && showArchived && (
          <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-px text-[11px] text-muted-foreground">
            Archived
          </span>
        )}
        {session.running && (
          <span
            role="img"
            aria-label="Lor is working"
            title="Lor is working"
            className="size-3 shrink-0 rounded-full border-[1.5px] border-agent/20 border-t-agent motion-safe:animate-spin"
          />
        )}
        <span className="flex-1" />
        {where.length > 0 && (
          <span className="hidden max-w-[45%] shrink-0 truncate text-[13px] text-muted-foreground sm:block">
            {where.join(" · ")}
          </span>
        )}
        <span className="flex size-5 shrink-0 items-center justify-center">
          {creator && (
            <Avatar size="sm" className="size-5" title={creator.name}>
              {creator.image && <AvatarImage src={creator.image} alt="" />}
              <AvatarFallback
                avatarColor={creator.avatarColor}
                fallbackSeed={creator.name}
                className="font-semibold text-[10px]"
              >
                {creator.name.slice(0, 1).toUpperCase()}
              </AvatarFallback>
            </Avatar>
          )}
        </span>
        <span
          title={
            archived && session.archivedByName
              ? `Archived by ${session.archivedByName}`
              : undefined
          }
          className={cn(
            "w-16 shrink-0 text-right text-[13px] text-muted-foreground tabular-nums",
            !selecting &&
              "group-hover/row:invisible group-has-[[data-row-action]:focus-visible]/row:invisible"
          )}
        >
          {time}
        </span>
      </Link>
      {/* One action at a time: a selection is acted on from its bar. */}
      {!selecting && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-row-action=""
                aria-label={archived ? "Unarchive session" : "Archive session"}
                onClick={() =>
                  archived
                    ? setArchived(false)
                    : session.running
                      ? setConfirmArchive(true)
                      : setArchived(true)
                }
                className="absolute top-1/2 right-2 z-[1] flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-[opacity,background-color,color] duration-150 ease-out hover:bg-foreground/[0.07] hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 group-hover/row:opacity-100"
              />
            }
          >
            <HugeiconsIcon
              icon={archived ? ArchiveRestoreIcon : Archive02Icon}
              className="size-4"
              strokeWidth={2}
            />
          </TooltipTrigger>
          <TooltipContent side="left">
            {archived ? "Unarchive" : "Archive"}
          </TooltipContent>
        </Tooltip>
      )}
      <ArchiveSessionDialog
        open={confirmArchive}
        onOpenChange={setConfirmArchive}
        onConfirm={() => setArchived(true)}
      />
    </div>
  )
}
