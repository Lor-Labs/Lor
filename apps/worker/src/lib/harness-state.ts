import { and, asc, db, eq, inArray, schema, sql } from "@repo/db"
import { loadHarnessState, ownerWhere } from "@repo/lor/harness-store"
import {
  type HarnessOwner,
  type HarnessStateStore,
  pruneClaudeLog,
  type SaveHarnessStateInput,
  SessionCoreError,
} from "@repo/lor/session-core"
import { WORKER_ID } from "@/lib/worker-id"

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export { loadHarnessState }

function ownerColumns(owner: HarnessOwner) {
  return "sessionId" in owner
    ? { sessionId: owner.sessionId }
    : { voiceSessionId: owner.voiceSessionId }
}

// The answer of a turn this run already saved, for an attempt retried after
// the save committed: the assistant text after the run's last user prompt in
// its own log chunks. Null when the run saved nothing. Pi's log has
// {type: "message"} lines; Claude Code's has {type: "user" | "assistant"},
// where tool results are user lines too, and meta, compaction summary and
// subagent lines are not the conversation's own turns. Codex's rollout has
// {type: "response_item", payload: {type: "message", role, content}}, its
// text parts typed input_text and output_text.
export async function savedTurnText(runId: string): Promise<string | null> {
  const [run] = await db
    .select({ context: schema.agentRun.context })
    .from(schema.agentRun)
    .where(eq(schema.agentRun.id, runId))
  if (run?.context?.harnessPartial) return null
  const chunks = await db
    .select({ content: schema.harnessLog.content })
    .from(schema.harnessLog)
    .where(eq(schema.harnessLog.runId, runId))
    .orderBy(asc(schema.harnessLog.seq))
  if (chunks.length === 0) return null
  let text = ""
  for (const line of chunks
    .map((c) => c.content)
    .join("")
    .split("\n")) {
    if (!line.trim()) continue
    type Message = { role?: unknown; content?: unknown }
    const entry = JSON.parse(line) as {
      type?: unknown
      isMeta?: unknown
      isSidechain?: unknown
      isCompactSummary?: unknown
      message?: Message
      payload?: Message & { type?: unknown }
    }
    const pi = entry.type === "message"
    const claudeCode =
      (entry.type === "user" || entry.type === "assistant") &&
      !entry.isMeta &&
      !entry.isSidechain &&
      !entry.isCompactSummary
    const codex =
      entry.type === "response_item" && entry.payload?.type === "message"
    if (!(pi || claudeCode || codex)) continue
    const message = codex ? entry.payload : entry.message
    const content = message?.content
    const parts = (
      Array.isArray(content)
        ? content
        : typeof content === "string"
          ? [{ type: "text", text: content }]
          : []
    ) as { type?: unknown; text?: unknown }[]
    const textOf = (part: { type?: unknown }) =>
      part.type === "text" ||
      part.type === "input_text" ||
      part.type === "output_text"
    if (message?.role === "user") {
      if (pi || parts.some(textOf)) text = ""
      continue
    }
    if (message?.role !== "assistant") continue
    for (const part of parts) {
      if (textOf(part) && typeof part.text === "string") text += part.text
    }
  }
  return text
}

// A "prune" save (Claude Code, LOR-209): each saved chunk pruned in place,
// keeping its run and with its offset recalculated, when together they start
// the new log; the rest appends under this run. Null: store it as "replace".
async function prunedChunks(
  tx: Tx,
  input: SaveHarnessStateInput,
  expected: NonNullable<SaveHarnessStateInput["expected"]>
) {
  const chunks = await tx
    .select({
      seq: schema.harnessLog.seq,
      byteOffset: schema.harnessLog.byteOffset,
      content: schema.harnessLog.content,
    })
    .from(schema.harnessLog)
    .innerJoin(
      schema.harnessState,
      eq(schema.harnessLog.harnessStateId, schema.harnessState.id)
    )
    .where(
      and(
        ownerWhere(input.owner),
        eq(schema.harnessState.workspaceId, input.workspaceId),
        eq(schema.harnessState.kind, input.binding.kind),
        eq(schema.harnessState.sha256, expected.sha256)
      )
    )
    .orderBy(asc(schema.harnessLog.seq))
  let prefix = ""
  let byteOffset = 0
  const updates: { seq: number; byteOffset: number; content: string }[] = []
  for (const chunk of chunks) {
    const content = pruneClaudeLog(chunk.content)
    if (content !== chunk.content || byteOffset !== chunk.byteOffset) {
      updates.push({ seq: chunk.seq, byteOffset, content })
    }
    prefix += content
    byteOffset += Buffer.byteLength(content, "utf8")
  }
  if (chunks.length === 0 || !input.log.text.startsWith(prefix)) return null
  return {
    updates,
    priorBytes: byteOffset,
    rest: input.log.text.slice(prefix.length),
  }
}

