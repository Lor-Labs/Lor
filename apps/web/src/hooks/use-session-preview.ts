import { apiClient } from "@/lib/api-client"

// A chat's preview card (LOR-201): the session's latest picture, whether
// someone is watching it live now, and the pull request it merged as.
export function sessionPreviewQueryOptions(sessionId: string) {
  return {
    queryKey: ["session-preview", sessionId] as const,
    queryFn: async () => {
      const res = await apiClient.v1.sessions[":sessionId"].preview.$get({
        param: { sessionId },
      })
      if (!res.ok) throw new Error("Preview not found")
      return res.json()
    },
    staleTime: 30_000,
    retry: false,
  }
}
