import { useState } from "react"
import { Alert, Pressable, Text, View } from "react-native"
import { Button } from "@/components/ui/button"
import { api, responseMessage } from "@/lib/api"
import { authClient } from "@/lib/auth-client"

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

const PLAN_NAMES: Record<Provider, string> = {
  claude: "Claude Code",
  chatgpt: "Codex",
}

// An agent asking a person to let it run code sessions on their own Claude
// Code or Codex plan (decision 62). Only that person gets the buttons; the
// others see the agent waiting on them. Allow is remembered for that agent
// and folds the card away: the person's "allowed" line takes its place.
export function PlanAccessCard({
  card,
  messageId,
}: {
  card: Card
  messageId: string
}) {
  const { data: session } = authClient.useSession()
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<Provider | undefined>(card.providers[0])
  // The answer the server gave, shown at once.
  const [answered, setAnswered] = useState<Card["state"] | null>(null)
  const state = answered ?? card.state
  const mine = session?.user.id === card.userId
  const firstName = card.name.split(" ")[0] || card.name

  if (state === "allowed") return null
  if (state === "declined") {
    return (
      <Text className="mt-one text-xs text-muted">
        {mine ? "You" : firstName} said not now.
      </Text>
    )
  }
  if (!mine) {
    return (
      <View className="mt-one max-w-[480px] flex-row items-center gap-two rounded-lor-sm border border-border bg-surface-secondary px-three py-three">
        <View className="size-1.5 rounded-full bg-amber-500" />
        <Text className="text-sm text-muted">
          Waiting for{" "}
          <Text className="font-semibold text-foreground">{firstName}</Text> to
          allow their plan
        </Text>
      </View>
    )
  }
  const answer = async (allow: boolean) => {
    setBusy(true)
    try {
      const res = await api.v1["personal-accounts"]["plan-access"].answer.$post(
        {
          json: {
            messageId,
            allow,
            ...(allow && picked ? { provider: picked } : {}),
          },
        }
      )
      if (!res.ok)
        throw new Error(await responseMessage(res, "Couldn't save that"))
      const body = (await res.json().catch(() => null)) as {
        state?: Card["state"]
      } | null
      if (body?.state) setAnswered(body.state)
    } catch (err) {
      Alert.alert(
        "Your plan",
        err instanceof Error ? err.message : "Couldn't save that"
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <View className="mt-one max-w-[480px] overflow-hidden rounded-lor-sm border border-border bg-surface-secondary">
      <View className="gap-one p-three">
        <Text className="text-sm font-semibold text-foreground">
          Let {card.agentName} run code sessions on your plan?
        </Text>
        <Text className="text-[13px] leading-[18px] text-muted">
          For the code sessions you ask {card.agentName} for. You're asked once:
          it's remembered for {card.agentName}, and other agents ask for
          themselves.
        </Text>
      </View>
      {card.providers.length > 1 && (
        <View className="gap-one border-t border-border px-three py-two">
          {card.providers.map((provider) => (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: picked === provider }}
              className="flex-row items-center gap-two py-one"
              disabled={busy}
              key={provider}
              onPress={() => setPicked(provider)}
            >
              <View
                className={`size-4 items-center justify-center rounded-full border ${picked === provider ? "border-foreground" : "border-border"}`}
              >
                {picked === provider && (
                  <View className="size-2 rounded-full bg-foreground" />
                )}
              </View>
              <Text className="text-[13px] text-foreground">
                Use my {PLAN_NAMES[provider]} plan
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      <View className="flex-row justify-end gap-two border-t border-border px-three py-two">
        <Button
          isDisabled={busy}
          onPress={() => void answer(false)}
          size="sm"
          variant="outline"
        >
          <Button.Label>Not now</Button.Label>
        </Button>
        <Button
          isDisabled={busy || !picked}
          onPress={() => void answer(true)}
          size="sm"
        >
          <Button.Label>Allow</Button.Label>
        </Button>
      </View>
    </View>
  )
}
