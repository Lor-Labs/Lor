import {
  appendReasoningSegment,
  LOR_STEER_MARKER_TOOL,
  upsertToolCall,
} from "@repo/utils/lor"
import { nestToolCalls } from "@repo/utils/lor-tasks"
import type { Message } from "@/lib/api-types"

export type LorToolCall = NonNullable<Message["lorToolCalls"]>[number]
export type LorReasoningSegment = NonNullable<
  Message["lorReasoningSegments"]
>[number]

export type LorBodySegment =
  | { kind: "text"; key: string; text: string }
  | { kind: "reasoning"; key: string; reasoning: LorReasoningSegment }
  | { kind: "tools"; key: string; tools: LorToolCall[] }
  // Where a message sent mid-turn was read (Send now, LOR-137): the reply
  // starts a new stretch there, so the answer before it stays in view.
  | { kind: "steer"; key: string; tool: LorToolCall }

const isSteerMarker = (tool: LorToolCall) =>
  tool.toolName === LOR_STEER_MARKER_TOOL

type TimelineEvent =
  | {
      kind: "reasoning"
      at: number
      order: number
      sequence: number
      reasoning: LorReasoningSegment
    }
  | {
      kind: "tool"
      at: number
      order: number
      sequence: number
      tool: LorToolCall
    }

export function buildLorSegments(
  content: string,
  toolCalls: LorToolCall[],
  reasoningSegments: LorReasoningSegment[]
): LorBodySegment[] {
  const clamp = (value: number) => Math.min(Math.max(value, 0), content.length)
  // A Claude Code subagent's own steps sit inside its row, not in the
  // reply's own order (LOR-137).
  const topLevel = nestToolCalls(toolCalls).top
  const events: TimelineEvent[] = [
    ...reasoningSegments.map((reasoning, sequence) => ({
      kind: "reasoning" as const,
      at: clamp(reasoning.at),
      order: reasoning.order,
      sequence,
      reasoning,
    })),
    ...topLevel.map((tool, sequence) => ({
      kind: "tool" as const,
      at: clamp(tool.at ?? content.length),
      order: tool.order ?? Number.MAX_SAFE_INTEGER,
      sequence: reasoningSegments.length + sequence,
      tool,
    })),
  ].sort((left, right) =>
    left.at === right.at
      ? left.order === right.order
        ? left.sequence - right.sequence
        : left.order - right.order
      : left.at - right.at
  )

  const segments: LorBodySegment[] = []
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

    if (isSteerMarker(event.tool)) {
      segments.push({
        kind: "steer",
        key: `steer:${event.tool.toolCallId}`,
        tool: event.tool,
      })
      index += 1
      continue
    }

    const tools = [event.tool]
    index += 1
    let next = events[index]
    while (
      next?.kind === "tool" &&
      next.at === event.at &&
      !isSteerMarker(next.tool)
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
export function splitAtSteers(segments: LorBodySegment[]) {
  const parts: {
    key: string
    steer?: LorToolCall
    segments: Exclude<LorBodySegment, { kind: "steer" }>[]
  }[] = [{ key: "part:start", segments: [] }]
  for (const segment of segments) {
    if (segment.kind === "steer") {
      parts.push({ key: segment.key, steer: segment.tool, segments: [] })
    } else {
      parts.at(-1)?.segments.push(segment)
    }
  }
  return parts
}

export function appendLorReasoning(
  message: Message,
  payload: { delta: string; at: number; order: number }
) {
  return {
    ...message,
    lorReasoning: (message.lorReasoning ?? "") + payload.delta,
    lorReasoningSegments: appendReasoningSegment(
      message.lorReasoningSegments,
      payload
    ),
    status: "pending" as const,
  }
}

export function upsertLorToolCall(message: Message, toolCall: LorToolCall) {
  return {
    ...message,
    lorToolCalls: upsertToolCall(message.lorToolCalls, toolCall),
  }
}