// Writes one save inside the caller's transaction, so the turn's counters and
// stop reason commit with it. Guards: the claiming run still holds its lease
// at the same attempt, and the saved head is still the one this turn loaded.
// "replace" (after Pi converted an older format) swaps in the whole log.
export async function writeHarnessState(
  tx: Tx,
  input: SaveHarnessStateInput
): Promise<void> {
  const { log, expected } = input
  const whole = log.kind !== "append"
  if (
    (whole ? 0 : (expected?.byteLength ?? 0)) +
      Buffer.byteLength(log.text, "utf8") !==
    input.head.byteLength
  ) {
    throw new SessionCoreError(
      "corrupt_state",
      "Harness log bytes do not match the new head length"
    )
  }

  const lease = await tx
    .select({ id: schema.agentRun.id })
    .from(schema.agentRun)
    .where(
      and(
        eq(schema.agentRun.id, input.claim.runId),
        eq(schema.agentRun.leaseOwner, WORKER_ID),
        eq(schema.agentRun.attempt, input.claim.attempt),
        inArray(schema.agentRun.state, ["working", "finalizing"])
      )
    )
    .for("update")
    .then((r) => r[0])
  if (!lease) {
    throw new SessionCoreError(
      "lease_lost",
      `Run ${input.claim.runId} no longer holds its lease`
    )
  }

  const values = {
    adapterVersion: input.binding.adapterVersion,
    formatVersion: input.binding.formatVersion,
    harnessSessionId: input.head.harnessSessionId,
    logFileName: input.head.logFileName,
    entryCount: input.head.entryCount,
    headEntryId: input.head.headEntryId,
    byteLength: input.head.byteLength,
    sha256: input.head.sha256,
    continuation: input.continuation,
    lastRunId: input.claim.runId,
  }
  const pruned =
    log.kind === "prune" && expected
      ? await prunedChunks(tx, input, expected)
      : null
  const replace = whole && !pruned
  const text = pruned ? pruned.rest : log.text
  const priorBytes = pruned
    ? pruned.priorBytes
    : replace
      ? 0
      : (expected?.byteLength ?? 0)
  const addedChunks = text.length > 0 ? 1 : 0
  const returning = {
    id: schema.harnessState.id,
    chunkCount: schema.harnessState.chunkCount,
  }

  const state = expected
    ? await tx
        .update(schema.harnessState)
        .set({
          ...values,
          chunkCount: replace
            ? addedChunks
            : sql`${schema.harnessState.chunkCount} + ${addedChunks}`,
        })
        .where(
          and(
            ownerWhere(input.owner),
            eq(schema.harnessState.workspaceId, input.workspaceId),
            eq(schema.harnessState.kind, input.binding.kind),
            eq(schema.harnessState.sha256, expected.sha256),
            eq(schema.harnessState.byteLength, expected.byteLength)
          )
        )
        .returning(returning)
        .then((r) => r[0])
    : await tx
        .insert(schema.harnessState)
        .values({
          ...values,
          ...ownerColumns(input.owner),
          workspaceId: input.workspaceId,
          kind: input.binding.kind,
          chunkCount: addedChunks,
        })
        .onConflictDoNothing()
        .returning(returning)
        .then((r) => r[0])
  if (!state) {
    throw new SessionCoreError(
      "head_conflict",
      "The saved head changed since this turn loaded it"
    )
  }

  if (replace && expected) {
    await tx
      .delete(schema.harnessLog)
      .where(eq(schema.harnessLog.harnessStateId, state.id))
  }
  for (const update of pruned?.updates ?? []) {
    await tx
      .update(schema.harnessLog)
      .set({ content: update.content, byteOffset: update.byteOffset })
      .where(
        and(
          eq(schema.harnessLog.harnessStateId, state.id),
          eq(schema.harnessLog.seq, update.seq)
        )
      )
  }
  if (addedChunks > 0) {
    await tx.insert(schema.harnessLog).values({
      harnessStateId: state.id,
      seq: state.chunkCount - 1,
      byteOffset: priorBytes,
      content: text,
      runId: input.claim.runId,
    })
  }
}

export const harnessStateStore: HarnessStateStore = {
  load: loadHarnessState,
  save: (input) => db.transaction((tx) => writeHarnessState(tx, input)),
}
