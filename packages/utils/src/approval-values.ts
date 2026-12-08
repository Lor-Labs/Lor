// How an approval card lays out a gated tool call's arguments, shared by web
// and mobile. It knows nothing about any tool: the shape of each value
// decides. A short value sits beside its name, long text gets a block under
// it, lists and groups nest.

export type ApprovalValueNode =
  | {
      kind: "scalar"
      name: string
      text: string
      // literal: a number, true/false or null. empty: "", [] or {}.
      tone: "text" | "literal" | "empty"
    }
  | { kind: "block"; name: string; text: string; lines: number }
  | {
      kind: "group"
      name: string
      // "3 items" for a list; empty for a group of named values.
      summary: string
      children: ApprovalValueNode[]
    }

// A block taller than this folds, with a "Show all N lines" row.
export const APPROVAL_BLOCK_FOLD_LINES = 8
const BLOCK_FOLD_CHARS = 640
const SHORT_VALUE_MAX_CHARS = 64
const MAX_DEPTH = 4
// Rows one card may show, counted across every nested list and object: past
// it the rest of a value is one foldable JSON block, so a huge argument
// never mounts thousands of rows.
const MAX_ROWS = 200
type Budget = { left: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function lineCount(text: string): number {
  return text.split("\n").length
}

function node(
  name: string,
  value: unknown,
  depth: number,
  budget: Budget,
  // Rows kept for the siblings after this one, at every level above: a
  // large value folds to JSON before it takes the rows they need.
  reserved: number
): ApprovalValueNode {
  budget.left -= 1
  if (typeof value === "string") {
    if (value === "") return { kind: "scalar", name, text: '""', tone: "empty" }
    return value.includes("\n") || value.length > SHORT_VALUE_MAX_CHARS
      ? { kind: "block", name, text: value, lines: lineCount(value) }
      : { kind: "scalar", name, text: value, tone: "text" }
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value === undefined
  ) {
    return {
      kind: "scalar",
      name,
      text: String(value ?? null),
      tone: "literal",
    }
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return { kind: "scalar", name, text: "[]", tone: "empty" }
    }
    if (depth >= MAX_DEPTH || value.length > budget.left - reserved) {
      return jsonBlock(name, value)
    }
    return {
      kind: "group",
      name,
      summary: value.length === 1 ? "1 item" : `${value.length} items`,
      children: value.map((item, index) =>
        node(
          String(index),
          item,
          depth + 1,
          budget,
          reserved + value.length - 1 - index
        )
      ),
    }
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) {
      return { kind: "scalar", name, text: "{}", tone: "empty" }
    }
    if (depth >= MAX_DEPTH || entries.length > budget.left - reserved) {
      return jsonBlock(name, value)
    }
    return {
      kind: "group",
      name,
      summary: "",
      children: entries.map(([key, item], index) =>
        node(
          key,
          item,
          depth + 1,
          budget,
          reserved + entries.length - 1 - index
        )
      ),
    }
  }
  return { kind: "scalar", name, text: String(value), tone: "text" }
}

// Past the nesting cap a value is shown as its JSON rather than dropped.
function jsonBlock(name: string, value: unknown): ApprovalValueNode {
  const text = approvalArgumentsJson(value)
  return { kind: "block", name, text, lines: lineCount(text) }
}

// Every argument, by its own name, in the order the model sent it.
export function approvalValueNodes(args: unknown): ApprovalValueNode[] {
  const budget: Budget = { left: MAX_ROWS }
  if (!isRecord(args)) {
    return args === undefined || args === null
      ? []
      : [node("value", args, 0, budget, 0)]
  }
  const entries = Object.entries(args)
  return entries.map(([key, value], index) =>
    node(key, value, 0, budget, entries.length - 1 - index)
  )
}

export function approvalBlockFolds(block: {
  text: string
  lines: number
}): boolean {
  return (
    block.lines > APPROVAL_BLOCK_FOLD_LINES ||
    block.text.length > BLOCK_FOLD_CHARS
  )
}

// Characters to give the name column (the longest name plus a gap) so sibling
// values line up; a very long name wraps instead of pushing values away.
export function approvalNameLane(nodes: ApprovalValueNode[]): number {
  const longest = Math.max(
    0,
    ...nodes.flatMap((item) =>
      item.kind === "block" ? [] : [item.name.length]
    )
  )
  return Math.min(Math.max(longest + 2, 8), 22)
}

// The call as it is sent, for the card's JSON view.
export function approvalArgumentsJson(args: unknown): string {
  return JSON.stringify(args ?? {}, null, 2)
}
