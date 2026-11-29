import { useNavigate, useParams } from "@tanstack/react-router"
import { useCallback } from "react"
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
