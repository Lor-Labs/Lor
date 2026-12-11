import { createHash } from "node:crypto"
import { posix } from "node:path"
import {
  HarnessAgent,
  type HarnessAgentContinueTurnState,
} from "@ai-sdk/harness/agent"
import { shellQuote } from "@ai-sdk/harness/utils"
import {
  VERSION as CLAUDE_CODE_ADAPTER_VERSION,
  type ClaudeCodeHarnessSettings,
  createClaudeCode,
} from "@ai-sdk/harness-claude-code"
import type { HarnessCommand, ReportedHarnessModel } from "@repo/db/schema"
import type {
  Experimental_SandboxSession as SandboxSession,
  TextStreamPart,
  ToolApprovalResponse,
  ToolApprovalStatus,
  ToolResultPart,
  ToolSet,
  UserModelMessage,
} from "ai"
import { aiRuntimeContext, aiTelemetry } from "../ai-observability"
import { logger } from "../logger"
import { claudeHeadOf, pendingRewind } from "./claude-branch"
import { pruneClaudeLog } from "./claude-transcript"
import { HarnessTurnError } from "./harness-error"
import {
  checkCompatibility,
  type HarnessBinding,
  type SavedHarnessState,
  SessionCoreError,
} from "./harness-state"
import {
  missingToolStubs,
  type PiContextUsage,
  type PiTurnResult,
  type PiTurnSave,
  prepareTools,
  sandboxHome,
} from "./pi-runtime"
import { reportedCommands, reportedModels } from "./reported-models"
import { sessionWorkFolder } from "./work-dir"

// One Claude Code turn through Vercel's adapter, on the turn starter's own
// Claude subscription (reference/planned/code-sessions-runbook.md chunk 7d).
// Claude Code keeps a conversation in one append-only JSONL file under
// ~/.claude/projects; like Pi's log it is saved to Postgres per turn and
// written back before the next, so a lost sandbox keeps the conversation.

// Claude Code's own permission modes (SDK permissionMode values).
export type ClaudeCodeMode =
  | "auto"
  | "default"
  | "acceptEdits"
  | "plan"
  | "bypassPermissions"

// Keep Claude Code's streamed error and partial conversation together.
export class ClaudeCodeTurnError extends HarnessTurnError {
  runtimeStopped = false

  constructor(cause: unknown) {
    super(cause)
    this.name = "ClaudeCodeTurnError"
  }
}

// The turn finished, but a steered message it never took could not be put
// back in the queue. The finished turn rides along so the caller saves it.
export class ClaudeCodeSteeringError extends HarnessTurnError {
  constructor(
    cause: unknown,
    readonly result: PiTurnResult
  ) {
    super(cause)
    this.name = "ClaudeCodeSteeringError"
    this.save = result.save
  }
}

export const CLAUDE_CODE_BINDING: HarnessBinding = {
  kind: "claude_code",
  adapterVersion: CLAUDE_CODE_ADAPTER_VERSION,
  // Claude Code's own file has no format version; this is the save layout's.
  formatVersion: 1,
}

// A Claude Code turn's model when the sender picked none. Without one the
// bridge's Claude Code picks Sonnet; Opus is Claude Code's documented default.
export const CLAUDE_CODE_DEFAULT_MODEL = "opus"

// Claude Code's own tools that Lor switches off: worktrees leave the work
// folder that checkpoints and the Changes panel read; cron schedules recur
// for days, longer than a turn's process lives (Loops do this in Lor); plan
// mode is the sender's pick in the composer, so the model does not enter it
// itself; the rest publish outside Lor. Background subagents, background
// commands, Monitor and ScheduleWakeup stay on: the turn stays open until
// they report back (LOR-137, the bridge patch's createBackgroundWork).
const CLAUDE_CODE_INACTIVE_TOOLS = [
  "EnterWorktree",
  "ExitWorktree",
  "CronCreate",
  "CronDelete",
  "CronList",
  "RemoteTrigger",
  "PushNotification",
  "EnterPlanMode",
  "Artifact",
  "DesignSync",
  "SendUserFile",
  "ShareOnboardingGuide",
]

