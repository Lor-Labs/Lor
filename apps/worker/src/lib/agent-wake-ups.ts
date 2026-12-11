import { and, asc, count, db, eq, inArray, lte, schema } from "@repo/db"
import {
  type AgentWakeUps,
  addInboxNote,
  wakeUpInboxNote,
} from "@repo/lor/channel-agent"
import type { ServerToClientEvents } from "@repo/realtime-types/events"
import {
  AGENT_INBOX_FLUSH_JOB,
  type AgentInboxFlushJobData,
} from "@repo/realtime-types/queues"
import { channelRoom } from "@repo/realtime-types/rooms"
import type { Emitter } from "@socket.io/redis-emitter"
import type { Queue } from "bullmq"
import { logger } from "@/lib/logger"

// The channel agent's wake-ups (reference/always-on-agents.md, decision 10):
// `wake_up` stores one, and the minute sweep puts each due one in the
// channel's inbox in the wake lane.

const MAX_MINUTES = 30 * 24 * 60
const PENDING_MAX = 20
const SWEEP_BATCH = 100
// Compaction waits for a wake-up this close: that turn will run anyway.
const COMPACT_WAKE_UP_MARGIN_MS = 15 * 60_000

type Deps = { emitter: Emitter<ServerToClientEvents> }

// The chat's Follow-ups list; one set in a turn about no chat is in none.
function emitUpdated(deps: Deps, channelId: string | null) {
  if (!channelId) return
  deps.emitter
    .to(channelRoom(channelId))
    .emit("agent:wake-ups:updated", { channelId })
}

// When `at` or `inMinutes` asks for, within a minute and 30 days. A string
// is an error for the model.
function dueTime(input: { inMinutes?: number; at?: string }): Date | string {
  if (input.inMinutes !== undefined && input.at !== undefined) {
    return "Give inMinutes or at, not both."
  }
  if (input.inMinutes !== undefined) {
    const minutes = Math.round(input.inMinutes)
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_MINUTES) {
      return "inMinutes must be from 1 to 43200."
    }
    return new Date(Date.now() + minutes * 60_000)
  }
  if (input.at !== undefined) {
    // An offset is required: a bare time would be read in the server's zone.
    if (!/(Z|[+-]\d\d:?\d\d)$/i.test(input.at.trim())) {
      return "at needs an offset, like 2026-11-21T15:00:00-05:00."
    }
    const at = new Date(input.at)
    const ahead = at.getTime() - Date.now()
    if (Number.isNaN(at.getTime())) return "at is not an ISO 8601 time."
    if (ahead < 60_000 || ahead > MAX_MINUTES * 60_000) {
      return "at must be between a minute and 30 days from now."
    }
    return at
  }
  return "Give inMinutes or at."
}

export function agentWakeUpExecutors(
  deps: Deps,
  input: {
    workspaceId: string
    agentId: string
    // The conversation that sets the wake-up, which it wakes.
    conversationId: string
    // A chat's turn that answers in a thread sets it for that thread's
    // conversation, so the follow-up is said there (decision 61).
    home?: () => Promise<string>
    channelId: string | null
    runId: string
    askedById: string | null
  }
): AgentWakeUps {
  return {
    schedule: async ({ note, inMinutes, at }) => {
      const dueAt = dueTime({
        ...(inMinutes !== undefined ? { inMinutes } : {}),
        ...(at !== undefined ? { at } : {}),
      })
      if (typeof dueAt === "string") return { ok: false, error: dueAt }
      const conversationId =
        (await input.home?.().catch(() => null)) ?? input.conversationId
      const [pending] = await db
        .select({ value: count() })
        .from(schema.agentWakeUp)
        .where(
          and(
            eq(schema.agentWakeUp.conversationId, conversationId),
            eq(schema.agentWakeUp.status, "pending")
          )
        )
      if ((pending?.value ?? 0) >= PENDING_MAX) {
        return {
          ok: false,
          error: `You have ${PENDING_MAX} wake-ups pending here. Cancel one you no longer need first.`,
        }
      }
      const [row] = await db
        .insert(schema.agentWakeUp)
        .values({
          workspaceId: input.workspaceId,
          channelId: input.channelId,
          conversationId,
          dueAt,
          note: note.trim(),
          runId: input.runId,
          askedById: input.askedById,
        })
        .returning({
          id: schema.agentWakeUp.id,
          dueAt: schema.agentWakeUp.dueAt,
        })
      if (!row) throw new Error("Wake-up insert returned no row")
      emitUpdated(deps, input.channelId)
      return { ok: true, wakeUpId: row.id, dueAt: row.dueAt.toISOString() }
    },
    cancel: async ({ wakeUpId }) => {
      const cancelled = await db
        .update(schema.agentWakeUp)
        .set({ status: "cancelled", cancelledAt: new Date() })
        .where(
          and(
            eq(schema.agentWakeUp.id, wakeUpId),
            // Any of this agent's: "Open right now" lists them all.
            inArray(
              schema.agentWakeUp.conversationId,
              db
                .select({ id: schema.agentConversation.id })
                .from(schema.agentConversation)
                .where(eq(schema.agentConversation.agentId, input.agentId))
            ),
            eq(schema.agentWakeUp.status, "pending")
          )
        )
        .returning({
          id: schema.agentWakeUp.id,
          channelId: schema.agentWakeUp.channelId,
        })
      if (!cancelled[0]) {
        return { ok: false, error: "You have no pending wake-up with that id." }
      }
      // The wake-up's own chat shows it, not the turn's.
      emitUpdated(deps, cancelled[0].channelId)
      return { ok: true }
    },
  }
}

