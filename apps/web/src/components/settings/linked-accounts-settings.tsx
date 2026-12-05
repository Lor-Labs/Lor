import { Button } from "@repo/ui/components/button"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { Spinner } from "@repo/ui/components/spinner"
import { Switch } from "@repo/ui/components/switch"
import { cn } from "@repo/ui/lib/utils"
import { timeAgo } from "@repo/utils/date"
import type { FaceRef } from "@repo/utils/faces"
import { AGENT_GITHUB_ACCESS_LABEL } from "@repo/utils/github"
import type { ReactNode } from "react"
import { useId } from "react"
import { AgentAvatar } from "@/components/agent/agent-avatar"
import { HarnessLogo } from "@/components/session/harness-logo"
import {
  useConnectGithubAccount,
  useDisconnectGithubAccount,
  useGithubAgentActivity,
  usePersonalAccounts,
  useSetGithubAgentAccess,
} from "@/hooks/use-personal-accounts"

import { PersonalHarnessSettings } from "./personal-harness-settings"

// The person's own accounts. Workspace-wide connections are Connectors in
// workspace settings; these are never shared. Two groups: who you are on
// GitHub (and whether agents may act as you there, LOR-201), and whose plans
// pay for the code sessions you ask for.
export function LinkedAccountsSettings() {
  const { data, isPending, isError, refetch } = usePersonalAccounts()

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

  return (
    <div className="space-y-8">
      <div>
        <h3 className="text-lg font-semibold">Linked accounts</h3>
        <p className="text-sm text-muted-foreground">
          Accounts that are yours alone. Lor uses them only for what you ask,
          and never shares them with the workspace.
        </p>
      </div>
      <section className="space-y-2.5">
        <h4 className="font-medium text-muted-foreground text-sm">GitHub</h4>
        <GithubGroup github={data.github} />
      </section>
      <PersonalHarnessSettings />
    </div>
  )
}

type Github = NonNullable<
  ReturnType<typeof usePersonalAccounts>["data"]
>["github"]

function GithubGroup({ github }: { github: Github }) {
  const connect = useConnectGithubAccount()
  const disconnect = useDisconnectGithubAccount()
  const { available, account } = github

  if (!account) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-border bg-card py-3.5 pr-3.5 pl-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted">
          <GitHubLogo className="size-5 text-muted-foreground" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm">Connect GitHub</p>
          <p className="truncate text-muted-foreground text-xs">
            {available
              ? "Commit and push as yourself in code sessions."
              : "Not available on this server yet."}
          </p>
        </div>
        <Button
          size="sm"
          disabled={!available || connect.isPending}
          onClick={() => connect.mutate()}
        >
          Connect
        </Button>
      </div>
    )
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center gap-3 py-3.5 pr-3.5 pl-4">
        {account.avatarUrl ? (
          <img
            src={account.avatarUrl}
            alt=""
            className="size-9 shrink-0 rounded-full bg-muted"
          />
        ) : (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground">
            <GitHubLogo className="size-5 text-background" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium font-mono text-sm">
            {account.login}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            Commits and pushes in code sessions carry this name
            {account.email ? ` · ${account.email}` : ""}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={disconnect.isPending}
          onClick={() => disconnect.mutate()}
        >
          Disconnect
        </Button>
      </div>
      <AgentAccess on={account.agentAccess} />
    </div>
  )
}

// Agents acting on GitHub as this person: the switch, and when it is on, the
// last few things they did under the person's name.
function AgentAccess({ on }: { on: boolean }) {
  const setAgentAccess = useSetGithubAgentAccess()
  const activity = useGithubAgentActivity(on)
  const id = useId()
  const items = on ? (activity.data?.items ?? []) : []

  return (
    <div
      className={cn(
        "border-border border-t transition-colors duration-300",
        on && "bg-linear-to-b from-primary/9 to-primary/2"
      )}
    >
      <label htmlFor={id} className="flex items-center gap-3 px-4 py-4">
        <AgentOnGithub on={on} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-sm">
            {AGENT_GITHUB_ACCESS_LABEL}
          </span>
          <span className="block text-muted-foreground text-xs leading-relaxed">
            When you ask, they push a code session's own branch, open its pull
            request and comment, under your name.
          </span>
        </span>
        <Switch
          id={id}
          checked={on}
          onCheckedChange={(checked) => setAgentAccess.mutate(checked)}
        />
      </label>
      {items.length > 0 && (
        <div className="space-y-2 pr-4 pb-4 pl-16">
          <div className="flex items-center justify-between gap-3 text-muted-foreground text-xs">
            <span className="font-medium">Recently, as you</span>
            <span>Main and merges stay yours</span>
          </div>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background/60">
            {items.map((item) => (
              <ActivityRow key={item.id} item={item} />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

// Lor's little guy with a GitHub badge: an agent, on GitHub.
function AgentOnGithub({ on }: { on: boolean }) {
  return (
    <span className="relative size-9 shrink-0">
      <span
        className={cn(
          "flex size-9 items-center justify-center rounded-full border transition-[filter,opacity] duration-300",
          on
            ? "border-primary/35 bg-primary/12"
            : "border-transparent bg-muted opacity-70 grayscale"
        )}
      >
        <AgentAvatar creature="lor" size={22} />
      </span>
      <span
        className={cn(
          "absolute -right-0.5 -bottom-0.5 flex size-4.5 items-center justify-center rounded-full ring-2 ring-card",
          on ? "bg-foreground" : "bg-muted-foreground"
        )}
      >
        <GitHubLogo className="size-2.5 text-background" />
      </span>
    </span>
  )
}

type ActivityItem = NonNullable<
  ReturnType<typeof useGithubAgentActivity>["data"]
>["items"][number]

function ActivityRow({ item }: { item: ActivityItem }) {
  const what: ReactNode =
    item.kind === "pushed" ? (
      <>
        pushed {item.commitCount}{" "}
        {item.commitCount === 1 ? "commit" : "commits"} to{" "}
        <span className="font-mono text-[12px] text-foreground">
          {item.branch}
        </span>
      </>
    ) : (
      <>
        {item.kind === "opened" ? "opened pull request" : "commented on"}{" "}
        <span className="text-foreground">#{item.number}</span> in{" "}
        {item.repoFullName}
      </>
    )
  const row = (
    <>
      <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted">
        {item.face ? (
          <AgentAvatar creature={item.face as FaceRef} size={14} />
        ) : item.harness ? (
          <HarnessLogo harness={item.harness} className="size-3" />
        ) : (
          <AgentAvatar creature="lor" size={14} />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        <span className="font-medium text-foreground">{item.agentName}</span>{" "}
        {what}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs">
        {timeAgo(item.at)}
      </span>
    </>
  )
  return (
    <li>
      {item.url ? (
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-2.5 px-3 py-2 text-[13px] transition-colors hover:bg-muted/50"
        >
          {row}
        </a>
      ) : (
        <div className="flex items-center gap-2.5 px-3 py-2 text-[13px]">
          {row}
        </div>
      )}
    </li>
  )
}