// How long a background command or monitor keeps a turn open after the main
// agent last worked, so a build or a test run can wake it. A background
// subagent holds the turn until it reports back. The app's dev servers (a
// command listening on a port .lor/environment.json gives a service) are
// not waited for; any other command that never exits delays its turn's end
// by this long.
const CLAUDE_CODE_BACKGROUND_WAIT_MS = 5 * 60_000

// The adapter's bound on bridge startup and on its WebSocket bridge-hello,
// 120s by default: a resume of a large session in a busy sandbox ran past it
// (LOR-209). An unreachable preview also waits this long before
// withHarnessBridge moves the bridge.
const CLAUDE_CODE_BRIDGE_STARTUP_MS = 240_000

type ClaudeEffort = NonNullable<ClaudeCodeHarnessSettings["effort"]>
// The adapter's effort names; which ones a model takes comes from Claude
// Code's own model list.
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const
export const isClaudeEffort = (
  value: string | undefined
): value is ClaudeEffort => CLAUDE_EFFORTS.some((effort) => effort === value)

// An API-billed turn's route: Lor's AI Gateway, an Anthropic key, or AWS
// Bedrock with a Bedrock API key (LOR-190).
export type ClaudeCodeApi = {
  baseUrl: string
  gateway: boolean
  bedrock?: { region: string }
}

// Claude Code's credential env. The CLI only ever holds `placeholder`: the
// sandbox proxy fills the real key in on its way to the model API. On
// Bedrock the key is a bearer token, so no AWS signing keys are involved.
// Every other route blanks the Bedrock switch: a turn that follows a paused
// one runs in that turn's bridge process and would inherit its env.
export function claudeCodeCredentials(
  api: ClaudeCodeApi | null | undefined,
  placeholder: string
): { auth: Record<string, string>; env: Record<string, string> } {
  const none = {
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
  }
  if (api?.bedrock)
    return {
      auth: none,
      env: {
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_REGION: api.bedrock.region,
        AWS_BEARER_TOKEN_BEDROCK: placeholder,
      },
    }
  return {
    auth: !api
      ? { ...none, CLAUDE_CODE_OAUTH_TOKEN: placeholder }
      : {
          ...none,
          ANTHROPIC_BASE_URL: api.baseUrl,
          ...(api.gateway
            ? { ANTHROPIC_AUTH_TOKEN: placeholder }
            : { ANTHROPIC_API_KEY: placeholder }),
        },
    env: { CLAUDE_CODE_USE_BEDROCK: "" },
  }
}

export type ClaudeCodeTurnInput = {
  // Lor's session id: the harness session, and the work folder's name.
  sessionId: string
  saved: SavedHarnessState | null
  sandbox: SandboxSession
  // The bridge's port in the sandbox and how the worker reaches it.
  bridge: {
    port: number
    endpoint: { url: string; headers: Record<string, string> }
  }
  // The turn starter's token reaches Anthropic through the sandbox proxy;
  // Claude Code only ever sees this placeholder.
  api?: ClaudeCodeApi
  tokenPlaceholder: string
  // Claude Code's own permission mode. Its prompts pause the turn as builtin
  // approvals; Bypass raises none.
  mode: ClaudeCodeMode
  // The model the sender picked, as Claude Code names it ("opus", or a full
  // model id); unset: Opus.
  model?: string
  // The sender's effort pick; one Claude Code doesn't name is dropped.
  effort?: string
  // Fast mode for the turn, on the sender's own subscription.
  fast?: boolean
  // The models the sender's Claude Code offers, reported at the turn's end.
  onModels?: (models: ReportedHarnessModel[]) => void
  // The commands its Claude Code takes, reported at the turn's end.
  onCommands?: (commands: HarnessCommand[]) => void
  // Appended to Claude Code's own system prompt (it cannot be replaced).
  instructions: string
  // A paused turn in `saved` continues first, through its bridge process,
  // with one decision per pending approval. Then `prompt`, when given, starts
  // a new turn in the same conversation.
  decisions?: ToolApprovalResponse[]
  // Answers to the questions it waits on (askUserQuestions), as tool results.
  answers?: ToolResultPart[]
  // Drop the paused turn instead (stopped, saved by another adapter version,
  // or its bridge is gone): the conversation goes on from its file, where
  // Claude Code reads the waiting calls as interrupted (7d-4a spike).
  dropPaused?: boolean
  prompt?: UserModelMessage
  // Messages sent into the live turn (Send now, LOR-137), asked for every
  // couple of seconds while the turn streams. Claude Code reads each at its
  // next safe point, in the same turn; `refuse` takes back one it did not
  // accept (the turn ended first).
  steer?: () => Promise<{
    text: string
    accepted: () => void
    refuse: () => Promise<void>
    recover?: () => Promise<void>
  } | null>
  tools: ToolSet
  toolsContext?: Record<string, unknown>
  toolApproval?: Record<string, ToolApprovalStatus>
  abortSignal?: AbortSignal
  onPart: (part: TextStreamPart<ToolSet>) => void | Promise<void>
}

