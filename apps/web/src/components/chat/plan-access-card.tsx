import { Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import { Button } from "@repo/ui/components/button"
import { AnthropicLogo } from "@repo/ui/components/logos/anthropic"
import { OpenAILogo } from "@repo/ui/components/logos/openai"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import { useState } from "react"
import { useAnswerPlanAccess } from "@/hooks/use-personal-accounts"

// The card as clients read it. The API declares it untyped (its message
// schema is at the size the compiler will write out), so it is checked here.
export type PlanAccess = {
  userId: string
  name: string
  agentName: string
  providers: ("claude" | "chatgpt")[]
  state: "asking" | "allowed" | "declined"
}
type Provider = PlanAccess["providers"][number]

export function isPlanAccess(value: unknown): value is PlanAccess {
  if (!value || typeof value !== "object") return false
  const card = value as Partial<PlanAccess>
  return (
    typeof card.userId === "string" &&
    typeof card.name === "string" &&
    typeof card.agentName === "string" &&
    Array.isArray(card.providers) &&
    typeof card.state === "string"
  )
}
type Card = PlanAccess

const PLANS: Record<Provider, { name: string; Logo: typeof AnthropicLogo }> = {
  claude: { name: "Claude Code", Logo: AnthropicLogo },
  chatgpt: { name: "Codex", Logo: OpenAILogo },
}

// An agent asking a person to let it run code sessions on their own Claude
// Code or Codex plan (decision 62). Only that person gets the buttons;
// everyone else sees that the agent is waiting on them. Allow is remembered
// for that agent and folds the card away: the person's "allowed" line takes
// its place and the agent starts the session.
export function PlanAccessCard({
  card,
  messageId,
}: {
  card: Card
  messageId: string
}) {
  const { data: auth } = authClient.useSession()
  const mine = auth?.user.id === card.userId
  const firstName = card.name.split(" ")[0] || card.name

  if (card.state === "allowed") return null
  if (card.state === "declined") {
    return (
      <p className="mt-1 text-muted-foreground text-xs">
        {mine ? "You" : firstName} said not now.
        {mine ? ` Ask ${card.agentName} again to be asked again.` : ""}
      </p>
    )
  }
  if (!mine) {
    return (
      <div className="mt-1 flex w-full max-w-xl items-center gap-2.5 rounded-xl border border-border bg-card px-4 py-3 text-muted-foreground text-sm">
        <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
        <span>
          Waiting for{" "}
          <span className="font-medium text-foreground">{firstName}</span> to
          allow their plan
        </span>
      </div>
    )
  }
  return <AskingCard card={card} messageId={messageId} />
}

function AskingCard({ card, messageId }: { card: Card; messageId: string }) {
  const answer = useAnswerPlanAccess()
  const [picked, setPicked] = useState<Provider | undefined>(card.providers[0])
  const busy = answer.isPending

  return (
    <div className="mt-1.5 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card">
      <div className="px-4 py-3.5">
        <p className="font-medium text-sm">
          Let {card.agentName} run code sessions on your plan?
        </p>
        <p className="text-muted-foreground text-xs">
          For the code sessions you ask {card.agentName} for. You're asked once:
          it's remembered for {card.agentName}, and other agents ask for
          themselves.
        </p>
      </div>
      <div className="flex flex-col gap-1.5 border-border border-t px-4 py-3">
        {card.providers.map((provider) => {
          const { name, Logo } = PLANS[provider]
          const selected = picked === provider
          return (
            <button
              key={provider}
              type="button"
              aria-pressed={selected}
              disabled={busy}
              onClick={() => setPicked(provider)}
              className={cn(
                "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors",
                selected
                  ? "border-foreground/30 bg-muted/60"
                  : "border-border hover:bg-muted/40"
              )}
            >
              <Logo className="size-4 shrink-0" />
              <span className="min-w-0 flex-1">Use my {name} plan</span>
              <span
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full border",
                  selected
                    ? "border-foreground bg-foreground text-background"
                    : "border-border"
                )}
              >
                {selected && (
                  <HugeiconsIcon icon={Tick02Icon} size={11} strokeWidth={3} />
                )}
              </span>
            </button>
          )
        })}
      </div>
      <div className="flex items-center justify-end gap-2 border-border border-t px-4 py-2.5">
        {busy && <Spinner className="size-4 text-muted-foreground" />}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => answer.mutate({ messageId, allow: false })}
        >
          Not now
        </Button>
        <Button
          size="sm"
          disabled={busy || !picked}
          onClick={() =>
            answer.mutate({ messageId, allow: true, provider: picked })
          }
        >
          Allow
        </Button>
      </div>
    </div>
  )
}