// The minute sweep: each due wake-up is marked fired and becomes an inbox
// item in one transaction, then the channel's inbox is read.
export async function sweepDueWakeUps(
  deps: Deps & { agentInboxQueue: Queue<AgentInboxFlushJobData> }
): Promise<void> {
  const due = await db
    .select({
      id: schema.agentWakeUp.id,
      workspaceId: schema.agentWakeUp.workspaceId,
      channelId: schema.agentWakeUp.channelId,
      conversationId: schema.agentWakeUp.conversationId,
      note: schema.agentWakeUp.note,
      createdAt: schema.agentWakeUp.createdAt,
    })
    .from(schema.agentWakeUp)
    .where(
      and(
        eq(schema.agentWakeUp.status, "pending"),
        lte(schema.agentWakeUp.dueAt, new Date())
      )
    )
    .orderBy(asc(schema.agentWakeUp.dueAt))
    .limit(SWEEP_BATCH)
  if (due.length === 0) return

  const channels = new Set<string | null>()
  const conversations = new Set<string>()
  const delivered: string[] = []
  for (const wakeUp of due) {
    // Claimed first, so a cancel that wins skips the note and a delivery
    // that wins makes the cancel report nothing to cancel. One transaction:
    // a failed note rolls back the claim and the wake-up stays pending.
    try {
      const fired = await db.transaction(async (tx) => {
        const [claimed] = await tx
          .update(schema.agentWakeUp)
          .set({ status: "fired", firedAt: new Date() })
          .where(
            and(
              eq(schema.agentWakeUp.id, wakeUp.id),
              eq(schema.agentWakeUp.status, "pending")
            )
          )
          .returning({ id: schema.agentWakeUp.id })
        if (!claimed) return false
        await addInboxNote(
          {
            workspaceId: wakeUp.workspaceId,
            channelId: wakeUp.channelId,
            conversationId: wakeUp.conversationId,
            source: "wake_up",
            sourceId: wakeUp.id,
            note: wakeUpInboxNote({
              setAt: wakeUp.createdAt,
              note: wakeUp.note,
            }),
            lane: "wake",
          },
          tx
        )
        return true
      })
      if (!fired) continue
      channels.add(wakeUp.channelId)
      conversations.add(wakeUp.conversationId)
      delivered.push(wakeUp.id)
    } catch (err) {
      logger.error({ err, wakeUpId: wakeUp.id }, "Wake-up delivery failed")
    }
  }
  for (const channelId of channels) emitUpdated(deps, channelId)
  for (const conversationId of conversations) {
    await deps.agentInboxQueue
      .add(AGENT_INBOX_FLUSH_JOB, { conversationId })
      .catch((err) =>
        logger.error({ err, conversationId }, "Wake-up inbox flush failed")
      )
  }
  logger.info({ fired: delivered.length }, "Wake-ups fired")
}

export async function wakeUpDueSoon(conversationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.agentWakeUp.id })
    .from(schema.agentWakeUp)
    .where(
      and(
        eq(schema.agentWakeUp.conversationId, conversationId),
        eq(schema.agentWakeUp.status, "pending"),
        lte(
          schema.agentWakeUp.dueAt,
          new Date(Date.now() + COMPACT_WAKE_UP_MARGIN_MS)
        )
      )
    )
    .limit(1)
  return Boolean(row)
}
