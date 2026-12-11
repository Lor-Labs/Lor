import { randomUUID } from "node:crypto"
import {
  APP_USER_ID,
  and,
  count,
  db,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  LOR_USER_ID,
  lt,
  notExists,
  or,
  schema,
  sql,
} from "@repo/db"
import { sessionStartedByAgent } from "@repo/db/queries/agent-conversations"
import { listChannelAudienceUserIds } from "@repo/db/queries/channel-access"
import {
  HarnessAccountLimitError,
  PLAN_LIMIT_AGENT_HINT,
} from "@repo/db/queries/personal-accounts"
import { subscribeToThread } from "@repo/db/queries/thread-subscriptions"
import type { HarnessAccountRoute } from "@repo/db/schema"
import { env } from "@repo/env/server"
import { createSession, toRealtimeAgentSession } from "@repo/lor/agent-sessions"
import {
  type AgentSessionTools,
  addInboxMessage,
  addInboxNote,
  addSessionInboxMessage,
  type SessionPicks,
} from "@repo/lor/channel-agent"
import {
  allowedCodeRepo,
  isSafeBranch,
  repoBranchExists,
} from "@repo/lor/code-repo"
import {
  type CodeSessionRoute,
  type PlanAsked,
  PlanConsentNeededError,
  type PlanProvider,
  payerLabel,
  resolveCodeSessionPayer,
} from "@repo/lor/code-session-payer"
import {
  CODE_SANDBOX_MEMORY_OPTIONS_MB,
  environmentForRepo,
} from "@repo/lor/dev-env/environments"
import {
  postSessionApprovals,
  postSessionCard,
  updateSessionCard,
} from "@repo/lor/discord-sessions"
import { resolveWorkspaceGithub } from "@repo/lor/github"
import {
  type AgentModelCatalog,
  sessionModelCatalog,
} from "@repo/lor/model-catalog"
import { loadThreadSummary } from "@repo/messaging"
import { extractDirectMentionUserIds } from "@repo/messaging/mentions"
import type { ServerToClientEvents } from "@repo/realtime-types/events"
import {
  AGENT_INBOX_BATCH_MS,
  AGENT_INBOX_CLASSIFY_JOB,
  AGENT_INBOX_FLUSH_JOB,
  AGENT_RUN_STOP_CHANNEL,
  type AgentInboxClassifyJobData,
  type AgentInboxFlushJobData,
  type LorRespondJobData,
} from "@repo/realtime-types/queues"
import { channelRoom, threadRoom } from "@repo/realtime-types/rooms"
import {
  CODE_SESSION_HARNESSES,
  HARNESS_LABELS,
  isCodeSessionHarness,
  isHarnessEnabled,
} from "@repo/utils/features"
import { isValidNewBranchName, lorBranchName } from "@repo/utils/github"
import type { Emitter } from "@socket.io/redis-emitter"
import type { Queue } from "bullmq"
import type { createClient } from "redis"
import { logger } from "@/lib/logger"
import { postLorMessage } from "@/lib/lor-messages"
import { startScopeRun } from "@/lib/run-queue"
import { notifyWorkspaceActivity } from "@/lib/workspace-activity"

// Code sessions the channel's agent runs as helpers
// (reference/always-on-agents.md §6). The agent's brief opens the session as
// an `agent_task` line, the session's own Lor works on it like any turn, and
// each turn's end reports back to the agent's inbox.

// A runaway guard, not a product limit (decision 26).
const ACTIVE_SESSIONS_MAX = 15
const REPLY_CHARS = 3_000
const REPORT_REPLY_CHARS = 1_500
const ACTIVE_RUN_STATES = ["queued", "working", "finalizing"] as const

