import { LOR_STEER_MARKER_TOOL, splitFailedReply } from "@repo/utils/lor"
import { Fragment, memo, useMemo, useRef } from "react"
import { ArtifactFileCard } from "@/components/chat/artifact-file-card"
import { LorActivity, LorActivityGroup } from "@/components/chat/lor-activity"
import { LorCompactionDivider } from "@/components/chat/lor-compaction-divider"
import { LorFailureNotice } from "@/components/chat/lor-failure-notice"
import { LorReasoning } from "@/components/chat/lor-reasoning"
import { LorSteerMarker } from "@/components/chat/lor-steer-marker"
import { LorToolTrail } from "@/components/chat/lor-tool-trail"
import { MessageMarkdown } from "@/components/chat/message-markdown"
import { SessionSetupCard } from "@/components/session/session-setup-card"
import type {
  LorReasoningSegmentView,
  LorToolCallView,
  Message,
} from "@/lib/api-types"
import { nestToolCalls } from "@/lib/lor-subagents"

type Segment =
  | { kind: "text"; key: string; text: string }
  | {
      kind: "reasoning"
      key: string
      reasoning: LorReasoningSegmentView
    }
  | { kind: "tools"; key: string; tools: LorToolCallView[] }
  // Context compaction marker (synthetic compact_context trail entry) —
  // rendered as a divider across the message, not a tool step.
  | { kind: "compaction"; key: string; tool: LorToolCallView }
  // Where a message sent mid-turn was read (Send now, LOR-137): the reply
  // starts a new stretch there, so the answer before it stays in view.
  | { kind: "steer"; key: string; tool: LorToolCallView }

const COMPACTION_TOOL_NAME = "compact_context"
// Trail entries that are markers in the reply, not tool steps.
const isMarker = (tool: LorToolCallView) =>
  tool.toolName === COMPACTION_TOOL_NAME ||
  tool.toolName === LOR_STEER_MARKER_TOOL

type ActivityBlock =
  | Extract<Segment, { kind: "text" }>
  | {
      kind: "work"
      key: string
      segments: Exclude<Segment, { kind: "text" | "steer" }>[]
    }

function groupActivity(segments: Segment[]): ActivityBlock[] {
  const blocks: ActivityBlock[] = []
  for (const segment of segments) {
    // Steer markers split the reply before it is grouped (splitAtSteers).
    if (segment.kind === "steer") continue
    if (segment.kind === "text") {
      if (segment.text.trim()) blocks.push(segment)
      continue
    }
    const previous = blocks.at(-1)
    if (previous?.kind === "work") {
      previous.segments.push(segment)
    } else {
      blocks.push({ kind: "work", key: segment.key, segments: [segment] })
    }
  }
  return blocks
}

type TimelineEvent =
  | {
      kind: "reasoning"
      at: number
      order: number
      sequence: number
      reasoning: LorReasoningSegmentView
    }
  | {
      kind: "tool"
      at: number
      order: number
      sequence: number
      tool: LorToolCallView
    }

function buildSegments(
  content: string,
  toolCalls: LorToolCallView[],
  reasoningSegments: LorReasoningSegmentView[]
): Segment[] {
  const clamp = (n: number) => Math.min(Math.max(n, 0), content.length)
  const events: TimelineEvent[] = [
    ...reasoningSegments.map((reasoning, sequence) => ({
      kind: "reasoning" as const,
      at: clamp(reasoning.at),
      order: reasoning.order,
      sequence,
      reasoning,
    })),
    ...toolCalls.map((tool, sequence) => ({
      kind: "tool" as const,
      at: clamp(tool.at ?? content.length),
      order: tool.order ?? Number.MAX_SAFE_INTEGER,
      sequence: reasoningSegments.length + sequence,
      tool,
    })),
  ].sort((a, b) => a.at - b.at || a.order - b.order || a.sequence - b.sequence)

  const segments: Segment[] = []
  let cursor = 0
  let index = 0
  while (index < events.length) {
    const event = events[index]
    if (!event) break

    if (event.at > cursor) {
      segments.push({
        kind: "text",
        key: `text:${cursor}`,
        text: content.slice(cursor, event.at),
      })
      cursor = event.at
    }

    if (event.kind === "reasoning") {
      segments.push({
        kind: "reasoning",
        key: `reasoning:${event.reasoning.order}`,
        reasoning: event.reasoning,
      })
      index += 1
      continue
    }

    if (isMarker(event.tool)) {
      segments.push(
        event.tool.toolName === COMPACTION_TOOL_NAME
          ? {
              kind: "compaction",
              key: `compaction:${event.tool.toolCallId}`,
              tool: event.tool,
            }
          : {
              kind: "steer",
              key: `steer:${event.tool.toolCallId}`,
              tool: event.tool,
            }
      )
      index += 1
      continue
    }

    const tools: LorToolCallView[] = [event.tool]
    index += 1
    let next = events[index]
    while (
      next?.kind === "tool" &&
      next.at === event.at &&
      !isMarker(next.tool)
    ) {
      tools.push(next.tool)
      index += 1
      next = events[index]
    }
    segments.push({
      kind: "tools",
      key: `tools:${tools[0]?.toolCallId ?? cursor}`,
      tools,
    })
  }

  if (cursor < content.length) {
    segments.push({
      kind: "text",
      key: `text:${cursor}`,
      text: content.slice(cursor),
    })
  }

  return segments
}

