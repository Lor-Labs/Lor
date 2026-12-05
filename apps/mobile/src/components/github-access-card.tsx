import { useState } from "react"
import { Alert, Text, View } from "react-native"
import { Button } from "@/components/ui/button"
import { api, responseMessage } from "@/lib/api"
import type { Message } from "@/lib/api-types"
import { authClient } from "@/lib/auth-client"

type Card = NonNullable<Message["embeds"][number]["githubAccess"]>

// An agent asking a person to let agents act on GitHub as them (LOR-201).
// Only that person gets the buttons; the others see the agent waiting on
// them. Allow folds it away: the person's "allowed" line takes its place.
// Linking GitHub happens in Lor on the web or desktop.
export function GithubAccessCard({
  card,
  messageId,
}: {
  card: Card
  messageId: string
}) {
  const { data: session } = authClient.useSession()
  const [busy, setBusy] = useState(false)
  const mine = session?.user.id === card.userId
  const firstName = card.name.split(" ")[0] || card.name

  if (card.state === "allowed") return null
  if (card.state === "declined") {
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
          allow GitHub
        </Text>
      </View>
    )
  }
  const answer = async (allow: boolean) => {
    setBusy(true)
    try {
      const res = await api.v1["personal-accounts"].github[
        "agent-access"
      ].answer.$post({ json: { messageId, allow } })
      if (!res.ok)
        throw new Error(await responseMessage(res, "Couldn't save that"))
    } catch (err) {
      Alert.alert(
        "GitHub",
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
          Let agents push and open pull requests as you?
        </Text>
        <Text className="text-[13px] leading-[18px] text-muted">
          {card.login
            ? `As @${card.login} on GitHub, only when you ask. An agent commits and pushes a session's own branch, opens its pull request and comments. It never pushes to main, force-pushes or merges.`
            : "Your GitHub account isn't linked yet. Link it in Lor on the web or desktop, under Settings → Linked accounts, then allow it here."}
        </Text>
      </View>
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
          isDisabled={busy || !card.login}
          onPress={() => void answer(true)}
          size="sm"
        >
          <Button.Label>Allow</Button.Label>
        </Button>
      </View>
    </View>
  )
}