type SessionToolDeps = {
  emitter: Emitter<ServerToClientEvents>
  redis: ReturnType<typeof createClient>
  respondQueue: Queue<LorRespondJobData>
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

// The repositories a session can use here, or why there are none.
async function reposForAgent(
  workspaceId: string,
  agentId: string
): Promise<
  { repos: { repo: string; defaultBranch: string }[] } | { error: string }
> {
  const github = await resolveWorkspaceGithub(workspaceId).catch(() => null)
  if (!github) {
    return {
      error:
        "GitHub is not connected. A workspace admin can connect it in Settings → Connectors.",
    }
  }
  if (github.repos.length === 0) {
    return {
      error:
        "GitHub is connected, but Lor can't list its repositories right now. Say so; it may be a connection problem.",
    }
  }
  const allowed = await Promise.all(
    github.repos.map((repo) =>
      allowedCodeRepo(workspaceId, agentId, repo.fullName).catch(() => null)
    )
  )
  const repos = allowed.flatMap((found) =>
    found
      ? [{ repo: found.repo.fullName, defaultBranch: found.repo.defaultBranch }]
      : []
  )
  return repos.length > 0
    ? { repos }
    : {
        error:
          "Your tool profile does not allow code (GitHub's clone_repo). A workspace admin can allow it on your Tools tab.",
      }
}

// A session one of the agent's conversations started, or one it was brought
// into and follows (decision 57). `joined`: the latter; its coding turns run
// on the asking person's plan, as a person's message there does.
export async function agentSession(agentId: string, sessionId: string) {
  const [session] = await db
    .select({
      session: schema.agentSession,
      started: sql<boolean>`${sessionStartedByAgent(agentId)}`,
    })
    .from(schema.agentSession)
    .where(
      and(
        eq(schema.agentSession.id, sessionId),
        or(
          sessionStartedByAgent(agentId),
          exists(
            db
              .select({ one: sql`1` })
              .from(schema.threadSubscription)
              .where(
                and(
                  eq(
                    schema.threadSubscription.threadRootId,
                    schema.agentSession.threadRootId
                  ),
                  eq(schema.threadSubscription.userId, agentId)
                )
              )
          )
        )
      )
    )
  return session ? { ...session.session, joined: !session.started } : null
}

async function activeRun(threadRootId: string) {
  const [run] = await db
    .select({ id: schema.agentRun.id, state: schema.agentRun.state })
    .from(schema.agentRun)
    .where(
      and(
        eq(schema.agentRun.scopeKey, threadRootId),
        inArray(schema.agentRun.state, [...ACTIVE_RUN_STATES])
      )
    )
    .limit(1)
  return run ?? null
}

type TaskRoute = HarnessAccountRoute | undefined

const runsOnText = (resolved: CodeSessionRoute) =>
  `${HARNESS_LABELS[resolved.harness]}, paid by ${payerLabel(resolved)}`

// What an agent can pick when it starts a session: each coding agent with
// its models for whoever would pay (or why it can't run), which one is the
// default, the environments and the sandbox sizes. The same resolver picks
// the payer when the session starts, so the listing never promises a route
// that silently falls back.
async function sessionOptions(
  workspaceId: string,
  agentId: string,
  requestUserId: string | null,
  noCredits: boolean
) {
  // What starting would run on with the plan they already allowed; only
  // a route that needs a new Allow is listed as if they gave it (starting
  // one asks).
  const resolve = async (wanted?: (typeof CODE_SESSION_HARNESSES)[number]) => {
    const input = { workspaceId, agentId, requestUserId, wanted, noCredits }
    try {
      return await resolveCodeSessionPayer(input)
    } catch (err) {
      if (!(err instanceof PlanConsentNeededError)) throw err
      return resolveCodeSessionPayer({ ...input, consent: "assumed" })
    }
  }
  const fallback = await resolve().catch((err: unknown) => routeError(err))
  if (typeof fallback === "string") return { unavailable: fallback }
  const codingAgents = await Promise.all(
    CODE_SESSION_HARNESSES.filter(isHarnessEnabled).map(async (harness) => {
      try {
        // The default entry is what leaving `harness` out starts on.
        const resolved =
          harness === fallback.harness ? fallback : await resolve(harness)
        const catalog = await sessionModelCatalog(
          harness,
          resolved.route,
          workspaceId
        )
        return {
          harness,
          default: harness === fallback.harness,
          paidBy: payerLabel(resolved),
          defaultModel: catalog.defaultModel,
          models: catalog.models.map((model) => ({
            id: model.id,
            name: model.name,
            efforts: model.efforts,
            fast: model.fast && resolved.route.source === "subscription",
          })),
        }
      } catch (err) {
        return { harness, unavailable: routeError(err) }
      }
    })
  )
  const environments = await db
    .select({
      id: schema.environment.id,
      name: schema.environment.name,
      repo: schema.environmentRepo.repoFullName,
    })
    .from(schema.environment)
    .innerJoin(
      schema.environmentRepo,
      eq(schema.environmentRepo.environmentId, schema.environment.id)
    )
    .where(eq(schema.environment.workspaceId, workspaceId))
  return {
    defaultRunsOn: runsOnText(fallback),
    codingAgents,
    environments,
    sandboxGb: CODE_SANDBOX_MEMORY_OPTIONS_MB.map((mb) => mb / 1024),
    modes: ["auto", "default", "acceptEdits", "plan"],
  }
}

// An agent's picks checked against what the coding agent can run for whoever
// pays. A string: why one can't be used, for the agent to read.
function checkPicks(
  catalog: AgentModelCatalog,
  route: TaskRoute,
  picks: SessionPicks,
  harness: string
): string | null {
  const model = picks.model
    ? catalog.models.find((option) => option.id === picks.model)
    : catalog.models.find((option) => option.id === catalog.defaultModel)
  if (picks.model && !model) {
    return `${picks.model} isn't a model this coding agent can run here. Pick one of: ${catalog.models.map((option) => option.id).join(", ")}.`
  }
  if (picks.effort && !model?.efforts.includes(picks.effort)) {
    return `That model takes no "${picks.effort}" effort${model?.efforts.length ? `; pick one of: ${model.efforts.join(", ")}` : ""}.`
  }
  if (picks.fast && !(model?.fast && route?.source === "subscription")) {
    return "Fast mode isn't available for that model and payer."
  }
  if (picks.mode && harness !== "claude_code") {
    return "A permission mode is for Claude Code only."
  }
  return null
}

// Why no account can pay, as the agent is told it. A plan at its usage
// limit is the asker's to know about: the agent tells them.
function routeError(err: unknown) {
  if (err instanceof HarnessAccountLimitError) {
    return err.userId ? `${err.message} ${PLAN_LIMIT_AGENT_HINT}` : err.message
  }
  return err instanceof Error
    ? err.message
    : "Couldn't select an account for this session."
}

async function agentName(agentId: string) {
  const [row] = await db
    .select({ name: schema.agent.name })
    .from(schema.agent)
    .where(eq(schema.agent.id, agentId))
  return row?.name ?? "Agent"
}

const NO_SESSION = "No session you started or were brought into has that id."

// The agent's brief or follow-up, as the session's next turn.
async function runTask(
  deps: SessionToolDeps,
  session: {
    workspaceId: string
    channelId: string
    threadRootId: string
  },
  channelName: string | null,
  task: string,
  harnessAccount: TaskRoute,
  picks: SessionPicks = {},
  // An agent brought into the session: the brief is its own message.
  joined?: { agentId: string; name: string },
  // The person the brief is written for (AgentTaskPayload.askedById).
  askedById?: string | null
): Promise<"started" | "busy" | "failed"> {
  const { messageId } = await postLorMessage(deps, {
    ...(joined ? { agentId: joined.agentId } : {}),
    channelId: session.channelId,
    threadRootId: session.threadRootId,
    content: task,
    type: "event",
    eventType: "agent_task",
    eventPayload: {
      channelName,
      ...(joined ? { agentId: joined.agentId, agentName: joined.name } : {}),
      ...(askedById ? { askedById } : {}),
    },
    silent: true,
    // Read by the turn it starts, like a person's composer picks.
    turn: {
      model: picks.model ?? null,
      effort: picks.effort ?? null,
      fast: picks.fast ?? null,
      claudeCodeMode: picks.mode ?? null,
    },
  })
  const started = await startScopeRun(deps, {
    workspaceId: session.workspaceId,
    channelId: session.channelId,
    threadRootId: session.threadRootId,
    scopeKey: session.threadRootId,
    triggerMessageId: messageId,
    harnessAccount,
  }).catch(async (err: unknown) => {
    // Failed before a run took the brief: remove it. Once a run exists it
    // may point at the brief as its trigger, so it stays.
    const [accepted] = await db
      .select({ id: schema.agentRun.id })
      .from(schema.agentRun)
      .where(eq(schema.agentRun.triggerMessageId, messageId))
      .limit(1)
    if (accepted) throw err
    logger.warn({ err, messageId }, "Agent task start failed")
    return "failed" as const
  })
  if (started !== "started") {
    const deleted = await db
      .delete(schema.message)
      .where(eq(schema.message.id, messageId))
      .then(() => true)
      .catch(() => false)
    if (deleted) {
      deps.emitter
        .to(threadRoom(session.threadRootId))
        .emit("message:deleted", { channelId: session.channelId, messageId })
      await loadThreadSummary(session.channelId, session.threadRootId)
        .then((summary) =>
          deps.emitter
            .to(channelRoom(session.channelId))
            .emit("message:thread:updated", summary)
        )
        .catch((err) =>
          logger.warn({ err, messageId }, "Thread summary emit failed")
        )
    }
  }
  return started
}

export function agentSessionExecutors(
  deps: SessionToolDeps,
  args: {
    workspaceId: string
    agentId: string
    // The conversation that starts a session, which its turns report to.
    conversationId: string
    // Where what the turn starts belongs once it answers in a thread: that
    // thread's conversation, for a chat's conversation (decision 61).
    home?: () => Promise<string>
    // Asks the person who asked, with a card in the chat, to let this agent
    // use their own plan (decision 62). What the agent reads while it waits;
    // "declined" when they said not now; "retry" when the card was answered
    // or deleted meanwhile; null when there is nowhere to ask.
    askPlan?: (needed: {
      userId: string
      providers: PlanProvider[]
    }) => Promise<PlanAsked | "declined" | "retry" | null>
    channelId: string
    channelName: string | null
    // Who woke the agent: they follow the sessions it starts for them.
    askerId: string | null
    planUserId: string | null
    // Set only for a direct request; automation attribution is not a payer.
    requestUserId: string | null
    // The person this turn is for, written on each brief (LOR-201).
    briefFor?: () => Promise<string | null>
    // The turn's place in the chat: a session started in a Discord place
    // moves it into the thread its card opens.
    turn?: { threadRootId: string | null; triggerMessageId?: string | null }
  }
): AgentSessionTools {
  const { workspaceId, channelId, channelName } = args
  const linkFor = async (sessionId: string) => {
    const [workspace] = await db
      .select({ slug: schema.workspace.slug })
      .from(schema.workspace)
      .where(eq(schema.workspace.id, workspaceId))
    return workspace
      ? `${env.APP_BASE_URL}/${workspace.slug}/session/${sessionId}`
      : null
  }

  // Who pays. A person's plan they haven't allowed this agent to use is
  // asked for with a card, once per agent, before Lor credits are spent
  // (decision 62); after a "not now" it goes on without their plan.
  const payerFor = async (
    input: Omit<Parameters<typeof resolveCodeSessionPayer>[0], "consent">
  ): Promise<CodeSessionRoute | PlanAsked | { error: string }> => {
    // A card answered while this turn read it is resolved again, once. Still
    // unsettled after that, the agent tries again later: a person's consent
    // is never taken as a "not now".
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await resolveCodeSessionPayer(input)
      } catch (err) {
        if (!(err instanceof PlanConsentNeededError)) {
          return { error: routeError(err) }
        }
        const asked =
          (await args
            .askPlan?.({ userId: err.userId, providers: err.providers })
            .catch((failed: unknown) => {
              logger.warn({ err: failed }, "Plan access card failed")
              return null
            })) ?? null
        if (asked === "retry") {
          if (attempt === 0) continue
          return {
            error:
              "The card asking them for their plan changed while this started. Call this again in a moment.",
          }
        }
        // Only an explicit "not now" goes on without their plan; a card that
        // couldn't be posted must not start a session they were never asked
        // about.
        if (asked === "declined") break
        if (asked) return asked
        return {
          error:
            "Couldn't ask the person for their plan just now. Call this again in a moment.",
        }
      }
    }
    try {
      return await resolveCodeSessionPayer({ ...input, consent: "declined" })
    } catch (again) {
      return { error: routeError(again) }
    }
  }

  return {
    start: async ({
      repo,
      baseBranch,
      newBranch: namedBranch,
      environmentId: wantedEnvironment,
      sandboxGb,
      title,
      task,
      harness: wanted,
      ...picks
    }) => {
      // From Discord (decision 51) a person with a linked Lor account starts
      // one on their own plan and owns it. With nobody asking (an alert, a
      // check-in, a Loop), or a person with no plan, it runs on the agent's
      // own Runs accounts when it has any (Jacob, 12-09): an account given
      // to an agent works wherever the agent is. Never on Lor credits.
      const place = await isPlace(channelId)
      const requestUserId = place
        ? await personAsking(args.askerId)
        : args.requestUserId
      const available = await reposForAgent(workspaceId, args.agentId)
      if ("error" in available) return available
      const { repos } = available
      if (!repo) {
        return {
          repos,
          ...(await sessionOptions(
            workspaceId,
            args.agentId,
            requestUserId,
            place
          )),
        }
      }
      const allowed = await allowedCodeRepo(
        workspaceId,
        args.agentId,
        repo
      ).catch(() => null)
      if (!allowed) {
        return { error: `${repo} is not available here.`, repos }
      }
      const branch = baseBranch?.trim() || allowed.repo.defaultBranch
      if (!isSafeBranch(branch)) {
        return { error: `${branch} is not a branch name Lor can use.` }
      }
      const [running] = await db
        .select({ n: count() })
        .from(schema.agentRun)
        .innerJoin(
          schema.agentSession,
          eq(schema.agentSession.threadRootId, schema.agentRun.scopeKey)
        )
        .where(
          and(
            eq(schema.agentSession.channelId, channelId),
            eq(schema.agentSession.origin, "agent"),
            inArray(schema.agentRun.state, [...ACTIVE_RUN_STATES])
          )
        )
      if ((running?.n ?? 0) >= ACTIVE_SESSIONS_MAX) {
        return {
          error: `${ACTIVE_SESSIONS_MAX} of your sessions are working already. Wait for one to report, or stop one.`,
        }
      }

      if (wanted && !isCodeSessionHarness(wanted))
        return {
          error: `A code session runs on ${CODE_SESSION_HARNESSES.map((h) => HARNESS_LABELS[h]).join(" or ")}.`,
        }
      const resolved = await payerFor({
        workspaceId,
        agentId: args.agentId,
        requestUserId,
        wanted: wanted ?? undefined,
        noCredits: place,
      })
      if (!("route" in resolved)) return resolved
      const { harness, route } = resolved
      const picksIssue = checkPicks(
        await sessionModelCatalog(harness, route, workspaceId),
        route,
        picks,
        harness
      )
      if (picksIssue) return { error: picksIssue }
      const named = namedBranch?.trim()
      if (named && (named === branch || !isValidNewBranchName(named))) {
        return { error: `${named} can't be used as the new branch's name.` }
      }
      // A session's branch is its own: an agent may push it for a person
      // (LOR-201), so it must not be a branch the repository already has.
      if (named) {
        const exists = await repoBranchExists(
          allowed.installationId,
          allowed.repo.fullName,
          named
        ).catch(() => null)
        if (exists === null) {
          return {
            error: `Couldn't check whether ${named} already exists on GitHub. Leave newBranch out for a new name, or try again.`,
          }
        }
        if (exists) {
          return {
            error: `${allowed.repo.fullName} already has a branch named ${named}. Pick another name, or leave newBranch out.`,
          }
        }
      }
      const environmentId = wantedEnvironment
        ? await environmentForRepo(
            workspaceId,
            wantedEnvironment,
            allowed.repo.fullName
          )
        : null
      if (wantedEnvironment && !environmentId) {
        return {
          error: `That environment isn't set up for ${allowed.repo.fullName}.`,
        }
      }
      const sandboxMemoryMb =
        sandboxGb === undefined ? null : Math.round(sandboxGb * 1024)
      if (
        sandboxMemoryMb !== null &&
        !(CODE_SANDBOX_MEMORY_OPTIONS_MB as readonly number[]).includes(
          sandboxMemoryMb
        )
      ) {
        return {
          error: `Pick a sandbox size of ${CODE_SANDBOX_MEMORY_OPTIONS_MB.map((mb) => `${mb / 1024}`).join(" or ")} GB.`,
        }
      }

      const audience = args.askerId
        ? await listChannelAudienceUserIds(channelId)
        : []
      const sessionId = randomUUID()
      const newBranch = named || lorBranchName(sessionId)
      const session = await db.transaction(async (tx) => {
        const created = await createSession(tx, {
          id: sessionId,
          workspaceId,
          channelId,
          authorId: LOR_USER_ID,
          creatorId: args.askerId,
          origin: "agent",
          conversationId: args.conversationId,
          harness,
          title,
          code: {
            repoFullName: allowed.repo.fullName,
            baseBranch: branch,
            newBranch,
            environmentId,
            sandboxMemoryMb,
          },
          subscriberIds:
            args.askerId && audience.includes(args.askerId)
              ? [args.askerId]
              : [],
        })
        // The agent follows the session it starts, like the person who asked
        // (decision 59): it reads what happens there as a subscriber. Written
        // with the session, so a start never succeeds without it.
        await subscribeToThread(created.threadRootId, [args.agentId], tx)
        return created
      })
      deps.emitter
        .to(channelRoom(channelId))
        .emit("session:updated", { session: toRealtimeAgentSession(session) })
      notifyWorkspaceActivity(workspaceId)
      // The session's line in the chat, linking to it.
      await postLorMessage(deps, {
        channelId,
        content: `Started a code session: ${title}`,
        type: "event",
        eventType: "agent_session_started",
        eventPayload: {
          sessionId,
          title,
          repoFullName: allowed.repo.fullName,
        },
        silent: true,
      }).catch((err) =>
        logger.warn({ err, sessionId }, "Agent session line failed")
      )
      // Its card in Discord, in the thread of the request, which the agent's
      // answers move into.
      if (place) {
        const card = await postSessionCard({
          sessionId,
          channelId,
          agentId: args.agentId,
          threadRootId: args.turn?.threadRootId ?? null,
          triggerMessageId: args.turn?.triggerMessageId ?? null,
          ownersPlan: resolved.payer === "requester",
        }).catch((err: unknown) => {
          logger.warn({ err, sessionId }, "Discord session card failed")
          return null
        })
        if (card?.threadRootId && args.turn) {
          args.turn.threadRootId = card.threadRootId
        }
      }
      // A chat's turn that answers in a thread (one it started, or the
      // card's) hands the session to that thread's conversation: its reports
      // are answered there, and replies in the thread find it.
      const home = await args.home?.().catch((err: unknown) => {
        logger.warn({ err, sessionId }, "Session hand-off to its thread failed")
        return null
      })
      if (home && home !== args.conversationId) {
        // Not worth failing a session that exists: it reports to the
        // conversation that started it instead.
        await db
          .update(schema.agentSession)
          .set({ conversationId: home })
          .where(eq(schema.agentSession.id, sessionId))
          .catch((err: unknown) =>
            logger.warn(
              { err, sessionId },
              "Session hand-off to its thread failed"
            )
          )
      }
      const started = await runTask(
        deps,
        session,
        channelName,
        task,
        route,
        picks,
        undefined,
        await args.briefFor?.().catch(() => null)
      ).catch(async (err: unknown) => {
        logger.warn({ err, sessionId }, "Agent session first turn failed")
        // A run that took the brief before the throw may still be working.
        const [accepted] = await db
          .select({ id: schema.agentRun.id })
          .from(schema.agentRun)
          .where(eq(schema.agentRun.scopeKey, session.threadRootId))
          .limit(1)
        return accepted ? ("unknown" as const) : ("failed" as const)
      })
      if (started !== "started") {
        logger.warn({ sessionId, started }, "Agent session did not start")
        // Its Discord card would say "working" forever.
        if (started === "failed") {
          void updateSessionCard(sessionId, { state: "failed" }).catch(
            (err: unknown) =>
              logger.warn({ err, sessionId }, "Session card failed")
          )
        }
        return {
          error:
            "The session was created but its first turn may not have started. Check it with check_session before sending the brief again with message_session.",
          // The session exists: a retried step replays this, not a new one.
          outcome: "unknown",
          sessionId,
        }
      }
      return {
        sessionId,
        title,
        runsOn: runsOnText(resolved),
        ...(place
          ? {
              discord:
                "A card in the Discord thread shows this session with a link to it and follows its state; no need to paste the link.",
            }
          : {}),
        repo: allowed.repo.fullName,
        baseBranch: branch,
        branch: newBranch,
        link: await linkFor(sessionId),
      }
    },

    check: async ({ sessionId }) => {
      const session = await agentSession(args.agentId, sessionId)
      if (!session) return { error: NO_SESSION }
      const [run, pending, lastRun, reply] = await Promise.all([
        activeRun(session.threadRootId),
        db
          .select({ n: count() })
          .from(schema.approval)
          .innerJoin(
            schema.agentRun,
            eq(schema.agentRun.id, schema.approval.runId)
          )
          .where(
            and(
              eq(schema.agentRun.scopeKey, session.threadRootId),
              eq(schema.approval.status, "pending")
            )
          )
          .then((rows) => rows[0]?.n ?? 0),
        db
          .select({ state: schema.agentRun.state })
          .from(schema.agentRun)
          .where(eq(schema.agentRun.scopeKey, session.threadRootId))
          .orderBy(desc(schema.agentRun.createdAt))
          .limit(1)
          .then((rows) => rows[0] ?? null),
        db
          .select({ content: schema.message.content })
          .from(schema.message)
          .where(
            and(
              eq(schema.message.threadRootId, session.threadRootId),
              eq(schema.message.authorId, LOR_USER_ID),
              eq(schema.message.type, "default"),
              sql`${schema.message.content} is not null`
            )
          )
          .orderBy(desc(schema.message.createdAt))
          .limit(1)
          .then((rows) => rows[0]?.content ?? null),
      ])
      const status = run
        ? "working"
        : pending > 0
          ? "waiting for approval"
          : lastRun?.state === "failed"
            ? "failed"
            : lastRun?.state === "stopped"
              ? "stopped"
              : "idle"
      const link = await linkFor(sessionId)
      return {
        sessionId,
        title: session.title,
        status,
        repo: session.repoFullName,
        branch: session.newBranch,
        uncommitted: {
          added: session.uncommittedAdditions,
          removed: session.uncommittedDeletions,
        },
        pullRequest:
          session.openPullRequestNumber && session.repoFullName
            ? `https://github.com/${session.repoFullName}/pull/${session.openPullRequestNumber}`
            : null,
        archived: session.archivedAt !== null,
        lastReply: reply ? clip(reply, REPLY_CHARS) : null,
        link,
        // share_preview posts it as a card; the link is for a reply's text.
        previewLink:
          link && session.mode === "code" ? `${link}?side=preview` : null,
      }
    },

    message: async ({ sessionId, message, ...picks }) => {
      const session = await agentSession(args.agentId, sessionId)
      if (!session) return { error: NO_SESSION }
      if (session.archivedAt) {
        return { error: "That session is archived. Start a new one." }
      }
      if (await activeRun(session.threadRootId)) {
        return {
          error:
            "The session is working. Wait for its report, or stop it first.",
        }
      }
      // A session from Discord goes on as it started, wherever the follow-up
      // comes from: on its owner's plan, or on the agent's own accounts when
      // nobody with a plan started it (its first run's route says which).
      // One the agent joined goes on as a person's message there does: on
      // the asking person's own plan.
      const place = await isPlace(session.channelId)
      // An earlier Pi session keeps running on Pi; nothing to resolve.
      let route: TaskRoute
      if (isCodeSessionHarness(session.harness)) {
        const startedOn = place
          ? await startedOnPlanOf(session.threadRootId, session.creatorId)
          : null
        const paid = await payerFor({
          workspaceId,
          agentId: args.agentId,
          requestUserId: startedOn
            ? startedOn.userId
            : (args.requestUserId ??
              (session.joined ? session.creatorId : null)),
          wanted: session.harness,
          // Started on a person's plan: it never moves to the agent's
          // accounts, even after they unlink it.
          personalOnly: session.joined || startedOn?.paidByPerson === true,
          noCredits: place,
        })
        if (!("route" in paid)) return paid
        route = paid.route
      }
      if (picks.model || picks.effort || picks.fast) {
        const picksIssue = checkPicks(
          await sessionModelCatalog(session.harness, route, workspaceId),
          route,
          picks,
          session.harness
        )
        if (picksIssue) return { error: picksIssue }
      }
      const started = await runTask(
        deps,
        session,
        channelName,
        message,
        route,
        picks,
        // A joined agent hears how the turn went (reportJoinedAgentTurn).
        session.joined
          ? { agentId: args.agentId, name: await agentName(args.agentId) }
          : undefined,
        await args.briefFor?.().catch(() => null)
      )
      if (started === "started") {
        void updateSessionCard(session.id, { state: "working" }).catch(() => {})
      }
      if (started === "failed") {
        return {
          error: "The follow-up did not start. You can send it again.",
        }
      }
      return started === "started"
        ? { ok: true }
        : { error: "The session is busy. Wait for its report." }
    },

    stop: async ({ sessionId }) => {
      const session = await agentSession(args.agentId, sessionId)
      if (!session) return { error: NO_SESSION }
      const run = await activeRun(session.threadRootId)
      if (!run) return { ok: true, note: "It was not working." }
      if (run.state === "queued") {
        return { error: "Its turn has not started yet. Try again shortly." }
      }
      await db
        .update(schema.agentRun)
        .set({
          stopRequestedAt: sql`coalesce(${schema.agentRun.stopRequestedAt}, now())`,
        })
        .where(eq(schema.agentRun.id, run.id))
      await deps.redis.publish(AGENT_RUN_STOP_CHANNEL, run.id).catch(() => {})
      return { ok: true }
    },
  }
}