const STEER_POLL_MS = 2_000
// Claude Code answers a message at once; this only bounds the wait for an
// answer still out when the stream ends.
const STEER_SETTLE_MS = 20_000

type Steering = {
  // The stream ended: no more messages are asked for.
  stop: () => void
  // Waits, bounded, for the answers still out.
  answers: () => Promise<void>
  // A paused bridge still must explicitly acknowledge ownership.
  parking: () => void
  // The session is stopped or destroyed, so its bridge takes nothing more:
  // a message still unanswered goes back to the queue.
  closed: () => Promise<void>
}

// Ownership is confirmed by the bridge; a closed channel is a refusal,
// including when a continuation is parked.
function steerWhileStreaming(
  session: { experimental_steerTurn: (text: string) => Promise<void> },
  next: NonNullable<ClaudeCodeTurnInput["steer"]>,
  sessionId: string
): Steering {
  let stopped = false
  let parking = false
  let asking: Promise<void> | null = null
  type Entry = {
    answer: Promise<void>
    take: () => void
    refuse: (err: unknown) => Promise<void>
    recover?: () => Promise<void>
  }
  const retained = new Set<Entry>()
  const undecided = new Set<Entry>()
  const refunds = new Map<Entry, Promise<void> | null>()
  const bounded = async (work: Promise<unknown>, deadline: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        work.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(
            () => resolve(false),
            Math.max(0, deadline - Date.now())
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  const settleRefunds = async (deadline: number) => {
    for (const entry of [...refunds.keys()]) {
      let failure: unknown
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const refund = entry.refuse(
            new Error("The turn did not accept the message")
          )
          if (!(await bounded(refund, deadline))) {
            // Persist attempt-scoped recovery before leaving a hung queue write.
            if (entry.recover) {
              await entry.recover()
              refunds.delete(entry)
            } else await refund
          }
          failure = undefined
          break
        } catch (err) {
          failure = err
        }
      }
      if (failure) {
        if (entry.recover) await entry.recover()
        throw failure
      }
    }
  }
  const deliver = async () => {
    const message = await next()
    if (!message) return
    const entry: Entry = {
      answer: Promise.resolve(),
      recover: message.recover,
      take: () => {
        if (undecided.delete(entry)) message.accepted()
      },
      refuse: async (err: unknown) => {
        if (!undecided.delete(entry) && !refunds.has(entry)) return
        retained.delete(entry)
        const pending = refunds.get(entry)
        if (pending) return pending
        const refund = message.refuse()
        refunds.set(entry, refund)
        await refund.then(
          () => refunds.delete(entry),
          async (failure: unknown) => {
            refunds.set(entry, null)
            if (message.recover) {
              await message.recover()
              // A retry that started meanwhile tracks its own entry.
              if (refunds.get(entry) === null) refunds.delete(entry)
              return
            }
            throw failure
          }
        )
        logger.info(
          { sessionId, err },
          "Claude Code refused a steered message; requeued"
        )
      },
    }
    undecided.add(entry)
    if (stopped) {
      // Do not keep the poll alive behind a refund: closed() owns its wait.
      void entry
        .refuse(new Error("The turn ended"))
        .catch((err) =>
          logger.warn({ err, sessionId }, "Late steering refund failed")
        )
      return
    }
    entry.answer = Promise.resolve()
      .then(() => session.experimental_steerTurn(message.text))
      .then(entry.take, (err: unknown) => {
        const channelClosed =
          err instanceof Error &&
          err.message ===
            "The bridge turn ended before accepting the user message."
        if (parking && channelClosed) {
          retained.add(entry)
          return
        }
        return entry.refuse(err)
      })
      .catch((err: unknown) =>
        logger.warn({ err, sessionId }, "Steering the Claude Code turn failed")
      )
  }
  const refundPoll = setInterval(() => {
    for (const [entry, pending] of refunds) {
      if (!pending)
        void entry
          .refuse(new Error("Retrying steering refund"))
          .catch((err) =>
            logger.warn({ err, sessionId }, "Steering refund retry failed")
          )
    }
  }, STEER_POLL_MS)
  const poll = setInterval(() => {
    if (stopped || asking) return
    asking = deliver()
      .catch((err: unknown) =>
        logger.warn({ err, sessionId }, "Steering the Claude Code turn failed")
      )
      .finally(() => {
        asking = null
      })
  }, STEER_POLL_MS)
  return {
    stop: () => {
      stopped = true
      clearInterval(poll)
    },
    answers: async () => {
      const deadline = Date.now() + STEER_SETTLE_MS
      await bounded(Promise.resolve(asking), deadline)
      await bounded(
        Promise.all([...undecided].map((entry) => entry.answer)),
        deadline
      )
      await settleRefunds(deadline)
    },
    parking: () => {
      parking = true
    },
    closed: async () => {
      stopped = true
      clearInterval(poll)
      try {
        const deadline = Date.now() + STEER_SETTLE_MS
        // A claim still in flight past the deadline lands in deliver()'s
        // stopped branch, which refuses it (and recovers on failure).
        await bounded(Promise.resolve(asking), deadline)
        await bounded(
          Promise.all([...undecided].map((entry) => entry.answer)),
          deadline
        )
        for (const entry of [...undecided]) {
          void entry
            .refuse(new Error("Claude Code did not answer the message"))
            .catch(() => {})
        }
        await settleRefunds(deadline)
      } finally {
        clearInterval(refundPoll)
      }
    },
  }
}

