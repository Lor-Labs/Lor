import { useQuery } from "@tanstack/react-query"
import { apiClient } from "@/lib/api-client"

// The workspace's hidden home for sessions that belong to no chat
// (reference/agents-and-chats.md, decision 56). New session starts its
// sessions there; the server makes it on first use.
export function useSessionsHome(workspaceSlug: string) {
  return useQuery({
    queryKey: ["sessions-home", workspaceSlug],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"][
        "sessions-home"
      ].$get({ param: { workspaceSlug } })
      if (!res.ok) throw new Error("Failed to load the sessions home")
      return res.json()
    },
    staleTime: Number.POSITIVE_INFINITY,
  })
}