// Whose plan a session started on: the person whose plan paid its first
// run (paidByPerson), or no one when the agent's own accounts did. A session
// with no run recorded falls back to its creator.
async function startedOnPlanOf(
  threadRootId: string,
  creatorId: string | null
): Promise<{ userId: string | null; paidByPerson: boolean }> {
  const [first] = await db
    .select({
      userId: sql<string | null>`${schema.agentRun.harnessAccount}->>'userId'`,
    })
    .from(schema.agentRun)
    .where(
      and(
        eq(schema.agentRun.scopeKey, threadRootId),
        isNotNull(schema.agentRun.harnessAccount)
      )
    )
    .orderBy(schema.agentRun.createdAt)
    .limit(1)
  if (!first)
    return { userId: await personAsking(creatorId), paidByPerson: false }
  return first.userId
    ? { userId: first.userId, paidByPerson: true }
    : { userId: null, paidByPerson: false }
}

async function isPlace(channelId: string) {
  const [row] = await db
    .select({ kind: schema.channel.kind })
    .from(schema.channel)
    .where(eq(schema.channel.id, channelId))
  return row?.kind === "place"
}

// The person behind a turn: someone who wrote in Discord without a linked
// account is the app, not a person.
export async function personAsking(userId: string | null) {
  if (!userId || userId === LOR_USER_ID || userId === APP_USER_ID) return null
  const [row] = await db
    .select({ isBot: schema.user.isBot })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
  return row && !row.isBot ? userId : null
}

