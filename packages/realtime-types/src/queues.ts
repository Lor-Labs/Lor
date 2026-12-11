export const LINK_UNFURL_QUEUE = "link-unfurl"

export type LinkUnfurlJobData = {
  messageId: string
  channelId: string
  threadRootId?: string | null
  urls: string[]
}

export const LOR_RESPOND_QUEUE = "lor-respond"

// Redis pub/sub channel for immediate run stops: the API publishes the runId,
// the worker holding the lease aborts the in-flight model request. The
// stopRequestedAt flag (heartbeat/checkpoint) remains the durable fallback.
export const AGENT_RUN_STOP_CHANNEL = "agent-run:stop"

// lorMessageId = the empty placeholder message the worker streams into.
// threadRootId = where the reply is posted (the session's thread).
// contextThreadRootId = where the trigger lived (null = main channel); the
// worker reads conversation context from here.
export type LorRespondJobData = {
  lorMessageId: string
  channelId: string
  threadRootId: string | null
  contextThreadRootId: string | null
  triggerMessageId: string
  // Durable agent_run row backing this job. Optional only for jobs enqueued
  // before the run table existed; new jobs always carry it.
  runId?: string
  // Set when a resolved approval started this run (LOR-81): the run resumes
  // the parked run's transcript and answers its tool-approval request instead
  // of building a delta. Works in any scope, including plain channel runs.
  resumeApprovalId?: string
}

// The always-on agent (reference/always-on-agents.md §3, §8). A flush reads
// the pending inbox items of one of its conversations
// (reference/agents-and-chats.md, decision 28) and starts one turn for them;
// it has no jobId, since the pending rows are the dedupe. A turn job runs
// that turn. A compact job summarizes the conversation once it is large and
// idle.
export const AGENT_INBOX_QUEUE = "agent-inbox"
export const AGENT_INBOX_FLUSH_JOB = "flush"
export const AGENT_TURN_JOB = "turn"
export const AGENT_COMPACT_JOB = "compact"
// A chat message that named no agent: Jev judges which of the chat's agents
// it is meant for, and those are woken now (LOR-171).
export const AGENT_INBOX_CLASSIFY_JOB = "classify"
// A few seconds of quiet, so quick messages in a row become one turn.
export const AGENT_INBOX_BATCH_MS = 3000

export type AgentInboxFlushJobData = { conversationId: string }
export type AgentTurnJobData = { conversationId: string; runId: string }
export type AgentInboxClassifyJobData = {
  channelId: string
  messageId: string
}
// `afterRunId`: the turn whose end scheduled it; a later turn cancels it.
export type AgentCompactJobData = {
  conversationId: string
  afterRunId: string
}

// Headless triggered runs (the Act effect — reference/automation-primitives.md
// §2). The run row carries provenance (triggerId/deliveryId); the job carries
// the normalized inbound payload since first-party event content isn't stored.
export const TRIGGERED_RUN_QUEUE = "triggered-run"

// Job names on that queue: one prepared run, or a window flush that builds the
// run from the deliveries it collected (reference/automation-primitives.md §5).
export const ACT_RUN_JOB = "act"
export const ACT_FLUSH_JOB = "act-flush"

export type TriggeredRunJobData = {
  runId: string
  // Normalized event payload, composed at dispatch — the run's user turn.
  payload: string
  // Event source label (connector + event, or the webhook's name).
  label: string
}

// The delayed flush: the trigger owns the open window, so the job needs
// nothing else. Deliberately has no jobId — `connector_trigger`.
// `act_window_opened_at` is the dedupe, not Redis.
export type ActFlushJobData = { triggerId: string }

// Scheduled loop runs (reference/loops.md). Dedicated queue — fairness
// isolation from Act webhook bursts, independent scaling later. The job is
// deliberately thin: the processor re-reads the loop row for the kill switch
// and prompt inputs, and the run row carries provenance (loopId/scheduledFor).
export const LOOP_RUN_QUEUE = "loop-run"
export const LOOP_RUN_JOB = "loop"

// Fire a loop now: the sweep (scheduledFor = the due time) or "Run now". The
// worker posts the fire into the loop's session and starts or queues its run.
export type LoopRunJobData = {
  loopId: string
  scheduledFor?: string
  // Jobs from before sessions carried a pre-created run row; it is cancelled.
  runId?: string
}

// Requests to Lor spoken in a call (reference/voice-channels-runbook.md V5).
// The transcriber enqueues an accepted request; the worker creates its run.
export const VOICE_REQUEST_QUEUE = "voice-request"
export const VOICE_REQUEST_JOB = "voice"

// `resumeApprovalId`: continue a request paused on that approval, now
// resolved.
export type VoiceRequestJobData = {
  requestId: string
  resumeApprovalId?: string
}

