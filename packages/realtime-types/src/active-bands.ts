import type { SidebarSession } from "./events"

// Web and mobile's Active view (reference/agents-and-chats.md, "All / Active"):
// the person's work queue, as items and not chats, in four bands. An item
// leaves on its own: a need when it is resolved, a working session to review
// when its run ends, a reviewed one once it is read and has nothing left
// uncommitted, a session with an open pull request once it merges or closes.
export type ActiveBand = "needs" | "working" | "review" | "pr"

export const ACTIVE_BANDS: { band: ActiveBand; label: string }[] = [
  { band: "needs", label: "Needs you" },
  { band: "working", label: "Working" },
  { band: "review", label: "To review" },
  { band: "pr", label: "Open PRs" },
]

// A read code session with uncommitted lines is still to review: the work is
// not landed until it is committed or the session archived (Jacob,
// 2026-12-03). One with an open pull request stays until the pull request
// merges or closes, or the session is archived (LOR-204).
export function sessionBand(session: SidebarSession): ActiveBand | null {
  if (session.state === "needs_you") return "needs"
  if (session.state === "running") return "working"
  if (session.state === "unread") return "review"
  const lines = session.uncommitted
  if (lines && lines.additions + lines.deletions > 0) return "review"
  return session.openPullRequest !== null ? "pr" : null
}
