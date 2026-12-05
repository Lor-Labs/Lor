import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  FolderOpenIcon,
  Upload01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Kbd } from "@repo/ui/components/kbd"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { apiClient } from "@/lib/api-client"
import type { ConnectorKey } from "@/lib/api-types"
import { connectorLogo } from "@/lib/connector-ui"

const SEARCH_DEBOUNCE_MS = 200
const LISTBOX_ID = "connector-attach-listbox"
const optionId = (index: number) => `${LISTBOX_ID}-option-${index}`
const RECORDS_STALE_MS = 30 * 1000
const SCOPES_STALE_MS = 5 * 60 * 1000

export interface AttachableConnector {
  id: ConnectorKey
  label: string
  supportsFiles: boolean
}

export interface ConnectorRecord {
  id: string
  title: string
  subtitle: string | null
  url: string
}

interface ConnectorScope {
  id: string
  label: string
}

// root → a connector's records → (files only) its containers → paths in one.
type View =
  | { kind: "root" }
  | { kind: "records"; connector: AttachableConnector }
  | { kind: "scopes"; connector: AttachableConnector }
  | { kind: "files"; connector: AttachableConnector; scope: ConnectorScope }

interface MenuItem {
  key: string
  title: string
  subtitle?: string | null
  chevron?: boolean
  onSelect: () => void
}

interface ConnectorAttachMenuProps {
  connectors: AttachableConnector[]
  workspaceSlug?: string
  channelId?: string
  onUploadFile: () => void
  onAttach: (connector: ConnectorKey, record: ConnectorRecord) => void
  // Linear opens its own issue picker instead of the record list.
  onOpenLinear?: () => void
}

// What a source's search finds, beside its name. GitHub's files are a second
// step, offered only when the connector can browse them.
const SOURCE_HINTS: Partial<Record<ConnectorKey, string>> = {
  github: "Issues, pull requests",
  linear: "Issues",
  attio: "People, companies, deals",
  notion: "Pages",
}

// Shared with the Linear issue picker, the menu's other second level.
export const ATTACH_MENU_WIDTH = "w-[400px] max-w-[calc(100vw-2rem)]"
export const ATTACH_ROW_HIGHLIGHT = "bg-foreground/[0.06]"

const rowClassName =
  "group flex h-10 w-full items-center gap-2.5 rounded-[9px] pr-2 pl-1.5 text-left text-sm outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.06]"

// Each mark on its own tile, so four different logos read as one set.
function SourceTile({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06]">
      {children}
    </span>
  )
}

// The search field is the second level's header: back, the source's mark,
// the query, and what is being searched.
export function AttachSearchHeader({
  onBack,
  mark,
  children,
  trailing,
}: {
  onBack: () => void
  mark: ReactNode
  children: ReactNode
  trailing?: ReactNode
}) {
  return (
    // The input has no outline of its own; the header's bottom edge shows
    // keyboard focus instead.
    <div className="flex h-11 shrink-0 items-center gap-2 border-border/70 border-b pr-3 pl-2 transition-colors has-[input:focus-visible]:border-ring">
      <button
        type="button"
        onClick={onBack}
        className="flex size-6.5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        aria-label="Back"
      >
        <HugeiconsIcon
          icon={ArrowLeft01Icon}
          className="size-4"
          strokeWidth={2}
        />
      </button>
      {mark}
      {children}
      {trailing}
    </div>
  )
}

// The keys the list already answers to, written along its bottom edge.
// Backspace steps back only while the query is empty.
export function AttachKeyHints({
  enter,
  canGoBack,
}: {
  enter: string
  canGoBack: boolean
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-4 border-border/70 border-t px-3 text-muted-foreground text-xs">
      <span className="flex items-center gap-1.5">
        <Kbd>↑↓</Kbd>
        Move
      </span>
      <span className="flex items-center gap-1.5">
        <Kbd>↵</Kbd>
        {enter}
      </span>
      {canGoBack && (
        <span className="ml-auto flex items-center gap-1.5">
          <Kbd>⌫</Kbd>
          Back
        </span>
      )}
    </div>
  )
}

