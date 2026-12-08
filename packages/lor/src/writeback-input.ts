import type { ModelMessage } from "ai"
import { logger } from "./logger"

// Write-back re-reads the turn (its prompt, Lor's tool calls and the answer)
// to decide what to remember. A turn over the budget is sent as one shortened
// plain-text transcript instead: tool results clipped, the middle cut, so the
// request and the answer survive. Tokens are UTF-8 bytes over 3, a
// deliberately high estimate. Either way the turn is first made portable
// across providers (portableTurn).
const BYTES_PER_TOKEN = 3
const ATTACHMENT_TOKENS = 1_500
const TOOL_RESULT_CHARS = 4_000

type Part = Record<string, unknown>

function partsOf(message: ModelMessage): Part[] {
  return typeof message.content === "string"
    ? [{ type: "text", text: message.content }]
    : (message.content as Part[])
}

const tokensOf = (text: string) =>
  Math.ceil(Buffer.byteLength(text, "utf8") / BYTES_PER_TOKEN)

function estimateTokens(messages: ModelMessage[]): number {
  return messages
    .flatMap(partsOf)
    .reduce(
      (sum, part) =>
        sum +
        (part.type === "image" || part.type === "file"
          ? ATTACHMENT_TOKENS
          : tokensOf(JSON.stringify(part) ?? "")),
      0
    )
}

const clip = (text: string, cap: number) =>
  text.length > cap ? `${text.slice(0, cap)}…[clipped]` : text

function renderPart(part: Part): string {
  if (part.type === "text" && typeof part.text === "string") return part.text
  if (part.type === "image" || part.type === "file") return "[attachment]"
  if (part.type === "tool-call") {
    return `→ ${String(part.toolName)}(${JSON.stringify(part.input ?? {})})`
  }
  if (part.type === "tool-result") {
    const output = JSON.stringify(part.output ?? null) ?? ""
    return `← ${String(part.toolName)}: ${clip(output, TOOL_RESULT_CHARS)}`
  }
  return ""
}

function render(message: ModelMessage): string {
  const body = partsOf(message).map(renderPart).filter(Boolean).join("\n")
  return body ? `[${message.role}]\n${body}` : ""
}

// Write-back may run on another provider than the turn (an Anthropic or
// harness turn re-read by an Azure/OpenAI Responses model). Harness tools are
// provider-executed: their results sit in the assistant message, and the
// OpenAI Responses converter sends those as `item_reference` to the tool call
// id ("Item with id 'toolu_…' not found"). Provider-executed calls and results
// become text, provider item ids and reasoning are dropped, and only host tool
// calls with their results stay structured.
function portableTurn(messages: ModelMessage[]): ModelMessage[] {
  const keptCallIds = new Set<string>()
  const out: ModelMessage[] = []
  for (const message of messages) {
    if (message.role === "assistant" && typeof message.content !== "string") {
      const parts: Part[] = []
      for (const part of message.content as Part[]) {
        if (part.type === "text" && typeof part.text === "string") {
          if (part.text) parts.push({ type: "text", text: part.text })
        } else if (part.type === "tool-call" && !part.providerExecuted) {
          keptCallIds.add(String(part.toolCallId))
          parts.push({
            type: "tool-call",
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.input ?? {},
          })
        } else if (part.type === "tool-call" || part.type === "tool-result") {
          parts.push({ type: "text", text: renderPart(part) })
        }
      }
      if (parts.length) {
        out.push({ role: "assistant", content: parts } as ModelMessage)
      }
      continue
    }
    if (message.role === "tool") {
      const all = (message.content as Part[]).filter(
        (part) => part.type === "tool-result"
      )
      const results = all
        .filter((part) => keptCallIds.has(String(part.toolCallId)))
        .map(({ providerOptions: _, ...part }) => part)
      if (results.length) {
        out.push({ role: "tool", content: results } as ModelMessage)
      }
      // A result whose call is not in this turn can't stay a tool result (a
      // provider refuses one without its call): kept as text, not dropped.
      const loose = all
        .filter((part) => !keptCallIds.has(String(part.toolCallId)))
        .map(renderPart)
        .filter(Boolean)
      if (loose.length) out.push({ role: "user", content: loose.join("\n") })
      continue
    }
    out.push(message)
  }
  return out
}

// Keeps both ends of `text` within `cap` characters.
function excerpt(text: string, cap: number): string {
  if (text.length <= cap) return text
  const half = Math.floor((cap - 50) / 2)
  return `${text.slice(0, half)}\n[…middle of the turn left out…]\n${text.slice(-half)}`
}

export function fitTurnForWriteBack(
  messages: ModelMessage[],
  maxTokens: number
): ModelMessage[] {
  messages = portableTurn(messages)
  const before = estimateTokens(messages)
  if (before <= maxTokens) return messages
  const transcript = messages.map(render).filter(Boolean).join("\n\n")
  let cap = maxTokens * BYTES_PER_TOKEN
  let body = excerpt(transcript, cap)
  // Multi-byte text weighs more than one byte per character.
  while (tokensOf(body) > maxTokens && cap > 1_000) {
    cap = Math.floor(cap / 2)
    body = excerpt(transcript, cap)
  }
  logger.warn(
    { beforeTokens: before, afterTokens: tokensOf(body), maxTokens },
    "Write-back turn shortened to fit its budget"
  )
  return [
    {
      role: "user",
      content: `[This turn was too long to re-read in full. Below is a shortened transcript: the request first, Lor's answer last, tool results clipped.]\n\n${body}`,
    },
  ]
}
