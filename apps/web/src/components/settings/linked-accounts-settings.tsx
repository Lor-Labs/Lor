import { Button } from "@repo/ui/components/button"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { Separator } from "@repo/ui/components/separator"
import { Spinner } from "@repo/ui/components/spinner"
import { Switch } from "@repo/ui/components/switch"
import { AGENT_GITHUB_ACCESS_LABEL } from "@repo/utils/github"
import { useId } from "react"
import {
  useConnectGithubAccount,
  useDisconnectGithubAccount,
  usePersonalAccounts,
  useSetGithubAgentAccess,
} from "@/hooks/use-personal-accounts"

import { PersonalHarnessSettings } from "./personal-harness-settings"

// The person's own accounts. Workspace-wide connections are Connectors in
// workspace settings; these are never shared.
export function LinkedAccountsSettings() {
  const { data, isPending, isError, refetch } = usePersonalAccounts()
  const connect = useConnectGithubAccount()
  const disconnect = useDisconnectGithubAccount()
  const setAgentAccess = useSetGithubAgentAccess()
  const agentAccessId = useId()

  if (isPending) {
    return (
      <div className="flex items-center justify-center py-12">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    )
  }
  if (isError) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="text-sm text-muted-foreground">
          Couldn't load your linked accounts.
        </p>
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    )
  }

  const { available, account } = data.github
  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold">Linked accounts</h3>
        <p className="text-sm text-muted-foreground">
          Connect your Claude Code and Codex subscriptions for requests you send
          to Lor. Set their order and automatic fallback separately for each
          workspace here.
        </p>
      </div>

      <PersonalHarnessSettings />

      <Separator />

      <div className="flex items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
          <GitHubLogo className="size-5 text-foreground" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm">GitHub</p>
          <p className="truncate text-muted-foreground text-xs">
            {account
              ? `Connected as @${account.login}${account.email ? ` · ${account.email}` : ""}`
              : available
                ? "Commit and push as yourself in code sessions."
                : "Not available on this server yet."}
          </p>
        </div>
        {account ? (
          <Button
            variant="outline"
            size="sm"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!available || connect.isPending}
            onClick={() => connect.mutate()}
          >
            Connect
          </Button>
        )}
      </div>

      {account ? (
        <label
          htmlFor={agentAccessId}
          className="flex items-start justify-between gap-4 pl-12"
        >
          <span className="min-w-0">
            <span className="block font-medium text-sm">
              {AGENT_GITHUB_ACCESS_LABEL}
            </span>
            <span className="block text-muted-foreground text-xs">
              When you ask an agent to, it commits and pushes a code session's
              branch, opens its pull request and comments on GitHub as @
              {account.login}. Off, only you do, from the session's Changes
              panel.
            </span>
          </span>
          <Switch
            id={agentAccessId}
            checked={account.agentAccess}
            onCheckedChange={(checked) => setAgentAccess.mutate(checked)}
          />
        </label>
      ) : null}
    </div>
  )
}
