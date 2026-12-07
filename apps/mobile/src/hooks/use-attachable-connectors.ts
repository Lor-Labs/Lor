import { useQuery } from "@tanstack/react-query"
import type { ConnectorKey } from "@/components/connector-icon"
import { useWorkspace } from "@/context/workspace-context"
import { api } from "@/lib/api"

const CONNECTORS_STALE_MS = 5 * 60 * 1000

export type AttachableConnector = {
  id: ConnectorKey
  label: string
  // GitHub can also browse a repository's files (needs clone_repo).
  supportsFiles: boolean
}

// The connectors a person can attach records from in this chat: the same
// list web's attach menu shows (apps/api/src/lib/channel-connectors.ts).
export function useAttachableConnectors(
  channelId: string,
  enabled: boolean
): AttachableConnector[] {
  const workspaceSlug = useWorkspace().workspace?.slug
  const { data } = useQuery({
    queryKey: ["attachable-connectors", workspaceSlug, channelId],
    queryFn: async (): Promise<AttachableConnector[]> => {
      const res = await api.v1.workspaces[":workspaceSlug"].channels[
        ":channelId"
      ].connectors.$get({
        param: { workspaceSlug: workspaceSlug as string, channelId },
      })
      if (!res.ok) throw new Error("Failed to load the chat's connectors")
      const { connectors } = await res.json()
      return connectors as AttachableConnector[]
    },
    enabled: enabled && Boolean(workspaceSlug && channelId),
    staleTime: CONNECTORS_STALE_MS,
  })
  return data ?? []
}
