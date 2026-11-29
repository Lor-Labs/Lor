import AlertCircleIcon from "@hugeicons/core-free-icons/AlertCircleIcon"
import ArrowLeft01Icon from "@hugeicons/core-free-icons/ArrowLeft01Icon"
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { useParticipants } from "@livekit/react-native"
import type { VoiceRequestState } from "@repo/realtime-types/events"
import { isActiveVoiceRequest } from "@repo/realtime-types/voice-requests"
import { useQueryClient } from "@tanstack/react-query"
import { SymbolView } from "expo-symbols"
import { useThemeColor } from "heroui-native/hooks"
import { useState } from "react"
import { Alert, ScrollView, Text, View } from "react-native"
import Animated, { Keyframe } from "react-native-reanimated"
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg"
import { ToolGlyph, toolKind } from "@/components/lor-tool-trail"
import { Shimmer } from "@/components/shimmer"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { LorBlocks } from "@/components/voice/lor-blocks"
import { resolveSimulatedApproval } from "@/components/voice/lor-simulator"
import {
  REACTION_MS,
  useLorReactions,
  useLorTools,
} from "@/components/voice/lor-stage-store"
import { useCaptionLines } from "@/hooks/use-call-captions"
import {
  isSimulatedRequest,
  stageVoiceRequest,
  voiceRequestsQueryKey,
} from "@/hooks/use-voice-requests"
import { api } from "@/lib/api"
import { authClient } from "@/lib/auth-client"

// Lor's mark: one of the little guys in the logo (brand/mark.svg).
export function LorMark({ size }: { size: number }) {
  return (
    <Svg
      height={(size * 205.6) / 200}
      viewBox="-100 -102.8 200 205.6"
      width={size}
    >
      <Defs>
        <LinearGradient id="lor" x1="0.1" x2="0.9" y1="0" y2="1">
          <Stop offset="0" stopColor="#bea4ff" />
          <Stop offset="1" stopColor="#6431ee" />
        </LinearGradient>
      </Defs>
      <Path
        d="M100 0C100 15.1 99.7 34.8 99 45.4C98.4 56 97.4 58.4 96.1 63.6C94.8 68.8 93.2 72.8 91.2 76.6C89.2 80.4 86.9 83.6 84.1 86.4C81.3 89.3 78.2 91.7 74.5 93.7C70.8 95.8 66.9 97.5 61.9 98.8C56.8 100.2 54.5 101.1 44.2 101.8C33.9 102.5 14.7 102.8 0 102.8C-14.7 102.8 -33.9 102.5 -44.2 101.8C-54.5 101.1 -56.8 100.2 -61.9 98.8C-66.9 97.5 -70.8 95.8 -74.5 93.7C-78.2 91.7 -81.3 89.3 -84.1 86.4C-86.9 83.6 -89.2 80.4 -91.2 76.6C-93.2 72.8 -94.8 68.8 -96.1 63.6C-97.4 58.4 -98.4 56 -99 45.4C-99.7 34.8 -100 15.1 -100 0C-100 -15.1 -99.7 -34.8 -99 -45.4C-98.4 -56 -97.4 -58.4 -96.1 -63.6C-94.8 -68.8 -93.2 -72.8 -91.2 -76.6C-89.2 -80.4 -86.9 -83.6 -84.1 -86.4C-81.3 -89.3 -78.2 -91.7 -74.5 -93.7C-70.8 -95.8 -66.9 -97.5 -61.9 -98.8C-56.8 -100.2 -54.5 -101.1 -44.2 -101.8C-33.9 -102.5 -14.7 -102.8 0 -102.8C14.7 -102.8 33.9 -102.5 44.2 -101.8C54.5 -101.1 56.8 -100.2 61.9 -98.8C66.9 -97.5 70.8 -95.8 74.5 -93.7C78.2 -91.7 81.3 -89.3 84.1 -86.4C86.9 -83.6 89.2 -80.4 91.2 -76.6C93.2 -72.8 94.8 -68.8 96.1 -63.6C97.4 -58.4 98.4 -56 99 -45.4C99.7 -34.8 100 -15.1 100 0Z"
        fill="url(#lor)"
      />
      <Rect
        fill="#07060f"
        height={61.1}
        rx={14.6}
        width={29.2}
        x={-35}
        y={-55.3}
      />
      <Rect
        fill="#07060f"
        height={56.6}
        rx={13.1}
        width={26.1}
        x={29}
        y={-53.1}
      />
    </Svg>
  )
}

// "Alice", "Alice or Bob", "Alice, Bob, or Cat". Not Intl.ListFormat, which
// Hermes may lack.
function orList(names: string[]) {
  if (names.length <= 2) return names.join(" or ")
  return `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`
}

