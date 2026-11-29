import type { SessionPanelView } from "@/components/sidebar/right-panel/right-sidebar-types"

// The tabs a person added to a code session's side panel with "+", on this
// device, for every session (LOR-137). Changes and Files are always there.
type PanelTab = SessionPanelView["type"]

const PREFIX = "lor-session-panel-tabs:"
const TYPES: readonly PanelTab[] = [
  "session-agents",
  "session-terminal",
  "session-browser",
  "session-work",
]

export function readPanelTabs(userId: string | undefined): PanelTab[] {
  if (!userId) return []
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(`${PREFIX}${userId}`) ?? "[]"
    )
    return Array.isArray(stored)
      ? TYPES.filter((type) => stored.includes(type))
      : []
  } catch {
    return []
  }
}

export function writePanelTabs(userId: string | undefined, tabs: PanelTab[]) {
  if (!userId) return
  try {
    localStorage.setItem(`${PREFIX}${userId}`, JSON.stringify(tabs))
  } catch {}
}