export function ConnectorAttachMenu({
  connectors,
  workspaceSlug,
  channelId,
  onUploadFile,
  onAttach,
  onOpenLinear,
}: ConnectorAttachMenuProps) {
  const [view, setView] = useState<View>({ kind: "root" })
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (view.kind !== "root") inputRef.current?.focus()
  }, [view.kind])

  const connector = view.kind === "root" ? null : view.connector
  const scope = view.kind === "files" ? view.scope : null
  const param = {
    workspaceSlug: workspaceSlug as string,
    channelId: channelId as string,
    provider: connector?.id as ConnectorKey,
  }

  const { data: recordsData, isFetching: isFetchingRecords } = useQuery({
    queryKey: [
      "connector-records",
      workspaceSlug,
      channelId,
      connector?.id,
      debouncedQuery,
    ],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors[":provider"].search.$get({
        param,
        query: { q: debouncedQuery },
      })
      if (!res.ok) throw new Error("Connector search failed")
      return res.json()
    },
    enabled: view.kind === "records" && Boolean(workspaceSlug && channelId),
    staleTime: RECORDS_STALE_MS,
    placeholderData: (previous) => previous,
  })

  const { data: scopesData, isFetching: isFetchingScopes } = useQuery({
    queryKey: ["connector-scopes", workspaceSlug, channelId, connector?.id],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors[":provider"].scopes.$get({ param })
      if (!res.ok) throw new Error("Failed to load scopes")
      return res.json()
    },
    enabled:
      (view.kind === "scopes" || view.kind === "files") &&
      Boolean(workspaceSlug && channelId),
    staleTime: SCOPES_STALE_MS,
  })

  const { data: filesData, isFetching: isFetchingFiles } = useQuery({
    queryKey: [
      "connector-files",
      workspaceSlug,
      channelId,
      connector?.id,
      scope?.id,
      debouncedQuery,
    ],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors[":provider"].files.$get({
        param,
        query: { scope: scope?.id as string, q: debouncedQuery },
      })
      if (!res.ok) throw new Error("File search failed")
      return res.json()
    },
    enabled: view.kind === "files" && Boolean(workspaceSlug && channelId),
    staleTime: RECORDS_STALE_MS,
    placeholderData: (previous) => previous,
  })

  const go = (next: View) => {
    setView(next)
    setQuery("")
    setDebouncedQuery("")
  }

  const back = () => {
    if (view.kind === "files")
      return go({ kind: "scopes", connector: view.connector })
    if (view.kind === "scopes")
      return go({ kind: "records", connector: view.connector })
    go({ kind: "root" })
  }

  const attach = (record: ConnectorRecord) => {
    if (connector) onAttach(connector.id, record)
  }

  const recordItems: MenuItem[] = (recordsData?.results ?? []).map(
    (record) => ({
      key: record.url,
      title: record.title,
      subtitle: record.subtitle,
      onSelect: () => attach(record),
    })
  )

  const normalizedQuery = query.trim().toLowerCase()
  const scopeItems: MenuItem[] = (scopesData?.scopes ?? [])
    .filter((candidate) =>
      candidate.label.toLowerCase().includes(normalizedQuery)
    )
    .map((candidate) => ({
      key: candidate.id,
      title: candidate.label,
      chevron: true,
      onSelect: () =>
        connector && go({ kind: "files", connector, scope: candidate }),
    }))

  const fileItems: MenuItem[] = (filesData?.results ?? []).map((record) => ({
    key: record.url,
    title: record.title,
    subtitle: record.subtitle,
    onSelect: () => attach(record),
  }))

  // Offered only before the user types, so Enter always resolves to a search
  // result once there is a query.
  const browseFilesItem: MenuItem[] =
    view.kind === "records" &&
    view.connector.supportsFiles &&
    query.length === 0
      ? [
          {
            key: "__browse-files",
            title: "Browse files",
            subtitle: "Attach a file or folder by path",
            chevron: true,
            onSelect: () => go({ kind: "scopes", connector: view.connector }),
          },
        ]
      : []

  const items =
    view.kind === "records"
      ? [...browseFilesItem, ...recordItems]
      : view.kind === "scopes"
        ? scopeItems
        : fileItems

  // Reset on anything that changes *which* records are listed, not just how
  // many — a new query can return a different set of the same size.
  const selectionKey = `${view.kind}:${scope?.id ?? ""}:${query}:${items.length}`
  useEffect(() => {
    setSelectedIndex(0)
  }, [selectionKey])

  const isFetching =
    view.kind === "records"
      ? isFetchingRecords
      : view.kind === "scopes"
        ? isFetchingScopes
        : isFetchingFiles

  if (view.kind === "root") {
    return (
      <div className="w-[340px] max-w-[calc(100vw-2rem)] p-1.5">
        <button type="button" className={rowClassName} onClick={onUploadFile}>
          <SourceTile>
            <HugeiconsIcon
              icon={Upload01Icon}
              className="size-4"
              strokeWidth={1.75}
            />
          </SourceTile>
          <span className="min-w-0 flex-1 truncate font-medium">
            Upload a file
          </span>
          <span className="shrink-0 text-[12.5px] text-muted-foreground">
            or paste, or drop
          </span>
        </button>
        {connectors.length > 0 && (
          <div className="mt-1.5 border-border/70 border-t px-2.5 pt-3 pb-1.5 font-medium text-muted-foreground text-xs">
            Add from
          </div>
        )}
        {connectors.map((candidate) => {
          const Logo = connectorLogo(candidate.id)
          const hint = SOURCE_HINTS[candidate.id]
          return (
            <button
              key={candidate.id}
              type="button"
              className={rowClassName}
              onClick={() =>
                candidate.id === "linear" && onOpenLinear
                  ? onOpenLinear()
                  : go({ kind: "records", connector: candidate })
              }
            >
              <SourceTile>
                <Logo className="size-4" />
              </SourceTile>
              <span className="shrink-0 font-medium">{candidate.label}</span>
              {hint && (
                <span className="min-w-0 flex-1 truncate text-right text-[12.5px] text-muted-foreground">
                  {candidate.supportsFiles ? `${hint}, files` : hint}
                </span>
              )}
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground group-focus-visible:text-foreground",
                  !hint && "ml-auto"
                )}
                strokeWidth={2}
              />
            </button>
          )
        })}
      </div>
    )
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && items.length > 0) {
      event.preventDefault()
      setSelectedIndex((index) => (index + 1) % items.length)
      return
    }
    if (event.key === "ArrowUp" && items.length > 0) {
      event.preventDefault()
      setSelectedIndex((index) => (index + items.length - 1) % items.length)
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      items[selectedIndex]?.onSelect()
      return
    }
    // Escape closes the popover; backspace on an empty query steps back a level.
    if (event.key === "Backspace" && query.length === 0) {
      event.preventDefault()
      back()
    }
  }

  const ActiveLogo = connectorLogo(view.connector.id)
  const heading =
    view.kind === "files" ? view.scope.label : view.connector.label
  const placeholder =
    view.kind === "scopes"
      ? "Filter repositories…"
      : view.kind === "files"
        ? "Search paths…"
        : `Search ${view.connector.label}…`

  const selected = items[selectedIndex]

  return (
    <div className={cn("flex flex-col", ATTACH_MENU_WIDTH)}>
      <AttachSearchHeader
        onBack={back}
        mark={
          view.kind === "files" ? (
            <HugeiconsIcon
              icon={FolderOpenIcon}
              className="size-4 shrink-0 text-muted-foreground"
              strokeWidth={2}
            />
          ) : (
            <ActiveLogo className="size-4 shrink-0" />
          )
        }
        trailing={
          <>
            {isFetching && <Spinner className="size-3.5 shrink-0" />}
            <span className="max-w-32 shrink-0 truncate text-[12.5px] text-muted-foreground">
              {heading}
            </span>
          </>
        }
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={LISTBOX_ID}
          aria-activedescendant={selected ? optionId(selectedIndex) : undefined}
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
      </AttachSearchHeader>
      <div
        id={LISTBOX_ID}
        role="listbox"
        className="max-h-64 overflow-y-auto p-1.5"
      >
        {items.length === 0 ? (
          <div className="px-2.5 py-3 text-muted-foreground text-sm">
            {isFetching ? "Searching…" : "No results"}
          </div>
        ) : (
          items.map((item, index) => (
            <button
              key={item.key}
              id={optionId(index)}
              type="button"
              role="option"
              aria-selected={index === selectedIndex}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left",
                index === selectedIndex && ATTACH_ROW_HIGHLIGHT
              )}
              onMouseEnter={() => setSelectedIndex(index)}
              onClick={item.onSelect}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm">{item.title}</span>
                {item.subtitle && (
                  <span className="truncate text-[12.5px] text-muted-foreground">
                    {item.subtitle}
                  </span>
                )}
              </span>
              {item.chevron ? (
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  className="size-3.5 shrink-0 text-muted-foreground"
                  strokeWidth={2}
                />
              ) : (
                index === selectedIndex && <Kbd className="shrink-0">↵</Kbd>
              )}
            </button>
          ))
        )}
      </div>
      <AttachKeyHints
        enter={selected?.chevron ? "Open" : "Attach"}
        canGoBack={query.length === 0}
      />
    </div>
  )
}
