import { authClient } from "@repo/auth/client"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { Spinner } from "@repo/ui/components/spinner"
import { cn } from "@repo/ui/lib/utils"
import {
  BUBBLE_CARD,
  CARD_ACTION,
  CARD_ACTION_QUIET,
} from "@/components/chat/message-bubble"
import {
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
  if (!mine) return <GithubAskWaiting name={firstName} />
  return <AskingCard card={card} messageId={messageId} />
}

// What everyone but the person asked sees under the agent's bubble.
export function GithubAskWaiting({ name }: { name: string }) {
  return (
    <div
      className={cn(
        BUBBLE_CARD,
        "flex w-fit max-w-full items-center gap-2.5 px-3.5 py-2.5 text-[13.5px] text-muted-foreground"
      )}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-amber-500"
      />
      <span>
        Waiting for <span className="font-medium text-foreground">{name}</span>{" "}
        to allow GitHub
      </span>
    </div>
  )
}

function AskingCard({ card, messageId }: { card: Card; messageId: string }) {
  const accounts = usePersonalAccounts()
  const answer = useAnswerGithubAccess()
  const connect = useConnectGithubAccount()
  const { open: openSettings } = useSettings()
  const account = accounts.data?.github.account ?? null
  return (
    <GithubAskCard
      login={account?.login ?? card.login}
      linked={accounts.data ? Boolean(account) : card.login !== null}
      available={accounts.data?.github.available ?? true}
      busy={answer.isPending || connect.isPending}
      onSettings={() => openSettings("user", "linked-accounts")}
      onAnswer={(allow) => answer.mutate({ messageId, allow })}
      onConnect={() => connect.mutate(messageId)}
    />
  )
}

// The ask as the person asked sees it: what an agent can do as them, what
// it never does, and the two answers.
export function GithubAskCard({
  login,
  linked,
  available,
  busy,
  onSettings,
  onAnswer,
  onConnect,
}: {
  login: string | null
  linked: boolean
  // GitHub accounts can be linked on this server.
  available: boolean
  busy: boolean
  onSettings: () => void
  onAnswer: (allow: boolean) => void
  onConnect: () => void
}) {
  return (
    <div className={cn(BUBBLE_CARD, "w-full overflow-hidden")}>
      <div className="flex items-center gap-3 px-3.5 py-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground">
          <GitHubLogo className="size-5 text-background" />
        </span>
        <div className="min-w-0">
          <p className="font-medium text-[14px] leading-5">
            Let agents push, open pull requests and comment as you?
          </p>
          <p className="text-[12.5px] text-muted-foreground leading-[18px]">
            {login ? (
              <>
                As <span className="font-mono text-foreground">@{login}</span>{" "}
                on GitHub, for work you ask for and the sessions started for
                you.
              </>
            ) : (
              "As you on GitHub, once your account is linked. For work you ask for and the sessions started for you."
            )}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-x-6 gap-y-3 border-border/70 border-t px-3.5 py-3.5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <p className="text-[12.5px] text-muted-foreground">An agent can</p>
          {CAN.map((line) => (
            <p key={line} className="text-[13.5px] leading-5">
              {line}
            </p>
          ))}
        </div>
        <div className="space-y-1.5">
          <p className="text-[12.5px] text-muted-foreground">It never</p>
          {NEVER.map((line) => (
            <p
              key={line}
              className="text-[13.5px] text-muted-foreground leading-5"
            >
              {line}
            </p>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 border-border/70 border-t py-2.5 pr-2.5 pl-3.5">
        <p className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">
          {linked ? (
            <>
              Turn it off any time in{" "}
              <button
                type="button"
                className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                onClick={onSettings}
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
        <button
          type="button"
          className={CARD_ACTION_QUIET}
          disabled={busy}
          onClick={() => onAnswer(false)}
        >
          Not now
        </button>
        {linked ? (
          <button
            type="button"
            className={CARD_ACTION}
            disabled={busy}
            onClick={() => onAnswer(true)}
          >
            Allow
          </button>
        ) : (
          <button
            type="button"
            className={CARD_ACTION}
            disabled={busy || !available}
            onClick={onConnect}
          >
            Connect and allow
          </button>
        )}
      </div>
    </div>
  )
}
