import { authClient } from "@repo/auth/client"
import { Button } from "@repo/ui/components/button"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { Spinner } from "@repo/ui/components/spinner"
import {
  GITHUB_ALLOW_CARD_KEY,
  useAnswerGithubAccess,
  useConnectGithubAccount,
  usePersonalAccounts,
} from "@/hooks/use-personal-accounts"
import { useSettings } from "@/hooks/use-settings"
import type { Message } from "@/lib/api-types"

type Card = NonNullable<Message["embeds"][number]["githubAccess"]>

const CAN = [
  "Commit and push a session's own branch",
  "Open its pull request",
  "Comment on pull requests and issues",
]
const NEVER = [
  "Pushes to main or another shared branch",
  "Force-pushes or merges",
  "Sees your GitHub token",
]

// An agent asking a person to let agents act on GitHub as them (LOR-201).
// Only that person gets the buttons; everyone else sees that the agent is
// waiting on them. Allow folds it away: the person's "allowed" line takes
// its place and the agent goes on.
export function GithubAccessCard({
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
        {mine
          ? " You can allow it any time in Settings → Linked accounts."
          : ""}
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
          allow GitHub
        </span>
      </div>
    )
  }
  return <AskingCard card={card} messageId={messageId} />
}

function AskingCard({ card, messageId }: { card: Card; messageId: string }) {
  const accounts = usePersonalAccounts()
  const answer = useAnswerGithubAccess()
  const connect = useConnectGithubAccount()
  const { open: openSettings } = useSettings()
  const account = accounts.data?.github.account ?? null
  const login = account?.login ?? card.login
  const linked = accounts.data ? Boolean(account) : card.login !== null
  const available = accounts.data?.github.available ?? true
  const busy = answer.isPending || connect.isPending

  return (
    <div className="mt-1.5 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center gap-3 px-4 py-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground">
          <GitHubLogo className="size-5 text-background" />
        </span>
        <div className="min-w-0">
          <p className="font-medium text-sm">
            Let agents push and open pull requests as you?
          </p>
          <p className="text-muted-foreground text-xs">
            {login ? (
              <>
                As <span className="font-mono text-foreground">@{login}</span>{" "}
                on GitHub, only when you ask.
              </>
            ) : (
              "As you on GitHub, once your account is linked. Only when you ask."
            )}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-x-6 gap-y-3 border-border border-t px-4 py-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <p className="text-muted-foreground text-xs">An agent can</p>
          {CAN.map((line) => (
            <p key={line} className="text-[13px]">
              {line}
            </p>
          ))}
        </div>
        <div className="space-y-1.5">
          <p className="text-muted-foreground text-xs">It never</p>
          {NEVER.map((line) => (
            <p key={line} className="text-[13px] text-muted-foreground">
              {line}
            </p>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 border-border border-t px-4 py-2.5">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">
          {linked ? (
            <>
              You can turn this off any time in{" "}
              <button
                type="button"
                className="underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => openSettings("user", "linked-accounts")}
              >
                Settings
              </button>
              .
            </>
          ) : available ? (
            "GitHub isn't linked yet."
          ) : (
            "GitHub accounts aren't available on this server yet."
          )}
        </p>
        {busy && <Spinner className="size-4 text-muted-foreground" />}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => answer.mutate({ messageId, allow: false })}
        >
          Not now
        </Button>
        {linked ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => answer.mutate({ messageId, allow: true })}
          >
            Allow
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={busy || !available}
            onClick={() => {
              try {
                localStorage.setItem(GITHUB_ALLOW_CARD_KEY, messageId)
              } catch {}
              connect.mutate()
            }}
          >
            Connect and allow
          </Button>
        )}
      </div>
    </div>
  )
}
