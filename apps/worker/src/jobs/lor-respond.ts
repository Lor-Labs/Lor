import { checkCredits, recordUsage } from "@repo/billing"
import {
  and,
  db,
  eq,
  isNull,
  isUniqueViolation,
  LOR_USER_ID,
  ne,
  or,
  pgSafe,
  schema,
  sql,
} from "@repo/db"
import { findAgentSessionByThreadRoot } from "@repo/db/queries/agent-sessions"
import { channelAgentId } from "@repo/db/queries/agents"
import {
  assertHostedHarness,
  BetaAccessError,
} from "@repo/db/queries/beta-access"
import {
  EMPTY_LOR_RUN_SCOPE,
  resolveChannelAccess,
  resolveLorRunScope,
} from "@repo/db/queries/channel-access"
import {
  HarnessAccountLimitError,
  PLAN_LIMIT_AGENT_HINT,
  resolveHarnessAccount,
} from "@repo/db/queries/personal-accounts"
import type {
  ClaudeCodeMode,
  HarnessAccountRoute,
  Loop,
  LorMemory,
  LorReasoningSegment,
  LorToolCall,
} from "@repo/db/schema"
import { withContext } from "@repo/logger"
import {
  ClaudeCodeTurnError,
  formatSpeakerLine,
  groundCitations,
  InferenceConfigError,
  pausedTurnExpired,
  respond,
  SandboxCapacityError,
  SandboxStartingError,
  SandboxUnavailableError,
  writeBack,
} from "@repo/lor"
import { saveHandoffNote } from "@repo/lor/act-runs"
import type { ProposeLoopExecutor } from "@repo/lor/loops"
import type { StartPlanInput } from "@repo/lor/plans"
import { toRealtimePlan } from "@repo/lor/plans"
import type { ProposeChangeExecutor } from "@repo/lor/proposals"
import {
  recordPromptTouches,
  recordRunTouches,
  recordToolTouches,
  type TouchTarget,
} from "@repo/lor/touches"
import {
  buildMessageFanout,
  loadThreadSummary,
  lorReplyPreviewContent,
  sendInstructionsProposalPush,
  sendMessagePushNotifications,
  sendReactionPushNotification,
} from "@repo/messaging"
import type {
  LorRespondJobData,
  RealtimeMessageMention,
} from "@repo/realtime-types"
import type { ServerToClientEvents } from "@repo/realtime-types/events"
import type { AgentInboxFlushJobData } from "@repo/realtime-types/queues"
import {
  channelRoom,
  threadRoom,
  userRoom,
  workspaceRoom,
} from "@repo/realtime-types/rooms"
import {
  assertHarnessEnabled,
  HARNESS_LABELS,
  HarnessDisabledError,
  isCodeSessionHarness,
} from "@repo/utils/features"
import { harnessKeyPick } from "@repo/utils/inference"
import { LOR_STOPPED_EMPTY_TEXT } from "@repo/utils/lor"
import type { Emitter } from "@socket.io/redis-emitter"
import type { Job, Queue } from "bullmq"
import type { createClient } from "redis"
import { claimAgentRun, delayJobUntil, LeaseLostError } from "@/lib/agent-run"
import {
  type HelperOutcome,
  reportHelperRun,
  reportHelperTurn,
  sessionAgentsNote,
  turnBrief,
  wakeSessionAgents,
} from "@/lib/agent-session-tools"
import {
  notifyApprovalParked,
  scheduleApprovalEscalation,
  scheduleParkedBridgeRelease,
} from "@/lib/approval-notify"
import { createProposalCard } from "@/lib/change-proposal"
import { loadHarnessState, savedTurnText } from "@/lib/harness-state"
import { logger } from "@/lib/logger"
import {
  loadLoopRun,
  loopRunContext,
  markLoopFireRun,
  settleLoopRun,
} from "@/lib/loop-session"
import { loadConversation } from "@/lib/lor-conversation"
import { createLoopCard } from "@/lib/lor-loop"
import { overlapNoticeClaim } from "@/lib/overlap"
import { loadPausedDecisions } from "@/lib/paused-turn"
import { buildTurnDelta } from "@/lib/run-continuation"
import { noopRunEventWriter } from "@/lib/run-events"
import { drainScopeQueue } from "@/lib/run-queue"
import { turnSandboxMode } from "@/lib/sandbox-mode"
import { saveSessionCommands } from "@/lib/session-commands"
import {
  sessionCardPoster,
  sessionGitExecutors,
  sessionLink,
  sessionPreviewPoster,
  sessionTurnActor,
} from "@/lib/session-git"
import { titleSessionOnFirstRun } from "@/lib/session-title"
import { updateStreamMentionState } from "@/lib/stream-mentions"
import { briefActEvent, loadTriggerRun } from "@/lib/trigger-session"
import {
  notifyUncommittedLines,
  notifyWorkspaceActivity,
} from "@/lib/workspace-activity"
import { sessionArchived, sessionGateContext } from "@/lib/writeback-gate"

// Matches the worker's createClient (bare RedisClientType mismatches its generics).
type RedisClient = ReturnType<typeof createClient>

// Batch streamed tokens so we publish ~every 24 chars, not per chunk.
const FLUSH_THRESHOLD = 24
// Credits left below which the optional write-back is skipped.
const WRITEBACK_MIN_CREDITS = 50

const LOR_ERROR_FALLBACK =
  "I ran into an error answering that. Please try again."

const OUT_OF_CREDITS_MESSAGE =
  "This workspace is out of Lor credits. An admin can top up in Settings → Billing."

const SANDBOX_CAPACITY_MESSAGE =
  "Lor's sandboxes are at capacity right now. Please try again in a few minutes."

const SANDBOX_STARTING_MESSAGE =
  "This session's sandbox is taking longer than usual to start. Send your message again in a minute."

const SANDBOX_UNAVAILABLE_MESSAGE =
  "This session's sandbox is no longer available. Send your message again and Lor will start a new one."

