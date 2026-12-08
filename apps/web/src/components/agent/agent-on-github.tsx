import { GitHubLogo } from "@repo/ui/components/logos/github"
import { cn } from "@repo/ui/lib/utils"
import { AgentAvatar } from "@/components/agent/agent-avatar"

// Lor's little guy with a GitHub badge: an agent, on GitHub. Lit when the
// switch beside it is on. `surface`: what it sits on, for the badge's ring.
export function AgentOnGithub({
  on,
  surface = "card",
}: {
  on: boolean
  surface?: "card" | "muted"
}) {
  return (
    <span className="relative size-9 shrink-0">
      <span
        className={cn(
          "flex size-9 items-center justify-center rounded-full border transition-[filter,opacity] duration-300",
          on
            ? "border-primary/35 bg-primary/12"
            : cn(
                "border-transparent opacity-70 grayscale",
                surface === "muted" ? "bg-foreground/8" : "bg-muted"
              )
        )}
      >
        <AgentAvatar creature="lor" size={22} />
      </span>
      <span
        className={cn(
          "absolute -right-0.5 -bottom-0.5 flex size-4.5 items-center justify-center rounded-full ring-2",
          // The settings surface is muted at 60% over the page in dark.
          surface === "muted"
            ? "ring-muted dark:ring-[color-mix(in_srgb,var(--muted)_60%,var(--background))]"
            : "ring-card",
          on ? "bg-foreground" : "bg-muted-foreground"
        )}
      >
        <GitHubLogo className="size-2.5 text-background" />
      </span>
    </span>
  )
}
