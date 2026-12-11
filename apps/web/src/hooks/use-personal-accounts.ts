import type { InferResponseType } from "@repo/api-client"
import { authClient } from "@repo/auth/client"
import { toast } from "@repo/ui/components/toast"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect } from "react"
import { agentModelsKey } from "@/hooks/use-agent-models"
import { apiClient } from "@/lib/api-client"
import { openExternal } from "@/lib/open-external"

// The person's own accounts (GitHub, a Claude subscription, a ChatGPT plan),
// never shared with the workspace (reference/planned/code-sessions-runbook.md,
// chunks 4, 7 and 8f).

export const personalAccountsKey = ["personal-accounts"] as const

// Where the GitHub callback page goes back to. Unset in the desktop app's
// flow, which finishes in the system browser; the app refetches on focus.
export const GITHUB_CONNECT_RETURN_KEY = "lor:github-connect-return"

export function usePersonalAccounts() {
  const { data: session, refetch: refreshSession } = authClient.useSession()
  const accounts = useQuery({
    queryKey: personalAccountsKey,
    queryFn: async () => {
      const res = await apiClient.v1["personal-accounts"].$get()
      if (!res.ok) throw new Error("Failed to load your accounts")
      return res.json()
    },
  })
  useEffect(() => {
    if (!accounts.data?.github.account?.avatarUrl || session?.user.image) return
    // Covers existing connections and returning to desktop after browser OAuth.
    void refreshSession({ query: { disableCookieCache: true } })
  }, [
    accounts.dataUpdatedAt,
    accounts.data,
    session?.user.image,
    refreshSession,
  ])
  return accounts
}

// `allowCard` is the agent's card "Connect and allow" was pressed on: it is
// kept with this link attempt's OAuth state, so only this attempt's return
// allows it. A plain link forgets any card an abandoned attempt left behind.
export function useConnectGithubAccount() {
  return useMutation({
    mutationFn: async (allowCard?: string) => {
      const res =
        await apiClient.v1["personal-accounts"].github["connect-url"].$post()
      if (!res.ok) throw new Error("Couldn't start connecting GitHub")
      const { url } = await res.json()
      return { url, allowCard }
    },
    onSuccess: ({ url, allowCard }) => {
      try {
        localStorage.setItem(
          GITHUB_CONNECT_RETURN_KEY,
          window.location.pathname + window.location.search
        )
        const state = new URL(url).searchParams.get("state")
        if (allowCard && state) {
          const kept = readAllowCards()
          kept[state] = { messageId: allowCard, at: Date.now() }
          localStorage.setItem(GITHUB_ALLOW_CARD_KEY, JSON.stringify(kept))
        }
      } catch {}
      openExternal(url)
    },
    onError: (err) => toast.error(err.message),
  })
}

// The token `claude setup-token` printed; the server checks it with
// Anthropic before storing it, so its message is the reason to show.
// With `accountId`, the token replaces that account's token in place.
export function useConnectClaudeAccount(workspaceSlug?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      token,
      label,
      accountId,
    }: {
      token: string
      label: string
      accountId?: string
    }) => {
      const workspaceAccounts =
        apiClient.v1.workspaces[":workspaceSlug"]["ai-accounts"].accounts
      const res = accountId
        ? workspaceSlug
          ? await workspaceAccounts.claude[":accountId"].$put({
              param: { workspaceSlug, accountId },
              json: { credential: token },
            })
          : await apiClient.v1["personal-accounts"].claude[":accountId"].$put({
              param: { accountId },
              json: { token },
            })
        : workspaceSlug
          ? await workspaceAccounts[":provider"].$post({
              param: { workspaceSlug, provider: "claude" },
              json: { credential: token, label },
            })
          : await apiClient.v1["personal-accounts"].claude.$post({
              json: { token, label },
            })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string
        } | null
        throw new Error(body?.message ?? "Couldn't connect Claude")
      }
      return res.json()
    },
    // A new token clears the Claude Code models the last one reported.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
        queryClient.invalidateQueries({ queryKey: ["ai-accounts"] }),
        queryClient.invalidateQueries({
          queryKey: agentModelsKey("claude_code"),
        }),
      ]),
  })
}

export function useDisconnectClaudeAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (accountId: string) => {
      const res = await apiClient.v1["personal-accounts"].claude.$delete({
        query: { accountId },
      })
      if (!res.ok) throw new Error("Couldn't disconnect Claude")
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
        queryClient.invalidateQueries({ queryKey: ["ai-accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["agent-models"] }),
      ]),
    onError: (err) => toast.error(err.message),
  })
}

// The auth.json `codex login` saved; the server refreshes it with OpenAI
// before storing it, so its message is the reason to show.
export function useConnectChatgptAccount(workspaceSlug?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      authJson,
      label,
    }: {
      authJson: string
      label: string
    }) => {
      const res = workspaceSlug
        ? await apiClient.v1.workspaces[":workspaceSlug"][
            "ai-accounts"
          ].accounts[":provider"].$post({
            param: { workspaceSlug, provider: "chatgpt" },
            json: { credential: authJson, label },
          })
        : await apiClient.v1["personal-accounts"].chatgpt.$post({
            json: { authJson, label },
          })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string
        } | null
        throw new Error(body?.message ?? "Couldn't connect ChatGPT")
      }
      return res.json()
    },
    // A new sign-in clears the Codex models the last one reported.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
        queryClient.invalidateQueries({ queryKey: ["ai-accounts"] }),
        queryClient.invalidateQueries({ queryKey: agentModelsKey("codex") }),
      ]),
  })
}

