import { LOR_USER_ID } from "@repo/db/constants"
import type { AgentWork } from "@repo/realtime-types"
import { useEffect } from "react"
import { View } from "react-native"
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
  // What an agent's turn is doing, which its face acts out here.
  work?: AgentWork | null
  steps?: number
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

function formatTypingText(users: { name: string }[]) {
  const first = users[0]
  const second = users[1]
  if (!first) return ""
  if (users.length === 1) return `${first.name} is typing`
  if (users.length === 2 && second)
    return `${first.name} and ${second.name} are typing`
  return `${first.name} and ${users.length - 1} others are typing`
}

// Who is typing, as a chat's or thread's header line says it. The agent
// types under its own name; an older server says Lor.
export function useTypingLine(typers: TypingUser[]) {
  const agent = useChannelAgent()
  if (typers.length === 0) return null
  const users = agent
    ? typers.map((user) =>
        user.userId === LOR_USER_ID && user.name === "Lor"
          ? { ...user, name: agent.name }
          : user
      )
    : typers
  return `${formatTypingText(users)}…`
}

// Session typing lines: each typer gets a line shaped like a reply, their
// avatar in the gutter and dots where their text will go, right above the
// composer. Mirrors web's DocumentTypingIndicator.
export function DocumentTypingIndicator({
  people,
}: {
  people: TypingPerson[]
}) {
  const performer = people
    .slice(0, MAX_TYPING_LINES)
    .findIndex((person) => Boolean(person.agentId))
  return (
    <View
      accessibilityLabel={
        people.length > 0 ? formatTypingText(people) : undefined
      }
      accessibilityLiveRegion="polite"
      accessible={people.length > 0}
    >
      {people.slice(0, MAX_TYPING_LINES).map((person, index) => (
        <Animated.View
          className="flex-row items-center gap-three px-four pb-two"
          entering={lineIn}
          exiting={lineOut}
          key={`${person.userId}:${person.agentId ?? ""}`}
          layout={lineLayout}
        >
          {/* One face performs: the first agent's, not a person's row. */}
          <TypingFace perform={index === performer} person={person} />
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
function TypingFace({
  person,
  perform,
}: {
  person: TypingPerson
  perform: boolean
}) {
  const found = useMessageAgent(person.agentId)
  const agent = person.agentId ? found : null
  if (agent) {
    return (
      <View className="size-7 items-center justify-center">
        <AgentCreature
          creature={agent.creature}
          perform={perform}
          size={32}
          state="working"
          steps={person.steps}
          work={person.work}
        />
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
