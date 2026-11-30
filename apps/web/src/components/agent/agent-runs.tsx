import { AiCloudIcon, BotIcon, PlusSignIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@repo/ui/components/button"
import { Spinner } from "@repo/ui/components/spinner"
import { Switch } from "@repo/ui/components/switch"
import { toast } from "@repo/ui/components/toast"
import { cn } from "@repo/ui/lib/utils"
import { features } from "@repo/utils/features"
import {
  HARNESS_API_BILLING,
  HARNESS_KEY_PROVIDERS,
  type HarnessApiBilling,
  type HarnessKeyProvider,
  harnessBillingProvider,
  harnessProviderBilling,
  KEY_PROVIDER_NAMES,
  KEY_PROVIDER_PAYERS,
  type KeyHarness,
  modelPayerLabel,
} from "@repo/utils/inference"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useId, useState } from "react"
import { HarnessLogo } from "@/components/session/harness-logo"
import { PayerLogo } from "@/components/session/model-payer"
import { AccountLimit } from "@/components/settings/account-limit"
import { ChatgptConnectDialog } from "@/components/settings/chatgpt-connect-dialog"
import { ClaudeConnectDialog } from "@/components/settings/claude-connect-dialog"
import { AgentModelSelect } from "@/components/sidebar/channel-panel/agent-model-select"
import { InlineConfirmButton } from "@/components/ui/inline-confirm-button"
import {
  SETTINGS_SURFACE,
  SettingsGroup,
  SettingsLink,
  SettingsSection,
} from "@/components/workspace/settings-group"
import { agentsKey, type WorkspaceAgent } from "@/hooks/use-agents"
import {
  type HarnessAccountsData as Data,
  harnessAccountsEndpoint as endpoint,
  harnessAccountsQueryOptions,
} from "@/hooks/use-harness-accounts"
import { useSettings } from "@/hooks/use-settings"
import { saveAgent } from "@/lib/agent-api"

type Settings = NonNullable<Data["settings"]>
// A saved "pi" still reads back; only Claude Code or Codex can be saved.
type SettingsPatch = Partial<Omit<Settings, "defaultHarness">> & {
  defaultHarness?: "claude_code" | "codex"
}
type Provider = "claude" | "chatgpt"
const providers = ["claude", "chatgpt"] as const
const names = { claude: "Claude Code", chatgpt: "Codex" }
const enabled = (provider: Provider) =>
  provider === "claude" ? features.claudeCodeHarness : features.codexHarness
const harnessOptions = [
  ...(features.claudeCodeHarness
    ? [{ value: "claude_code", label: "Claude Code" }]
    : []),
  ...(features.codexHarness ? [{ value: "codex", label: "Codex" }] : []),
]
const labelFor = (a: Data["accounts"][number]) =>
  a.label ?? a.email ?? `${names[a.provider]} · ${a.login}`

