// Transcript pruning for Claude Code's conversation file (LOR-209). MCP tools
// like Paper return base64 screenshots and large DOM/JSX dumps; each lands in
// the file twice (the tool_result sent to the model and `toolUseResult`), so a
// long session grew to 64 MB and resuming it timed out the bridge. Tool
// payloads are pruned line by line before the file is saved or restored:
// deterministic and idempotent, so prune(a + b) === prune(a) + prune(b) and
// the saved log stays an append-only prefix. Images a person pasted into a
// prompt are kept; only tool output is pruned.

// Base64 images in tool output longer than this are replaced by a note.
const IMAGE_LIMIT = 4_096
// Tool output strings longer than this keep their head and tail only. The
// kept part is well under the limit, so pruning twice changes nothing.
const TEXT_LIMIT = 50_000
const TEXT_HEAD = 20_000
const TEXT_TAIL = 5_000

type Rec = Record<string, unknown>

const isRec = (value: unknown): value is Rec =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function imageNote(mediaType: unknown, base64Length: number): string {
  const kb = Math.round((base64Length * 3) / 4 / 1024)
  const type = typeof mediaType === "string" ? `${mediaType}, ` : ""
  return `[Image (${type}${kb} KB) removed from the saved transcript to keep it small. Take it again if you still need it.]`
}

// The base64 payload of an image block: the API's `source` shape or MCP's
// `{ type: "image", data, mimeType }`.
function imageData(o: Rec): { data: string; mediaType: unknown } | null {
  if (o.type !== "image") return null
  const source = o.source
  if (
    isRec(source) &&
    source.type === "base64" &&
    typeof source.data === "string"
  ) {
    return { data: source.data, mediaType: source.media_type }
  }
  if (typeof o.data === "string") return { data: o.data, mediaType: o.mimeType }
  return null
}

const DATA_URI = /^data:(image\/[\w+.-]+);base64,/

function pruneString(text: string): string {
  if (text.length <= IMAGE_LIMIT) return text
  const uri = DATA_URI.exec(text)
  if (uri) return imageNote(uri[1], text.length - uri[0].length)
  if (text.length <= TEXT_LIMIT) return text
  const dropped = text.length - TEXT_HEAD - TEXT_TAIL
  return `${text.slice(0, TEXT_HEAD)}\n\n[… ${dropped} characters of tool output removed from the saved transcript …]\n\n${text.slice(-TEXT_TAIL)}`
}

// Tool output: images become text blocks (valid inside a tool_result), long
// strings are cut. Returns the same reference when nothing changed.
function pruneOutput(value: unknown): unknown {
  if (typeof value === "string") return pruneString(value)
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const pruned = pruneOutput(item)
      if (pruned !== item) changed = true
      return pruned
    })
    return changed ? next : value
  }
  if (!isRec(value)) return value
  const image = imageData(value)
  if (image) {
    return image.data.length > IMAGE_LIMIT
      ? { type: "text", text: imageNote(image.mediaType, image.data.length) }
      : value
  }
  return mapValues(value, pruneOutput)
}

function mapValues(o: Rec, fn: (value: unknown, key: string) => unknown): Rec {
  let next: Rec | null = null
  for (const [key, child] of Object.entries(o)) {
    const pruned = fn(child, key)
    if (pruned !== child) {
      next ??= { ...o }
      next[key] = pruned
    }
  }
  return next ?? o
}

// Finds tool output anywhere in an entry (subagent progress entries nest
// whole messages): tool_result blocks' content and `toolUseResult`.
function pruneEntry(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const pruned = pruneEntry(item)
      if (pruned !== item) changed = true
      return pruned
    })
    return changed ? next : value
  }
  if (!isRec(value)) return value
  if (value.type === "tool_result") {
    return mapValues(value, (child, key) =>
      key === "content" ? pruneOutput(child) : child
    )
  }
  return mapValues(value, (child, key) =>
    key === "toolUseResult" ? pruneOutput(child) : pruneEntry(child)
  )
}

function pruneLine(line: string): string {
  // Nothing in a short line reaches either limit.
  if (line.length <= IMAGE_LIMIT) return line
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return line
  }
  const pruned = pruneEntry(entry)
  return pruned === entry ? line : JSON.stringify(pruned)
}

export function pruneClaudeLog(text: string): string {
  let changed = false
  const lines = text.split("\n").map((line) => {
    const pruned = pruneLine(line)
    if (pruned !== line) changed = true
    return pruned
  })
  return changed ? lines.join("\n") : text
}