export async function runClaudeCodeTurn(
  input: ClaudeCodeTurnInput
): Promise<PiTurnResult> {
  if (!input.api) return runClaudeCodeAttempt(input, false)

  const marker = `${await sandboxHome(input.sandbox)}/.claude/lor-hipaa-${input.sessionId}`
  const disabled = (await input.sandbox.readTextFile({ path: marker })) === "1"
  let progressed = false
  const pendingParts: TextStreamPart<ToolSet>[] = []
  const flush = async () => {
    for (const part of pendingParts.splice(0)) await input.onPart(part)
  }
  try {
    const result = await runClaudeCodeAttempt(
      {
        ...input,
        onPart: async (part) => {
          // Buffer empty attempts so a retry cannot duplicate stream frames.
          // A finish-step can settle billing, so it also prevents replay.
          if (
            part.type !== "start" &&
            part.type !== "start-step" &&
            part.type !== "finish" &&
            part.type !== "abort"
          ) {
            progressed = true
          }
          if (!progressed) {
            pendingParts.push(part)
            return
          }
          await flush()
          await input.onPart(part)
        },
      },
      disabled
    )
    await flush()
    return result
  } catch (err) {
    if (
      !(err instanceof ClaudeCodeTurnError) ||
      !isHipaaContextManagementError(err) ||
      input.abortSignal?.aborted
    ) {
      await flush()
      throw err
    }
    try {
      await input.sandbox.writeTextFile({ path: marker, content: "1" })
    } catch {
      await flush().catch(() => {})
      throw err
    }
    // Approval continuations can contain completed work before this stream.
    // Retry only a fresh prompt, from its original saved conversation.
    if (
      disabled ||
      progressed ||
      !err.runtimeStopped ||
      !input.prompt ||
      (input.saved?.continuation && !input.dropPaused) ||
      input.decisions?.length ||
      input.answers?.length
    ) {
      await flush()
      explainHipaaError(err)
      throw err
    }
    input.abortSignal?.throwIfAborted()
    logger.warn(
      { sessionId: input.sessionId },
      "Retrying the HIPAA-rejected Claude Code turn with experimental betas disabled"
    )
    try {
      return await runClaudeCodeAttempt(input, true)
    } catch (retryError) {
      if (
        retryError instanceof ClaudeCodeTurnError &&
        isHipaaContextManagementError(retryError)
      ) {
        explainHipaaError(retryError)
      }
      throw retryError
    }
  }
}