// How an agent runs and who pays (reference/agents-and-chats.md, decision
// 7): its model, for its own turns (Lor credits or a provider key, never a
// subscription), and what the code sessions it starts on its own run on,
// with the workspace accounts they may use. A person's own plan pays for a
// session they ask for. Each change saves at once.
export function AgentRuns({
  workspaceSlug,
  agent,
  canManage,
}: {
  workspaceSlug: string
  agent: WorkspaceAgent
  // channel:update, for the model. Billing choices take billing:manage,
  // which the server reports with the settings.
  canManage: boolean
}) {
  const client = useQueryClient()
  const { open: openSettings } = useSettings()
  const options = harnessAccountsQueryOptions(workspaceSlug, agent.id)
  const key = options.queryKey
  const query = useQuery(options)
  const [connect, setConnect] = useState<Provider | null>(null)
  // Kept after close so the dialog's text doesn't change while it fades out.
  const [replacing, setReplacing] = useState<{
    accountId: string
    name: string
  } | null>(null)
  const [replaceOpen, setReplaceOpen] = useState(false)
  // Refetch too: a save and a removal can answer out of order with stale lists.
  const changed = (data: Data) => {
    client.setQueryData(key, data)
    void client.invalidateQueries({ queryKey: key })
    void client.invalidateQueries({ queryKey: ["agent-models"] })
  }
  const saveSettings = useMutation({
    mutationFn: async (json: SettingsPatch) => {
      const res = await endpoint.autonomous.$put({
        param: { workspaceSlug },
        query: { agentId: agent.id },
        json,
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string
        } | null
        throw new Error(body?.message ?? "Couldn't save how it runs")
      }
      return res.json()
    },
    onSuccess: changed,
    onError: (err) => toast.error(err.message),
  })
  const saveModel = useMutation({
    mutationFn: (model: string | null) =>
      saveAgent(workspaceSlug, agent.id, { model }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: agentsKey(workspaceSlug) })
      void client.invalidateQueries({ queryKey: key })
    },
    onError: (err) => toast.error(err.message),
  })
  if (query.isPending)
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    )
  if (query.isError)
    return (
      <div className="space-y-3">
        <p>{query.error.message}</p>
        <Button onClick={() => query.refetch()}>Try again</Button>
      </div>
    )
  const data = query.data
  const settings = data.settings
  const update = (patch: SettingsPatch) => {
    if (settings) saveSettings.mutate(patch)
  }
  const remove = async (provider: Provider, accountId: string) => {
    const res = await endpoint.accounts[":provider"][":accountId"].$delete({
      param: { workspaceSlug, provider, accountId },
      query: { agentId: agent.id },
    })
    if (!res.ok) {
      toast.error("Couldn't disconnect the account")
      throw new Error("Disconnect failed")
    }
    changed(await res.json())
  }
  return (
    <div className="space-y-6">
      <SettingsSection
        title="Model"
        caption={`What ${agent.name} thinks with in its own turns, paid by Lor credits, or by your own API key when the model is one it pays for.`}
      >
        <div className={cn(SETTINGS_SURFACE, "p-4")}>
          <AgentModelSelect
            workspaceSlug={workspaceSlug}
            value={agent.model}
            disabled={!canManage || saveModel.isPending}
            onChange={(model) => saveModel.mutate(model)}
          />
        </div>
      </SettingsSection>
      {!data.canManage && (
        <p className="px-4 text-muted-foreground text-sm">
          An admin sets what {agent.name}'s code sessions run on and which
          accounts pay.
        </p>
      )}
      {data.canManage && settings && (
        <SettingsSection
          title="Code sessions"
          description={
            <>
              When someone asks {agent.name} for code work, the session runs on
              their own linked plan. These settings cover the rest: sessions{" "}
              {agent.name} starts on its own, and people with no plan linked.
            </>
          }
        >
          <SettingsGroup>
            <div className="space-y-2 py-4">
              <p className="font-medium text-sm">Coding agent</p>
              <HarnessToggle
                // Same as the server's payer: the saved harness when enabled,
                // else the first enabled one.
                value={
                  harnessOptions.find(
                    (o) => o.value === settings.defaultHarness
                  )?.value ??
                  harnessOptions[0]?.value ??
                  ""
                }
                disabled={saveSettings.isPending}
                onChange={(value) => update({ defaultHarness: value })}
              />
              <p className="text-muted-foreground text-xs">
                The default for the sessions it starts; it can pick another per
                session.
              </p>
            </div>
            {providers.filter(enabled).map((provider) => {
              const claude = provider === "claude"
              const useSubscriptions = claude
                ? settings.claudeUseSubscriptions
                : settings.codexUseSubscriptions
              const accountId = claude
                ? settings.claudeAccountId
                : settings.codexAccountId
              const autoFallback = claude
                ? settings.claudeAutoFallback
                : settings.codexAutoFallback
              const billing = claude
                ? settings.claudeApiBilling
                : settings.codexApiBilling
              const accounts = data.accounts.filter(
                (a) => a.provider === provider
              )
              const harness = claude ? "claude_code" : "codex"
              const saved = data.keyProviders.filter((item) =>
                HARNESS_KEY_PROVIDERS[harness].some(
                  (candidate) => candidate === item.provider
                )
              )
              const usable = saved.flatMap((item) =>
                item.problem ? [] : [item.provider]
              )
              const chosen = harnessBillingProvider(harness, billing)
              // A choice whose provider was removed runs on Lor credits, as
              // the server's payer does.
              const payer: Payer = useSubscriptions
                ? "subscription"
                : chosen && !usable.includes(chosen)
                  ? "lor"
                  : billing
              const choose = (next: Payer) => {
                // Against what is saved: picking Lor credits over a removed
                // provider still clears it.
                if (next === (useSubscriptions ? "subscription" : billing))
                  return
                // No agent subscription yet: adding one comes first.
                if (next === "subscription" && !accounts.length) {
                  setConnect(provider)
                  return
                }
                // Each coding agent takes its own billing choices only.
                const claudeBilling = HARNESS_API_BILLING.claude_code.find(
                  (item) => item === next
                )
                const codexBilling = HARNESS_API_BILLING.codex.find(
                  (item) => item === next
                )
                update(
                  claude
                    ? {
                        claudeUseSubscriptions: next === "subscription",
                        ...(next === "subscription"
                          ? {
                              claudeAccountId:
                                accountId ?? accounts[0]?.id ?? null,
                            }
                          : claudeBilling
                            ? { claudeApiBilling: claudeBilling }
                            : {}),
                      }
                    : {
                        codexUseSubscriptions: next === "subscription",
                        ...(next === "subscription"
                          ? {
                              codexAccountId:
                                accountId ?? accounts[0]?.id ?? null,
                            }
                          : codexBilling
                            ? { codexApiBilling: codexBilling }
                            : {}),
                      }
                )
              }
              return (
                <div key={provider} className="space-y-3 py-4">
                  <div className="flex items-center gap-2.5">
                    <HarnessLogo
                      harness={claude ? "claude_code" : "codex"}
                      className="size-4"
                    />
                    <div className="min-w-0">
                      <p className="font-medium text-sm">
                        {names[provider]} sessions
                      </p>
                      <p className="text-muted-foreground text-xs">
                        What pays when {agent.name} runs {names[provider]} on
                        its own
                      </p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <PayerOption
                      checked={payer === "lor"}
                      disabled={saveSettings.isPending}
                      onSelect={() => choose("lor")}
                      icon={<PayerLogo keyProvider={null} className="size-4" />}
                      title="Lor credits"
                      detail={`${names[provider]} on the API, from the workspace's Lor balance.`}
                      badge="Default"
                    />
                    <ProviderPayer
                      harness={harness}
                      usable={usable}
                      problem={
                        saved.find((item) => item.problem)?.problem ?? null
                      }
                      chosen={
                        payer === "lor" || payer === "subscription"
                          ? null
                          : chosen
                      }
                      disabled={saveSettings.isPending}
                      onChoose={(keyProvider) =>
                        choose(harnessProviderBilling(keyProvider))
                      }
                      onSetUp={() => openSettings("workspace", "ai-providers")}
                    />
                    <PayerOption
                      checked={payer === "subscription"}
                      disabled={saveSettings.isPending}
                      onSelect={() => choose("subscription")}
                      icon={
                        <HugeiconsIcon
                          icon={BotIcon}
                          className="size-4"
                          strokeWidth={2}
                        />
                      }
                      title="An agent subscription"
                      detail={`A ${claude ? "Claude" : "ChatGPT"} plan bought for your agents, not anyone's own plan.`}
                    >
                      <div className="space-y-1.5">
                        {accounts.map((account) => (
                          <AgentAccountRow
                            key={account.id}
                            name={labelFor(account)}
                            detail={
                              account.email ?? `Token ending ${account.login}`
                            }
                            unavailableUntil={account.unavailableUntil}
                            selectable={useSubscriptions}
                            selected={
                              useSubscriptions && account.id === accountId
                            }
                            disabled={saveSettings.isPending}
                            onSelect={() =>
                              update(
                                claude
                                  ? { claudeAccountId: account.id }
                                  : { codexAccountId: account.id }
                              )
                            }
                            onReplace={
                              claude
                                ? () => {
                                    setReplacing({
                                      accountId: account.id,
                                      name: labelFor(account),
                                    })
                                    setReplaceOpen(true)
                                  }
                                : undefined
                            }
                            onRemove={() => remove(provider, account.id)}
                          />
                        ))}
                        <button
                          type="button"
                          onClick={() => setConnect(provider)}
                          className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg border border-border border-dashed px-3 text-muted-foreground text-sm transition-colors hover:border-foreground/30 hover:text-foreground"
                        >
                          <HugeiconsIcon
                            icon={PlusSignIcon}
                            className="size-3.5"
                            strokeWidth={2}
                          />
                          Add an agent subscription
                        </button>
                        {useSubscriptions && accounts.length > 1 && (
                          <Fallback
                            checked={autoFallback}
                            disabled={saveSettings.isPending}
                            onChange={(value) =>
                              update(
                                claude
                                  ? { claudeAutoFallback: value }
                                  : { codexAutoFallback: value }
                              )
                            }
                          />
                        )}
                      </div>
                    </PayerOption>
                  </div>
                </div>
              )
            })}
          </SettingsGroup>
          <p className="px-4 text-muted-foreground text-xs leading-relaxed">
            Agent subscriptions belong to the workspace, and any agent can be
            set to use them. Your own Claude or ChatGPT plan is separate: link
            it in{" "}
            <SettingsLink
              onClick={() => openSettings("user", "linked-accounts")}
            >
              Settings → Linked accounts
            </SettingsLink>{" "}
            to pay for the work you ask for. Only connect subscriptions the
            provider permits for this use. If every account reaches its limit,{" "}
            {agent.name} stops; it never silently switches who pays.
          </p>
        </SettingsSection>
      )}
      <ClaudeConnectDialog
        open={connect === "claude"}
        onOpenChange={(open) => {
          if (!open) setConnect(null)
        }}
        workspaceSlug={workspaceSlug}
      />
      <ClaudeConnectDialog
        open={replaceOpen}
        onOpenChange={setReplaceOpen}
        workspaceSlug={workspaceSlug}
        replace={replacing ?? undefined}
      />
      <ChatgptConnectDialog
        open={connect === "chatgpt"}
        onOpenChange={(open) => {
          if (!open) setConnect(null)
        }}
        workspaceSlug={workspaceSlug}
      />
    </div>
  )
}