export function useDisconnectChatgptAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (accountId: string) => {
      const res = await apiClient.v1["personal-accounts"].chatgpt.$delete({
        query: { accountId },
      })
      if (!res.ok) throw new Error("Couldn't disconnect ChatGPT")
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
        queryClient.invalidateQueries({ queryKey: ["ai-accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["agent-models"] }),
      ]),
    onError: (err) => toast.error(err.message),
  })
}

export function useDisconnectGithubAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const res = await apiClient.v1["personal-accounts"].github.$delete()
      if (!res.ok) throw new Error("Couldn't disconnect GitHub")
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
        queryClient.invalidateQueries({ queryKey: ["ai-accounts"] }),
        queryClient.invalidateQueries({ queryKey: ["agent-models"] }),
      ]),
    onError: (err) => toast.error(err.message),
  })
}

type PersonalAccounts = InferResponseType<
  (typeof apiClient.v1)["personal-accounts"]["$get"],
  200
>

// Lets agents act on GitHub as the person (LOR-201). The switch moves at
// once; a failure puts it back.
export function useSetGithubAgentAccess() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (agentAccess: boolean) => {
      const res = await apiClient.v1["personal-accounts"].github.$patch({
        json: { agentAccess },
      })
      if (!res.ok) throw new Error("Couldn't save that")
      return res.json()
    },
    onMutate: async (agentAccess) => {
      await queryClient.cancelQueries({ queryKey: personalAccountsKey })
      const previous =
        queryClient.getQueryData<PersonalAccounts>(personalAccountsKey)
      if (previous?.github.account) {
        queryClient.setQueryData<PersonalAccounts>(personalAccountsKey, {
          ...previous,
          github: {
            ...previous.github,
            account: { ...previous.github.account, agentAccess },
          },
        })
      }
      return { previous }
    },
    onError: (err, _agentAccess, context) => {
      if (context?.previous) {
        queryClient.setQueryData(personalAccountsKey, context.previous)
      }
      toast.error(err.message)
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
  })
}

// The card an agent posted asking to act on GitHub as you (LOR-201), kept
// across the GitHub link so "Connect and allow" allows it when linking ends.
export const GITHUB_ALLOW_CARD_KEY = "lor:github-allow-card"

// The card to allow on return from GitHub, when this return is the link
// attempt "Connect and allow" started (its OAuth state matches).
// Kept by the OAuth state of each attempt, so the return from one attempt
// never takes another's. An hour is longer than any sign-in at GitHub.
const ALLOW_CARD_FOR_MS = 60 * 60_000

function readAllowCards(): Record<string, { messageId: string; at: number }> {
  try {
    const raw = JSON.parse(localStorage.getItem(GITHUB_ALLOW_CARD_KEY) ?? "{}")
    const kept: Record<string, { messageId: string; at: number }> = {}
    if (raw && typeof raw === "object") {
      for (const [state, entry] of Object.entries(raw)) {
        const value = entry as { messageId?: unknown; at?: unknown }
        if (
          typeof value?.messageId === "string" &&
          typeof value.at === "number" &&
          value.at > Date.now() - ALLOW_CARD_FOR_MS
        ) {
          kept[state] = { messageId: value.messageId, at: value.at }
        }
      }
    }
    return kept
  } catch {
    return {}
  }
}

export function takeGithubAllowCard(state: string | undefined): string | null {
  try {
    if (typeof state !== "string") return null
    const kept = readAllowCards()
    const mine = kept[state]
    delete kept[state]
    localStorage.setItem(GITHUB_ALLOW_CARD_KEY, JSON.stringify(kept))
    return mine?.messageId ?? null
  } catch {
    return null
  }
}

export async function answerGithubAccess(messageId: string, allow: boolean) {
  const res = await apiClient.v1["personal-accounts"].github[
    "agent-access"
  ].answer.$post({ json: { messageId, allow } })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string
    } | null
    throw new Error(body?.message ?? "Couldn't save that")
  }
  return res.json()
}

export function useAnswerGithubAccess() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ messageId, allow }: { messageId: string; allow: boolean }) =>
      answerGithubAccess(messageId, allow),
    onError: (err) => toast.error(err.message),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: personalAccountsKey }),
        queryClient.invalidateQueries({ queryKey: githubAgentActivityKey }),
      ]),
  })
}

// Allow or Not now on an agent's plan access card (Embed.planAccess,
// decision 62). The card itself changes with the chat's embeds broadcast.
export function useAnswerPlanAccess() {
  return useMutation({
    mutationFn: async (json: {
      messageId: string
      allow: boolean
      provider?: "claude" | "chatgpt"
    }) => {
      const res = await apiClient.v1["personal-accounts"][
        "plan-access"
      ].answer.$post({ json })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          message?: string
        } | null
        throw new Error(body?.message ?? "Couldn't save that")
      }
      return res.json()
    },
    onError: (err) => toast.error(err.message),
  })
}

export const githubAgentActivityKey = ["github-agent-activity"] as const

// What agents did on GitHub as you, for Settings → Linked accounts.
export function useGithubAgentActivity(enabled: boolean) {
  return useQuery({
    queryKey: githubAgentActivityKey,
    queryFn: async () => {
      const res =
        await apiClient.v1["personal-accounts"].github["agent-activity"].$get()
      if (!res.ok) throw new Error("Couldn't load what agents did")
      return res.json()
    },
    enabled,
  })
}
