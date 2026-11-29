import { ArrowRight01Icon, PlusSignIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@repo/ui/components/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@repo/ui/components/select"
import { Spinner } from "@repo/ui/components/spinner"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import type { CreatureState } from "@repo/utils/bestiary"
import {
  CHANNEL_AGENT_DEFAULT_MODEL,
  KEY_PROVIDER_PAYERS,
} from "@repo/utils/inference"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AgentCreature } from "@/components/agent/agent-creature"
import { HARNESS_LABELS } from "@/components/session/harness-picker"
import {
  PILL_BUTTON,
  SETTINGS_SURFACE,
  SettingsSection,
} from "@/components/workspace/settings-group"
import { useAgentDialog } from "@/hooks/use-agent-dialog"
import {
  type AgentModelOption,
  agentModelsQueryOptions,
} from "@/hooks/use-agent-models"
import { useAgentState } from "@/hooks/use-agent-state"
import {
  agentCreature,
  agentsKey,
  agentsQueryOptions,
  type WorkspaceAgent,
} from "@/hooks/use-agents"
import { useCanManageChannels } from "@/hooks/use-can-manage-channels"
import { refreshAgents, saveAgent } from "@/lib/agent-api"
import { apiClient } from "@/lib/api-client"
import type { AgentProfile } from "@/lib/api-types"
import {
  textChannels,
  workspaceChannelsQueryOptions,
} from "@/lib/workspace-channels-query"

const DEFAULT_PROFILE = "__default__"

const STATE_LABELS: Record<CreatureState, string> = {
  asleep: "Resting",
  idle: "Here",
  working: "Working",
  needs_you: "Needs you",
}

type Overview = {
  agentId: string
  activeLoops: number
  listeners: number
  sessionHarness: "pi" | "claude_code" | "codex"
}