export type HelperOutcome = "finished" | "approval" | "failed" | "stopped"

const OUTCOME_TEXT: Record<HelperOutcome, string> = {
  finished: "finished its turn",
  approval: "is waiting for a person's approval",
  failed: "failed",
  stopped: "was stopped",
}

// A helper session's turn ended. When the agent that started the session
// sent that turn itself, it reads a short report in the conversation it
// asked from and wakes for it. A turn anyone else sent (a person talking to
// the coding agent, an agent that joined) reaches it as the session's
// subscriber instead (decision 59, wakeSessionAgents): no report, so it does
// not repeat the reply in the chat.
export async function reportHelperTurn(
  // Null: no flush here; the stranded-inbox sweep wakes the agent for it.
  queue: Queue<AgentInboxFlushJobData> | null,
  args: {
    workspaceId: string
    channelId: string
    runId: string
    session: { id: string; title: string; newBranch: string | null }
    outcome: HelperOutcome
    reply: string
    // The session's reply message, which read_thread reads in full.
    replyMessageId: string
    // The starting agent wrote this turn's brief (turnBrief).
    ownBrief: boolean
  }
): Promise<void> {
  if (!args.ownBrief) {
    // Its card in Discord still follows the session.
    const [latest] = await db
      .select({ id: schema.agentRun.id })
      .from(schema.agentRun)
      .innerJoin(
        schema.agentSession,
        eq(schema.agentSession.threadRootId, schema.agentRun.scopeKey)
      )
      .where(eq(schema.agentSession.id, args.session.id))
      .orderBy(desc(schema.agentRun.createdAt))
      .limit(1)
    if (latest?.id === args.runId) {
      void updateSessionCard(args.session.id, {
        state: args.outcome,
        report: args.reply.trim(),
      }).catch((err: unknown) =>
        logger.warn({ err, sessionId: args.session.id }, "Session card failed")
      )
    }
    // It still asks in Discord for what it waits on. Only the turn itself
    // reports an approval (a rebuilt report is a failure), so this is once.
    if (args.outcome === "approval") {
      void postSessionApprovals(args.session.id, args.runId).catch(
        (err: unknown) =>
          logger.warn(
            { err, sessionId: args.session.id },
            "Session approvals failed"
          )
      )
    }
    return
  }
  const reply = args.reply.trim()
  const cut = reply.length > REPORT_REPLY_CHARS
  const note = `Session "${args.session.title}" (session ${args.session.id}${args.session.newBranch ? `, branch ${args.session.newBranch}` : ""}) ${OUTCOME_TEXT[args.outcome]}.${reply ? `\nIts reply${cut ? ` (cut short here; read_thread with message ${args.replyMessageId} reads it in full)` : ""}:\n${clip(reply, REPORT_REPLY_CHARS)}` : ""}`
  const [started] = await db
    .select({
      conversationId: schema.agentSession.conversationId,
      threadRootId: schema.agentSession.threadRootId,
    })
    .from(schema.agentSession)
    .where(eq(schema.agentSession.id, args.session.id))
  // The conversation that started the session reads its report; a session
  // from before conversations (none recorded) reports to the agent's own.
  const added = await addInboxNote({
    workspaceId: args.workspaceId,
    channelId: args.channelId,
    conversationId: started?.conversationId ?? null,
    source: "session",
    sourceId: args.runId,
    note,
    lane: "wake",
  })
  // Its card in Discord follows the session's latest run only: a repeated
  // report of an older run must not undo a newer one's state.
  const [latest] = started
    ? await db
        .select({ id: schema.agentRun.id })
        .from(schema.agentRun)
        .where(eq(schema.agentRun.scopeKey, started.threadRootId))
        .orderBy(desc(schema.agentRun.createdAt))
        .limit(1)
    : []
  if (latest?.id === args.runId) {
    void updateSessionCard(args.session.id, {
      state: args.outcome,
      report: reply,
    }).catch((err: unknown) =>
      logger.warn({ err, sessionId: args.session.id }, "Session card failed")
    )
  }
  // It asks there for what it waits on, once (a repeated report adds no
  // note), whether or not the card edit worked.
  if (added && args.outcome === "approval") {
    void postSessionApprovals(args.session.id, args.runId).catch(
      (err: unknown) =>
        logger.warn(
          { err, sessionId: args.session.id },
          "Session approvals failed"
        )
    )
  }
  // A repeated report adds no note, and the stranded-inbox sweep flushes a
  // first one whose enqueue failed.
  if (!added) {
    logger.info({ runId: args.runId }, "Helper report already noted")
    return
  }
  await queue?.add(
    AGENT_INBOX_FLUSH_JOB,
    { conversationId: added },
    { delay: AGENT_INBOX_BATCH_MS, removeOnComplete: true, removeOnFail: 100 }
  )
}