// The reply's stretches: one, unless messages were sent into it mid-turn.
// Each steer marker opens the stretch that answers it.
function splitAtSteers(segments: Segment[]) {
  const parts: { key: string; steer?: LorToolCallView; segments: Segment[] }[] =
    [{ key: "part:start", segments: [] }]
  for (const segment of segments) {
    if (segment.kind === "steer") {
      parts.push({ key: segment.key, steer: segment.tool, segments: [] })
    } else {
      parts.at(-1)?.segments.push(segment)
    }
  }
  return parts
}

export const LorMessageBody = memo(function LorMessageBody({
  content,
  toolCalls,
  reasoningSegments,
  streaming,
  failed = false,
  stopped = false,
  workedMs = null,
  legacyReasoning,
  mentions,
  onCitationJump,
}: {
  content: string | null
  toolCalls: LorToolCallView[]
  reasoningSegments: LorReasoningSegmentView[]
  streaming?: boolean
  failed?: boolean
  stopped?: boolean
  workedMs?: number | null
  legacyReasoning?: string | null
  mentions: Message["mentions"]
  onCitationJump?: (messageId: string) => void
}) {
  const wasStreaming = useRef(false)
  if (streaming) wasStreaming.current = true
  const { parts, steps, deliverables, setups } = useMemo(() => {
    // Files this answer produced, presented as cards at the end of the
    // message — deduped by artifact so a re-run keeps the latest version.
    const files = new Map<
      string,
      NonNullable<LorToolCallView["files"]>[number]
    >()
    for (const toolCall of toolCalls) {
      for (const file of toolCall.files ?? []) {
        files.set(file.artifactId, file)
      }
    }
    // A subagent's steps sit inside its row, not in the reply's own order.
    const nested = nestToolCalls(toolCalls)
    return {
      parts: splitAtSteers(
        buildSegments(content ?? "", nested.top, reasoningSegments)
      ),
      steps: nested.steps,
      deliverables: [...files.values()],
      setups: toolCalls.flatMap((toolCall) =>
        toolCall.setup
          ? [{ id: toolCall.toolCallId, setup: toolCall.setup }]
          : []
      ),
    }
  }, [content, toolCalls, reasoningSegments])

  return (
    <>
      {parts.map((part, index) => {
        // Only the last stretch is still being written, or failed, or was
        // stopped. An earlier one stays live while a subagent it started
        // still works.
        const last = index === parts.length - 1
        const working =
          Boolean(streaming) &&
          part.segments.some(
            (segment) =>
              segment.kind === "tools" &&
              segment.tools.some((tool) => tool.task?.status === "running")
          )
        return (
          <Fragment key={part.key}>
            {part.steer && <LorSteerMarker label={part.steer.label} />}
            <ReplyPart
              segments={part.segments}
              steps={steps}
              streaming={Boolean(streaming) && (last || working)}
              failed={last && failed}
              stopped={last && stopped}
              workedMs={last ? workedMs : null}
              legacyReasoning={index === 0 ? legacyReasoning : null}
              arrived={wasStreaming.current}
              mentions={mentions}
              onCitationJump={onCitationJump}
            />
          </Fragment>
        )
      })}
      {deliverables.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {deliverables.map((file) => (
            <ArtifactFileCard
              key={file.artifactId}
              artifactId={file.artifactId}
              name={file.path}
              size={file.size}
            />
          ))}
        </div>
      )}
      {setups.map(({ id, setup }) => (
        <SessionSetupCard key={id} setup={setup} />
      ))}
    </>
  )
})

