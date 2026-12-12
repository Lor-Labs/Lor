import { Switch } from "@repo/ui/components/switch"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import { LOR_GITHUB_ACCESS_LABEL } from "@repo/utils/github"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useId } from "react"
import { AgentOnGithub } from "@/components/agent/agent-on-github"
import { apiClient } from "@/lib/api-client"
import type { IntegrationStatus } from "@/lib/api-types"
import { SETTINGS_SURFACE, SettingsSection } from "./settings-group"

// The workspace's switch on the GitHub connector (LOR-201): what agents do on
// GitHub under no person's own account goes out as Lor's GitHub app. A
// person's own switch is in Settings → Linked accounts.
export function GithubAgentAccess({
  workspaceSlug,
  provider,
  connectionId,
}: {
  workspaceSlug: string
  provider: IntegrationStatus
  connectionId: string
}) {
  const queryClient = useQueryClient()
  const id = useId()
  const save = useMutation({
    mutationFn: async (enabled: boolean) => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"].integrations[
        ":connectionId"
      ]["agent-access"].$patch({
        param: { workspaceSlug, connectionId },
        json: { enabled },
      })
      if (!res.ok) {
        const body = (await res.json()) as { message?: string }
        throw new Error(body.message ?? "Couldn't save that")
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: ["integrations", workspaceSlug],
      }),
    onError: (error) => toast.error(error.message),
  })
  const on = save.isPending ? save.variables : provider.agentAccess

  return (
    <SettingsSection
      title="Agents on GitHub"
      caption="Never a push to main or another shared branch, a force-push or a merge nobody asked for. Someone who links their own GitHub and allows it in Settings → Linked accounts keeps these under their name."
    >
      <label
        htmlFor={id}
        className={cn(SETTINGS_SURFACE, "flex items-center gap-3 px-4 py-4")}
      >
        <AgentOnGithub on={on} surface="muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">
            {LOR_GITHUB_ACCESS_LABEL}
          </span>
          <span className="block text-xs leading-relaxed text-muted-foreground">
            They push a code session's own branch, open and merge its pull
            request and comment as Lor's GitHub app, whenever it isn't done
            under a person's own account.
          </span>
        </span>
        <Switch
          id={id}
          checked={on}
          // One save at a time: two in flight could land out of order and
          // leave the switch on after it was turned off.
          disabled={!provider.canManage || save.isPending}
          onCheckedChange={(checked) => save.mutate(checked)}
        />
      </label>
    </SettingsSection>
  )
}
