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

// Tool results carry image bytes from toModelOutput (view_image). jsonb turns
// a Uint8Array into {"0":137,...}, which no longer validates, and bytes do not
// belong in the durable history anyway, so they are kept as a note.
function durableOutputPart(part: unknown): unknown {
  if (!isRecord(part) || !INLINE_FILE_PARTS.has(String(part.type))) return part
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
    output: { ...part.output, value: part.output.value.map(durableOutputPart) },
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
  const repairs: HistoryRepair[] = []
  messages.forEach((raw, index) => {
    if (modelMessageSchema.safeParse(raw).success) {
      out.push(raw as ModelMessage)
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
      repairs.push({ index, role, dropped: ["message"], replacedResults: 0 })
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
      repairs.push({ index, role, dropped: ["message"], replacedResults: 0 })
      return
    }
    out.push(repaired as ModelMessage)
    repairs.push({ index, role, dropped, replacedResults })
  })
  return { messages: out, repairs }
}