// A helper run's report rebuilt from its saved row, for runs that ended
// outside the turn's own report: attempts used up, a dead run, or a report
// insert that failed. The run id keeps it to one note.
export async function reportHelperRun(
  queue: Queue<AgentInboxFlushJobData> | null,
  runId: string
): Promise<void> {
  const [run] = await db
    .select({
      workspaceId: schema.agentRun.workspaceId,
      channelId: schema.agentRun.channelId,
      state: schema.agentRun.state,
      stopReason: schema.agentRun.stopReason,
      messageId: schema.agentRun.messageId,
      triggerMessageId: schema.agentRun.triggerMessageId,
      reply: schema.message.content,
      sessionId: schema.agentSession.id,
      title: schema.agentSession.title,
      newBranch: schema.agentSession.newBranch,
    })
    .from(schema.agentRun)
    .innerJoin(
      schema.agentSession,
      and(
        eq(schema.agentSession.threadRootId, schema.agentRun.scopeKey),
        eq(schema.agentSession.origin, "agent")
      )
    )
    .leftJoin(schema.message, eq(schema.message.id, schema.agentRun.messageId))
    .where(eq(schema.agentRun.id, runId))
  // A helper session's run is in its session's chat.
  const channelId = run?.channelId
  if (!run?.messageId || !channelId) return
  const outcome: HelperOutcome | null =
    run.state === "failed"
      ? "failed"
      : run.state === "stopped"
        ? "stopped"
        : run.state === "complete"
          ? run.stopReason === "awaiting_approval"
            ? "approval"
            : "finished"
          : null
  if (!outcome) return
  await reportHelperTurn(queue, {
    workspaceId: run.workspaceId,
    channelId,
    runId,
    session: {
      id: run.sessionId,
      title: run.title ?? "Session",
      newBranch: run.newBranch,
    },
    outcome,
    reply: run.reply ?? "",
    replyMessageId: run.messageId,
    ownBrief: (await turnBrief(run.triggerMessageId)).starter,
  })
}

