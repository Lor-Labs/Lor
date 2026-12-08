import {
  BottomSheetFlatList,
  BottomSheetScrollView,
  BottomSheetTextInput,
} from "@gorhom/bottom-sheet"
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon"
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon"
import FolderOpenIcon from "@hugeicons/core-free-icons/FolderOpenIcon"
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { formatLinearIssueBlock } from "@repo/utils/linear-issue-block"
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query"
import { BottomSheet } from "heroui-native/bottom-sheet"
import { useThemeColor } from "heroui-native/hooks"
import { Spinner } from "heroui-native/spinner"
import { cn } from "heroui-native/utils"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { Pressable, Text, View } from "react-native"
import { ConnectorIcon, type ConnectorKey } from "@/components/connector-icon"
import { triggerHaptic } from "@/components/ui/haptics"
import { IconButton } from "@/components/ui/icon-button"
import { PressableRow } from "@/components/ui/pressable-row"
import { LinearStatusIcon } from "@/components/voice/linear-issue-icons"
import { useWorkspace } from "@/context/workspace-context"
import type { AttachableConnector } from "@/hooks/use-attachable-connectors"
import { api } from "@/lib/api"
import { escapeLinkText } from "@/lib/message-markdown"

const SEARCH_DEBOUNCE_MS = 200
const RESULTS_STALE_MS = 30 * 1000
const SCOPES_STALE_MS = 5 * 60 * 1000

// A record picked from a connector, waiting as a card in the composer until
// the message sends.
export type AttachedRecord = {
  key: string
  connector: ConnectorKey
  title: string
  subtitle: string | null
  // What the message carries for it: a Markdown link (what web's connector
  // chips serialize to) or Linear's "Copy as prompt" issue block.
  markdown: string
  linearState?: string | null
}

type Scope = { id: string; label: string }
// records → (GitHub with files) repositories → paths in one.
type SheetLevel =
  | { kind: "records" }
  | { kind: "scopes" }
  | { kind: "files"; scope: Scope }

// Brackets in the label would break the link, spaces and parens in the url
// its target (as web's connector-chip.tsx).
function recordMarkdown(title: string, url: string) {
  // Backslashes too: one before the closing bracket would escape it.
  const label = escapeLinkText(title.replaceAll(/[[\]]/g, "").trim()) || url
  const safeUrl = url
    .replaceAll(/\s/g, "%20")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
  return `[${label}](${safeUrl})`
}

function useDebounced(value: string) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [value])
  return debounced
}