// One stretch of a reply: its work log, then its answer.
function ReplyPart({
  segments,
  steps,
  streaming,
  failed,
  stopped,
  workedMs,
  legacyReasoning,
  arrived,
  mentions,
  onCitationJump,
}: {
  segments: Segment[]
  steps: Map<string, LorToolCallView[]>
  streaming: boolean
  failed: boolean
  stopped: boolean
  workedMs: number | null
  legacyReasoning?: string | null
  // The reply was seen streaming (its failure notice animates in).
  arrived: boolean
  mentions: Message["mentions"]
  onCitationJump?: (messageId: string) => void
}) {
  // The trailing text is the answer. Earlier text belongs to the work log.
  // Settled legacy replies may have tool entries after their answer text.
  // A failed run ending in tool activity has no answer — don't promote
  // pre-tool narration to one.
  let answerIndex = -1
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]
    if (segment?.kind === "text" && segment.text.trim()) {
      answerIndex = index
      break
    }
    if (streaming || failed) break
  }
  const answer = segments[answerIndex]
  const failedReply =
    failed && answer?.kind === "text" ? splitFailedReply(answer.text) : null
  const activitySegments = segments.filter((_, index) => index !== answerIndex)
  if (legacyReasoning) {
    activitySegments.unshift({
      kind: "reasoning",
      key: "reasoning:legacy",
      reasoning: { text: legacyReasoning, at: 0, order: -1 },
    })
  }
  const activityBlocks = groupActivity(activitySegments)
  // This stretch's calls, with each subagent's own steps.
  const visibleTools = segments.flatMap((segment) =>
    segment.kind === "tools"
      ? segment.tools.flatMap((tool) => [
          tool,
          ...(steps.get(tool.toolCallId) ?? []),
        ])
      : []
  )

  return (
    <>
      {activityBlocks.length > 0 && (
        <LorActivity
          active={streaming}
          failed={failed}
          stopped={stopped}
          workedMs={workedMs}
          toolCount={visibleTools.length}
          errorCount={
            visibleTools.filter((tool) => tool.status === "error").length
          }
        >
          {activityBlocks.map((block) => {
            if (block.kind === "text") {
              return (
                <MessageMarkdown
                  key={block.key}
                  content={block.text}
                  mentions={mentions}
                  onCitationJump={onCitationJump}
                  className="text-foreground leading-relaxed"
                />
              )
            }
            const groupTools = block.segments.flatMap((segment) =>
              segment.kind === "tools" ? segment.tools : []
            )
            return (
              <LorActivityGroup
                key={block.key}
                active={streaming && block.segments.at(-1) === segments.at(-1)}
                runActive={streaming}
                bare={activityBlocks.length === 1}
                toolCount={groupTools.length}
                errorCount={
                  groupTools.filter((tool) => tool.status === "error").length
                }
              >
                {block.segments.map((segment) => {
                  if (segment.kind === "reasoning") {
                    return (
                      <LorReasoning
                        key={segment.key}
                        text={segment.reasoning.text}
                        active={streaming && segment === segments.at(-1)}
                      />
                    )
                  }
                  if (segment.kind === "compaction") {
                    return (
                      <LorCompactionDivider
                        key={segment.key}
                        active={streaming && !segment.tool.status}
                      />
                    )
                  }
                  return (
                    <LorToolTrail
                      key={segment.key}
                      toolCalls={segment.tools}
                      steps={steps}
                      streaming={streaming}
                      embedded
                    />
                  )
                })}
              </LorActivityGroup>
            )
          })}
        </LorActivity>
      )}
      {answer?.kind === "text" && !failed && (
        <MessageMarkdown
          content={answer.text}
          mentions={mentions}
          onCitationJump={onCitationJump}
        />
      )}
      {/* A failed run's text is output kept from before the failure, then
          the worker's failure message. */}
      {failed && failedReply?.partial && (
        <MessageMarkdown
          content={failedReply.partial}
          mentions={mentions}
          onCitationJump={onCitationJump}
        />
      )}
      {failed && (
        <LorFailureNotice
          arrived={arrived}
          text={failedReply?.failure ?? "Lor couldn't finish this response."}
        />
      )}
    </>
  )
}