const UNREPORTED_AFTER_MS = 2 * 60_000

// Helper runs that ended without a report note (the insert failed, or the
// worker died between the run's end and the report). No age limit: a run
// stays eligible until its note exists.
export async function sweepUnreportedHelperRuns(): Promise<void> {
  const runs = await db
    .select({ id: schema.agentRun.id })
    .from(schema.agentSession)
    .innerJoin(
      schema.agentRun,
      eq(schema.agentRun.scopeKey, schema.agentSession.threadRootId)
    )
    .where(
      and(
        eq(schema.agentSession.origin, "agent"),
        inArray(schema.agentRun.state, ["complete", "failed", "stopped"]),
        isNotNull(schema.agentRun.messageId),
        lt(
          schema.agentRun.finishedAt,
          new Date(Date.now() - UNREPORTED_AFTER_MS)
        ),
        // Only a turn the starting agent sent is owed a report (turnBrief).
        sql`exists (select 1 from message m where m.id = ${schema.agentRun.triggerMessageId} and m.event_type = 'agent_task' and m.event_payload->>'agentId' is null)`,
        notExists(
          db
            .select({ id: schema.agentInbox.id })
            .from(schema.agentInbox)
            .where(
              and(
                eq(schema.agentInbox.source, "session"),
                eq(schema.agentInbox.sourceId, sql`${schema.agentRun.id}::text`)
              )
            )
        )
      )
    )
    .limit(200)
  for (const run of runs) {
    await reportHelperRun(null, run.id).catch((err) =>
      logger.error({ err, runId: run.id }, "Unreported helper run sweep failed")
    )
  }
}