function isHipaaContextManagementError(error: Error): boolean {
  return (
    /\b400\b/.test(error.message) &&
    /features are not available for HIPAA-configured organizations:.*\bcontext_management\b/is.test(
      error.message
    )
  )
}

function explainHipaaError(error: ClaudeCodeTurnError): void {
  error.message +=
    " Experimental betas are disabled for subsequent API-billed turns in this session. Ask your Anthropic administrator to check HIPAA feature eligibility, or choose another API provider in Workspace settings → AI providers."
}

async function runClaudeCodeAttempt(
  input: ClaudeCodeTurnInput,
  disableExperimentalBetas: boolean
): Promise<PiTurnResult> {
  const { saved, sandbox } = input
  const compatibility = saved
    ? checkCompatibility(saved, CLAUDE_CODE_BINDING)
    : null
  if (compatibility?.continuation === "expire" && !input.dropPaused) {
    throw new SessionCoreError(
      "incompatible_state",
      "The paused turn was saved by another adapter version"
    )
  }
  const paused =
    compatibility?.continuation === "resume" && !input.dropPaused
      ? (saved?.continuation as HarnessAgentContinueTurnState)
      : null
  const notStarted: PiTurnResult = {
    aborted: true,
    usage: null,
    modelId: null,
    responseMessages: [],
    save: null,
    pendingApprovals: [],
    contextUsage: null,
  }
  // A dropped paused turn with no new prompt has nothing to run: only its
  // saved continuation is cleared.
  if (!paused && !input.prompt) {
    return {
      ...notStarted,
      aborted: false,
      save: withContinuation(null, saved, null),
    }
  }
  const rewindTo =
    saved && !paused ? pendingRewind(saved.head, saved.log) : null
  const effort = isClaudeEffort(input.effort) ? input.effort : null
  const claudeHome = `${await sandboxHome(sandbox)}/.claude`
  // Postgres is the authority: put the saved file back unless it matches. A
  // paused turn's bridge still holds the file and appends to it, so it stays.
  // A file saved before pruning (LOR-209) goes back pruned; the turn's save
  // then replaces the stored copy.
  if (saved && !paused) {
    const path = `${claudeHome}/${saved.head.logFileName}`
    const log = pruneClaudeLog(saved.log)
    const sha =
      log === saved.log
        ? saved.head.sha256
        : createHash("sha256").update(log, "utf8").digest("hex")
    const current = await sandbox.run({
      command: `sha256sum ${shellQuote(path)} 2>/dev/null | cut -d' ' -f1`,
    })
    if (current.stdout.trim() !== sha) {
      await sandbox.writeTextFile({ path, content: log })
    }
  }

  const credentials = claudeCodeCredentials(input.api, input.tokenPlaceholder)
  const agent = new HarnessAgent({
    harness: createClaudeCode({
      auth: credentials.auth,
      port: input.bridge.port,
      portEndpoint: input.bridge.endpoint,
      env: {
        ...credentials.env,
        // SDK 0.3.322 gates both the context_management body and beta on
        // this.
        ...(disableExperimentalBetas
          ? { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1" }
          : {}),
      },
      // Lor's adapter patch: Claude Code decides what to ask in its own mode.
      ...(input.mode === "bypassPermissions"
        ? {}
        : { nativePermissionMode: input.mode }),
      // After a rewind the next turn resumes from that entry and branches
      // the file there (adapter patch, the SDK's resumeSessionAt).
      ...(rewindTo ? { resumeSessionAt: rewindTo } : {}),
      ...(effort ? { effort } : {}),
      ...(input.fast ? { fastMode: true } : {}),
      backgroundWaitMs: CLAUDE_CODE_BACKGROUND_WAIT_MS,
      startupTimeoutMs: CLAUDE_CODE_BRIDGE_STARTUP_MS,
    }),
    model: input.model ?? CLAUDE_CODE_DEFAULT_MODEL,
    instructions: input.instructions,
    tools: prepareTools(
      { ...missingToolStubs(paused, input.tools), ...input.tools },
      input.toolsContext,
      sandbox
    ),
    // The core takes a generic ToolSet; respond() builds the matching
    // per-tool context, so the inferred type is bridged here.
    ...(input.toolsContext
      ? { toolsContext: input.toolsContext as never }
      : {}),
    ...(input.toolApproval ? { toolApproval: input.toolApproval } : {}),
    inactiveTools: CLAUDE_CODE_INACTIVE_TOOLS as never,
    // With a native mode the bridge ignores this; a value other than
    // allow-all keeps the harness's builtin-approval check on.
    permissionMode:
      input.mode === "bypassPermissions" ? "allow-all" : "allow-reads",
    // The session's own work folder, shared with clone, checkpoints and the
    // Changes panel.
    sandboxConfig: { workDir: sessionWorkFolder(input.sessionId) },
    telemetry: aiTelemetry("lor.turn.claude_code"),
    runtimeContext: aiRuntimeContext(),
  })

  const abort = input.abortSignal ? { abortSignal: input.abortSignal } : {}
  const session = await agent
    .createSession({
      sessionId: input.sessionId,
      sandboxSession: sandbox,
      // A paused turn reattaches to its waiting bridge (respond() checks it
      // still runs; through a dead one the continue never settles).
      ...(paused
        ? { continueFrom: paused }
        : saved
          ? {
              resumeFrom: {
                type: "resume-session" as const,
                harnessId: "claude-code",
                specificationVersion: "harness-v1" as const,
                data: { claudeSessionId: saved.head.harnessSessionId },
              },
            }
          : {}),
      ...abort,
    })
    .catch((err: unknown) => {
      if (input.abortSignal?.aborted) return null
      throw err
    })
  if (!session) return notStarted

  // Set once stop() or suspendTurn() ran; otherwise the session is destroyed.
  let settled = false
  const steering: Steering[] = []
  let primaryError: unknown
  let hasPrimaryError = false
  let outcome: PiTurnResult | undefined
  let cleanupFailure: PromiseRejectedResult | undefined
  try {
    let aborted = false
    let failure: ClaudeCodeTurnError | null = null
    // The turn itself finished; only putting a message back failed.
    let steerFailure: unknown = null
    let contextUsage: PiContextUsage | null = null
    const results: Awaited<ReturnType<typeof agent.stream>>[] = []
    const drain = async (result: Awaited<ReturnType<typeof agent.stream>>) => {
      results.push(result)
      const steer = input.steer
        ? steerWhileStreaming(session, input.steer, input.sessionId)
        : null
      if (steer) steering.push(steer)
      let streamFailed = false
      try {
        for await (const part of result.stream) {
          if (part.type === "error") {
            failure ??= new ClaudeCodeTurnError(part.error)
            continue
          }
          if (part.type === "abort") aborted = true
          if (part.type === "finish") {
            // The harness sets it on finish; the AI SDK type does not declare it.
            const metadata = (part as { providerMetadata?: unknown })
              .providerMetadata
            contextUsage = claudeContextUsage(metadata) ?? contextUsage
            // The SDK's initializationResult().models, per person.
            const models = reportedModels(metadata, "claude-code")
            if (models) input.onModels?.(models)
            const commands = reportedCommands(metadata)
            if (commands) input.onCommands?.(commands)
          }
          await input.onPart(part)
        }
      } catch (err) {
        streamFailed = true
        throw err
      } finally {
        steer?.stop()
        // One handed over just before the stream ended is answered in a
        // moment.
        await steer?.answers().catch((err: unknown) => {
          if (!failure && !streamFailed) {
            steerFailure ??= err
            return
          }
          logger.error(
            { err, sessionId: input.sessionId },
            "Claude Code steering refund failed after stream failure"
          )
        })
      }
    }
    if (paused) {
      await drain(
        await agent.continueStream({
          session,
          toolApprovalContinuations: input.decisions ?? [],
          toolResultContinuations: input.answers ?? [],
          ...abort,
        })
      )
    }
    // A continued turn that paused again leaves the prompt for a later turn.
    if (
      input.prompt &&
      !aborted &&
      !failure &&
      !steerFailure &&
      !session.hasUnfinishedTurn()
    ) {
      await drain(
        await agent.stream({ session, messages: [input.prompt], ...abort })
      )
    }
    if (failure) throw failure
    aborted ||= Boolean(input.abortSignal?.aborted)
    const totals = await Promise.all(
      results.map((result) =>
        Promise.all([
          Promise.resolve(result.totalUsage).catch(() => null),
          Promise.resolve(result.response).catch(() => null),
          Promise.resolve(result.responseMessages).catch(() => []),
        ])
      )
    )
    const usage = totals.every(([turnUsage]) => turnUsage)
      ? totals.reduce(
          (total, [turnUsage]) => ({
            inputTokens: total.inputTokens + (turnUsage?.inputTokens ?? 0),
            cachedInputTokens:
              total.cachedInputTokens +
              (turnUsage?.inputTokenDetails?.cacheReadTokens ?? 0),
            outputTokens: total.outputTokens + (turnUsage?.outputTokens ?? 0),
            reasoningTokens:
              total.reasoningTokens +
              (turnUsage?.outputTokenDetails?.reasoningTokens ?? 0),
          }),
          {
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
          }
        )
      : null

    // A turn waiting on approvals parks in its bridge: suspendTurn() keeps
    // the process and returns how to reattach. Otherwise stop() returns the
    // conversation's id; a turn resumed by id keeps it.
    const waiting = !aborted && session.hasUnfinishedTurn()
    if (waiting) for (const steer of steering) steer.parking()
    const continuation = waiting ? await session.suspendTurn() : null
    const state = continuation ?? (await session.stop())
    settled = true
    const named = (state.data as { claudeSessionId?: unknown } | null)
      ?.claudeSessionId
    const log = await readConversation(
      sandbox,
      claudeHome,
      typeof named === "string"
        ? named
        : (saved?.head.harnessSessionId ?? null),
      input.sessionId,
      saved
    )
    outcome = {
      aborted,
      usage,
      modelId: totals.at(-1)?.[1]?.modelId ?? null,
      responseMessages: totals.flatMap(([, , messages]) => messages),
      save: withContinuation(log, saved, continuation),
      pendingApprovals: [...(continuation?.pendingToolApprovals ?? [])],
      pendingToolResults: [...(continuation?.pendingToolResults ?? [])],
      contextUsage,
    }
    if (steerFailure) throw new ClaudeCodeSteeringError(steerFailure, outcome)
  } catch (err) {
    primaryError = err
    hasPrimaryError = true
    if (err instanceof ClaudeCodeTurnError && !input.abortSignal?.aborted) {
      try {
        const state = await session.stop().catch((stopError: unknown) => {
          logger.warn(
            { err: stopError, sessionId: input.sessionId },
            "Stopping the failed Claude Code turn failed"
          )
          return null
        })
        if (state) settled = true
        err.runtimeStopped = state?.type === "resume-session"
        const named = (state?.data as { claudeSessionId?: unknown } | null)
          ?.claudeSessionId
        const log = await readConversation(
          sandbox,
          claudeHome,
          typeof named === "string"
            ? named
            : (saved?.head.harnessSessionId ?? null),
          input.sessionId,
          saved
        )
        err.save = withContinuation(log, saved, null)
      } catch (saveError) {
        logger.warn(
          { err: saveError, sessionId: input.sessionId },
          "Reading the failed Claude Code turn failed"
        )
      }
    }
  } finally {
    // Lor supplies the sandbox, so neither leaves it running down.
    if (!settled) await session.destroy().catch(() => {})
    // Stopped or destroyed (a parked turn kept its own): the messages not
    // taken are back in the queue before the run ends.
    const cleanups = await Promise.allSettled(
      steering.map((steer) => steer.closed())
    )
    cleanupFailure = cleanups.find((result) => result.status === "rejected")
  }
  if (hasPrimaryError) {
    if (cleanupFailure)
      logger.error(
        { err: cleanupFailure.reason, sessionId: input.sessionId },
        "Claude Code steering cleanup failed after turn failure"
      )
    throw primaryError
  }
  if (cleanupFailure) throw cleanupFailure.reason
  if (!outcome) throw new Error("Claude Code turn did not produce a result")
  return outcome
}

// A turn that pauses, or finishes or drops a paused turn, saves its
// continuation even with no new conversation bytes.
function withContinuation(
  log: Omit<PiTurnSave, "continuation"> | null,
  saved: SavedHarnessState | null,
  continuation: HarnessAgentContinueTurnState | null
): PiTurnSave | null {
  if (log) return { ...log, continuation }
  if (!saved || (saved.continuation === null && continuation === null)) {
    return null
  }
  return {
    binding: CLAUDE_CODE_BINDING,
    expected: saved.head,
    head: saved.head,
    log: { kind: "append", text: "" },
    continuation,
  }
}

// Claude Code's own /context count, which Lor's bridge patch puts on the
// finish part (getContextUsage "full"; patches/@ai-sdk__harness-claude-code).
// Its total is the last request's input; the window is the model's own
// (1M for Sonnet 5.5), and Claude Code compacts at its threshold.
function claudeContextUsage(metadata: unknown): PiContextUsage | null {
  const usage = (
    metadata as {
      "claude-code"?: {
        contextUsage?: {
          totalTokens?: unknown
          rawMaxTokens?: unknown
          autoCompactThreshold?: unknown
          categories?: unknown
        }
      }
    } | null
  )?.["claude-code"]?.contextUsage
  if (
    typeof usage?.totalTokens !== "number" ||
    typeof usage.rawMaxTokens !== "number" ||
    !Array.isArray(usage.categories)
  ) {
    return null
  }
  return {
    tokens: usage.totalTokens,
    windowTokens: usage.rawMaxTokens,
    compactAtTokens:
      typeof usage.autoCompactThreshold === "number"
        ? usage.autoCompactThreshold
        : usage.rawMaxTokens,
    compacted: false,
    categories: (usage.categories as { name: string; tokens: number }[]).map(
      ({ name, tokens }) => ({ name, tokens })
    ),
  }
}

// The conversation file after the turn, as the bytes to save: appended to
// the saved file, or the whole file when Claude Code rewrote it. A new
// conversation's first turn that paused has no id yet (the adapter learns it
// at the turn's end): its file is the newest in the session's project folder,
// named by the id (7d-4a spike).
async function readConversation(
  sandbox: SandboxSession,
  claudeHome: string,
  claudeSessionId: string | null,
  sessionId: string,
  saved: SavedHarnessState | null
): Promise<Omit<PiTurnSave, "continuation"> | null> {
  const find = claudeSessionId
    ? `find projects -maxdepth 2 -name ${shellQuote(`${claudeSessionId}.jsonl`)} | head -1`
    : `ls -t projects/*${shellQuote(sessionWorkFolder(sessionId))}/*.jsonl 2>/dev/null | head -1`
  const logFileName =
    claudeSessionId && saved?.head.harnessSessionId === claudeSessionId
      ? saved.head.logFileName
      : (
          await sandbox.run({
            command: `cd ${shellQuote(claudeHome)} && ${find}`,
          })
        ).stdout.trim()
  const raw = logFileName
    ? await sandbox.readTextFile({ path: `${claudeHome}/${logFileName}` })
    : null
  // Saved pruned of large tool payloads; the next turn's restore writes the
  // pruned file back over the sandbox's.
  const text = raw === null ? null : pruneClaudeLog(raw)
  if (text === null) {
    // Claude Code never wrote: a turn stopped before it started.
    if (!saved) return null
    throw new SessionCoreError(
      "corrupt_state",
      "Claude Code's conversation file is missing after the turn"
    )
  }
  const head = claudeHeadOf(
    text,
    logFileName,
    claudeSessionId ?? posix.basename(logFileName, ".jsonl")
  )
  if (!head) return null
  if (saved && text === saved.log) return null
  const appended = saved !== null && text.startsWith(saved.log)
  // A rewritten or pre-pruning file goes as "prune", so the store keeps each
  // earlier chunk's run instead of one chunk under this run.
  return {
    binding: CLAUDE_CODE_BINDING,
    expected: saved?.head ?? null,
    head,
    log: appended
      ? { kind: "append", text: text.slice(saved.log.length) }
      : saved
        ? { kind: "prune", text }
        : { kind: "append", text },
  }
}