// After a call ends: summarize it and index its passages for Lor's search.
// Queued by whichever host ended the call, and by the voice audit as a
// backstop; the fixed id keeps a call from running twice at once.
export const VOICE_SESSION_MEMORY_JOB = "voice-session-memory"
export type VoiceSessionMemoryJobData = { sessionId: string }
export function voiceSessionMemoryJob(sessionId: string) {
  return {
    name: VOICE_SESSION_MEMORY_JOB,
    data: { sessionId } satisfies VoiceSessionMemoryJobData,
    opts: {
      // BullMQ rejects ":" in custom ids.
      jobId: `memory-${sessionId}`,
      attempts: 3,
      backoff: { type: "exponential" as const, delay: 30_000 },
      removeOnComplete: true,
      removeOnFail: { age: 86_400 },
    },
  }
}

// Checks a paused request's approvers every few seconds, and rejects the
// approval once nobody in the call can resolve it for the grace period.
export const VOICE_APPROVAL_WATCH_JOB = "approval-watch"
export type VoiceApprovalWatchJobData = {
  requestId: string
  approvalId: string
  // When the last approver was found missing; null while one is present.
  missingSince: number | null
}

// Project archive synthesis: the API flips the project to `archiving` (write
// locks engage immediately), then this job distills the project into
// workspace-scoped brain pages, posts a closing summary, and marks it
// `archived`.
export const PROJECT_ARCHIVE_QUEUE = "project-archive"

export type ProjectArchiveJobData = { projectId: string }

// Attachment indexing (reference/attachment-search.md): transcribes and
// embeds a message's attachments after send. Never enqueued for DMs.
export const ATTACHMENT_INDEX_QUEUE = "attachment-index"

export type AttachmentIndexJobData = { messageId: string; channelId: string }

// Source ingestion (reference/planned/context-engine-phase-2.md): refetches
// one item from a connected service and stores its text. `ref` is the item's
// stored key (a Linear issue id also works).
export const SOURCE_INGEST_QUEUE = "source-ingest"

export type SourceIngestJobData = {
  connectionId: string
  kind: string
  ref: string
}

// A burst of events for one item (a review with ten comments) waits this
// long and makes one fetch. Events inside the window are deduplicated; one
// after the fetch starts makes a new job.
const SOURCE_SETTLE_MS = 15_000

export function sourceIngestJob(data: SourceIngestJobData) {
  return {
    name: "ingest",
    data,
    opts: {
      delay: SOURCE_SETTLE_MS,
      deduplication: {
        id: `${data.connectionId}-${data.kind}-${data.ref}`,
        ttl: SOURCE_SETTLE_MS,
      },
      attempts: 5,
      backoff: { type: "exponential", delay: 60_000 },
    },
  }
}

// The worker's maintenance queue: sweeps, approval escalations, sandbox
// cleanup.
export const MAINTENANCE_QUEUE = "maintenance"

// Deletes an archived session's sandbox after an undo window. The job holds
// the archive time it was queued for and does nothing if the session was
// unarchived or archived again since (reference/planned/pi-harness-runbook.md
// §4.10).
export const DELETE_SESSION_SANDBOX_JOB = "delete-session-sandbox"
const SESSION_SANDBOX_UNDO_MS = 10 * 60_000

export type DeleteSessionSandboxJobData = {
  sessionId: string
  archivedAt: string
}

export function deleteSessionSandboxJob(data: DeleteSessionSandboxJobData) {
  return {
    name: DELETE_SESSION_SANDBOX_JOB,
    data,
    opts: {
      delay: SESSION_SANDBOX_UNDO_MS,
      // BullMQ job ids cannot contain ":".
      jobId: `sandbox-${data.sessionId}-${Date.parse(data.archivedAt)}`,
      attempts: 3,
      backoff: { type: "exponential", delay: 60_000 },
      removeOnComplete: true,
    },
  }
}

// A new agent's computer, made ahead of its first use
// (reference/agent-computer.md). One job per agent; a job that keeps failing
// leaves it to be made on first use.
export const AGENT_COMPUTER_QUEUE = "agent-computer"

export type AgentComputerJobData = { agentId: string }

export function agentComputerJob(data: AgentComputerJobData) {
  return {
    name: "provision",
    data,
    opts: {
      deduplication: { id: `agent-computer-${data.agentId}` },
      attempts: 3,
      backoff: { type: "exponential", delay: 60_000 },
    },
  }
}

// A code session prebuild on Fly Sprites (reference/sprites-code-sessions.md,
// "Prebuilds"): one build at a time per workspace, repo and branch. A failed
// build isn't retried by the queue; the next session on the branch asks
// again, up to three failures on the same setup.
export const PREBUILD_QUEUE = "prebuild"

export type PrebuildJobData = {
  workspaceId: string
  repoFullName: string
  branch: string
  // The asking session's setup hash: a failed build counts against it.
  setupHash: string | null
}

export function prebuildJob(data: PrebuildJobData) {
  return {
    name: "build",
    data,
    opts: {
      deduplication: {
        id: `prebuild-${data.workspaceId}-${data.repoFullName}-${data.branch}`,
      },
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { age: 7 * 86400, count: 1000 },
    },
  }
}
