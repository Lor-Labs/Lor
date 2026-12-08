import {
  BotIcon,
  BrowserIcon,
  Cancel01Icon,
  ComputerTerminal01Icon,
  InformationCircleIcon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/components/menu"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { useRightSidebar } from "@/components/sidebar/right-panel/right-sidebar-context"
import type { SessionPanelView } from "@/components/sidebar/right-panel/right-sidebar-types"
import { sessionChangesQueryOptions } from "@/hooks/use-session-changes"
import { useSessionTasks } from "@/hooks/use-session-tasks"
import { readPanelTabs, writePanelTabs } from "@/lib/session-panel-tabs"

type PanelTab = SessionPanelView["type"]

const PANEL_TABS: {
  type: PanelTab
  label: string
  icon: IconSvgElement | null
}[] = [
  { type: "session-changes", label: "Changes", icon: null },
  { type: "session-files", label: "Files", icon: null },
  { type: "session-agents", label: "Agents", icon: BotIcon },
  {
    type: "session-terminal",
    label: "Terminal",
    icon: ComputerTerminal01Icon,
  },
  { type: "session-browser", label: "Preview", icon: BrowserIcon },
  { type: "session-work", label: "Context", icon: InformationCircleIcon },
]

// Always in the strip. The rest are added with "+", or when something opens
// them (Lor showing the browser, a subagent starting), and stay until closed.
const HOME_TABS: ReadonlySet<PanelTab> = new Set([
  "session-changes",
  "session-files",
])

// The title of a code session's panel: Changes and Files, the tabs this
// person added, and "+" for the others (LOR-137). The Changes count shows
// once that view has read the sandbox; Agents shows while the session has
// subagents or background tasks.
export function SessionPanelTabs({ view }: { view: SessionPanelView }) {
  const { setView } = useRightSidebar()
  const { data: auth } = authClient.useSession()
  const userId = auth?.user.id
  const { data } = useQuery({
    ...sessionChangesQueryOptions(view.sessionId),
    enabled: false,
  })
  const count = data?.state === "ready" ? data.files.length : 0
  const { tasks, running } = useSessionTasks(view)

  const [added, setAdded] = useState(() => readPanelTabs(userId))
  useEffect(() => {
    const stored = readPanelTabs(userId)
    // A tab opened another way (a link, Lor's browser, the trail's View)
    // stays in the strip once the person has been on it.
    if (HOME_TABS.has(view.type) || stored.includes(view.type)) {
      setAdded(stored)
      return
    }
    const next = [...stored, view.type]
    writePanelTabs(userId, next)
    setAdded(next)
  }, [userId, view.type])

  // At rail width the strip scrolls: keep the open tab in view.
  const activeRef = useRef<HTMLDivElement>(null)
  const shownCount = added.length
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [view.type, shownCount])

  const select = (type: PanelTab) =>
    setView({
      type,
      workspaceSlug: view.workspaceSlug,
      channelId: view.channelId,
      sessionId: view.sessionId,
      threadRootId: view.threadRootId,
    })
  const close = (type: PanelTab) => {
    const next = added.filter((tab) => tab !== type)
    writePanelTabs(userId, next)
    setAdded(next)
    if (view.type === type) select("session-changes")
  }

  const hasTasks = tasks.length > 0
  const shown = PANEL_TABS.filter(
    (tab) =>
      HOME_TABS.has(tab.type) ||
      added.includes(tab.type) ||
      view.type === tab.type ||
      (tab.type === "session-agents" && hasTasks)
  )
  const hidden = PANEL_TABS.filter((tab) => !shown.includes(tab))

  return (
    <div className="flex min-w-0 items-center gap-0.5">
      {/* The tabs scroll when the panel is narrow; "+" stays in reach. */}
      <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {shown.map((tab) => {
          const active = view.type === tab.type
          // The Agents tab stays while the session has agents to show.
          const closable =
            added.includes(tab.type) &&
            !(tab.type === "session-agents" && hasTasks)
          return (
            <div
              key={tab.type}
              ref={active ? activeRef : undefined}
              className={cn(
                "group/tab flex shrink-0 items-center rounded-md transition-colors",
                active
                  ? "bg-foreground/[0.06] text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <button
                type="button"
                aria-pressed={active}
                onClick={() => select(tab.type)}
                className={cn(
                  "flex cursor-pointer items-center gap-1.5 rounded-md py-1 pl-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active && "font-medium",
                  closable ? "pr-1" : "pr-2"
                )}
              >
                {tab.icon && (
                  <HugeiconsIcon
                    icon={tab.icon}
                    className="size-3.5 shrink-0"
                    strokeWidth={2}
                  />
                )}
                {tab.label}
                {tab.type === "session-changes" && count > 0 && (
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {count}
                  </span>
                )}
                {tab.type === "session-agents" &&
                  (running > 0 ? (
                    <span className="flex items-center gap-1 text-info text-xs tabular-nums">
                      <Spinner className="size-3" />
                      {running}
                    </span>
                  ) : (
                    hasTasks && (
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {tasks.length}
                      </span>
                    )
                  ))}
              </button>
              {closable && (
                <button
                  type="button"
                  aria-label={`Close the ${tab.label} tab`}
                  onClick={() => close(tab.type)}
                  className="mr-1 flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/tab:opacity-100"
                >
                  <HugeiconsIcon
                    icon={Cancel01Icon}
                    className="size-3"
                    strokeWidth={2}
                  />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {hidden.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger
            aria-label="Add a tab"
            title="Add a tab"
            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-foreground/5 data-popup-open:text-foreground"
          >
            <HugeiconsIcon
              icon={PlusSignIcon}
              className="size-4"
              strokeWidth={2}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-44">
            {hidden.map((tab) => (
              <DropdownMenuItem key={tab.type} onClick={() => select(tab.type)}>
                {tab.icon && <HugeiconsIcon icon={tab.icon} strokeWidth={2} />}
                {tab.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
