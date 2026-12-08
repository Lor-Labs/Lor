import {
  assistantModelMessageSchema,
  type ModelMessage,
  modelMessageSchema,
  toolModelMessageSchema,
  userModelMessageSchema,
} from "ai"

// Stored agent steps (agent_step.message, jsonb) must replay as valid
// ModelMessage[]: one invalid step fails every later turn's prompt with
// AI_InvalidPromptError ("do not match the ModelMessage[] schema").

type Part = Record<string, unknown>

const INLINE_FILE_PARTS = new Set(["file", "file-data", "image-data"])
const UNREPLAYABLE_RESULT = "(This tool result could not be replayed.)"

function isRecord(value: unknown): value is Part {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// Tool results carry image bytes from toModelOutput (view_image, and
// computer_action's screenshots). jsonb turns a Uint8Array into
// {"0":137,...}, which no longer validates, and bytes do not belong in the
// durable history anyway, so they are kept as a note.
function durableOutputPart(part: unknown, toolName: unknown): unknown {
  if (!isRecord(part) || !INLINE_FILE_PARTS.has(String(part.type))) return part
  if (toolName === "computer_action") {
    return {
      type: "text",
      text: "[A picture of the computer's screen was shown here; it is not kept. Look again to see what is there now.]",
    }
  }
  const name = typeof part.filename === "string" ? ` ${part.filename}` : ""
  return {
    type: "text",
    text: `[Image${name} was shown here; call view_image again to see it.]`,
  }
}

function durablePart(part: unknown): unknown {
  if (
    !isRecord(part) ||
    part.type !== "tool-result" ||
    !isRecord(part.output) ||
    part.output.type !== "content" ||
    !Array.isArray(part.output.value)
  ) {
    return part
  }
  return {
    ...part,
    output: {
      ...part.output,
      value: part.output.value.map((item) =>
        durableOutputPart(item, part.toolName)
      ),
    },
  }
}

// The form of a model message that is saved as a step.
export function durableMessage<T extends { role: string; content: unknown }>(
  message: T
): T {
  if (!Array.isArray(message.content)) return message
  return { ...message, content: message.content.map(durablePart) }
}

function roleSchema(role: unknown) {
  switch (role) {
    case "user":
      return userModelMessageSchema
    case "assistant":
      return assistantModelMessageSchema
    case "tool":
      return toolModelMessageSchema
    default:
      return null
  }
}

export type HistoryRepair = {
  index: number
  role: string
  // "message" when the whole message was dropped.
  dropped: string[]
  replacedResults: number
}

// Makes loaded history valid before it is sent: invalid parts are dropped,
// a tool result that will not validate keeps its call paired with an error
// note, and a message left empty or unreadable is dropped. Valid messages are
// returned as they are, so the prompt cache prefix holds.
export function repairHistory(messages: readonly unknown[]): {
  messages: ModelMessage[]
  repairs: HistoryRepair[]
} {
  const out: ModelMessage[] = []
  // The input index of each message in out, for the repair log.
  const origin: number[] = []
  const repairs: HistoryRepair[] = []
  // Where a tool message lost results: the calls before it are closed there.
  const unpaired: { at: number; repair: HistoryRepair }[] = []
  messages.forEach((raw, index) => {
    if (modelMessageSchema.safeParse(raw).success) {
      out.push(raw as ModelMessage)
      origin.push(index)
      return
    }
    const role = isRecord(raw) ? String(raw.role) : "unknown"
    const schema = isRecord(raw) ? roleSchema(raw.role) : null
    if (!isRecord(raw) || !schema || role === "system") {
      repairs.push({ index, role, dropped: ["message"], replacedResults: 0 })
      return
    }
    const candidate = durableMessage(raw as { role: string; content: unknown })
    if (!Array.isArray(candidate.content)) {
      const repair = { index, role, dropped: ["message"], replacedResults: 0 }
      repairs.push(repair)
      if (role === "tool") unpaired.push({ at: out.length, repair })
      return
    }
    const fits = (part: unknown) =>
      schema.safeParse({ role, content: [part] }).success
    const dropped: string[] = []
    let replacedResults = 0
    const content = candidate.content.flatMap((part: unknown) => {
      if (fits(part)) return [part]
      if (isRecord(part) && part.type === "tool-result") {
        const replaced = {
          type: "tool-result",
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: { type: "error-text", value: UNREPLAYABLE_RESULT },
        }
        if (fits(replaced)) {
          replacedResults += 1
          return [replaced]
        }
      }
      dropped.push(isRecord(part) ? String(part.type) : typeof part)
      return []
    })
    const repaired = { ...candidate, content }
    if (content.length === 0 || !schema.safeParse(repaired).success) {
      const repair = { index, role, dropped: ["message"], replacedResults: 0 }
      repairs.push(repair)
      if (role === "tool") unpaired.push({ at: out.length, repair })
      return
    }
    out.push(repaired as ModelMessage)
    origin.push(index)
    const repair = { index, role, dropped, replacedResults }
    repairs.push(repair)
    if (role === "tool" && dropped.length > 0) {
      unpaired.push({ at: out.length, repair })
    }
  })
  closeUnpairedCalls(out, origin, unpaired)
  return { messages: dropOrphanResults(out, origin, repairs), repairs }
}

// A dropped tool result leaves its call in the assistant step before it with
// no result (MissingToolResultsError on the next call). Each such call gets
// an error result where the dropped one was; complete pairs are untouched.
function closeUnpairedCalls(
  out: ModelMessage[],
  origin: number[],
  unpaired: { at: number; repair: HistoryRepair }[]
): void {
  const answered = new Set(
    out.flatMap((message) =>
      message.role === "tool"
        ? message.content.flatMap((part) =>
            part.type === "tool-result" ? [part.toolCallId] : []
          )
        : []
    )
  )
  // From the end, so earlier insert positions stay valid.
  for (const { at, repair } of [...unpaired].reverse()) {
    let call: ModelMessage | undefined
    for (let i = at - 1; i >= 0 && !call; i--) {
      if (out[i]?.role === "assistant") call = out[i]
    }
    if (!call || typeof call.content === "string") continue
    const results = call.content.flatMap((part) =>
      part.type === "tool-call" &&
      !part.providerExecuted &&
      !answered.has(part.toolCallId)
        ? [
            {
              type: "tool-result" as const,
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              output: {
                type: "error-text" as const,
                value: UNREPLAYABLE_RESULT,
              },
            },
          ]
        : []
    )
    if (results.length === 0) continue
    for (const result of results) answered.add(result.toolCallId)
    repair.replacedResults += results.length
    out.splice(at, 0, { role: "tool", content: results })
    origin.splice(at, 0, repair.index)
  }
}

// A tool result whose call is in no earlier assistant step (that step was
// dropped above) is refused by providers, so it is removed too.
function dropOrphanResults(
  out: ModelMessage[],
  origin: number[],
  repairs: HistoryRepair[]
): ModelMessage[] {
  const called = new Set<string>()
  const kept: ModelMessage[] = []
  out.forEach((message, at) => {
    if (message.role === "assistant" && typeof message.content !== "string") {
      for (const part of message.content) {
        if (part.type === "tool-call") called.add(part.toolCallId)
      }
    }
    if (message.role !== "tool") {
      kept.push(message)
      return
    }
    const content = message.content.filter(
      (part) => part.type !== "tool-result" || called.has(part.toolCallId)
    )
    const removed = message.content.length - content.length
    if (removed === 0) {
      kept.push(message)
      return
    }
    repairs.push({
      index: origin[at] ?? at,
      role: "tool",
      dropped: [
        ...Array<string>(removed).fill("tool-result without a call"),
        ...(content.length === 0 ? ["message"] : []),
      ],
      replacedResults: 0,
    })
    if (content.length > 0) kept.push({ ...message, content })
  })
  return kept
}
