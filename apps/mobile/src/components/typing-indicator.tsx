import { LOR_USER_ID } from "@repo/db/constants"
import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated"
import { AgentCreature } from "@/components/agent-creature"
import { Avatar } from "@/components/ui/avatar"
import { useChannelAgent, useMessageAgent } from "@/hooks/use-channel-agent"

type TypingUser = {
  userId: string
  agentId?: string | null
  name: string
}

export type TypingPerson = TypingUser & {
  image: string | null
  avatarColor: string | null
}

const MAX_TYPING_LINES = 3
const DOT_DELAYS = [0, 200, 400]
const lineIn = FadeIn.duration(220)
const lineOut = FadeOut.duration(150)
const lineLayout = LinearTransition.duration(220)

function formatTypingText(users: TypingUser[]) {
  const first = users[0]
  const second = users[1]
  if (!first) return ""
  if (users.length === 1) return `${first.name} is typing`
  if (users.length === 2 && second)
    return `${first.name} and ${second.name} are typing`
  return `${first.name} and ${users.length - 1} others are typing`
}

function TypingDots() {
  const [count, setCount] = useState(1)

  useEffect(() => {
    const interval = setInterval(
      () => setCount((current) => (current % 3) + 1),
      350
    )
    return () => clearInterval(interval)
  }, [])

  return (
    <Text className="w-3 text-xs font-semibold text-muted">
      {".".repeat(count)}
    </Text>
  )
}

export function TypingIndicator({ users: typers }: { users: TypingUser[] }) {
  // The channel agent types under its own name, with its creature at work.
  const agent = useChannelAgent()
  const agentTyping =
    agent !== null && typers.some((user) => user.userId === LOR_USER_ID)
  const users = agent
    ? typers.map((user) =>
        // The server names the agent that is typing; an older one says Lor.
        user.userId === LOR_USER_ID && user.name === "Lor"
          ? { ...user, name: agent.name }
          : user
      )
    : typers
  if (users.length === 0) return null

  return (
    <Animated.View
      className="h-5 flex-row items-center gap-one px-four"
      entering={FadeIn.duration(150)}
      exiting={FadeOut.duration(150)}
    >
      {agentTyping && agent ? (
        <AgentCreature creature={agent.creature} size={20} state="working" />
      ) : null}
      <Text
        accessibilityLiveRegion="polite"
        className="shrink text-xs text-muted"
        numberOfLines={1}
      >
        {formatTypingText(users)}
      </Text>
      <TypingDots />
    </Animated.View>
  )
}

// Session typing lines: each typer gets a line shaped like a reply, their
// avatar in the gutter and dots where their text will go, right above the
// composer. Mirrors web's DocumentTypingIndicator.
export function DocumentTypingIndicator({
  people,
}: {
  people: TypingPerson[]
}) {
  return (
    <View
      accessibilityLabel={
        people.length > 0 ? formatTypingText(people) : undefined
      }
      accessibilityLiveRegion="polite"
      accessible={people.length > 0}
    >
      {people.slice(0, MAX_TYPING_LINES).map((person) => (
        <Animated.View
          className="flex-row items-center gap-three px-four pb-two"
          entering={lineIn}
          exiting={lineOut}
          key={`${person.userId}:${person.agentId ?? ""}`}
          layout={lineLayout}
        >
          <TypingFace person={person} />
          <View className="h-6 flex-row items-center gap-one">
            {DOT_DELAYS.map((delay) => (
              <BouncingDot delay={delay} key={delay} />
            ))}
          </View>
        </Animated.View>
      ))}
    </View>
  )
}

// An agent types as Lor's user with its own id: its face, not Lor's picture.
function TypingFace({ person }: { person: TypingPerson }) {
  const found = useMessageAgent(person.agentId)
  const agent = person.agentId ? found : null
  if (agent) {
    return (
      <View className="size-7 items-center justify-center">
        <AgentCreature creature={agent.creature} size={32} state="working" />
      </View>
    )
  }
  return (
    <Avatar
      avatarColor={person.avatarColor}
      className="size-7"
      image={person.image}
      name={person.name}
      size="xs"
    />
  )
}

function BouncingDot({ delay }: { delay: number }) {
  const progress = useSharedValue(0)
  useEffect(() => {
    progress.value = withDelay(
      delay,
      withRepeat(
        withTiming(1, { duration: 500, easing: Easing.inOut(Easing.ease) }),
        -1,
        true
      )
    )
    return () => cancelAnimation(progress)
  }, [delay, progress])
  const style = useAnimatedStyle(() => ({
    opacity: 0.35 + progress.value * 0.65,
    transform: [{ translateY: -2 * progress.value }],
  }))
  return (
    <Animated.View className="size-1.5 rounded-full bg-muted" style={style} />
  )
}
