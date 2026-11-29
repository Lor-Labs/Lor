import {
  ArrowDown01Icon,
  Search01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Combobox, ComboboxPrimitive } from "@repo/ui/components/combobox"
import {
  CHANNEL_AGENT_DEFAULT_MODEL,
  groupModelsByPayer,
  type KeyProvider,
  modelPayerLabel,
} from "@repo/utils/inference"
import { useQuery } from "@tanstack/react-query"
import { useLayoutEffect, useRef, useState } from "react"
import {
  PayerBadge,
  PayerHeader,
  PayerLogo,
  VendorLogo,
  vendorName,
} from "@/components/session/model-payer"
import {
  type AgentModelOption,
  agentModelsQueryOptions,
} from "@/hooks/use-agent-models"

type PayerGroup = {
  value: string
  keyProvider: KeyProvider | null
  items: string[]
}

// A key-paid model shows its provider (Vertex AI); a Lor-credit one its
// maker, from the Gateway id's prefix.
function ModelLogo({ model }: { model: AgentModelOption | undefined }) {
  if (model?.keyProvider)
    return <PayerLogo keyProvider={model.keyProvider} className="size-3.5" />
  return <VendorLogo vendor={model?.provider ?? null} />
}

function DefaultPill() {
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 py-px font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
      Default
    </span>
  )
}

// The agent's model, for its own turns: one of Lor's (Lor credits) or one a
// workspace AI provider key pays for. Grouped under who pays, with the payer
// on the closed trigger too, so a key-paid pick is never mistaken for one
// that burns Lor credits (LOR-182). Null keeps the default.
export function AgentModelSelect({
  workspaceSlug,
  value,
  onChange,
  id,
  disabled = false,
}: {
  workspaceSlug: string
  value: string | null
  onChange: (model: string | null) => void
  id?: string
  disabled?: boolean
}) {
  const [query, setQuery] = useState("")
  const listRef = useRef<HTMLDivElement>(null)
  // A new search starts at the top instead of keeping the list's scroll to
  // the selected model.
  useLayoutEffect(() => {
    listRef.current?.scrollTo(0, 0)
  }, [query])
  const { data } = useQuery(agentModelsQueryOptions("pi", workspaceSlug))
  // Batch-only models can't answer live.
  const models = (data?.models ?? []).filter(
    (model) => !model.id.endsWith("-batch")
  )
  const byId = new Map(models.map((model) => [model.id, model]))
  const groups: PayerGroup[] = groupModelsByPayer(models).map((group) => ({
    value: group.keyProvider ?? "lor",
    keyProvider: group.keyProvider,
    items: group.models.map((model) => model.id),
  }))
  const nameOf = (modelId: string) => byId.get(modelId)?.name ?? modelId
  const searchOf = (modelId: string) => {
    const model = byId.get(modelId)
    return [
      nameOf(modelId),
      modelId,
      modelPayerLabel(model?.keyProvider ?? null),
      model && !model.keyProvider && model.provider
        ? vendorName(model.provider)
        : "",
    ]
      .join(" ")
      .toLowerCase()
  }
  const selected = value ?? CHANNEL_AGENT_DEFAULT_MODEL
  const selectedModel = byId.get(selected)

  return (
    <Combobox<string>
      items={groups}
      value={selected}
      onValueChange={(modelId) => {
        if (!modelId) return
        onChange(modelId === CHANNEL_AGENT_DEFAULT_MODEL ? null : modelId)
      }}
      itemToStringLabel={nameOf}
      filter={(modelId: string, text) =>
        searchOf(modelId).includes(text.trim().toLowerCase())
      }
      inputValue={query}
      onInputValueChange={setQuery}
      onOpenChange={(open) => {
        if (!open) setQuery("")
      }}
    >
      <ComboboxPrimitive.Trigger
        id={id}
        disabled={disabled}
        className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-md border border-input bg-background ps-2.5 pe-2 text-sm shadow-xs outline-none transition-colors hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-64 data-popup-open:bg-accent/40 dark:bg-input/30"
      >
        {selectedModel && <ModelLogo model={selectedModel} />}
        <span className="min-w-0 truncate">{nameOf(selected)}</span>
        {value === null && <DefaultPill />}
        {selectedModel && (
          <PayerBadge
            keyProvider={selectedModel.keyProvider}
            className="ml-auto"
          />
        )}
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className={`${selectedModel ? "" : "ml-auto "}size-3.5 shrink-0 text-muted-foreground`}
          strokeWidth={2}
        />
      </ComboboxPrimitive.Trigger>
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner
          align="start"
          sideOffset={6}
          className="z-50"
        >
          <ComboboxPrimitive.Popup className="flex w-(--anchor-width) origin-(--transform-origin) flex-col overflow-hidden rounded-xl border bg-popover text-foreground shadow-lg/10 outline-none not-dark:bg-clip-padding">
            <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-3 py-2">
              <HugeiconsIcon
                icon={Search01Icon}
                className="size-3.5 shrink-0 text-muted-foreground"
                strokeWidth={2}
              />
              <ComboboxPrimitive.Input
                placeholder="Search models"
                className="h-6 w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
              />
            </div>
            <ComboboxPrimitive.Empty className="px-3 py-6 text-center text-[13px] text-muted-foreground empty:hidden">
              {query.trim() ? "No models match" : "Loading models…"}
            </ComboboxPrimitive.Empty>
            <ComboboxPrimitive.List
              ref={listRef}
              className="max-h-80 overflow-y-auto px-1 pb-1 empty:hidden"
            >
              {(group: PayerGroup) => (
                <ComboboxPrimitive.Group
                  key={group.value}
                  items={group.items}
                  className="not-first:mt-1 not-first:border-border/70 not-first:border-t"
                >
                  <ComboboxPrimitive.GroupLabel
                    render={
                      <PayerHeader
                        keyProvider={group.keyProvider}
                        count={group.items.length}
                      />
                    }
                  />
                  <ComboboxPrimitive.Collection>
                    {(modelId: string) => {
                      const model = byId.get(modelId)
                      return (
                        <ComboboxPrimitive.Item
                          key={modelId}
                          value={modelId}
                          className="group flex h-8 cursor-pointer select-none items-center gap-2 rounded-md px-2 text-[13px] outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                        >
                          <ModelLogo model={model} />
                          <span className="min-w-0 truncate">
                            {nameOf(modelId)}
                          </span>
                          {modelId === CHANNEL_AGENT_DEFAULT_MODEL && (
                            <DefaultPill />
                          )}
                          <span className="ml-auto flex shrink-0 items-center gap-2">
                            {model && !model.keyProvider && model.provider && (
                              <span className="text-muted-foreground/70 text-xs">
                                {vendorName(model.provider)}
                              </span>
                            )}
                            <HugeiconsIcon
                              icon={Tick02Icon}
                              className="size-3.5 shrink-0 opacity-0 group-data-selected:opacity-100"
                              strokeWidth={2}
                            />
                          </span>
                        </ComboboxPrimitive.Item>
                      )
                    }}
                  </ComboboxPrimitive.Collection>
                </ComboboxPrimitive.Group>
              )}
            </ComboboxPrimitive.List>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </Combobox>
  )
}