// A reaction rises from Lor's mark and fades, like web's.
const FLOAT_UP = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 0 }, { scale: 0.6 }] },
  15: { opacity: 1, transform: [{ translateY: -8 }, { scale: 1 }] },
  75: { opacity: 1, transform: [{ translateY: -42 }, { scale: 1 }] },
  100: { opacity: 0, transform: [{ translateY: -56 }, { scale: 1 }] },
}).duration(REACTION_MS)

function Reactions({ requestId }: { requestId: string }) {
  const reactions = useLorReactions(requestId)
  return (
    <View
      className="absolute inset-x-0 bottom-1/2 items-center"
      pointerEvents="none"
    >
      {reactions.map((reaction) => (
        <Animated.Text
          className="absolute text-[24px]"
          entering={FLOAT_UP}
          key={reaction.id}
        >
          {reaction.emoji}
        </Animated.Text>
      ))}
    </View>
  )
}

// The tools Lor has used on this request, one glyph per kind; the newest
// pulses while Lor works.
function ToolRow({
  requestId,
  working,
}: {
  requestId: string
  working: boolean
}) {
  const muted = useThemeColor("muted")
  const toolNames = useLorTools(requestId)
  const marks = toolNames.filter(
    (toolName, index, all) =>
      all.findIndex((other) => toolKind(other) === toolKind(toolName)) === index
  )
  if (marks.length === 0) return null
  return (
    <View className="flex-row items-center gap-two">
      {marks.map((toolName, index) => (
        <Shimmer active={working && index === marks.length - 1} key={toolName}>
          <ToolGlyph color={muted} size={15} toolName={toolName} />
        </Shimmer>
      ))}
    </View>
  )
}

type PendingApproval = NonNullable<VoiceRequestState["approval"]>

// Only people in the call who can resolve it get the buttons; the server
// checks again.
function ApprovalCard({
  request,
  approval,
}: {
  request: VoiceRequestState
  approval: PendingApproval
}) {
  const queryClient = useQueryClient()
  const { data: auth } = authClient.useSession()
  const [sending, setSending] = useState(false)
  const canResolve = approval.approvers.some(
    (approver) => approver.userId === auth?.user.id
  )

  const resolve = async (resolution: "approve" | "reject") => {
    if (isSimulatedRequest(request)) {
      resolveSimulatedApproval(queryClient, request, resolution === "approve")
      return
    }
    setSending(true)
    const res = await api.v1.approvals[":approvalId"][resolution]
      .$post({ param: { approvalId: approval.approvalId } })
      .catch(() => null)
    // On success the request resumes, and its update removes this card.
    if (!res?.ok) {
      Alert.alert("Couldn't record that", "Try again.")
      setSending(false)
    }
  }

  return (
    <View className="gap-three rounded-lor-sm bg-surface-secondary p-three">
      <View className="gap-one">
        <Text className="text-[13px] text-muted">Lor needs approval</Text>
        <Text className="text-[15px] font-medium text-foreground">
          {approval.label}
        </Text>
      </View>
      {canResolve ? (
        <View className="flex-row gap-two">
          <Button
            className="flex-1"
            isDisabled={sending}
            onPress={() => void resolve("approve")}
          >
            <Button.Label>Approve</Button.Label>
          </Button>
          <Button
            className="flex-1"
            isDisabled={sending}
            onPress={() => void resolve("reject")}
            variant="secondary"
          >
            <Button.Label>Reject</Button.Label>
          </Button>
        </View>
      ) : (
        <Text className="text-[13px] text-muted">
          {approval.approvers.length > 0
            ? `Waiting for ${orList(approval.approvers.map((approver) => approver.name))} to approve`
            : "Waiting for someone who can approve"}
        </Text>
      )}
    </View>
  )
}

// Lor's window on the phone, the same window everyone in the call sees. The
// mark pulses while Lor listens or works; no status text.
// Reaches back to the caption line that said "Lor": the request is created
// once Jev answers, a moment after the name was heard. Same as web.
const LIVE_LOOKBACK_MS = 2_000

// The speaker's words as they say them, from the call's captions.
function LiveWords({ request }: { request: VoiceRequestState }) {
  const lines = useCaptionLines()
  const since = Date.parse(request.createdAt) - LIVE_LOOKBACK_MS
  const spoken = lines.filter(
    (line) =>
      line.participantId === request.participantId &&
      line.updatedAt >= since &&
      line.text.trim()
  )
  if (spoken.length === 0) return request.heardText
  return spoken.map((line) => (
    <Text
      className={line.final ? "text-foreground" : "text-muted"}
      key={line.id}
    >
      {line.text}{" "}
    </Text>
  ))
}