// Retry a transient read before handing the paused turn back to Claude.
// Missing task rows cannot be rebuilt from its later partial updates.
async function loadPausedRunningTasks(
  runId: string,
  retriedCalls: LorToolCall[]
) {
  const retried = new Map(retriedCalls.map((call) => [call.toolCallId, call]))
  for (let attempt = 0; ; attempt++) {
    try {
      const rows = await db
        .select({ toolCalls: schema.message.lorToolCalls })
        .from(schema.agentRun)
        .innerJoin(
          schema.message,
          eq(schema.agentRun.messageId, schema.message.id)
        )
        .where(eq(schema.agentRun.id, runId))
      return (rows[0]?.toolCalls ?? [])
        .map((call) => retried.get(call.toolCallId) ?? call)
        .filter((call) => call.task?.status === "running")
    } catch (err) {
      if (attempt >= 2) throw err
      logger.warn({ err, runId }, "Retrying the paused turn's task read")
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
}

export function createLorRespondProcessor(
  emitter: Emitter<ServerToClientEvents>,
  redis: RedisClient,
  respondQueue: Queue<LorRespondJobData>,
  agentInboxQueue: Queue<AgentInboxFlushJobData>
) {
  return (job: Job<LorRespondJobData>, token?: string) =>
    withContext(
      { jobId: job.id, jobName: job.name, channelId: job.data.channelId },
      async () => {
        const {
          lorMessageId,
          channelId,
          threadRootId,
          contextThreadRootId,
          triggerMessageId,
        } = job.data
        logger.info(
          { queueWaitMs: Date.now() - job.timestamp },
          "Lor job picked up"
        )
        const room = threadRootId
          ? threadRoom(threadRootId)
          : channelRoom(channelId)

        // Once this run is terminal, start the follow-up run for anything the
        // scope queued while it was active. Fire-and-forget: draining must
        // never affect the finished run.
        const drainQueue = () => {
          const runId = job.data.runId
          if (!runId) return
          void drainScopeQueue({ runId, emitter, respondQueue }).catch((err) =>
            logger.error({ err, runId }, "Scope queue drain failed")
          )
        }

        // The plan anchored to this run's thread root, when one exists.
        // Mutable: start_plan can create one mid-run, and every settle path
        // below must see it (a const capture would strand it running forever).
        let plan = threadRootId
          ? await db
              .select()
              .from(schema.plan)
              .where(eq(schema.plan.threadRootId, threadRootId))
              .limit(1)
              .then((rows) => rows[0] ?? null)
          : null
        const emitPlanUpdated = (
          row: typeof schema.plan.$inferSelect,
          meta?: { statusChanged?: boolean }
        ) => {
          emitter
            .to(channelRoom(channelId))
            .emit("plan:updated", { plan: toRealtimePlan(row) })
          // Status moves (waiting/running/terminal) change the sidebar
          // aggregate; step-only updates don't.
          if (meta?.statusChanged) notifyWorkspaceActivity(row.workspaceId)
        }
        // Park the plan when its run ends. `waiting_for_input` only from
        // `running` — completed/waiting_for_approval set by tools stand.
        // `completed` is terminal for every outcome: a failure after
        // complete_plan (fanout, write-back) must never flip a finished plan
        // back to failed.
        let planSettled = false
        let planSettlementOutcome: "complete" | "failed" | "stopped" = "failed"
        // Set once the run is known to be in a loop's session; a fire's
        // outcome feeds the loop's failure count (lib/loop-session).
        let loopRun: { loop: Loop; isFire: boolean } | null = null
        let loopSettled = false
        const settlePlan = async (
          outcome: "complete" | "failed" | "stopped",
          stopReason?: string
        ) => {
          if (loopRun?.isFire && threadRootId && !loopSettled) {
            loopSettled = true
            await settleLoopRun(
              { emitter, redis },
              loopRun.loop.id,
              threadRootId,
              { outcome, stopReason }
            ).catch((err) =>
              logger.error({ err, lorMessageId }, "Loop settlement failed")
            )
          }
          planSettlementOutcome = outcome
          if (!plan) {
            planSettled = true
            return
          }
          try {
            const fresh = await db
              .select({ status: schema.plan.status, steps: schema.plan.steps })
              .from(schema.plan)
              .where(eq(schema.plan.id, plan.id))
              .limit(1)
              .then((rows) => rows[0])
            if (!fresh) {
              planSettled = true
              return
            }
            const status =
              fresh.status === "completed"
                ? "completed"
                : outcome === "failed"
                  ? "failed"
                  : outcome === "stopped"
                    ? "stopped"
                    : fresh.status === "running"
                      ? "waiting_for_input"
                      : fresh.status
            // Nothing is running once the run settles — demote active plan
            // steps so the card stops showing a spinning step (complete_plan
            // normalizes the plan itself on success).
            const steps =
              status === "completed"
                ? fresh.steps
                : fresh.steps.map((item) =>
                    item.status === "active"
                      ? { ...item, status: "pending" as const }
                      : item
                  )
            // CAS: settle only the state this run observed, and only while
            // the plan is still ours — a fast approval can start a
            // continuation before this run finishes finalizing, and that
            // run's state must not be clobbered.
            const updated = await db
              .update(schema.plan)
              .set({ status, activeRunId: null, steps })
              .where(
                and(
                  eq(schema.plan.id, plan.id),
                  eq(schema.plan.status, fresh.status),
                  job.data.runId
                    ? or(
                        eq(schema.plan.activeRunId, job.data.runId),
                        isNull(schema.plan.activeRunId)
                      )
                    : undefined
                )
              )
              .returning()
              .then((rows) => rows[0])
            planSettled = true
            if (updated)
              emitPlanUpdated(updated, {
                statusChanged: status !== fresh.status,
              })
            else
              logger.warn(
                { planId: plan.id, outcome, observed: fresh.status },
                "Plan settle skipped; status moved under us"
              )
          } catch (err) {
            logger.warn({ err, planId: plan.id }, "Plan settle failed")
            throw err
          }
        }

        // Channel feeds learn about threaded replies only via
        // message:thread:updated — the placeholder emitted one at creation
        // with an empty pending preview, so every settle must broadcast the
        // recomputed summary or channel viewers keep a "thinking" footer
        // until reload (the stream frames go to the thread room only).
        const emitThreadSummary = async () => {
          if (!threadRootId) return
          try {
            const summary = await loadThreadSummary(channelId, threadRootId)
            emitter
              .to(channelRoom(channelId))
              .emit("message:thread:updated", summary)
          } catch (err) {
            logger.warn({ err, threadRootId }, "Thread summary emit failed")
          }
        }

        // Session touches are recorded as the run works (tool results,
        // pasted links); set once the run may spend.
        let touchTarget: TouchTarget | null = null
        const saveTouches = (saved: Promise<boolean>) => {
          void saved
            .then((changed) => {
              if (changed && threadRootId) {
                emitter
                  .to(threadRoom(threadRootId))
                  .emit("session:touches:updated", { threadRootId })
              }
            })
            .catch((err) =>
              logger.warn({ err, threadRootId }, "Recording touches failed")
            )
        }

        // Claim the durable run: lease + attempt accounting + event writer.
        // Legacy jobs (no run row) proceed with a no-op writer, exactly as
        // before durable runs existed.
        const emitRouted = (
          messageIds: string[],
          outcome: "steered" | "queued"
        ) => {
          if (!job.data.runId) return
          for (const messageId of messageIds) {
            emitter.to(room).emit("message:routed", {
              channelId,
              threadRootId,
              messageId,
              outcome,
              runId: job.data.runId,
              lorMessageId,
            })
          }
        }
        const claim = await claimAgentRun(job.data.runId, {
          // Live frame for a steer injection — the placeholder chip flips to
          // "applying new direction"; the event log already has the durable copy.
          onSteered: (e) => {
            const steerPayload = {
              channelId,
              threadRootId,
              messageId: lorMessageId,
              steeredMessageId: e.messageId,
              authorName: e.authorName,
              ...(job.data.runId ? { runId: job.data.runId } : {}),
              seq: e.seq,
            }
            emitter.to(room).emit("lor:steer", steerPayload)
            if (touchTarget) {
              saveTouches(recordPromptTouches(touchTarget, [e.text]))
            }
          },
          // The run took queued messages while it only waited on background
          // work: they leave the queue row and show in the transcript.
          onSteerQueued: (messageIds) => emitRouted(messageIds, "steered"),
          // The live turn did not take them: back in the queue row.
          onSteerRefused: (messageIds) => emitRouted(messageIds, "queued"),
        })
        if (claim.kind === "busy") {
          await delayJobUntil(job, token, claim.retryAt)
        }
        if (claim.kind === "terminal") {
          // Finished by another attempt. Still drain: a run settled before it
          // was ever claimed (e.g. stopped while queued) has no other terminal
          // transition to start its queued follow-ups.
          logger.info(
            { lorMessageId, runId: job.data.runId },
            "Run already terminal; skipping"
          )
          // A retry landing after its crashed predecessor's run went terminal
          // (or a stop that raced the claim) is the last actor that can settle
          // the plan.
          if (job.data.runId) {
            const runState = await db
              .select({ state: schema.agentRun.state })
              .from(schema.agentRun)
              .where(eq(schema.agentRun.id, job.data.runId))
              .then((rows) => rows[0]?.state)
            if (
              runState === "complete" ||
              runState === "failed" ||
              runState === "stopped"
            ) {
              await settlePlan(runState)
              await emitThreadSummary()
            }
          }
          drainQueue()
          return
        }
        const execution = claim.kind === "claimed" ? claim.execution : null
        loopRun = await loadLoopRun(threadRootId, triggerMessageId).catch(
          () => null
        )
        const triggerRun = await loadTriggerRun(
          threadRootId,
          triggerMessageId
        ).catch(() => null)
        const automated = loopRun?.isFire || triggerRun?.isEvent
        if (loopRun?.isFire && job.data.runId) {
          await markLoopFireRun(job.data.runId, loopRun.loop.id).catch((err) =>
            logger.warn({ err, lorMessageId }, "Loop fire run tag failed")
          )
        }
        // Completed plans don't resurrect on follow-up replies — a quick
        // question in a finished plan thread stays a question. Plan tools
        // reopen explicitly (update_plan flips completed back to running).
        if (plan && execution && plan.status !== "completed") {
          const claimedPlan = plan
          await db
            .update(schema.plan)
            .set({ status: "running", activeRunId: job.data.runId ?? null })
            .where(eq(schema.plan.id, claimedPlan.id))
            .returning()
            .then((rows) => {
              const row = rows[0]
              if (row)
                emitPlanUpdated(row, {
                  statusChanged: claimedPlan.status !== "running",
                })
            })
            .catch((err) =>
              logger.warn(
                { err, planId: claimedPlan.id },
                "Plan claim status write failed"
              )
            )
        }
        try {
          const runWriter = execution?.writer ?? noopRunEventWriter
          // Frame fields tying a live socket event to its persisted log entry.
          const runRef = (seq: number | undefined) => ({
            ...(runWriter.runId ? { runId: runWriter.runId } : {}),
            ...(seq !== undefined ? { seq } : {}),
          })
          let streamedContent = ""
          let streamMentionRoster: RealtimeMessageMention[] = []
          // The model, effort and fast mode the turn runs with, from its
          // saved request; the done frame carries them to the reply's label.
          let runPicks = execution?.resume?.context ?? null
          runWriter.append({ kind: "state", state: "working" })

          const emit = (
            delta: string,
            done: boolean,
            status?: "complete" | "failed",
            replace?: boolean,
            mentions?: RealtimeMessageMention[],
            stopped?: { by: string | null }
          ) => {
            const streamState = updateStreamMentionState({
              content: streamedContent,
              delta,
              replace,
              roster: streamMentionRoster,
            })
            streamedContent = streamState.content
            const resolvedMentions =
              mentions && mentions.length > 0 ? mentions : streamState.mentions
            const seq =
              delta || replace
                ? runWriter.append({
                    kind: "text",
                    delta,
                    ...(replace ? { replace: true } : {}),
                  })
                : undefined
            emitter.to(room).emit("message:stream", {
              channelId,
              threadRootId,
              messageId: lorMessageId,
              delta,
              done,
              ...(status ? { status } : {}),
              ...(replace ? { replace: true } : {}),
              ...(resolvedMentions.length > 0 || replace
                ? { mentions: resolvedMentions }
                : {}),
              ...(done && runPicks?.turnModel
                ? {
                    model: runPicks.turnModel,
                    ...(runPicks.turnEffort
                      ? { effort: runPicks.turnEffort }
                      : {}),
                    ...(runPicks.turnFast ? { fast: true } : {}),
                  }
                : {}),
              ...(done && stopped ? { stopped } : {}),
              ...runRef(seq),
            })
          }

          // Register the stream so clients can show a thinking indicator.
          emit("", false)

          if (claim.kind === "exhausted") {
            // Recovery attempts used up — the run can never continue; settle the
            // stuck pending placeholder.
            logger.warn(
              { lorMessageId, runId: job.data.runId },
              "Run out of recovery attempts; failing the message"
            )
            await db
              .update(schema.message)
              .set({ content: LOR_ERROR_FALLBACK, status: "failed" })
              .where(eq(schema.message.id, lorMessageId))
              .catch(() => {})
            emit(LOR_ERROR_FALLBACK, true, "failed", true)
            if (job.data.runId) {
              await reportHelperRun(agentInboxQueue, job.data.runId).catch(
                (err) =>
                  logger.error(
                    { err, lorMessageId },
                    "Helper session report failed"
                  )
              )
            }
            await settlePlan("failed")
            await emitThreadSummary()
            drainQueue()
            return
          }

          // Retried attempt: the lost attempt's streamed text is discarded, so
          // reset clients before the turn runs again.
          if (execution?.resume) emit("", false, undefined, true)

          // Reasoning is kept both as a legacy aggregate and ordered segments that
          // can be interleaved with tool calls at the same answer-text offset.
          // On recovery, all trails reseed from the event log so the streamed
          // record persisted at the end covers the pre-crash steps too.
          const trail = execution?.resume?.trail
          let reasoning = trail?.reasoning ?? ""
          let pendingReasoning = ""
          let eventOrder = trail?.nextOrder ?? 0
          let activeReasoningSegment: LorReasoningSegment | null = null
          const reasoningSegments: LorReasoningSegment[] = trail
            ? [...trail.reasoningSegments]
            : []
          const flushReasoning = () => {
            if (!pendingReasoning || !activeReasoningSegment) return
            const seq = runWriter.append({
              kind: "reasoning",
              delta: pendingReasoning,
              at: activeReasoningSegment.at,
              order: activeReasoningSegment.order,
            })
            const reasoningPayload = {
              channelId,
              threadRootId,
              messageId: lorMessageId,
              delta: pendingReasoning,
              at: activeReasoningSegment.at,
              order: activeReasoningSegment.order,
              ...runRef(seq),
            }
            emitter.to(room).emit("lor:reasoning", reasoningPayload)
            pendingReasoning = ""
          }
          const closeReasoningSegment = () => {
            flushReasoning()
            activeReasoningSegment = null
          }

          // Phase 1 — generate + stream. Failures retain the work so far.
          let answer: Awaited<ReturnType<typeof respond>>
          let workspaceId: string
          let gateText: string
          // A retried attempt that ran the turn again replaced the lost
          // attempt's text; the trail reseeded from it has offsets into that
          // discarded text.
          let regenerated = false
          // A session the channel's agent started: each turn's end reports
          // to the agent's inbox (reference/always-on-agents.md §6).
          let helperSession: {
            id: string
            title: string
            newBranch: string | null
          } | null = null
          // A code session's thread and the agent that briefed this turn
          // after joining it (decision 57): see wakeSessionAgents.
          let sessionPlace: {
            threadRootId: string
            briefedBy: string | null
            // The agent that started the session wrote this turn's brief.
            ownBrief: boolean
          } | null = null
          const reportToAgent = async (
            outcome: HelperOutcome,
            reply: string
          ) => {
            if (sessionPlace && execution) {
              await wakeSessionAgents(agentInboxQueue, {
                workspaceId: execution.workspaceId,
                channelId,
                threadRootId: sessionPlace.threadRootId,
                replyMessageId: lorMessageId,
                reply,
                briefedBy: sessionPlace.briefedBy,
                ownBrief: sessionPlace.ownBrief,
              }).catch((err) =>
                logger.error({ err, lorMessageId }, "Session agent wake failed")
              )
            }
            return helperSession && execution
              ? reportHelperTurn(agentInboxQueue, {
                  workspaceId: execution.workspaceId,
                  channelId,
                  runId: execution.runId,
                  session: helperSession,
                  outcome,
                  reply,
                  replyMessageId: lorMessageId,
                  ownBrief: sessionPlace?.ownBrief ?? true,
                }).catch((err) =>
                  logger.error(
                    { err, lorMessageId },
                    "Helper session report failed"
                  )
                )
              : undefined
          }
          // Tools Lor consults while answering — accumulated for the durable
          // trail persisted on the message, and streamed live via lor:tool.
          const toolCalls: LorToolCall[] = trail ? [...trail.toolCalls] : []
          // Brain pages Lor saves (explicit during the answer + autonomous
          // write-back) — accumulated for the durable record and streamed live
          // via lor:memory. Upsert by path (last write wins).
          const remembered: LorMemory[] = trail ? [...trail.remembered] : []
          const remember = (memory: LorMemory) => {
            const idx = remembered.findIndex((m) => m.path === memory.path)
            if (idx >= 0) remembered[idx] = memory
            else remembered.push(memory)
            const seq = runWriter.append({
              kind: "memory",
              path: memory.path,
              action: memory.action,
              ...(memory.nodeId ? { nodeId: memory.nodeId } : {}),
            })
            const memoryPayload = {
              channelId,
              threadRootId,
              messageId: lorMessageId,
              path: memory.path,
              action: memory.action,
              ...(memory.nodeId ? { nodeId: memory.nodeId } : {}),
              ...runRef(seq),
            }
            emitter.to(room).emit("lor:memory", memoryPayload)
          }
          // Point owner/admins at the approval screen the moment a proposal is
          // filed: a workspace-room event pops the in-app alert immediately,
          // and a push covers whoever is away. Neither may fail the answer.
          const notifyInstructionsProposal = (e: {
            version: number
            rationale: string
          }) => {
            emitter
              .to(workspaceRoom(workspaceId))
              .emit("instructions:proposal", {
                workspaceId,
                version: e.version,
              })
            return sendInstructionsProposalPush({ workspaceId, ...e }).catch(
              (err) =>
                logger.error(
                  { err, workspaceId },
                  "Instructions proposal push failed"
                )
            )
          }
          let pending = ""
          const flushPendingText = () => {
            if (!pending) return
            emit(pending, false)
            pending = ""
          }
          // A tool that started and never returned was interrupted; with no
          // status the trail would show it completed once streaming stops.
          // Settling as "error" (no person's Stop) also takes back the
          // provisional "stopped" onToolEvent gave tools a stop cut short.
          const settleInFlightTools = (status: "error" | "stopped") => {
            for (const [idx, call] of toolCalls.entries()) {
              if (
                call.status &&
                !(status === "error" && call.status === "stopped")
              )
                continue
              const interrupted: LorToolCall = { ...call, status }
              toolCalls[idx] = interrupted
              const seq = runWriter.append({
                kind: "tool",
                toolCall: interrupted,
              })
              emitter.to(room).emit("lor:tool", {
                channelId,
                threadRootId,
                messageId: lorMessageId,
                toolCall: interrupted,
                ...runRef(seq),
              })
            }
          }
          // Who pressed Stop, for the reply's "Stopped by …" note. A person's
          // Stop records stopRequestedBy; the heartbeat's automatic stops
          // (credits, workspace, key checks) don't, so they return null.
          const stopperOf = async (): Promise<{ by: string | null } | null> => {
            if (!execution) return null
            const row = await db
              .select({
                stoppedBy: schema.agentRun.stopRequestedBy,
                name: schema.user.name,
              })
              .from(schema.agentRun)
              .leftJoin(
                schema.user,
                eq(schema.user.id, schema.agentRun.stopRequestedBy)
              )
              .where(eq(schema.agentRun.id, execution.runId))
              .then((rows) => rows[0])
              .catch(() => undefined)
            return row?.stoppedBy ? { by: row.name ?? null } : null
          }
          const persistFailure = async (failureText: string) => {
            flushPendingText()
            closeReasoningSegment()
            settleInFlightTools("error")
            // One paragraph, so clients can split it from the kept output
            // (splitFailedReply).
            const failureDelta = `${streamedContent ? "\n\n" : ""}${failureText.replace(/\n{2,}/g, "\n").trim()}`
            let noticeOnly = false
            try {
              await db
                .update(schema.message)
                .set(
                  pgSafe({
                    content: streamedContent + failureDelta,
                    status: "failed" as const,
                    lorToolCalls: toolCalls,
                    lorReasoning: reasoning || null,
                    lorReasoningSegments: reasoningSegments,
                    lorMemories: remembered,
                  })
                )
                .where(eq(schema.message.id, lorMessageId))
            } catch (err) {
              // Last resort: settle the row as failed without the trail, so
              // it never stays "streaming".
              logger.error(
                { err, lorMessageId },
                "Saving the failed Lor reply failed; saving the notice only"
              )
              await db
                .update(schema.message)
                .set({
                  content: failureDelta.trim(),
                  status: "failed",
                  lorToolCalls: [],
                  lorReasoning: null,
                  lorReasoningSegments: [],
                })
                .where(eq(schema.message.id, lorMessageId))
                .then(() => {
                  noticeOnly = true
                })
                .catch((fallbackErr) =>
                  logger.error(
                    { err: fallbackErr, lorMessageId },
                    "Saving the Lor failure notice failed"
                  )
                )
            }
            emit(
              noticeOnly ? failureDelta.trim() : failureDelta,
              true,
              "failed",
              noticeOnly
            )
          }
          try {
            // Every Lor turn runs in its session's Pi conversation.
            if (!execution) throw new Error("A Lor turn needs a durable run")
            const session = threadRootId
              ? await db
                  .select({
                    id: schema.agentSession.id,
                    repoFullName: schema.agentSession.repoFullName,
                    baseBranch: schema.agentSession.baseBranch,
                    newBranch: schema.agentSession.newBranch,
                    environmentId: schema.agentSession.environmentId,
                    sourceSessionId: schema.agentSession.sourceSessionId,
                    forkedFromMessageId:
                      schema.agentSession.forkedFromMessageId,
                    harness: schema.agentSession.harness,
                    harnessCommands: schema.agentSession.harnessCommands,
                    origin: schema.agentSession.origin,
                    creatorId: schema.agentSession.creatorId,
                    title: schema.agentSession.title,
                    agentProfileId: schema.agentSession.agentProfileId,
                    // The agent that started it, whose tools it uses.
                    starterAgentId: schema.agentConversation.agentId,
                  })
                  .from(schema.agentSession)
                  .leftJoin(
                    schema.agentConversation,
                    eq(
                      schema.agentConversation.id,
                      schema.agentSession.conversationId
                    )
                  )
                  .where(eq(schema.agentSession.threadRootId, threadRootId))
                  .then((rows) => rows[0])
              : undefined
            if (!session) throw new Error("This Lor run has no session")
            if (threadRootId) {
              const brief = await turnBrief(triggerMessageId).catch(() => null)
              sessionPlace = {
                threadRootId,
                briefedBy: brief?.joined ?? null,
                // Unknown counts as its own: a report it may not need beats
                // one it never gets.
                ownBrief:
                  session.origin === "agent" && (brief?.starter ?? true),
              }
            }
            if (session.origin === "agent") {
              helperSession = {
                id: session.id,
                title: session.title ?? "Session",
                newBranch: session.newBranch,
              }
            }
            assertHostedHarness(session.harness)
            assertHarnessEnabled(session.harness)
            const owner = { sessionId: session.id }
            const harnessState = await loadHarnessState(
              owner,
              execution.workspaceId
            )
            // The lost attempt saved its turn before it died: deliver that
            // answer instead of running the turn twice.
            const savedAnswer =
              execution.resume && harnessState?.lastRunId === execution.runId
                ? await savedTurnText(execution.runId)
                : null
            regenerated = Boolean(execution.resume) && savedAnswer === null
            // "Continue in Code": the first turn's background is the source
            // session's messages, labeled as the work being continued.
            const continuesSession =
              session.sourceSessionId && !harnessState
                ? await db
                    .select({ title: schema.agentSession.title })
                    .from(schema.agentSession)
                    .where(eq(schema.agentSession.id, session.sourceSessionId))
                    .then((rows) => rows[0])
                : undefined
            // A fork's first turn: its saved state is the source's, up to the
            // fork point, and no run of its own has saved yet.
            const forkedFrom =
              session.forkedFromMessageId &&
              session.sourceSessionId &&
              harnessState &&
              !harnessState.lastRunId
                ? await db
                    .select({
                      sessionId: schema.agentSession.id,
                      title: schema.agentSession.title,
                    })
                    .from(schema.agentSession)
                    .where(eq(schema.agentSession.id, session.sourceSessionId))
                    .then((rows) => rows[0])
                : undefined
            // Another adapter version saved the paused turn: it is dropped.
            const upgraded = harnessState
              ? pausedTurnExpired(harnessState)
              : false
            // The last decision on a paused turn's approval set: this run only
            // finishes that turn, with no prompt of its own.
            const continueOnly = Boolean(
              job.data.resumeApprovalId &&
                harnessState?.continuation &&
                !upgraded
            )
            // After the session's first turn, Pi's saved state holds the
            // conversation, so the prompt is only what was said since.
            const delta =
              execution.resume ||
              continueOnly ||
              !harnessState ||
              !contextThreadRootId
                ? null
                : await buildTurnDelta({
                    predecessorRunId: harnessState.lastRunId,
                    triggerMessageId: triggerMessageId ?? null,
                    scopeKey: contextThreadRootId,
                    channelId,
                    lorMessageId,
                  })
            // A resume points at the paused run too, so the next delta can
            // reach back past it.
            if ((delta || continueOnly) && harnessState?.lastRunId) {
              await execution.markContinuedFrom(harnessState.lastRunId)
            }
            // On a retry the saved request is the conversation — reloading
            // would drift (new messages may have landed since).
            const snapshot = execution.resume
              ? execution.resume
              : continueOnly
                ? { conversation: [] }
                : delta
                  ? { conversation: delta.turns }
                  : await loadConversation({
                      channelId,
                      threadRootId: contextThreadRootId,
                      lorMessageId,
                      triggerMessageId,
                    })
            const conversation =
              triggerRun?.isEvent &&
              job.data.runId &&
              !execution.resume &&
              !delta &&
              "backgroundConversation" in snapshot
                ? await briefActEvent(snapshot.conversation, {
                    triggerId: triggerRun.triggerId,
                    channelId,
                    runId: job.data.runId,
                    eventMessageId: triggerMessageId,
                  })
                : snapshot.conversation
            const backgroundConversation =
              "backgroundConversation" in snapshot
                ? snapshot.backgroundConversation
                : undefined
            // Consume only messages actually read into this snapshot. A queued
            // message sent now after the read still needs boundary injection.
            if (!execution.resume && !delta && !continueOnly) {
              await execution.markConversationLoaded(
                snapshot.conversation.flatMap((turn) =>
                  turn.messageId ? [turn.messageId] : []
                )
              )
            }

            const channel = await db
              .select({ workspaceId: schema.channel.workspaceId })
              .from(schema.channel)
              .where(eq(schema.channel.id, channelId))
              .then((r) => r[0])

            // Lor only answers in workspace channels (it's never in a DM).
            if (!channel?.workspaceId) {
              logger.warn(
                { channelId, lorMessageId },
                "Lor invoked outside a workspace channel; skipping"
              )
              await db
                .update(schema.message)
                .set({ content: LOR_ERROR_FALLBACK, status: "failed" })
                .where(eq(schema.message.id, lorMessageId))
                .catch(() => {})
              emit(LOR_ERROR_FALLBACK, true, "failed")
              await runWriter.transition("failed", { stopReason: "error" })
              execution?.stop()
              await settlePlan("failed")
              await emitThreadSummary()
              drainQueue()
              return
            }
            workspaceId = channel.workspaceId
            // A fire that waited behind a person's turn while its loop was
            // paused or completed does nothing.
            if (loopRun?.isFire && loopRun.loop.status !== "active") {
              const skipped = "Skipped: this loop is no longer running."
              await db
                .update(schema.message)
                .set({ content: skipped, status: "complete" })
                .where(eq(schema.message.id, lorMessageId))
                .catch(() => {})
              emit(skipped, true, "complete")
              await runWriter.transition("stopped", {
                stopReason: "stopped_by_user",
              })
              execution?.stop()
              await settlePlan("stopped")
              await emitThreadSummary()
              drainQueue()
              return
            }
            streamMentionRoster = await db
              .select({
                id: schema.user.id,
                name: schema.user.name,
                image: schema.user.image,
                avatarColor: schema.workspaceMember.avatarColor,
              })
              .from(schema.workspaceMember)
              .innerJoin(
                schema.user,
                eq(schema.workspaceMember.userId, schema.user.id)
              )
              .where(
                and(
                  eq(schema.workspaceMember.workspaceId, workspaceId),
                  ne(schema.user.id, LOR_USER_ID)
                )
              )
              .catch(() => [])

            touchTarget = {
              workspaceId,
              channelId,
              sessionId: session.id,
              runId: execution.runId,
            }
            saveTouches(
              recordPromptTouches(
                touchTarget,
                conversation.map((t) => t.content)
              )
            )

            // Also selects the personal payer. A failed lookup must not turn a
            // direct request into workspace-funded work.
            const triggerUserId = triggerMessageId
              ? await db
                  .select({ authorId: schema.message.authorId })
                  .from(schema.message)
                  .where(eq(schema.message.id, triggerMessageId))
                  .then((r) => r[0]?.authorId ?? null)
                  .catch(() => null)
              : null
            const usageRefs = {
              messageId: lorMessageId,
              channelId,
              userId: triggerUserId,
            }
            // Who wrote the message this turn answers: a person, not a
            // person (an agent's brief, a Loop, an event), or unknown when
            // the lookup fails or finds no author. Unknown never widens tools.
            let senderKind: Promise<"person" | "other" | "unknown"> | null =
              null
            const sender = () => {
              senderKind ??=
                triggerUserId === LOR_USER_ID || automated
                  ? Promise.resolve("other" as const)
                  : !triggerUserId
                    ? Promise.resolve("unknown" as const)
                    : db
                        .select({ isBot: schema.user.isBot })
                        .from(schema.user)
                        .where(eq(schema.user.id, triggerUserId))
                        .then((rows) =>
                          rows[0] === undefined
                            ? ("unknown" as const)
                            : rows[0].isBot
                              ? ("other" as const)
                              : ("person" as const)
                        )
                        .catch(() => "unknown" as const)
              return senderKind
            }
            const previousRun =
              continueOnly && harnessState?.lastRunId
                ? await db
                    .select({
                      context: schema.agentRun.context,
                      funding: schema.agentRun.inferenceFunding,
                      harnessAccount: schema.agentRun.harnessAccount,
                    })
                    .from(schema.agentRun)
                    .where(eq(schema.agentRun.id, harnessState.lastRunId))
                    .then((rows) => rows[0])
                : null
            const previousContext =
              execution.handle.resume?.context ?? previousRun?.context
            const pinnedAccount =
              execution.handle.harnessAccount ??
              previousRun?.harnessAccount ??
              previousContext?.harnessAccount
            if (!execution.handle.funding && previousRun?.funding)
              await execution.handle.pinInferenceFunding?.(previousRun.funding)
            const legacyUserId =
              session.harness === "claude_code"
                ? previousContext?.claudeCodeUserId
                : previousContext?.codexUserId
            const directUserId =
              !automated && triggerUserId && triggerUserId !== LOR_USER_ID
                ? triggerUserId
                : null
            const accountUserId = pinnedAccount
              ? pinnedAccount.userId
              : (legacyUserId ?? directUserId)
            // Whom the turn's GitHub tools act as (LOR-201). A run that only
            // finishes a paused turn is triggered by Lor's own message: the
            // person is the paused turn's.
            // Only a person counts as whom it is for: an agent's brief is
            // not, and goes on to the fallbacks (the session's starter).
            const directGitUserId =
              directUserId && (await sender()) === "person"
                ? directUserId
                : null
            const gitUserId =
              directGitUserId ??
              (continueOnly && !automated
                ? (previousContext?.gitUserId ?? null)
                : null)
            const stillAuthorized = accountUserId
              ? await resolveChannelAccess(accountUserId, channelId)
                  .then((access) => access.ok)
                  .catch(() => false)
              : true
            // The model, effort and fast mode the turn's sender picked, for
            // any harness; a run that continues a paused turn keeps that
            // turn's picks. Fast mode is for subscription harnesses only.
            const picks =
              continueOnly && harnessState?.lastRunId
                ? await db
                    .select({
                      model: sql<
                        string | null
                      >`${schema.agentRun.context} ->> 'turnModel'`,
                      effort: sql<
                        string | null
                      >`${schema.agentRun.context} ->> 'turnEffort'`,
                      fast: sql<
                        boolean | null
                      >`(${schema.agentRun.context} ->> 'turnFast')::boolean`,
                    })
                    .from(schema.agentRun)
                    .where(eq(schema.agentRun.id, harnessState.lastRunId))
                    .then((rows) => rows[0] ?? null)
                : triggerMessageId
                  ? await db
                      .select({
                        model: schema.message.turnModel,
                        effort: schema.message.turnEffort,
                        fast: schema.message.turnFast,
                      })
                      .from(schema.message)
                      .where(eq(schema.message.id, triggerMessageId))
                      .then((rows) => rows[0] ?? null)
                  : null
            // A turn with no payer pinned yet whose model a saved AI
            // provider pays for ("key:amazon-bedrock/…").
            const keyPick = pinnedAccount
              ? null
              : harnessKeyPick(session.harness, picks?.model)
            let harnessAccount: HarnessAccountRoute | undefined
            let refusal: string | null = null
            // The asker's plan is at its usage limit: an agent steering the
            // session is told to pass it on.
            let planLimited = false
            if (
              savedAnswer === null &&
              (session.harness === "claude_code" || session.harness === "codex")
            ) {
              if (
                !automated &&
                triggerUserId !== LOR_USER_ID &&
                !pinnedAccount &&
                !accountUserId
              )
                refusal =
                  "Couldn't identify the person who started this turn. Send your request again to use your linked account."
              else if (!stillAuthorized)
                refusal =
                  "The person who started this turn no longer has access to the channel."
              else if (keyPick) {
                // The pick decides the payer (LOR-190): the workspace's
                // own provider, not the sender's plan. The provider and the
                // model are checked when the turn's funding is pinned.
                harnessAccount = {
                  workspaceId,
                  userId: null,
                  agentId: null,
                  provider:
                    session.harness === "claude_code" ? "claude" : "chatgpt",
                  source: "api",
                  accountId: null,
                  apiBilling: keyPick.billing,
                }
              } else {
                try {
                  harnessAccount = await resolveHarnessAccount(
                    {
                      workspaceId,
                      userId: accountUserId,
                      // No person's plan: the settings of the channel's agent.
                      agentId: pinnedAccount
                        ? pinnedAccount.agentId
                        : accountUserId
                          ? null
                          : await channelAgentId(channelId),
                    },
                    session.harness === "claude_code" ? "claude" : "chatgpt",
                    { pinned: pinnedAccount }
                  )
                } catch (error) {
                  refusal =
                    error instanceof Error
                      ? error.message
                      : "Couldn't select an account for this turn."
                  planLimited =
                    error instanceof HarnessAccountLimitError &&
                    Boolean(error.userId)
                }
              }
            }
            const claudeCodeMode: ClaudeCodeMode =
              previousContext?.claudeCodeMode ??
              (savedAnswer === null &&
              session.harness === "claude_code" &&
              triggerMessageId
                ? await db
                    .select({ mode: schema.message.claudeCodeMode })
                    .from(schema.message)
                    .where(eq(schema.message.id, triggerMessageId))
                    .then((rows) => rows[0]?.mode)
                : null) ??
              "auto"
            // A person's message that starts with "/" may be one of the
            // harness's own commands; respond() decides, since the repo's
            // skills are in the sandbox. Never for a session's first turn
            // that carries a fork's or a continued session's context.
            const commandText =
              !automated &&
              !continueOnly &&
              !execution.resume &&
              !forkedFrom &&
              !(continuesSession && !delta) &&
              triggerMessageId &&
              triggerUserId !== LOR_USER_ID
                ? await db
                    .select({ content: schema.message.content })
                    .from(schema.message)
                    .where(eq(schema.message.id, triggerMessageId))
                    .then((rows) => rows[0]?.content?.trim() ?? null)
                : null
            const turn = {
              ...(picks?.model ? { model: picks.model } : {}),
              ...(picks?.effort ? { effort: picks.effort } : {}),
              ...(picks?.fast && session.harness === "claude_code"
                ? { fast: true }
                : {}),
            }
            if (refusal) {
              await db
                .update(schema.message)
                .set({ content: refusal, status: "failed" })
                .where(eq(schema.message.id, lorMessageId))
                .catch(() => {})
              emit(refusal, true, "failed")
              await runWriter.transition("failed", { stopReason: "error" })
              execution.stop()
              await reportToAgent(
                "failed",
                planLimited ? `${refusal} ${PLAN_LIMIT_AGENT_HINT}` : refusal
              )
              await settlePlan("failed")
              await emitThreadSummary()
              drainQueue()
              return
            }

            // Hosted beta fails closed on unavailable billing or pending debits.
            // Legacy billing retains its existing outage behavior.
            // Claude Code and Codex turns run on the sender's own plan instead.
            const gate =
              savedAnswer !== null || harnessAccount?.source === "subscription"
                ? { allowed: true }
                : await checkCredits(workspaceId)
            if (!gate.allowed) {
              logger.info(
                { workspaceId, lorMessageId },
                "Lor refused; workspace out of credits"
              )
              await db
                .update(schema.message)
                .set({ content: OUT_OF_CREDITS_MESSAGE, status: "failed" })
                .where(eq(schema.message.id, lorMessageId))
                .catch(() => {})
              emit(OUT_OF_CREDITS_MESSAGE, true, "failed")
              await runWriter.transition("failed", {
                stopReason: "out_of_credits",
              })
              execution?.stop()
              await reportToAgent("failed", OUT_OF_CREDITS_MESSAGE)
              await settlePlan("failed", "out_of_credits")
              await emitThreadSummary()
              drainQueue()
              emitter.to(workspaceRoom(workspaceId)).emit("billing:updated", {
                workspaceId,
                reason: "out_of_credits",
              })
              return
            }

            // Named only once the run may spend: titling is metered too.
            if (savedAnswer === null && threadRootId && job.data.runId) {
              void titleSessionOnFirstRun({
                emitter,
                threadRootId,
                runId: job.data.runId,
                onUsage: (u) =>
                  void recordUsage(u, { messageId: lorMessageId, channelId }),
              }).catch((err) =>
                logger.warn({ err, threadRootId }, "Session title failed")
              )
            }

            // A paused turn finishes first, or is dropped (stopped, or saved
            // by another adapter version). Unless this run is its resume, its
            // pending approvals are rejected: the trigger's author wrote
            // instead of deciding.
            const paused =
              savedAnswer === null &&
              harnessState?.continuation &&
              harnessState.lastRunId
                ? await loadPausedDecisions(
                    harnessState.lastRunId,
                    execution.runId,
                    continueOnly
                      ? null
                      : {
                          userId: triggerUserId,
                          name:
                            streamMentionRoster.find(
                              (m) => m.id === triggerUserId
                            )?.name ?? "Someone",
                        },
                    upgraded
                  )
                : null
            for (const row of paused?.closed ?? []) {
              emitter.to(channelRoom(channelId)).emit("approval:updated", {
                approvalId: row.id,
                channelId,
                planId: row.planId,
                status: row.status,
                resolvedBy: row.resolvedBy,
                resolvedAt: row.resolvedAt?.toISOString() ?? null,
              })
            }
            if (paused?.closed.length) notifyWorkspaceActivity(workspaceId)
            // A paused Claude Code turn keeps its subagents and background
            // tasks going. Their rows are on the paused run's reply; this
            // run's reply gets them again, so the steps and report that
            // follow have a row to land on (LOR-137). A retried attempt
            // takes its own trail's copy, which may have ended since.
            const pausedRunId = harnessState?.lastRunId
            const pausedTasks =
              paused &&
              !paused.dropped &&
              pausedRunId &&
              session.harness === "claude_code"
                ? await loadPausedRunningTasks(
                    pausedRunId,
                    execution.resume?.trail.toolCalls ?? []
                  )
                : []
            const sandboxMode = await turnSandboxMode({
              saved: execution.resume?.context.sandboxMode,
              paused: continueOnly ? paused?.sandboxMode : undefined,
              // A Lor-authored trigger is a Loop fire or Act event even when
              // its loop or trigger lookup failed: never a person's consent.
              automated: Boolean(automated) || triggerUserId === LOR_USER_ID,
              userId: triggerUserId,
            })

            // start_plan: adopt this run's thread as a new plan, anchored to
            // the thread root and assigned to this run so settlePlan owns it.
            // No card in channel chat: the plan lives in the session's right
            // panel.
            const createPlanForThread = async (input: StartPlanInput) => {
              if (!threadRootId) return null
              try {
                const row = await db
                  .insert(schema.plan)
                  .values({
                    workspaceId,
                    channelId,
                    threadRootId,
                    creatorId: triggerUserId,
                    title: input.title,
                    goal: input.goal,
                    steps: input.steps,
                    activeRunId: job.data.runId ?? null,
                  })
                  .returning()
                  .then((rows) => rows[0] ?? null)
                if (!row) throw new Error("Plan insert returned no row")
                plan = row
                emitPlanUpdated(row)
                return row
              } catch (err) {
                if (isUniqueViolation(err)) {
                  // Lost a race on the thread's unique anchor — adopt the
                  // winner instead of failing the tool call.
                  const existing = await db
                    .select()
                    .from(schema.plan)
                    .where(eq(schema.plan.threadRootId, threadRootId))
                    .limit(1)
                    .then((rows) => rows[0] ?? null)
                  if (existing) {
                    plan = existing
                    return existing
                  }
                }
                logger.error({ err, threadRootId }, "start_plan failed")
                return null
              }
            }

            // Loop creator = whoever addressed Lor; null keeps the loop
            // valid when attribution failed (legacy jobs, deleted trigger).
            const proposeLoop: ProposeLoopExecutor = (loopInput) =>
              createLoopCard(
                { emitter, redis },
                {
                  workspaceId,
                  channelId,
                  threadRootId: threadRootId ?? null,
                  creatorId: triggerUserId,
                  ...loopInput,
                }
              )
            const proposeChange: ProposeChangeExecutor = (changeInput) =>
              createProposalCard(
                { emitter, redis },
                {
                  workspaceId,
                  channelId,
                  threadRootId: threadRootId ?? null,
                  ...changeInput,
                }
              )
            answer = await respond(
              {
                workspaceId,
                conversation,
                backgroundConversation,
                channelId,
                // A session an agent started, or an Act session (the chat's
                // first agent, as its repo check), uses that agent's tool
                // profile on every turn; a person's turn there must not fall
                // back to the workspace default. An unknown sender in an Act
                // session keeps the default (unknown never widens tools).
                // Read-only only for the agent's own turns (the tool change
                // busts the prompt cache; rare).
                ...(session.origin === "agent" ||
                (session.origin === "trigger" && (await sender()) !== "unknown")
                  ? {
                      // From before conversations: the chat's first agent.
                      toolAgentId:
                        (session.origin === "agent"
                          ? session.starterAgentId
                          : null) ?? (await channelAgentId(channelId)),
                      ...(session.origin === "agent" &&
                      (await sender()) !== "person"
                        ? { helper: true }
                        : {}),
                    }
                  : // The profile picked in New session (decision 56).
                    session.agentProfileId
                    ? { toolProfileId: session.agentProfileId }
                    : {}),
                ...(threadRootId ? { threadRootId } : {}),
                triggerMessageId,
                ...(triggerUserId ? { userId: triggerUserId } : {}),
                ...(job.data.runId ? { runId: job.data.runId } : {}),
                ...(delta
                  ? {
                      delta: {
                        text: delta.text,
                        coveredMessageIds: delta.coveredMessageIds,
                      },
                    }
                  : {}),
                // A loop's fire or an Act event never schedules loops or
                // files proposals.
                ...(automated ? {} : { proposeLoop, proposeChange }),
                ...(triggerRun ? { trigger: triggerRun.context } : {}),
                ...(continuesSession ? { continuesSession } : {}),
                ...(forkedFrom ? { forkedFrom } : {}),
                ...(!harnessState
                  ? await sessionAgentsNote(workspaceId).then(
                      (note) => (note ? { sessionAgentsNote: note } : {}),
                      () => ({})
                    )
                  : {}),
                ...(session.repoFullName && session.baseBranch
                  ? {
                      code: {
                        repoFullName: session.repoFullName,
                        baseBranch: session.baseBranch,
                        newBranch: session.newBranch,
                        environmentId: session.environmentId,
                        previewUrl: await sessionLink({
                          id: session.id,
                          workspaceId,
                        }).then(
                          (link) => (link ? `${link}?side=preview` : null),
                          () => null
                        ),
                      },
                    }
                  : {}),
                // GitHub as the person whose message started this turn, when
                // they opted in (LOR-201). A helper's turn never binds it.
                ...(gitUserId ? { gitUserId } : {}),
                ...(threadRootId
                  ? {
                      git: sessionGitExecutors(
                        { emitter, redis },
                        {
                          workspaceId,
                          agentName: isCodeSessionHarness(session.harness)
                            ? HARNESS_LABELS[session.harness]
                            : "Lor",
                          own: true,
                          findSession: () =>
                            findAgentSessionByThreadRoot(threadRootId),
                          actorId: async () => sessionTurnActor(gitUserId),
                          postPreview: sessionPreviewPoster({ emitter, redis }),
                          ...sessionCardPoster({ emitter, redis }, () =>
                            findAgentSessionByThreadRoot(threadRootId)
                          ),
                          wake: {
                            kind: "session",
                            sessionId: session.id,
                            threadRootId,
                          },
                        }
                      ),
                    }
                  : {}),
                ...(harnessAccount ? { harnessAccount } : {}),
                ...(session.harness === "claude_code"
                  ? {
                      claudeCode: {
                        userId: accountUserId,
                        mode: claudeCodeMode,
                      },
                    }
                  : {}),
                ...(session.harness === "codex"
                  ? { codex: { userId: accountUserId } }
                  : {}),
                autonomous: !directUserId,
                turn,
                ...(commandText?.startsWith("/")
                  ? { command: { text: commandText } }
                  : {}),
                harnessCommands: session.harnessCommands,
                ...(loopRun && threadRootId
                  ? {
                      loop: loopRunContext(
                        { emitter, redis },
                        loopRun.loop,
                        threadRootId
                      ),
                    }
                  : {}),
                ...(plan
                  ? {
                      plan: {
                        id: plan.id,
                        title: plan.title,
                        goal: plan.goal,
                        status: plan.status,
                        steps: plan.steps,
                        summary: plan.summary,
                      },
                    }
                  : {}),
                ...(threadRootId ? { createPlan: createPlanForThread } : {}),
              },
              {
                onPlanUpdated: emitPlanUpdated,
                notifyWorkspaceActivity,
                onUncommittedLines: notifyUncommittedLines,
                claimOverlapNotice: overlapNoticeClaim(redis),
                onHarnessCommands: (list) =>
                  void saveSessionCommands({
                    emitter,
                    sessionId: session.id,
                    list,
                  }).catch((err) =>
                    logger.warn(
                      { err, sessionId: session.id },
                      "Saving the session's commands failed"
                    )
                  ),
                onMessageReaction: ({ update, notification }) => {
                  emitter
                    .to(channelRoom(update.channelId))
                    .emit("message:reaction:updated", update)
                  if (!notification) return

                  emitter
                    .to(userRoom(notification.authorUserId))
                    .emit("notification:reaction", notification.payload)

                  void sendReactionPushNotification({
                    authorUserId: notification.authorUserId,
                    notification: notification.payload,
                    redis,
                  }).catch((err) => {
                    logger.error(
                      {
                        err,
                        messageId: update.messageId,
                        userId: notification.authorUserId,
                      },
                      "Lor reaction push failed"
                    )
                  })
                },
                onDelta: (d) => {
                  pending += d
                  if (pending.length >= FLUSH_THRESHOLD) flushPendingText()
                },
                onReasoning: (d, at) => {
                  flushPendingText()
                  if (
                    !activeReasoningSegment ||
                    activeReasoningSegment.at !== at
                  ) {
                    closeReasoningSegment()
                    activeReasoningSegment = {
                      text: "",
                      at,
                      order: eventOrder++,
                    }
                    reasoningSegments.push(activeReasoningSegment)
                  }
                  reasoning += d
                  activeReasoningSegment.text += d
                  pendingReasoning += d
                  if (pendingReasoning.length >= FLUSH_THRESHOLD)
                    flushReasoning()
                },
                // Explicit "remember this" writes happen during the answer; surface
                // their chip immediately like the background write-back does.
                onMemoryWritten: remember,
                onToolResult: (call) => {
                  if (touchTarget) {
                    saveTouches(recordToolTouches(touchTarget, call))
                  }
                },
                // Live tool status ("Searching sources…") streamed so slow tools
                // don't read as a dead spinner; also accumulated for the durable
                // trail persisted below (survives the answer and a reload). Upsert
                // by toolCallId: start sets the label, completion adds detail.
                onToolEvent: (toolCall) => {
                  flushPendingText()
                  const idx = toolCalls.findIndex(
                    (t) => t.toolCallId === toolCall.toolCallId
                  )
                  const existing = idx >= 0 ? toolCalls[idx] : undefined
                  // Frames may be partial updates; one for a row that never
                  // got its start frame can't render — drop it.
                  const base =
                    existing ??
                    (toolCall.toolName && toolCall.label
                      ? {
                          toolName: toolCall.toolName,
                          label: toolCall.label,
                        }
                      : undefined)
                  if (!base) return
                  if (!existing) closeReasoningSegment()
                  // A tool the Stop cut short reports an error; it didn't fail.
                  // Provisional: stopRequested() also covers the heartbeat's
                  // automatic stops, so settlement turns these back into
                  // errors unless stopperOf() finds a person.
                  const stoppedTool =
                    toolCall.status === "error" &&
                    execution.handle.stopRequested?.() === true
                  const nextToolCall: LorToolCall = {
                    ...base,
                    ...toolCall,
                    ...(stoppedTool ? { status: "stopped" as const } : {}),
                    ...(existing?.at !== undefined ? { at: existing.at } : {}),
                    order: existing?.order ?? eventOrder++,
                  }
                  if (idx >= 0) toolCalls[idx] = nextToolCall
                  else toolCalls.push(nextToolCall)
                  const seq = runWriter.append({
                    kind: "tool",
                    toolCall: nextToolCall,
                  })
                  const toolPayload = {
                    channelId,
                    threadRootId,
                    messageId: lorMessageId,
                    toolCall: nextToolCall,
                    ...runRef(seq),
                  }
                  emitter.to(room).emit("lor:tool", toolPayload)
                },
                // Metered usage: every event lands in the usage_event ledger;
                // billable responses debit credits. Fire-and-forget: billing
                // must never fail the answer.
                onUsage: (u) => {
                  logger.info({ ...u }, "Lor usage")
                  void recordUsage(u, usageRefs)
                },
                onInstructionsProposal: notifyInstructionsProposal,
              },
              {
                ...execution.handle,
                saveContext: async (saved) => {
                  await execution.handle.saveContext(saved)
                  runPicks = saved.context
                },
                harness: {
                  owner,
                  saved: harnessState,
                  savedAnswer,
                  pausedDecisions:
                    paused && !paused.dropped ? paused.decisions : null,
                  pausedDropped: paused?.dropped ?? null,
                  continueOnly,
                  pausedTasks,
                  sandboxMode,
                  pausedSandboxContext: paused?.sandboxContext,
                  pausedSandboxMode: paused?.sandboxMode,
                  recordUsage: (usage, kind) =>
                    execution.recordUsage(usage, kind),
                  priceUsage: (usage) => execution.priceUsage(usage),
                  saveTurn: (turn) => execution.saveTurn(owner, turn),
                },
              }
            )
            flushPendingText()
            closeReasoningSegment()

            const turnIds = new Set(
              conversation.flatMap((t) => (t.messageId ? [t.messageId] : []))
            )
            const sessionContext = contextThreadRootId
              ? await sessionGateContext(contextThreadRootId, turnIds).catch(
                  () => ""
                )
              : ""
            gateText = `${sessionContext ? `${sessionContext}\n` : ""}${conversation
              .map((t) => formatSpeakerLine(t.authorName, t.content))
              .join("\n")}\n\nLor: ${answer.text}`
          } catch (err) {
            // Superseded attempt (lease lost / takeover): another worker owns
            // the message now — exit without touching it or emitting anything.
            if (err instanceof LeaseLostError || execution?.aborted()) {
              logger.warn(
                { err, lorMessageId, runId: execution?.runId },
                "Attempt superseded mid-answer; exiting silently"
              )
              execution?.stop()
              return
            }
            // Someone pressed Stop and the harness ended with an error (a
            // killed Claude Code process, an aborted request): keep the
            // partial reply and settle as stopped, not failed. Automatic
            // stops stay on the failure path below.
            const stopped =
              execution?.handle.stopRequested?.() === true
                ? await stopperOf()
                : null
            if (execution && stopped) {
              logger.info(
                { err, lorMessageId, runId: execution.runId },
                "Lor turn ended with an error after Stop"
              )
              flushPendingText()
              closeReasoningSegment()
              settleInFlightTools("stopped")
              const empty = !streamedContent.trim()
              const content = empty ? LOR_STOPPED_EMPTY_TEXT : streamedContent
              try {
                await db
                  .update(schema.message)
                  .set(
                    pgSafe({
                      content,
                      status: "complete" as const,
                      lorToolCalls: toolCalls,
                      lorReasoning: reasoning || null,
                      lorReasoningSegments: reasoningSegments,
                      lorMemories: remembered,
                    })
                  )
                  .where(eq(schema.message.id, lorMessageId))
              } catch (persistErr) {
                // Same recovery as a failed save of a finished reply.
                logger.error(
                  { err: persistErr, lorMessageId },
                  "Saving the stopped Lor reply failed"
                )
                await persistFailure(LOR_ERROR_FALLBACK)
                await runWriter.transition("failed", { stopReason: "error" })
                execution.stop()
                await reportToAgent("failed", LOR_ERROR_FALLBACK)
                await settlePlan("failed")
                await emitThreadSummary()
                drainQueue()
                return
              }
              emit(
                empty ? content : "",
                true,
                "complete",
                false,
                undefined,
                stopped
              )
              await runWriter.transition("stopped", {
                stopReason: "stopped_by_user",
              })
              execution.stop()
              await reportToAgent("stopped", empty ? "" : content)
              await settlePlan("stopped")
              await emitThreadSummary()
              drainQueue()
              return
            }
            logger.error({ err, lorMessageId }, "Lor response failed")
            // A harness switched off after this run was queued, or a beta refusal.
            const failureText =
              err instanceof SandboxCapacityError
                ? SANDBOX_CAPACITY_MESSAGE
                : err instanceof SandboxStartingError
                  ? SANDBOX_STARTING_MESSAGE
                  : err instanceof SandboxUnavailableError
                    ? SANDBOX_UNAVAILABLE_MESSAGE
                    : err instanceof HarnessDisabledError ||
                        err instanceof BetaAccessError ||
                        err instanceof ClaudeCodeTurnError ||
                        err instanceof InferenceConfigError
                      ? err.message
                      : LOR_ERROR_FALLBACK
            await persistFailure(failureText)
            await runWriter.transition("failed", {
              stopReason:
                execution &&
                Date.now() >= execution.handle.budgets.deadlineAt.getTime()
                  ? "budget_wall_clock"
                  : "error",
            })
            execution?.stop()
            await reportToAgent("failed", failureText)
            await settlePlan("failed")
            await emitThreadSummary()
            drainQueue()
            return
          }

          // Explicit user stop: keep whatever partial answer streamed, settle
          // the run as stopped, and skip the write-back.
          const stoppedByUser = answer.stoppedFor === "stopped_by_user"
          // Paused on approvals: the turn stops at the gated calls, so there
          // may be no closing text — the approval cards carry the explanation.
          const awaitingApproval = answer.stoppedFor === "awaiting_approval"

          // Phase 2 — persist, then fan out. Persistence decides the terminal
          // status; fanout is best-effort and never downgrades a saved reply.
          await runWriter.transition("finalizing")
          const stopped = stoppedByUser
            ? ((await stopperOf()) ?? undefined)
            : undefined
          if (stoppedByUser) settleInFlightTools(stopped ? "stopped" : "error")
          let finalText = ""
          let replyPreview = ""
          let emptyFallback = false
          // Resolved @mentions from fanout, delivered on the terminal stream frame
          // so the client highlights them live (reload uses the persisted rows).
          let messageMentions: RealtimeMessageMention[] = []
          try {
            // Verify [[…]] citations (brain pages, messages, sources); strip any
            // that don't resolve so a hallucinated source can't masquerade as real
            // (settles on reload), and enrich valid source cites with their url.
            // A failed scope lookup falls back to public-only sources.
            const citationScope = await resolveLorRunScope(channelId).catch(
              () => EMPTY_LOR_RUN_SCOPE
            )
            const grounded = await groundCitations(
              workspaceId,
              answer.text,
              citationScope
            )
            if (grounded.invalid > 0) {
              logger.warn(
                { lorMessageId, invalid: grounded.invalid },
                "Stripped unresolved Lor citations"
              )
            }

            // Safety net: if generation (and its no-tools retry) still yielded
            // nothing, post a graceful note instead of a blank message that
            // would persist across reloads.
            finalText = grounded.text
            if (!finalText.trim()) {
              finalText = stoppedByUser
                ? LOR_STOPPED_EMPTY_TEXT
                : awaitingApproval
                  ? "Waiting for approval before I continue."
                  : "I couldn't pull together an answer for that — could you add a bit more detail or rephrase?"
              emptyFallback = true
              if (!stoppedByUser && !awaitingApproval) {
                logger.warn(
                  { lorMessageId },
                  "Lor produced no answer text; using empty fallback"
                )
              }
            }

            // Tool offsets (`at`) were measured against the pre-grounded stream,
            // but we persist the grounded `content` — remap them so the client
            // still splits text/tools correctly on reload. Grounding a prefix
            // rewrites the same tokens as the full pass, so the grounded prefix
            // length is the grounded offset. Citation-free prefixes (the common
            // case — tools run before any cited text) short-circuit with no DB work.
            // Cache the in-flight promise, not the resolved value — the callers
            // below fan out with Promise.all, so same-offset events would each
            // trigger their own grounding pass otherwise.
            const offsetCache = new Map<number, Promise<number>>()
            const remapOffset = (at: number): Promise<number> => {
              if (at <= 0) return Promise.resolve(at)
              const cached = offsetCache.get(at)
              if (cached) return cached
              const mapped = groundCitations(
                workspaceId,
                answer.text.slice(0, at),
                citationScope
              )
                .then((g) => g.text.length)
                .catch(() => at)
              offsetCache.set(at, mapped)
              return mapped
            }
            const persistedToolCalls = emptyFallback
              ? toolCalls
              : await Promise.all(
                  toolCalls.map(async (tc) =>
                    tc.at === undefined
                      ? tc
                      : { ...tc, at: await remapOffset(tc.at) }
                  )
                )
            const persistedReasoningSegments = emptyFallback
              ? reasoningSegments
              : await Promise.all(
                  reasoningSegments.map(async (segment) => ({
                    ...segment,
                    at: await remapOffset(segment.at),
                  }))
                )
            // Fallback text has no tool/reasoning offsets of its own. A
            // regenerated answer uses only offsets recorded for it: reseeded
            // rows, and rows upserted onto them, keep the discarded text's.
            const staleToolIds = new Set(
              regenerated
                ? (trail?.toolCalls ?? []).map((tc) => tc.toolCallId)
                : []
            )
            const staleReasoningCount = regenerated
              ? (trail?.reasoningSegments.length ?? 0)
              : 0
            replyPreview = emptyFallback
              ? finalText
              : lorReplyPreviewContent(finalText, [
                  ...persistedToolCalls.flatMap((tc) =>
                    tc.at === undefined || staleToolIds.has(tc.toolCallId)
                      ? []
                      : [tc.at]
                  ),
                  ...persistedReasoningSegments
                    .slice(staleReasoningCount)
                    .map((segment) => segment.at),
                ])

            await db
              .update(schema.message)
              .set(
                pgSafe({
                  content: finalText,
                  status: "complete" as const,
                  lorToolCalls: persistedToolCalls,
                  lorReasoning: reasoning || null,
                  lorReasoningSegments: persistedReasoningSegments,
                  // Explicit "remember this" saves so far; write-back may add
                  // more after this and re-persists then.
                  lorMemories: remembered,
                })
              )
              .where(eq(schema.message.id, lorMessageId))
          } catch (err) {
            logger.error(
              { err, lorMessageId },
              "Lor reply persistence failed after streaming"
            )
            await persistFailure(LOR_ERROR_FALLBACK)
            await runWriter.transition("failed", { stopReason: "error" })
            execution?.stop()
            await reportToAgent("failed", LOR_ERROR_FALLBACK)
            await settlePlan("failed")
            await emitThreadSummary()
            drainQueue()
            return
          }

          // Persisted (a failure would have returned above) — fan out
          // unread/mention like a normal message. Best-effort: a fanout failure
          // must not downgrade the reply we already saved.
          try {
            const [channelRow, lorAuthor] = await Promise.all([
              db
                .select({
                  id: schema.channel.id,
                  workspaceId: schema.channel.workspaceId,
                  name: schema.channel.name,
                  workspaceName: schema.workspace.name,
                })
                .from(schema.channel)
                .leftJoin(
                  schema.workspace,
                  eq(schema.workspace.id, schema.channel.workspaceId)
                )
                .where(eq(schema.channel.id, channelId))
                .then((r) => r[0]),
              db
                .select({ name: schema.user.name, image: schema.user.image })
                .from(schema.user)
                .where(eq(schema.user.id, LOR_USER_ID))
                .then((r) => r[0]),
            ])

            if (channelRow) {
              const fanout = await buildMessageFanout({
                authorId: LOR_USER_ID,
                channel: channelRow,
                message: {
                  id: lorMessageId,
                  content: finalText,
                  previewContent: replyPreview,
                  author: {
                    name: lorAuthor?.name ?? "Lor",
                    image: lorAuthor?.image ?? null,
                  },
                  attachments: [],
                  threadRootId,
                },
                redis,
              })
              messageMentions = fanout.messageMentions
              for (const n of fanout.unreadNotifications) {
                emitter
                  .to(userRoom(n.userId))
                  .emit("notification:unread", n.payload)
              }
              for (const n of fanout.mentionNotifications) {
                emitter
                  .to(userRoom(n.userId))
                  .emit("notification:mention", n.payload)
              }
              void sendMessagePushNotifications({
                fanout,
                redis,
              }).catch((err) => {
                logger.error(
                  { err, lorMessageId },
                  "Push notification send failed"
                )
              })
            }
          } catch (err) {
            logger.error(
              { err, lorMessageId },
              "Lor reply fanout failed after persistence"
            )
          }

          // Normal case streamed the answer already, so just end the stream.
          // For the empty-fallback case nothing was streamed, so push the
          // fallback text as the final delta before ending. Carry the resolved
          // mentions on this terminal frame so the client highlights them live.
          emit(
            emptyFallback ? finalText : "",
            true,
            "complete",
            false,
            messageMentions,
            stopped
          )
          // The reply to an Act event briefs the trigger's next run.
          if (triggerRun?.isEvent && job.data.runId) {
            await saveHandoffNote(job.data.runId, finalText)
          }
          await runWriter.transition(stoppedByUser ? "stopped" : "complete", {
            stopReason: answer.stoppedFor ?? "completed",
          })
          // Heartbeat off: the run is terminal; write-back needs no lease.
          execution?.stop()
          await reportToAgent(
            stoppedByUser
              ? "stopped"
              : awaitingApproval
                ? "approval"
                : "finished",
            finalText
          )
          await settlePlan(stoppedByUser ? "stopped" : "complete")
          await emitThreadSummary()
          drainQueue()
          if (threadRootId) {
            saveTouches(
              recordRunTouches({
                workspaceId,
                channelId,
                threadRootId,
                runId: execution?.runId ?? null,
                replyText: finalText,
              })
            )
          }
          // Announce the set once the run is terminal: a decision made sooner
          // queues its resume behind this run. Ids only; cards refetch the
          // whole set, and each person gets one notice for it.
          if (awaitingApproval && job.data.runId) {
            const parkedApproval = await db
              .select({
                id: schema.approval.id,
                planId: schema.approval.planId,
              })
              .from(schema.approval)
              .where(
                and(
                  eq(schema.approval.runId, job.data.runId),
                  eq(schema.approval.status, "pending")
                )
              )
              .limit(1)
              .then((r) => r[0] ?? null)
              .catch(() => null)
            if (parkedApproval) {
              emitter.to(channelRoom(channelId)).emit("approval:created", {
                approvalId: parkedApproval.id,
                channelId,
                threadRootId,
                messageId: lorMessageId,
                planId: parkedApproval.planId,
              })
              // Directed fan-out: requester and/or resolvers, per the rules in
              // approval-notify. Never fails the (already terminal) reply.
              try {
                const { scheduleEscalation } = await notifyApprovalParked(
                  { emitter, redis },
                  parkedApproval.id
                )
                if (scheduleEscalation) {
                  await scheduleApprovalEscalation(parkedApproval.id)
                }
              } catch (err) {
                logger.error(
                  { err, approvalId: parkedApproval.id },
                  "Approval notification fan-out failed"
                )
              }
              if (threadRootId) {
                await scheduleParkedBridgeRelease({
                  runId: job.data.runId,
                  threadRootId,
                }).catch((err) =>
                  logger.error(
                    { err, runId: job.data.runId },
                    "Parked bridge release scheduling failed"
                  )
                )
              }
            }
          }
          logger.info(
            { lorMessageId, length: finalText.length, stoppedByUser },
            "Lor reply complete"
          )
          const archivedStop =
            stoppedByUser && contextThreadRootId
              ? await sessionArchived(contextThreadRootId).catch(() => false)
              : false
          if (stoppedByUser && !archivedStop) {
            await runWriter.close()
            return
          }

          // Skip the optional write-back when the answer finished near the
          // spend or time limit — never endanger an already-delivered response.
          if (execution) {
            const { budgets } = execution.handle
            const c = execution.counters()
            const creditsLeft = budgets.credits - c.creditsSpent
            const wallLeftMs = budgets.deadlineAt.getTime() - Date.now()
            if (creditsLeft < WRITEBACK_MIN_CREDITS || wallLeftMs < 60_000) {
              logger.info(
                { lorMessageId, runId: execution.runId, counters: c },
                "Write-back skipped; run finished near a budget ceiling"
              )
              await runWriter.close()
              return
            }
            await execution.setPhase("writeback")
          }

          // Phase 3 — autonomous write-back. Parallel write-backs are safe:
          // brain writes are create-only and edits compare-and-swap per page
          // (reference/planned/session-memory.md Step 3).
          try {
            // Write-back runs on the agent's model, never a subscription.
            if (!(await checkCredits(workspaceId)).allowed) {
              await runWriter.close()
              return
            }
            await writeBack(
              {
                workspaceId,
                channelId,
                runId: execution?.runId,
                priorMessages: answer.messages,
                gateText,
              },
              {
                onMemoryWritten: remember,
                // Autonomous — not attributed to the triggering user. Also
                // folded into the run counters (all nested usage counts).
                onUsage: (u) => {
                  execution?.addUsage(u)
                  void recordUsage(u, { messageId: lorMessageId, channelId })
                },
                onInstructionsProposal: notifyInstructionsProposal,
              }
            )
            // Persist what write-back committed so the chip survives a reload
            // (the live emits above only patch the open client's cache).
            if (remembered.length > 0) {
              await db
                .update(schema.message)
                .set({ lorMemories: pgSafe(remembered) })
                .where(eq(schema.message.id, lorMessageId))
                .catch((err) =>
                  logger.error(
                    { err, lorMessageId },
                    "Failed to persist Lor memories"
                  )
                )
            }
          } catch (err) {
            logger.error({ err, lorMessageId }, "Lor write-back failed")
          } finally {
            // Flush any write-back memory events buffered after completion.
            await runWriter.close()
          }
        } catch (err) {
          // A throw escaping every inner handler (statements between the try
          // blocks) would leave the plan running forever — the dead-run sweep
          // fails the run, never the plan. Settle here, then rethrow so BullMQ
          // still records the failure. Lease loss is the exception: the
          // superseding attempt owns the plan's settlement.
          if (!planSettled && !(err instanceof LeaseLostError)) {
            await settlePlan(planSettlementOutcome)
            await emitThreadSummary()
          }
          throw err
        } finally {
          // Heartbeat/stop-signal cleanup for every exit path, including
          // throws outside the inner try blocks (idempotent — most paths
          // already stopped explicitly).
          execution?.stop()
        }
      }
    )
}