// Searching one connector from the composer's attach panel, in a sheet over
// the chat (the mobile half of web's attach menu, connector-attach-menu.tsx).
// GitHub can step into a repository's files; Linear lists your issues first.
export function ConnectorAttachSheet({
  channelId,
  connector,
  onAttach,
  onBack,
  onClose,
}: {
  channelId: string
  // The source being searched; null closes the sheet.
  connector: AttachableConnector | null
  onAttach: (record: AttachedRecord) => void
  // Back from the top level: the attach panel again.
  onBack: () => void
  onClose: () => void
}) {
  // The sheet keeps its last source while it eases shut, and each opening
  // starts fresh (empty field, focused, top level), even for the same source.
  const [shown, setShown] = useState(connector)
  const [previous, setPrevious] = useState(connector)
  const [openings, setOpenings] = useState(0)
  if (connector !== previous) {
    setPrevious(connector)
    if (connector) {
      setShown(connector)
      setOpenings((count) => count + 1)
    }
  }

  return (
    <BottomSheet
      isOpen={connector !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <BottomSheet.Portal unstable_accessibilityContainerViewIsModal>
        <BottomSheet.Overlay className="bg-neutral-950/50" />
        <BottomSheet.Content
          contentContainerClassName="h-full"
          enableDynamicSizing={false}
          enableOverDrag={false}
          keyboardBehavior="extend"
          snapPoints={["92%"]}
        >
          {shown ? (
            <SourceSearch
              channelId={channelId}
              isOpen={connector !== null}
              connector={shown}
              key={`${shown.id}:${openings}`}
              onAttach={onAttach}
              onBack={onBack}
              onClose={onClose}
            />
          ) : null}
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  )
}

function SourceSearch({
  channelId,
  connector,
  isOpen,
  onAttach,
  onBack,
  onClose,
}: {
  channelId: string
  connector: AttachableConnector
  isOpen: boolean
  onAttach: (record: AttachedRecord) => void
  onBack: () => void
  onClose: () => void
}) {
  const workspaceSlug = useWorkspace().workspace?.slug ?? ""
  const [accent, foreground, muted] = useThemeColor([
    "accent",
    "foreground",
    "muted",
  ])
  const [view, setView] = useState<SheetLevel>({ kind: "records" })
  const [query, setQuery] = useState("")
  const debouncedQuery = useDebounced(query)
  const isLinear = connector.id === "linear"
  const param = { workspaceSlug, channelId, provider: connector.id }

  const go = (next: SheetLevel) => {
    setView(next)
    setQuery("")
  }
  const back = () => {
    if (view.kind === "files") return go({ kind: "scopes" })
    if (view.kind === "scopes") return go({ kind: "records" })
    onBack()
  }

  const records = useQuery({
    queryKey: [
      "connector-records",
      workspaceSlug,
      channelId,
      connector.id,
      debouncedQuery,
    ],
    queryFn: async () => {
      const res = await api.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors[":provider"].search.$get({
        param,
        query: { q: debouncedQuery },
      })
      if (!res.ok) throw new Error("Connector search failed")
      return (await res.json()).results
    },
    enabled: !isLinear && view.kind === "records" && Boolean(workspaceSlug),
    staleTime: RESULTS_STALE_MS,
    placeholderData: keepPreviousData,
  })

  const scopes = useQuery({
    queryKey: ["connector-scopes", workspaceSlug, channelId, connector.id],
    queryFn: async () => {
      const res = await api.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors[":provider"].scopes.$get({ param })
      if (!res.ok) throw new Error("Failed to load repositories")
      return (await res.json()).scopes
    },
    enabled: view.kind !== "records" && Boolean(workspaceSlug),
    staleTime: SCOPES_STALE_MS,
  })

  const scope = view.kind === "files" ? view.scope : null
  const files = useQuery({
    queryKey: [
      "connector-files",
      workspaceSlug,
      channelId,
      connector.id,
      scope?.id,
      debouncedQuery,
    ],
    queryFn: async () => {
      const res = await api.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors[":provider"].files.$get({
        param,
        query: { scope: scope?.id ?? "", q: debouncedQuery },
      })
      if (!res.ok) throw new Error("File search failed")
      return (await res.json()).results
    },
    enabled: view.kind === "files" && Boolean(workspaceSlug),
    staleTime: RESULTS_STALE_MS,
    // Kept while the search changes, never across repositories.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[4] === scope?.id ? previous : undefined,
  })

  const attachLink = (result: {
    url: string
    title: string
    subtitle: string | null
  }) => {
    triggerHaptic("selection")
    onAttach({
      key: `${connector.id}:${result.url}`,
      connector: connector.id,
      title: result.title,
      subtitle: result.subtitle,
      markdown: recordMarkdown(result.title, result.url),
    })
  }

  const title = scope?.label ?? connector.label
  const placeholder = isLinear
    ? undefined
    : view.kind === "scopes"
      ? "Filter repositories"
      : view.kind === "files"
        ? "Search paths"
        : `Search ${connector.label}`
  const errorText = `Couldn't reach ${connector.label}. Check its connection in workspace settings.`

  const header = (
    <View className="flex-row items-center gap-two pb-two pl-[2px] pr-one">
      <IconButton
        accessibilityLabel="Back"
        className="size-9 rounded-full"
        onPress={back}
        variant="ghost"
      >
        <HugeiconsIcon color={foreground} icon={ArrowLeft01Icon} size={20} />
      </IconButton>
      <View className="size-7 items-center justify-center rounded-lg bg-foreground/[0.07]">
        {view.kind === "files" ? (
          <HugeiconsIcon color={foreground} icon={FolderOpenIcon} size={15} />
        ) : (
          <ConnectorIcon
            color={foreground}
            connector={connector.id}
            size={15}
          />
        )}
      </View>
      <Text
        className="min-w-0 flex-1 text-[17px] font-semibold text-foreground"
        numberOfLines={1}
      >
        {title}
      </Text>
      <IconButton
        accessibilityLabel="Close"
        className="size-[30px] rounded-full bg-foreground/[0.07]"
        onPress={onClose}
        variant="ghost"
      >
        <HugeiconsIcon color={muted} icon={Cancel01Icon} size={13} />
      </IconButton>
    </View>
  )

  if (isLinear) {
    return (
      <LinearIssues
        accent={accent}
        channelId={channelId}
        errorText={errorText}
        header={header}
        isOpen={isOpen}
        muted={muted}
        onAttach={onAttach}
        onBack={back}
        workspaceSlug={workspaceSlug}
      />
    )
  }

  const typed = query.trim().toLowerCase()
  const scopeRows = (scopes.data ?? []).filter((candidate) =>
    candidate.label.toLowerCase().includes(typed)
  )
  const active =
    view.kind === "records" ? records : view.kind === "files" ? files : scopes
  // Browse files only before typing, so a search lists only results.
  const showBrowseFiles =
    view.kind === "records" && connector.supportsFiles && query.length === 0

  return (
    <>
      {header}
      <SearchField
        accent={accent}
        isLoading={active.isFetching}
        muted={muted}
        onBackspaceEmpty={back}
        onChange={setQuery}
        placeholder={placeholder ?? ""}
        value={query}
      />
      <BottomSheetScrollView
        contentContainerStyle={{ paddingBottom: 40, paddingTop: 10 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {showBrowseFiles ? (
          <ResultRow
            chevron={muted}
            onPress={() => go({ kind: "scopes" })}
            subtitle="Attach a file or folder by path"
            title="Browse files"
          />
        ) : null}
        {view.kind === "scopes"
          ? scopeRows.map((candidate) => (
              <ResultRow
                chevron={muted}
                key={candidate.id}
                onPress={() => go({ kind: "files", scope: candidate })}
                title={candidate.label}
              />
            ))
          : ((view.kind === "files" ? files.data : records.data) ?? []).map(
              (result) => (
                <ResultRow
                  key={result.url}
                  onPress={() => attachLink(result)}
                  subtitle={result.subtitle}
                  title={result.title}
                />
              )
            )}
        <EmptyState
          error={active.isError ? errorText : null}
          isEmpty={
            (view.kind === "scopes"
              ? scopeRows.length
              : ((view.kind === "files" ? files.data : records.data)?.length ??
                0)) === 0 && !showBrowseFiles
          }
          isLoading={active.isFetching}
        />
      </BottomSheetScrollView>
    </>
  )
}

function LinearIssues({
  accent,
  channelId,
  errorText,
  header,
  isOpen,
  muted,
  onAttach,
  onBack,
  workspaceSlug,
}: {
  accent: string
  channelId: string
  errorText: string
  header: ReactNode
  isOpen: boolean
  muted: string
  onAttach: (record: AttachedRecord) => void
  onBack: () => void
  workspaceSlug: string
}) {
  // Closing the sheet cancels a pick still loading: it never attaches later,
  // and a sheet opened since is a new instance with its own picks.
  const liveRef = useRef(isOpen)
  liveRef.current = isOpen
  useEffect(
    () => () => {
      liveRef.current = false
    },
    []
  )
  const [scope, setScope] = useState<"mine" | "all">("mine")
  const [query, setQuery] = useState("")
  const debouncedQuery = useDebounced(query)
  const [pickingId, setPickingId] = useState<string | null>(null)
  const [pickError, setPickError] = useState(false)
  const param = { workspaceSlug, channelId }

  const issues = useInfiniteQuery({
    queryKey: [
      "linear-picker-issues",
      workspaceSlug,
      channelId,
      scope,
      debouncedQuery,
    ],
    queryFn: async ({ pageParam }) => {
      const res = await api.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors.linear.issues.$get({
        param,
        query: {
          scope,
          q: debouncedQuery || undefined,
          cursor: pageParam ?? undefined,
        },
      })
      if (!res.ok) throw new Error("Couldn't reach Linear")
      return res.json()
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    enabled: Boolean(workspaceSlug),
    staleTime: RESULTS_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const rows = issues.data?.pages.flatMap((page) => page.issues) ?? []

  // The pick carries the issue's whole description, as web's picker does.
  const pick = async (issue: (typeof rows)[number]) => {
    if (pickingId) return
    setPickingId(issue.id)
    setPickError(false)
    try {
      const res = await api.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors.linear.issues[":issueId"].$get({
        param: { ...param, issueId: issue.id },
      })
      if (!res.ok) throw new Error("Couldn't load the issue")
      const full = await res.json()
      if (!liveRef.current) return
      triggerHaptic("selection")
      onAttach({
        key: `linear:${issue.identifier}`,
        connector: "linear",
        title: issue.title,
        subtitle: issue.identifier,
        markdown: formatLinearIssueBlock(full),
        linearState: issue.state,
      })
    } catch {
      if (liveRef.current) setPickError(true)
    } finally {
      setPickingId(null)
    }
  }

  return (
    <>
      {header}
      <SearchField
        accent={accent}
        isLoading={issues.isFetching && !issues.isFetchingNextPage}
        muted={muted}
        onBackspaceEmpty={onBack}
        onChange={setQuery}
        placeholder={
          scope === "mine" ? "Search my issues" : "Search all issues"
        }
        value={query}
      />
      <View className="mx-one mt-two flex-row rounded-[10px] bg-foreground/[0.06] p-[2px]">
        {(["mine", "all"] as const).map((option) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: scope === option }}
            className={cn(
              "h-[30px] flex-1 items-center justify-center rounded-lg",
              scope === option && "bg-surface-tertiary"
            )}
            key={option}
            onPress={() => setScope(option)}
          >
            <Text
              className={cn(
                "text-[13.5px] font-medium",
                scope === option ? "text-foreground" : "text-muted"
              )}
            >
              {option === "mine" ? "My issues" : "All"}
            </Text>
          </Pressable>
        ))}
      </View>
      <BottomSheetFlatList
        ListFooterComponent={
          <>
            {issues.isFetchingNextPage ? (
              <View className="items-center py-three">
                <Spinner size="sm" />
              </View>
            ) : null}
            <EmptyState
              emptyText={
                scope === "mine"
                  ? debouncedQuery
                    ? "None of your open issues match."
                    : "No open issues assigned to you."
                  : "No issues found"
              }
              error={issues.isError ? errorText : null}
              isEmpty={rows.length === 0}
              isLoading={issues.isFetching}
            />
          </>
        }
        ListHeaderComponent={
          pickError ? (
            <Text className="px-three py-two text-sm text-danger">
              Couldn't load that issue from Linear.
            </Text>
          ) : null
        }
        contentContainerStyle={{ paddingBottom: 40, paddingTop: 8 }}
        data={rows}
        keyExtractor={(issue) => issue.id}
        keyboardShouldPersistTaps="handled"
        onEndReached={() => {
          if (issues.hasNextPage && !issues.isFetchingNextPage) {
            void issues.fetchNextPage()
          }
        }}
        onEndReachedThreshold={0.5}
        renderItem={({ item: issue }) => (
          <ResultRow
            leading={
              pickingId === issue.id ? (
                <Spinner size="sm" />
              ) : (
                <LinearStatusIcon state={issue.state} />
              )
            }
            onPress={() => void pick(issue)}
            subtitle={[
              issue.identifier,
              issue.status,
              scope === "all" ? (issue.assignee ?? "Unassigned") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            title={issue.title}
          />
        )}
        showsVerticalScrollIndicator={false}
      />
    </>
  )
}

function SearchField({
  accent,
  isLoading,
  muted,
  onBackspaceEmpty,
  onChange,
  placeholder,
  value,
}: {
  accent: string
  isLoading: boolean
  muted: string
  // Backspace on an empty field steps back a level, as on web.
  onBackspaceEmpty: () => void
  onChange: (value: string) => void
  placeholder: string
  value: string
}) {
  return (
    <View className="mx-one h-10 flex-row items-center gap-two rounded-xl bg-foreground/[0.06] px-three">
      <HugeiconsIcon color={muted} icon={Search01Icon} size={16} />
      <BottomSheetTextInput
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        className="h-full min-w-0 flex-1 p-0 text-[16px] text-foreground"
        onChangeText={onChange}
        onKeyPress={({ nativeEvent }) => {
          if (nativeEvent.key === "Backspace" && value.length === 0) {
            onBackspaceEmpty()
          }
        }}
        placeholder={placeholder}
        placeholderTextColor={muted}
        returnKeyType="search"
        selectionColor={accent}
        value={value}
      />
      {isLoading ? <Spinner size="sm" /> : null}
    </View>
  )
}

function ResultRow({
  chevron,
  leading,
  onPress,
  subtitle,
  title,
}: {
  // The row steps into a level instead of attaching; the chevron's colour.
  chevron?: string
  leading?: ReactNode
  onPress: () => void
  subtitle?: string | null
  title: string
}) {
  return (
    <PressableRow
      accessibilityRole="button"
      className="min-h-[60px] flex-row items-center gap-three rounded-xl px-three py-[10px]"
      highlightClassName="rounded-xl"
      onPress={onPress}
    >
      {leading ? (
        <View className="mt-[3px] size-4 items-center justify-center self-start">
          {leading}
        </View>
      ) : null}
      <View className="min-w-0 flex-1 gap-[2px]">
        <Text className="text-[16px] text-foreground" numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text className="text-[13px] text-muted" numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {chevron ? (
        <HugeiconsIcon color={chevron} icon={ArrowRight01Icon} size={16} />
      ) : null}
    </PressableRow>
  )
}

function EmptyState({
  emptyText = "No results",
  error,
  isEmpty,
  isLoading,
}: {
  emptyText?: string
  error: string | null
  isEmpty: boolean
  isLoading: boolean
}) {
  if (error) {
    return <Text className="px-three py-three text-sm text-muted">{error}</Text>
  }
  if (!isEmpty) return null
  return (
    <Text className="px-three py-three text-sm text-muted">
      {isLoading ? "Searching…" : emptyText}
    </Text>
  )
}
