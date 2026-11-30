import { AnthropicLogo } from "@repo/ui/components/logos/anthropic"
import { GoogleLogo } from "@repo/ui/components/logos/google"
import { OpenAILogo } from "@repo/ui/components/logos/openai"
import { cn } from "@repo/ui/lib/utils"
import {
  type KeyProvider,
  modelPayerLabel,
  sessionPayerLabel,
} from "@repo/utils/inference"
import type { ComponentType } from "react"
import { HarnessLogo } from "@/components/session/harness-logo"
import type { SessionHarness } from "@/components/session/harness-picker"
import { AiProviderLogo } from "@/components/workspace/ai-provider-meta"

// Shared looks for model pickers (LOR-182): who pays for a model (a
// workspace AI provider key or Lor credits) and which vendor made it.

export function PayerLogo({
  keyProvider,
  className,
}: {
  keyProvider: KeyProvider | null
  className?: string
}) {
  if (keyProvider)
    return (
      <AiProviderLogo
        provider={keyProvider}
        className={cn("size-3.5", className)}
      />
    )
  // Lor credits are the team's shared pool: the huddle, not the one guy who
  // stands for Lor's own agent (HarnessLogo). Drawn a notch larger than its
  // box: three of them at a provider logo's size read as a smudge.
  return (
    <img
      src="/lor-huddle.svg"
      alt=""
      className={cn("size-3.5 shrink-0 scale-125 object-contain", className)}
    />
  )
}

const PAYER_CAPTION = {
  key: "Billed to your account",
  lor: "Uses your Lor balance",
}

// A picker section's header: the payer's logo and name, and what it costs
// the team. Sticky, so it stays in view down a long list. `harness`: a
// coding agent's picker, where no key means the person's own plan; its
// label says whose money it is ("Your Claude plan", "Team AWS Bedrock"),
// so it takes no caption in that narrow list.
export function PayerHeader({
  keyProvider,
  harness = "pi",
  count,
}: {
  keyProvider: KeyProvider | null
  harness?: SessionHarness
  count?: number
}) {
  const coding = harness !== "pi"
  return (
    <div className="sticky top-0 z-10 flex items-center gap-2 bg-popover px-2 pt-2 pb-1.5">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background">
        {coding && !keyProvider ? (
          <HarnessLogo harness={harness} className="size-3" />
        ) : (
          <PayerLogo keyProvider={keyProvider} className="size-3" />
        )}
      </span>
      <span className="min-w-0 truncate font-medium text-foreground text-xs">
        {sessionPayerLabel(harness, keyProvider)}
      </span>
      {!coding && (
        <span className="min-w-0 truncate text-muted-foreground text-xs">
          {keyProvider ? PAYER_CAPTION.key : PAYER_CAPTION.lor}
        </span>
      )}
      {count !== undefined && (
        <span className="ml-auto shrink-0 text-muted-foreground/70 text-xs tabular-nums">
          {count}
        </span>
      )}
    </div>
  )
}

// The payer on a closed picker: never ambiguous whether the pick burns Lor
// credits or runs on the team's own key.
export function PayerBadge({
  keyProvider,
  className,
}: {
  keyProvider: KeyProvider | null
  className?: string
}) {
  return (
    <span
      className={cn(
        "flex h-5 shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-2 font-medium text-[11px] text-muted-foreground",
        className
      )}
    >
      <PayerLogo keyProvider={keyProvider} className="size-3" />
      {modelPayerLabel(keyProvider)}
    </span>
  )
}

const VENDOR_NAMES: Record<string, string> = {
  alibaba: "Alibaba",
  amazon: "Amazon",
  anthropic: "Anthropic",
  cohere: "Cohere",
  deepseek: "DeepSeek",
  google: "Google",
  meta: "Meta",
  minimax: "MiniMax",
  mistral: "Mistral",
  moonshotai: "Moonshot AI",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  zai: "Z.ai",
}

const VENDOR_LOGOS: Record<string, ComponentType<{ className?: string }>> = {
  anthropic: AnthropicLogo,
  google: GoogleLogo,
  openai: OpenAILogo,
}

// A Lor-credit model's maker, from its id's prefix ("anthropic/…").
export const vendorName = (vendor: string) =>
  VENDOR_NAMES[vendor] ?? vendor.charAt(0).toUpperCase() + vendor.slice(1)

// The vendor's logo, or its initial when Lor has no logo for it, so every
// row in a long list lines up.
export function VendorLogo({
  vendor,
  className,
}: {
  vendor: string | null
  className?: string
}) {
  const Logo = vendor ? VENDOR_LOGOS[vendor] : undefined
  if (Logo)
    return (
      <span aria-hidden="true" className="flex shrink-0">
        <Logo className={cn("size-3.5", className)} />
      </span>
    )
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center rounded-[4px] bg-muted font-medium text-[9px] text-muted-foreground uppercase leading-none",
        className
      )}
    >
      {vendor?.charAt(0) ?? "·"}
    </span>
  )
}