const agentProfilesQueryOptions = (workspaceSlug: string) => ({
  queryKey: ["agent-profiles", workspaceSlug],
  queryFn: async () => {
    const res = await apiClient.v1.workspaces[":workspaceSlug"][
      "agent-profiles"
    ].$get({ param: { workspaceSlug } })
    if (!res.ok) throw new Error("Failed to load profiles")
    return res.json()
  },
})

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`

// Workspace settings' Agents tab (LOR-183): every agent at a glance, with its
// tool profile switchable in the row. A row opens the agent dialog, which
// stays the one place an agent is edited.
export function AgentsSection({
  workspaceSlug,
  workspaceId,
  onOpenProfiles,
}: {
  workspaceSlug: string
  workspaceId: string
  onOpenProfiles: () => void
}) {
  const dialog = useAgentDialog()
  const canManage = useCanManageChannels(workspaceSlug)
  const agents = useQuery(agentsQueryOptions(workspaceSlug))
  // Under agentsKey, so "agents:updated" and every agent save refresh it.
  const overview = useQuery({
    queryKey: [...agentsKey(workspaceSlug), "overview"],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[
        ":workspaceSlug"
      ].agents.overview.$get({ param: { workspaceSlug } })
      if (!res.ok) throw new Error("Failed to load agent summaries")
      return (await res.json()).agents
    },
    staleTime: 0,
  })
  const profiles = useQuery(agentProfilesQueryOptions(workspaceSlug))
  const models = useQuery(agentModelsQueryOptions("pi", workspaceSlug))
  const channels = useQuery(workspaceChannelsQueryOptions(workspaceSlug))

  if (agents.isPending) {
    return (
      <div className="flex justify-center py-10">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    )
  }
  if (agents.isError) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="text-sm text-muted-foreground">Couldn't load agents.</p>
        <Button variant="outline" size="sm" onClick={() => agents.refetch()}>
          Try again
        </Button>
      </div>
    )
  }

  const chatNames = new Map(
    channels.data
      ? textChannels(channels.data).map((chat) => [chat.id, chat.name])
      : []
  )
  const overviewById = new Map(
    (overview.data ?? []).map((row) => [row.agentId, row])
  )

  return (
    <SettingsSection
      title="Agents"
      count={agents.data.length}
      action={
        canManage && (
          <Button
            variant="secondary"
            size="sm"
            className={cn(PILL_BUTTON, "px-3")}
            onClick={() => dialog.open("new")}
          >
            <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} />
            New agent
          </Button>
        )
      }
      caption={
        <>
          An agent's tool profile decides what it can use wherever it works.{" "}
          <button
            type="button"
            className="cursor-pointer underline underline-offset-2 hover:text-foreground"
            onClick={onOpenProfiles}
          >
            Manage profiles
          </button>
        </>
      }
    >
      {overview.isError && agents.data.length > 0 && (
        <p className="flex items-center gap-2 px-4 text-xs text-muted-foreground">
          Couldn't load loops and listeners.
          <button
            type="button"
            className="cursor-pointer underline underline-offset-2 hover:text-foreground"
            onClick={() => overview.refetch()}
          >
            Try again
          </button>
        </p>
      )}
      {agents.data.length === 0 ? (
        <p
          className={cn(
            SETTINGS_SURFACE,
            "px-4 py-3 text-sm text-muted-foreground"
          )}
        >
          No agents yet.
        </p>
      ) : (
        <div className="space-y-3">
          {agents.data.map((agent) => (
            <AgentRow
              key={agent.id}
              workspaceSlug={workspaceSlug}
              workspaceId={workspaceId}
              agent={agent}
              overview={overviewById.get(agent.id)}
              profiles={profiles.data?.profiles}
              profilesError={profiles.isError}
              onRetryProfiles={() => profiles.refetch()}
              models={models.data?.models}
              chatNames={chatNames}
              canManage={canManage}
              onOpen={() => dialog.open(agent.id)}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  )
}

function modelSummary(
  agent: WorkspaceAgent,
  models: AgentModelOption[] | undefined
) {
  const id = agent.model ?? CHANNEL_AGENT_DEFAULT_MODEL
  const model = models?.find((item) => item.id === id)
  // Unknown until the catalog lists the model.
  if (!model) return id
  const payer = model.keyProvider
    ? `your ${KEY_PROVIDER_PAYERS[model.keyProvider]}`
    : "Lor credits"
  return `${model.name} · ${payer}`
}

function AgentRow({
  workspaceSlug,
  workspaceId,
  agent,
  overview,
  profiles,
  profilesError,
  onRetryProfiles,
  models,
  chatNames,
  canManage,
  onOpen,
}: {
  workspaceSlug: string
  workspaceId: string
  agent: WorkspaceAgent
  overview: Overview | undefined
  profiles: AgentProfile[] | undefined
  profilesError: boolean
  onRetryProfiles: () => void
  models: AgentModelOption[] | undefined
  chatNames: Map<string, string | null>
  canManage: boolean
  onOpen: () => void
}) {
  const state = useAgentState(workspaceId, agent)
  const chats = agent.channelIds.map((id) => chatNames.get(id) ?? "Chat")
  const shownChats = chats.slice(0, 3)
  const meta = [
    modelSummary(agent, models),
    overview && overview.sessionHarness !== "pi"
      ? `Sessions on ${HARNESS_LABELS[overview.sessionHarness]}`
      : null,
    overview ? plural(overview.activeLoops, "loop") : null,
    overview && overview.listeners > 0
      ? plural(overview.listeners, "listener")
      : null,
  ].filter(Boolean)

  return (
    <div
      className={cn(
        SETTINGS_SURFACE,
        "flex items-center gap-3 p-3 transition-colors hover:bg-accent dark:hover:bg-muted"
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <AgentCreature
          creature={agentCreature(agent)}
          state={state}
          size={36}
        />
        <span className="block min-w-0 flex-1 space-y-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{agent.name}</span>
            <span
              className={cn(
                "flex shrink-0 items-center gap-1 text-xs",
                state === "needs_you"
                  ? "text-amber-600 dark:text-amber-400"
                  : state === "working"
                    ? "text-primary"
                    : "text-muted-foreground"
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  state === "needs_you"
                    ? "bg-amber-500"
                    : state === "working"
                      ? "bg-primary"
                      : "bg-muted-foreground/50"
                )}
              />
              {STATE_LABELS[state]}
            </span>
          </span>
          <span
            className={cn(
              "block truncate text-xs",
              agent.role || agent.brief
                ? "text-foreground/80"
                : "text-muted-foreground/70 italic"
            )}
          >
            {agent.role || agent.brief || "No role or brief yet"}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {chats.length === 0
              ? "In no chats"
              : `In ${shownChats.join(", ")}${
                  chats.length > shownChats.length
                    ? ` +${chats.length - shownChats.length}`
                    : ""
                }`}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {meta.join(" · ")}
          </span>
        </span>
      </button>
      {profiles ? (
        <ProfilePicker
          workspaceSlug={workspaceSlug}
          agent={agent}
          profiles={profiles}
          canManage={canManage}
        />
      ) : profilesError ? (
        <Button
          variant="outline"
          size="sm"
          className="w-40 shrink-0"
          onClick={onRetryProfiles}
        >
          Profiles failed · Retry
        </Button>
      ) : (
        <span className="w-40 shrink-0 px-3 text-xs text-muted-foreground">
          Loading profiles…
        </span>
      )}
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={2}
      />
    </div>
  )
}

// Same choice as the agent dialog's Tools tab: a custom profile, else the
// workspace default. Picking saves at once.
function ProfilePicker({
  workspaceSlug,
  agent,
  profiles,
  canManage,
}: {
  workspaceSlug: string
  agent: WorkspaceAgent
  profiles: AgentProfile[]
  canManage: boolean
}) {
  const queryClient = useQueryClient()
  const pick = useMutation({
    mutationFn: (profileId: string) =>
      saveAgent(workspaceSlug, agent.id, {
        agentProfileId: profileId === DEFAULT_PROFILE ? null : profileId,
      }),
    onSuccess: () => refreshAgents(queryClient, workspaceSlug),
    onError: (error) => toast.error(error.message),
  })
  const custom = profiles.filter((profile) => !profile.isDefault)
  const value =
    agent.agentProfileId &&
    custom.some((profile) => profile.id === agent.agentProfileId)
      ? agent.agentProfileId
      : DEFAULT_PROFILE
  const items = [
    { value: DEFAULT_PROFILE, label: "Default profile" },
    ...custom.map((profile) => ({ value: profile.id, label: profile.name })),
  ]
  return (
    <Select
      items={items}
      value={value}
      disabled={!canManage || pick.isPending}
      onValueChange={(next) => next && next !== value && pick.mutate(next)}
    >
      <SelectTrigger
        aria-label={`${agent.name}'s tool profile`}
        className="w-40 shrink-0"
        size="sm"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
