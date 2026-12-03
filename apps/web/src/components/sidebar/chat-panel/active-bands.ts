import type { SidebarSession } from "@repo/realtime-types"

// The sidebar's Active view (reference/agents-and-chats.md, "All / Active"):
// the person's work queue, as items and not chats, in three bands. An item
// leaves on its own: a need when it is resolved, a working session to review
// when its run ends, a reviewed one once it is read and has nothing left
// uncommitted.
export type ActiveBand = "needs" | "working" | "review"

export const ACTIVE_BANDS: { band: ActiveBand; label: string }[] = [
  { band: "needs", label: "Needs you" },
  { band: "working", label: "Working" },
  { band: "review", label: "To review" },
]

// A read code session with uncommitted lines is still to review: the work is
// not landed until it is committed or the session archived (Jacob,
// 2026-12-03).
export function sessionBand(session: SidebarSession): ActiveBand | null {
  if (session.state === "needs_you") return "needs"
  if (session.state === "running") return "working"
  if (session.state === "unread") return "review"
  const lines = session.uncommitted
  return lines && lines.additions + lines.deletions > 0 ? "review" : null
}