export function LorWindow({
  request,
  results,
}: {
  request: VoiceRequestState
  // The call's results, oldest first, for stepping back ("2 of 3").
  results: VoiceRequestState[]
}) {
  const queryClient = useQueryClient()
  const [foreground, danger, muted] = useThemeColor([
    "foreground",
    "danger",
    "muted",
  ])
  const participants = useParticipants()
  const speakerName =
    participants.find(
      (participant) => participant.identity === request.participantId
    )?.name || "someone"
  const active = isActiveVoiceRequest(request)
  const approval =
    request.status === "awaiting_approval" ? request.approval : null
  const working = active && !approval
  const hasBlocks = (request.result?.blocks.length ?? 0) > 0

  // Cancels Lor's work while it's active; clears the finished result after.
  const close = async () => {
    const queryKey = voiceRequestsQueryKey(request.sessionId)
    const now = new Date().toISOString()
    queryClient.setQueryData<VoiceRequestState[]>(queryKey, (list) =>
      list?.map((entry) =>
        entry.id !== request.id
          ? entry
          : active
            ? { ...entry, status: "cancelled", finishedAt: now }
            : { ...entry, dismissedAt: now }
      )
    )
    if (isSimulatedRequest(request)) return
    const action =
      api.v1.voice.requests[":requestId"][active ? "cancel" : "dismiss"]
    const res = await action
      .$post({ param: { requestId: request.id } })
      .catch(() => null)
    // 409: someone else got there first, which closes the window anyway.
    if (!res || (!res.ok && res.status !== 409)) {
      Alert.alert(active ? "Couldn't cancel the request" : "Couldn't clear it")
      void queryClient.invalidateQueries({ queryKey })
    }
  }

  // A picked choice becomes a new request from whoever tapped it, which then
  // takes over the window.
  const [choosing, setChoosing] = useState(false)
  const choose = async (index: number) => {
    if (isSimulatedRequest(request)) {
      Alert.alert("Simulated", "The pick would go to Lor as a new request.")
      return
    }
    setChoosing(true)
    const res = await api.v1.voice.requests[":requestId"].choose
      .$post({ param: { requestId: request.id }, json: { choice: index } })
      .catch(() => null)
    if (!res?.ok) {
      Alert.alert("Couldn't send that to Lor")
      setChoosing(false)
    }
  }

  // Stepping stages the neighbouring result, so the whole call moves with it.
  const step = results.findIndex((entry) => entry.id === request.id)
  const stepTo = (index: number) => {
    const target = results[index]
    if (target) void stageVoiceRequest(queryClient, target)
  }

  return (
    <View className="mx-three mt-three max-h-[55%] overflow-hidden rounded-lor-md border border-separator bg-surface">
      <View className="flex-row items-center gap-three border-b border-separator py-two pl-three pr-one">
        <View>
          <Shimmer active={working}>
            <LorMark size={26} />
          </Shimmer>
          <Reactions requestId={request.id} />
        </View>
        <Text className="flex-1 text-[14px] text-muted" numberOfLines={2}>
          {request.status === "listening"
            ? `Listening to ${speakerName}`
            : request.heardText}
        </Text>
        <ToolRow requestId={request.id} working={working} />
        <IconButton
          accessibilityLabel={active ? "Cancel request" : "Clear"}
          onPress={() => void close()}
          variant="ghost"
        >
          <SymbolView
            name={{ ios: "xmark", android: "close", web: "close" }}
            size={15}
            tintColor={foreground}
          />
        </IconButton>
      </View>
      <ScrollView contentContainerClassName="gap-three p-three">
        {request.status === "listening" && (
          <Text className="text-[18px] font-medium text-foreground">
            <LiveWords request={request} />
          </Text>
        )}
        {hasBlocks && (
          <LorBlocks
            onChoose={
              request.status === "done" && !choosing
                ? (index) => void choose(index)
                : undefined
            }
            request={request}
          />
        )}
        {approval && (
          <ApprovalCard
            approval={approval}
            key={approval.approvalId}
            request={request}
          />
        )}
        {request.status === "failed" && (
          <View className="flex-row items-center gap-two rounded-lor-sm bg-danger-soft px-three py-two">
            <HugeiconsIcon
              color={danger}
              icon={AlertCircleIcon}
              size={16}
              strokeWidth={2}
            />
            <Text className="text-[14px] font-medium text-danger">
              Lor couldn't finish this
            </Text>
          </View>
        )}
      </ScrollView>
      {step >= 0 && results.length > 1 ? (
        <View className="flex-row items-center justify-end gap-one border-t border-separator px-one py-one">
          <IconButton
            accessibilityLabel="Earlier result"
            isDisabled={step === 0}
            onPress={() => stepTo(step - 1)}
            variant="ghost"
          >
            <HugeiconsIcon
              color={muted}
              icon={ArrowLeft01Icon}
              size={16}
              strokeWidth={2}
            />
          </IconButton>
          <Text className="text-[13px] text-muted tabular-nums">
            {step + 1} of {results.length}
          </Text>
          <IconButton
            accessibilityLabel="Later result"
            isDisabled={step === results.length - 1}
            onPress={() => stepTo(step + 1)}
            variant="ghost"
          >
            <HugeiconsIcon
              color={muted}
              icon={ArrowRight01Icon}
              size={16}
              strokeWidth={2}
            />
          </IconButton>
        </View>
      ) : null}
    </View>
  )
}