function Fallback({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  const id = useId()
  return (
    <label htmlFor={id} className="flex items-center justify-between gap-4">
      <span className="text-xs text-muted-foreground">
        When usage runs out, try the next account of this provider.
      </span>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label="Automatically use the next account"
      />
    </label>
  )
}
type Payer = HarnessApiBilling | "subscription"

const namesList = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "disjunction" }).format(items)

// The workspace's own AI providers as one way to pay for a coding agent
// (LOR-190): the provider's own card when one is set up, a switch between
// them when several are, and the way to AI providers when none is. Only
// providers that can run the coding agent are offered.
function ProviderPayer({
  harness,
  usable,
  problem,
  chosen,
  disabled,
  onChoose,
  onSetUp,
}: {
  harness: KeyHarness
  usable: HarnessKeyProvider[]
  // Why a saved provider can't run this coding agent (Bedrock on IAM keys).
  problem: string | null
  // The provider paying now; null when something else pays.
  chosen: HarnessKeyProvider | null
  disabled: boolean
  onChoose: (provider: HarnessKeyProvider) => void
  onSetUp: () => void
}) {
  const [only] = usable
  if (!only) {
    return (
      <PayerOption
        checked={false}
        disabled={disabled}
        onSelect={onSetUp}
        icon={
          <HugeiconsIcon
            icon={AiCloudIcon}
            className="size-4"
            strokeWidth={2}
          />
        }
        title="Your own AI provider"
        detail={
          problem ??
          `Billed to your own ${namesList(
            HARNESS_KEY_PROVIDERS[harness].map(
              (provider) => KEY_PROVIDER_PAYERS[provider]
            )
          )}. None is set up yet.`
        }
        trailing={
          <span className="mt-1 shrink-0 font-medium text-foreground text-xs">
            Set up
          </span>
        }
      />
    )
  }
  if (usable.length === 1) {
    return (
      <PayerOption
        checked={chosen === only}
        disabled={disabled}
        onSelect={() => onChoose(only)}
        icon={<PayerLogo keyProvider={only} className="size-4" />}
        title={modelPayerLabel(only)}
        detail={`Billed to your own ${KEY_PROVIDER_NAMES[only]} account.`}
      />
    )
  }
  return (
    <PayerOption
      checked={chosen !== null}
      disabled={disabled}
      onSelect={() => onChoose(chosen ?? only)}
      icon={
        <HugeiconsIcon icon={AiCloudIcon} className="size-4" strokeWidth={2} />
      }
      title="Your own AI provider"
      detail="Billed to your own account with the provider."
    >
      <div className="inline-flex gap-1 rounded-lg border border-border bg-background p-0.5">
        {usable.map((provider) => {
          const checked = provider === chosen
          return (
            <button
              key={provider}
              type="button"
              aria-pressed={checked}
              disabled={disabled}
              onClick={() => {
                if (!checked) onChoose(provider)
              }}
              className={cn(
                "flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors disabled:cursor-default",
                checked
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <PayerLogo keyProvider={provider} className="size-3.5" />
              {KEY_PROVIDER_PAYERS[provider]}
            </button>
          )
        })}
      </div>
    </PayerOption>
  )
}

function HarnessToggle({
  value,
  disabled,
  onChange,
}: {
  value: string
  disabled: boolean
  onChange: (value: "claude_code" | "codex") => void
}) {
  return (
    <div className="inline-flex gap-1 rounded-lg border border-border bg-background p-0.5">
      {harnessOptions.map((option) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={checked}
            disabled={disabled}
            onClick={() => {
              if (!checked) onChange(option.value as "claude_code" | "codex")
            }}
            className={cn(
              "flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors disabled:cursor-default",
              checked
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <HarnessLogo
              harness={option.value as "claude_code" | "codex"}
              className="size-3.5"
            />
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

// One way to pay for an agent's code sessions, as a selectable card. The
// chosen card shows its own settings (the agent subscriptions) beneath.
function PayerOption({
  checked,
  disabled,
  onSelect,
  icon,
  title,
  detail,
  badge,
  trailing,
  children,
}: {
  checked: boolean
  disabled: boolean
  onSelect: () => void
  icon: ReactNode
  title: string
  detail: string
  badge?: string
  // In place of the radio mark, for a card that leads somewhere instead.
  trailing?: ReactNode
  children?: ReactNode
}) {
  return (
    <div
      className={cn(
        "rounded-lg border bg-background transition-colors",
        checked ? "border-foreground/25" : "border-border"
      )}
    >
      <button
        type="button"
        aria-pressed={checked}
        disabled={disabled}
        onClick={onSelect}
        className="flex w-full cursor-pointer items-start gap-3 px-3 py-2.5 text-left disabled:cursor-default"
      >
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/50">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="font-medium text-sm">{title}</span>
            {badge && (
              <span className="rounded-full bg-muted px-1.5 py-px font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
                {badge}
              </span>
            )}
          </span>
          <span className="block text-muted-foreground text-xs leading-relaxed">
            {detail}
          </span>
        </span>
        {trailing ?? (
          <span
            className={cn(
              "mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border",
              checked ? "border-primary bg-primary" : "border-input"
            )}
          >
            {checked && (
              <span className="size-1.5 rounded-full bg-primary-foreground" />
            )}
          </span>
        )}
      </button>
      {children && <div className="px-3 pb-3 ps-13">{children}</div>}
    </div>
  )
}

function AgentAccountRow({
  name,
  detail,
  unavailableUntil,
  selectable,
  selected,
  disabled,
  onSelect,
  onReplace,
  onRemove,
}: {
  name: string
  detail: string
  unavailableUntil: string | null
  selectable: boolean
  selected: boolean
  disabled: boolean
  onSelect: () => void
  onReplace?: () => void
  onRemove: () => Promise<void>
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border px-3 py-2",
        selected ? "border-foreground/25 bg-accent/40" : "border-border"
      )}
    >
      <button
        type="button"
        disabled={!selectable || disabled}
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={selectable ? `Use ${name}` : undefined}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left disabled:cursor-default"
      >
        {selectable && (
          <span
            className={cn(
              "flex size-3.5 shrink-0 items-center justify-center rounded-full border",
              selected ? "border-primary bg-primary" : "border-input"
            )}
          >
            {selected && (
              <span className="size-1 rounded-full bg-primary-foreground" />
            )}
          </span>
        )}
        <span className="min-w-0">
          <span className="block truncate text-sm">{name}</span>
          <span className="block truncate text-muted-foreground text-xs">
            {detail}
          </span>
          <AccountLimit until={unavailableUntil} />
        </span>
      </button>
      {onReplace && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Replace token for ${name}`}
          onClick={onReplace}
        >
          Replace token
        </Button>
      )}
      <InlineConfirmButton
        label={`Disconnect ${name}`}
        confirmLabel="Disconnect"
        onConfirm={onRemove}
      />
    </div>
  )
}
