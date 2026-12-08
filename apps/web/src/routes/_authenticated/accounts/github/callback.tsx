import { authClient } from "@repo/auth/client"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { Spinner } from "@repo/ui/components/spinner"
import { toast } from "@repo/ui/components/toast"
import { useQueryClient } from "@tanstack/react-query"
import { createFileRoute, useRouter } from "@tanstack/react-router"
import { useEffect, useRef } from "react"
import {
  answerGithubAccess,
  GITHUB_CONNECT_RETURN_KEY,
  personalAccountsKey,
  takeGithubAllowCard,
} from "@/hooks/use-personal-accounts"
import { apiClient } from "@/lib/api-client"
import { continueGithubConnect } from "@/lib/github-connect"

type CallbackSearch = {
  code?: string
  state?: string
  error?: string
}

// GitHub redirects here after a person authorizes the GitHub App for their
// own account (?code=…&state=…, or ?error=… on denial). The API verifies the
// state was minted for this user, then stores the tokens.
export const Route = createFileRoute(
  "/_authenticated/accounts/github/callback"
)({
  component: GithubAccountCallback,
  validateSearch: (search: Record<string, unknown>): CallbackSearch => ({
    code: typeof search.code === "string" ? search.code : undefined,
    state: typeof search.state === "string" ? search.state : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
  }),
})

function GithubAccountCallback() {
  const { code, state, error } = Route.useSearch()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { refetch: refreshSession } = authClient.useSession()
  const ranRef = useRef(false)

  useEffect(() => {
    if (ranRef.current) return
    ranRef.current = true

    void (async () => {
      let back: string | null = null
      try {
        back = localStorage.getItem(GITHUB_CONNECT_RETURN_KEY)
        localStorage.removeItem(GITHUB_CONNECT_RETURN_KEY)
      } catch {}
      // "Connect and allow" on an agent's card (LOR-201).
      const allowCard = takeGithubAllowCard(state)
      if (error || !code || !state) {
        toast.error(
          error ? "GitHub connection cancelled" : "Missing GitHub authorization"
        )
      } else {
        const connected = await apiClient.v1["personal-accounts"].github.connect
          .$post({ json: { code, state } })
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null)
        // Connecting a workspace's GitHub links the account first; go on to
        // the App install.
        const workspaceSlug = connected?.continueToWorkspaceSlug
        if (workspaceSlug) {
          const continued = await continueGithubConnect(workspaceSlug)
            .then(() => true)
            .catch((err: unknown) => {
              toast.error(
                err instanceof Error ? err.message : "Couldn't connect GitHub"
              )
              return false
            })
          if (continued) return
        } else if (connected && allowCard) {
          // Only "allowed" is a yes: the card may have been declined since.
          const state = await answerGithubAccess(allowCard, true)
            .then((answer) => answer.state)
            .catch(() => null)
          if (state === "allowed") {
            toast.success("GitHub connected, and agents can go ahead")
          } else if (state === "declined") {
            toast.success("GitHub connected. The card was already declined.")
          } else {
            toast.error("GitHub connected. Allow it from the card in the chat.")
          }
        } else {
          toast[connected ? "success" : "error"](
            connected ? "GitHub connected" : "Couldn't connect GitHub"
          )
        }
        if (connected) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
            refreshSession({ query: { disableCookieCache: true } }),
          ])
        }
      }
      router.history.replace(back ?? "/")
    })()
  }, [code, state, error, router, queryClient, refreshSession])

  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center gap-4">
      <GitHubLogo className="size-10 text-foreground" />
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        Connecting GitHub…
      </div>
    </div>
  )
}
