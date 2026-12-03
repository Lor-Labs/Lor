import { toast } from "@repo/ui/components/toast"
import { apiClient } from "@/lib/api-client"
import { errorMessage } from "@/lib/github-connect"
import { openExternal } from "@/lib/open-external"

// PostHog's authorize URL is minted on click: the server registers its OAuth
// client with PostHog first, so the connector list carries no connect URL.
export async function openPosthogConnect(workspaceSlug: string) {
  try {
    const res = await apiClient.v1.workspaces[
      ":workspaceSlug"
    ].integrations.posthog["connect-url"].$post({ param: { workspaceSlug } })
    if (!res.ok) {
      throw new Error(
        await errorMessage(res, "Couldn't start connecting PostHog")
      )
    }
    openExternal((await res.json()).url)
  } catch (err) {
    toast.error(
      err instanceof Error ? err.message : "Couldn't start connecting PostHog"
    )
  }
}
