import { isLorStoppedStockText, splitFailedReply } from "@repo/utils/lor"
import { nestToolCalls } from "@repo/utils/lor-tasks"
import { Fragment, useMemo } from "react"
import { View } from "react-native"
import { FileChip } from "@/components/file-chip"
import { LorActivity } from "@/components/lor-activity"
import { LorFailureNotice } from "@/components/lor-failure-notice"
import { LorReasoning } from "@/components/lor-reasoning"
import { LorSteerMarker } from "@/components/lor-steer-marker"
import { LorToolTrail } from "@/components/lor-tool-trail"
import { lorWorkedMs } from "@/components/lor-work-time"
import { MessageContent } from "@/components/message-content"
import { SessionSetupCard } from "@/components/session-setup"
import type { Message } from "@/lib/api-types"
import {
  buildLorSegments,
  type LorBodySegment,
  type LorToolCall,
  splitAtSteers,
} from "@/lib/lor"
import { openFile } from "@/lib/open-file"

export function LorMessageBody({
  message,
  streaming,
  stopped = false,
  onCitationJump,
}: {
  message: Message
  streaming: boolean
  // Someone pressed Stop; the row shows "Stopped by …" in place of the
  // stock stopped text.
  stopped?: boolean
  onCitationJump?: (messageId: string) => void
}) {
  const { parts, steps, deliverables, setups } = useMemo(() => {
    const toolCalls = message.lorToolCalls ?? []
    // Deliverables from any tool call (mirrors web) — presented at the end of
    // the message, deduped by artifact (the latest version wins).
    const files = new Map<string, NonNullable<LorToolCall["files"]>[number]>()
    for (const toolCall of toolCalls) {
      for (const file of toolCall.files ?? []) {
        files.set(file.artifactId, file)
      }
    }
    return {
      parts: splitAtSteers(
        buildLorSegments(
          stopped && isLorStoppedStockText(message.content)
            ? ""
            : (message.content ?? ""),
          toolCalls,
          message.lorReasoningSegments ?? []
        )
      ),
      // Each subagent's own steps, by the call that started it.
      steps: nestToolCalls(toolCalls).steps,
      deliverables: [...files.values()],
      // Lor's suggested environment or sandbox size, as a card to apply.
      setups: toolCalls.flatMap((toolCall) =>
        toolCall.setup
          ? [{ id: toolCall.toolCallId, setup: toolCall.setup }]
          : []
      ),
    }
  }, [message, stopped])
  const failed = message.status === "failed"

  return (
    <>
      {parts.map((part, index) => {
        // Only the last stretch is still being written, or failed, or was
        // stopped. An earlier one stays live while a subagent it started
        // still works.
        const last = index === parts.length - 1
        const working =
          streaming &&
          part.segments.some(
            (segment) =>
              segment.kind === "tools" &&
              segment.tools.some((tool) => tool.task?.status === "running")
          )
        return (
          <Fragment key={part.key}>
            {part.steer ? <LorSteerMarker label={part.steer.label} /> : null}
            <ReplyPart
              contentLength={message.content?.length ?? 0}
              failed={last && failed}
              live={streaming && (last || working)}
              mentions={message.mentions}
              onCitationJump={onCitationJump}
              segments={part.segments}
              steps={steps}
              stopped={last && stopped}
              workedMs={last ? lorWorkedMs(message) : null}
              writing={streaming && last}
            />
          </Fragment>
        )
      })}
      {deliverables.length > 0 ? (
        <View className="mt-one max-w-[420px] gap-one">
          {deliverables.map((file) => (
            <FileChip
              key={file.artifactId}
              name={file.path}
              onPress={() => openFile({ artifactId: file.artifactId })}
              size={file.size}
            />
          ))}
        </View>
      ) : null}
      {setups.map(({ id, setup }) => (
        <SessionSetupCard key={id} setup={setup} />
      ))}
    </>
  )
}

// One stretch of a reply: its work log, then its answer.
function ReplyPart({
  segments,
  steps,
  live,
  writing,
  failed,
  stopped,
  workedMs,
  contentLength,
  mentions,
  onCitationJump,
}: {
  segments: Exclude<LorBodySegment, { kind: "steer" }>[]
  steps: Map<string, LorToolCall[]>
  // The stretch still has work going: its own, or a subagent it started.
  live: boolean
  // Its text is still being written (the reply's last stretch).
  writing: boolean
  failed: boolean
  stopped: boolean
  workedMs: number | null
  contentLength: number
  mentions: Message["mentions"]
  onCitationJump?: (messageId: string) => void
}) {
  // Work/answer split (mirrors web lor-message-body): the trailing text is
  // the answer; everything before it is the work log, collapsed behind the
  // activity disclosure. While streaming (or after a failure) nothing is
  // promoted to an answer yet.
  let answerIndex = -1
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]
    if (segment?.kind === "text" && segment.text.trim()) {
      answerIndex = index
      break
    }
    if (live || failed) break
  }
  const answer = answerIndex >= 0 ? segments[answerIndex] : undefined
  const failedReply =
    failed && answer?.kind === "text" ? splitFailedReply(answer.text) : null
  const activitySegments = segments
    .map((segment, index) => ({ segment, index }))
    .filter(
      ({ segment, index }) =>
        index !== answerIndex &&
        (segment.kind !== "text" || segment.text.trim())
    )
  // This stretch's calls, with each subagent's own steps.
  const toolCalls = segments.flatMap((segment) =>
    segment.kind === "tools"
      ? segment.tools.flatMap((tool) => [
          tool,
          ...(steps.get(tool.toolCallId) ?? []),
        ])
      : []
  )

  const renderSegment = ({
    segment,
    index,
  }: (typeof activitySegments)[number]) => {
    const isLast = index === segments.length - 1
    if (segment.kind === "text") {
      return (
        <MessageContent
          content={segment.text}
          key={segment.key}
          mentions={mentions}
          onCitationJump={onCitationJump}
          streaming={writing && isLast}
        />
      )
    }
    if (segment.kind === "reasoning") {
      return (
        <LorReasoning
          active={writing && isLast && segment.reasoning.at >= contentLength}
          key={segment.key}
          text={segment.reasoning.text}
        />
      )
    }
    return (
      <LorToolTrail
        key={segment.key}
        live={live}
        steps={steps}
        streaming={writing && isLast}
        toolCalls={segment.tools}
      />
    )
  }

  return (
    <>
      {activitySegments.length > 0 ? (
        <LorActivity
          active={live}
          errorCount={
            toolCalls.filter((toolCall) => toolCall.status === "error").length
          }
          failed={failed}
          stopped={stopped}
          toolCount={toolCalls.length}
          workedMs={workedMs}
        >
          {activitySegments.map(renderSegment)}
        </LorActivity>
      ) : null}
      {answer?.kind === "text" && !failed ? (
        <MessageContent
          content={answer.text}
          mentions={mentions}
          onCitationJump={onCitationJump}
          streaming={writing && answerIndex === segments.length - 1}
        />
      ) : null}
      {/* A failed run's text is output kept from before the failure, then
          the worker's failure message. */}
      {failedReply?.partial ? (
        <MessageContent
          content={failedReply.partial}
          mentions={mentions}
          onCitationJump={onCitationJump}
        />
      ) : null}
      {failed ? (
        <LorFailureNotice
          text={failedReply?.failure ?? "Lor couldn't finish this response."}
        />
      ) : null}
    </>
  )
}
