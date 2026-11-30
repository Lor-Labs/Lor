import { isTauri } from "@repo/auth/tauri-fetch"
import { useNavigate, useParams } from "@tanstack/react-router"
import { listen } from "@tauri-apps/api/event"
import { useCallback, useEffect, useRef } from "react"
import { useMobileSidebar } from "@/context/mobile-sidebar-context"

// Opens the New session view. A session belongs to no chat
// (reference/agents-and-chats.md, decision 56), so there is none to carry.
export function useOpenNewSession() {
  const navigate = useNavigate()
  const { workspaceSlug } = useParams({ strict: false })
  const { setOpen: setMobileSidebarOpen } = useMobileSidebar()

  return useCallback(() => {
    if (!workspaceSlug) return
    void navigate({
      to: "/$workspaceSlug/session/new",
      params: { workspaceSlug },
    })
    setMobileSidebarOpen(false)
  }, [navigate, workspaceSlug, setMobileSidebarOpen])
}

// Desktop: Cmd+N from the app menu opens New session. Browser tabs can't
// capture Cmd+N, so the web uses the Sessions section's plus or ⌘K.
export function useNewSessionMenuItem() {
  const openNewSession = useOpenNewSession()
  const openRef = useRef(openNewSession)
  openRef.current = openNewSession

  useEffect(() => {
    if (!isTauri) return
    let disposed = false
    let stopListening: (() => void) | undefined
    listen("new-session", () => openRef.current())
      .then((unlisten) => {
        if (disposed) unlisten()
        else stopListening = unlisten
      })
      .catch((error) => {
        console.error("[new-session] failed to register desktop menu:", error)
      })
    return () => {
      disposed = true
      stopListening?.()
    }
  }, [])
}