// A session's coding turn ended (decision 57): the agents named in its reply
// are brought in and woken there, and so is the agent whose brief started
// the turn when it joined rather than started the session (a started one
// hears through reportHelperTurn). Each reads the reply in its conversation
// for the session and answers in the session.
export async function wakeSessionAgents(
  queue: Queue<AgentInboxFlushJobData>,
  args: {
    workspaceId: string
    channelId: string
    threadRootId: string
    replyMessageId: string
    reply: string
    briefedBy: string | null
    // The starting agent wrote this turn's brief: reportHelperTurn tells it.
    ownBrief: boolean
  }
): Promise<void> {
  const wanted = new Set(extractDirectMentionUserIds(args.reply))
  if (args.briefedBy) wanted.add(args.briefedBy)
  const agents =
    wanted.size > 0
      ? await db
          .select({ id: schema.agent.id })
          .from(schema.agent)
          .where(
            and(
              eq(schema.agent.workspaceId, args.workspaceId),
              inArray(schema.agent.id, [...wanted])
            )
          )
      : []
  if (agents.length > 0) {
    await subscribeToThread(
      args.threadRootId,
      agents.map((agent) => agent.id)
    )
  }
  // Every inbox row before any wake is queued, so one failed enqueue can't
  // keep the others from the reply; the stranded-inbox sweep flushes it.
  const conversations: string[] = []
  for (const agent of agents) {
    const conversationId = await addInboxMessage({
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      agentId: agent.id,
      messageId: args.replyMessageId,
      lane: "wake",
    })
    if (conversationId) conversations.push(conversationId)
  }
  for (const conversationId of conversations) {
    await queue
      .add(
        AGENT_INBOX_FLUSH_JOB,
        { conversationId },
        {
          delay: AGENT_INBOX_BATCH_MS,
          removeOnComplete: true,
          removeOnFail: 100,
        }
      )
      .catch((err: unknown) =>
        logger.warn({ err, conversationId }, "Session agent wake failed")
      )
  }
  // The session's other subscribed agents read the reply unwoken (decision
  // 59), and the inbox classifier wakes one it needs now.
  const starter = args.ownBrief
    ? await db
        .select({ agentId: schema.agentConversation.agentId })
        .from(schema.agentSession)
        .innerJoin(
          schema.agentConversation,
          eq(schema.agentConversation.id, schema.agentSession.conversationId)
        )
        .where(eq(schema.agentSession.threadRootId, args.threadRootId))
        .then((rows) => rows[0]?.agentId ?? null)
    : null
  const waits = await addSessionInboxMessage({
    workspaceId: args.workspaceId,
    channelId: args.channelId,
    threadRootId: args.threadRootId,
    messageId: args.replyMessageId,
    except: [...agents.map((agent) => agent.id), ...(starter ? [starter] : [])],
  })
  if (!waits) return
  // Best effort: without it they read the reply on their next turn there.
  await (queue as unknown as Queue<AgentInboxClassifyJobData>)
    .add(
      AGENT_INBOX_CLASSIFY_JOB,
      { channelId: args.channelId, messageId: args.replyMessageId },
      { removeOnComplete: true, removeOnFail: 100 }
    )
    .catch(() => {})
}

// Whose brief started a session's turn: the agent that started the session
// (`starter`), an agent that joined it (`joined`), or neither: a person
// spoke to the coding agent themselves.
export async function turnBrief(
  triggerMessageId: string | null | undefined
): Promise<{ starter: boolean; joined: string | null }> {
  if (!triggerMessageId) return { starter: false, joined: null }
  const [row] = await db
    .select({ payload: schema.message.eventPayload })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.id, triggerMessageId),
        eq(schema.message.eventType, "agent_task")
      )
    )
  if (!row) return { starter: false, joined: null }
  const payload = row.payload as { agentId?: string } | null | undefined
  return payload?.agentId
    ? { starter: false, joined: payload.agentId }
    : { starter: true, joined: null }
}

const NOTED_AGENTS = 20

// A session's first turn hears who the workspace's agents are, so its coding
// agent can bring one in by writing its mention (decision 57).
export async function sessionAgentsNote(
  workspaceId: string
): Promise<string | null> {
  const agents = await db
    .select({
      id: schema.agent.id,
      name: schema.agent.name,
      role: schema.agent.role,
    })
    .from(schema.agent)
    .where(eq(schema.agent.workspaceId, workspaceId))
    .orderBy(schema.agent.createdAt)
    .limit(NOTED_AGENTS)
  if (agents.length === 0) return null
  return [
    "The workspace's agents, who know the team and its tools. Writing one's mention in your reply brings it into this session, and it answers here; do it only when you need what it knows or can do:",
    ...agents.map(
      (agent) =>
        `- ${clip(agent.name, 60)} <@${agent.id}>${agent.role ? `: ${clip(agent.role, 120)}` : ""}`
    ),
  ].join("\n")
}
