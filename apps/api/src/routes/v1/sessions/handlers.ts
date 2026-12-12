import { recordUsage } from "@repo/billing"
import { itemFromUrl } from "@repo/connectors"
import {
  and,
  asc,
  count,
  db,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  schema,
  sql,
} from "@repo/db"
import {
  listAccessibleChannelIds,
  resolveChannelAccess,
} from "@repo/db/queries/channel-access"
import type { AgentSession, SessionPullRequestPayload } from "@repo/db/schema"
import {
  countActWaiting,
  dropActWaiting as dropWaiting,
} from "@repo/lor/act-runs"
import { toRealtimeAgentSession } from "@repo/lor/agent-sessions"
import {
  attachCodeSandbox,
  type ChangedFile,
  type CodeSandbox,
  CodeSandboxMissingError,
  commitStaged,
  generateCommitMessage,
  markPushed,
  pullBranch,
  readChanges,
  readFileDiff,
  readRepoFile,
  readRepoImage,
  readRepoTree,
  readUnpushedCommits,
  stageHunk,
  stagePaths,
} from "@repo/lor/code-changes"
import {
  hasCheckpoint,
  restoreSessionFiles,
  rewindWorkFolder,
  type SessionCheckpointRow,
  snapshotChanges,
  snapshotFile,
  snapshotFileDiff,
  snapshotImage,
  snapshotTree,
  withCheckpointLock,
  writeCheckpoint,
} from "@repo/lor/code-checkpoints"
import {
  annotateBrowser,
  openBrowserPage,
  openBrowserView,
  setBrowserControl,
} from "@repo/lor/dev-env/browser"
import {
  applySessionEnvironment as applyEnvironment,
  dropSessionSandbox,
  effectiveSandboxMemoryMb,
  environmentForRepo,
  sessionSandboxExists,
} from "@repo/lor/dev-env/environments"
import { listOpenPorts, openPort } from "@repo/lor/dev-env/previews"
import {
  repoSetupStatus,
  startService,
  stopService,
} from "@repo/lor/dev-env/repo-setup"
import {
  closeTerminal,
  listTerminals,
  openTerminal,
} from "@repo/lor/dev-env/terminal"
import { updateSessionCard } from "@repo/lor/discord-sessions"
import { commitIdentity, linkedGithubAccount } from "@repo/lor/github-account"
import { pullRequestLink, pushCommits } from "@repo/lor/github-push"
import {
  githubErrorDetails,
  sessionPullRequestReview,
} from "@repo/lor/pr-reviews"
import {
  BranchRefusedError,
  forkSession,
  rewindSession,
} from "@repo/lor/session-branches"
import { recordSessionCommit } from "@repo/lor/session-git"
import {
  recordUncommittedLines,
  recordUncommittedPaths,
} from "@repo/lor/uncommitted-lines"
import { channelEventContent } from "@repo/messaging"
import { channelRoom, threadRoom } from "@repo/realtime-types/rooms"
import { isHarnessEnabled } from "@repo/utils/features"
import { getEmitter } from "@/lib/bot-messages"
import { githubAccountToken } from "@/lib/github-account"
import * as HttpStatusCodes from "@/lib/helpers/http/status-codes"
import { logger } from "@/lib/logger"
import { fetchSessionContext } from "@/lib/queries/session-context"
import { fetchSessionTouches } from "@/lib/queries/session-touches"
import { eventAuthor, postSessionEvent } from "@/lib/session-events"
import {
  browserSeenRecently,
  confirmBrowserViewer,
  endPreviewViewsSoon,
  markBrowserSeen,
  newPreviewToken,
  previewExpiry,
  refreshPreviewPictureSoon,
  storeAnnotations,
  storedAnnotations,
} from "@/lib/session-previews"
import {
  recordSessionPullRequest,
  setSessionOpenPullRequest,
} from "@/lib/session-reviews"
import { enqueueSessionSandboxDelete } from "@/lib/session-sandbox-queue"
import type { AppRouteHandler } from "@/lib/types/app-types"
import {
  notifyUncommittedLines,
  notifyWorkspaceActivity,
} from "@/lib/workspace-activity"
import { requestRunStop } from "@/routes/v1/runs/handlers"
import type {
  AnnotateSessionBrowserRoute,
  ApplySessionEnvironmentRoute,
  CloseSessionTerminalRoute,
  CommitSessionChangesRoute,
  DeleteSessionBrowserShareRoute,
  DropActWaitingRoute,
  ForkAgentSessionRoute,
  GenerateSessionCommitMessageRoute,
  GetActWaitingRoute,
  GetAgentSessionRoute,
  GetRepoFileRoute,
  GetRepoImageRoute,
  GetRepoTreeRoute,
  GetSessionBrowserShareRoute,
  GetSessionChangeDiffRoute,
  GetSessionChangesRoute,
  GetSessionContextRoute,
  GetSessionPreviewRoute,
  GetSessionReviewRoute,
  GetSessionSetupRoute,
  ListChannelSessionsRoute,
  ListSessionFilesRoute,
  ListSessionPortsRoute,
  ListSessionTerminalsRoute,
  ListSessionTouchesRoute,
  ListWorkspaceSessionsRoute,
  MarkSessionBrowserSeenRoute,
  OpenSessionBrowserPageRoute,
  OpenSessionBrowserRoute,
  OpenSessionPortRoute,
  OpenSessionTerminalRoute,
  PullSessionChangesRoute,
  PushSessionChangesRoute,
  RestartSessionServiceRoute,
  RewindAgentSessionRoute,
  SetSessionBrowserControlRoute,
  SetSessionBrowserShareRoute,
  StageSessionChangesRoute,
  StartSessionServiceRoute,
  StopSessionServiceRoute,
  UpdateAgentSessionRoute,
  UpdateSessionSetupRoute,
} from "@/routes/v1/sessions/routes"

// Null for "doesn't exist" and "not allowed" alike, so session ids can't
// probe private channels.
async function findAccessibleSession(sessionId: string, userId: string) {
  const row = await db
    .select({
      session: schema.agentSession,
      channelName: schema.channel.name,
      channelKind: schema.channel.kind,
      channelWorkspaceId: schema.channel.workspaceId,
    })
    .from(schema.agentSession)
    .innerJoin(
      schema.channel,
      eq(schema.agentSession.channelId, schema.channel.id)
    )
    .where(eq(schema.agentSession.id, sessionId))
    .limit(1)
    .then((rows) => rows[0])
  if (!row || row.channelWorkspaceId !== row.session.workspaceId) return null
  const access = await resolveChannelAccess(userId, row.session.channelId)
  if (!access.ok) return null
  return { ...row, canWrite: access.access.canWrite }
}

export const getAgentSession: AppRouteHandler<GetAgentSessionRoute> = async (
  c
) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }

  const context = await db
    .select({
      id: schema.message.id,
      createdAt: schema.message.createdAt,
    })
    .from(schema.agentSessionContext)
    .innerJoin(
      schema.message,
      eq(schema.agentSessionContext.messageId, schema.message.id)
    )
    .where(eq(schema.agentSessionContext.sessionId, sessionId))
    .orderBy(asc(schema.message.createdAt))
  const sourceId = row.session.sourceSessionId
  const source = sourceId
    ? await db
        .select({
          id: schema.agentSession.id,
          title: schema.agentSession.title,
        })
        .from(schema.agentSession)
        .where(eq(schema.agentSession.id, sourceId))
        .limit(1)
        .then((rows) => rows[0] ?? null)
    : null

  const startedByAgentId =
    row.session.origin === "agent" && row.session.conversationId
      ? await db
          .select({ agentId: schema.agentConversation.agentId })
          .from(schema.agentConversation)
          .where(eq(schema.agentConversation.id, row.session.conversationId))
          .then((rows) => rows[0]?.agentId ?? null)
      : null

  return c.json(
    {
      session: toRealtimeAgentSession(row.session),
      channel: {
        id: row.session.channelId,
        name: row.channelName,
        noChat: row.channelKind === "sessions",
      },
      context: context.map((message) => ({
        id: message.id,
        createdAt: message.createdAt.toISOString(),
      })),
      source,
      startedByAgentId,
    },
    HttpStatusCodes.OK
  )
}

export const listSessionFiles: AppRouteHandler<ListSessionFilesRoute> = async (
  c
) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const { threadRootId } = row.session

  const [outputs, messages] = await Promise.all([
    db
      .select({
        id: schema.artifact.id,
        path: schema.artifact.path,
        mime: schema.artifactVersion.contentType,
        size: schema.artifactVersion.size,
        version: schema.artifact.currentVersion,
      })
      .from(schema.artifact)
      .innerJoin(
        schema.artifactVersion,
        and(
          eq(schema.artifactVersion.artifactId, schema.artifact.id),
          eq(schema.artifactVersion.version, schema.artifact.currentVersion)
        )
      )
      .where(eq(schema.artifact.threadRootId, threadRootId))
      .orderBy(desc(schema.artifact.updatedAt)),
    db
      .select({
        id: schema.message.id,
        attachments: schema.message.attachments,
      })
      .from(schema.message)
      .where(
        and(
          or(
            eq(schema.message.threadRootId, threadRootId),
            eq(schema.message.id, threadRootId)
          ),
          sql`jsonb_array_length(coalesce(${schema.message.attachments}, '[]'::jsonb)) > 0`
        )
      )
      .orderBy(asc(schema.message.createdAt)),
  ])

  return c.json(
    {
      outputs,
      sources: messages.flatMap((message) =>
        (message.attachments ?? []).map((attachment, index) => ({
          url: attachment.url,
          filename: attachment.filename,
          size: attachment.size,
          contentType: attachment.contentType,
          messageId: message.id,
          index,
        }))
      ),
    },
    HttpStatusCodes.OK
  )
}

export const getSessionContext: AppRouteHandler<
  GetSessionContextRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const segments = await fetchSessionContext(row.session, c.var.user.id)
  return c.json({ segments }, HttpStatusCodes.OK)
}

export const listSessionTouches: AppRouteHandler<
  ListSessionTouchesRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const items = await fetchSessionTouches({
    sessionId,
    workspaceId: row.session.workspaceId,
    userId: c.var.user.id,
  })
  return c.json({ items }, HttpStatusCodes.OK)
}

export const getSessionReview: AppRouteHandler<GetSessionReviewRoute> = async (
  c
) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  try {
    const review = await sessionPullRequestReview(row.session)
    // GitHub's live state corrects the Active view's open pull request when
    // a webhook was missed, and fills it for sessions from before LOR-204.
    // No review (GitHub not connected, no branch) keeps what is stored.
    const open =
      review?.pullRequest.state === "open" ? review.pullRequest.number : null
    if (review && open !== row.session.openPullRequestNumber) {
      void setSessionOpenPullRequest(row.session, open, row.session).catch(
        (err) =>
          logger.warn({ err, sessionId }, "Open pull request sync failed")
      )
    }
    return c.json({ review }, HttpStatusCodes.OK)
  } catch (err) {
    // Error level so Better Stack Errors gets the cause, not only the 500
    // request line (warn is never reported).
    logger.error(
      {
        err,
        sessionId,
        repo: row.session.repoFullName,
        branch: row.session.newBranch,
        ...githubErrorDetails(err),
      },
      "Pull request review read failed"
    )
    return c.json(
      {
        success: false as const,
        message: "Couldn't read the review from GitHub",
      },
      HttpStatusCodes.INTERNAL_SERVER_ERROR
    )
  }
}

// Bounded for now; older sessions stay reachable from search.
const CHANNEL_SESSION_LIMIT = 100

export const listChannelSessions: AppRouteHandler<
  ListChannelSessionsRoute
> = async (c) => {
  const currentUser = c.var.user
  const { channelId } = c.req.valid("param")
  const archived = c.req.valid("query").archived === "true"

  const access = await resolveChannelAccess(currentUser.id, channelId)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: "Channel not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }

  const session = schema.agentSession
  const lastActivityAt =
    sql<Date>`greatest(${session.createdAt}, (select max(m.created_at) from message m where m.thread_root_id = ${session.threadRootId}))`.mapWith(
      session.createdAt
    )
  const rows = await db
    .select({
      id: session.id,
      title: session.title,
      titleEditedAt: session.titleEditedAt,
      loopId: session.loopId,
      repoFullName: session.repoFullName,
      archivedAt: session.archivedAt,
      lastActivityAt,
      creatorId: schema.user.id,
      creatorName: schema.user.name,
      creatorImage: schema.user.image,
      creatorAvatarColor: schema.workspaceMember.avatarColor,
      running: sql<boolean>`exists (select 1 from agent_run r where r.thread_root_id = ${session.threadRootId} and r.state in ('queued', 'working', 'finalizing'))`,
      subscribed: sql<boolean>`exists (select 1 from thread_subscription s where s.thread_root_id = ${session.threadRootId} and s.user_id = ${currentUser.id}::uuid)`,
    })
    .from(session)
    .leftJoin(schema.user, eq(schema.user.id, session.creatorId))
    .leftJoin(
      schema.workspaceMember,
      and(
        eq(schema.workspaceMember.userId, session.creatorId),
        eq(schema.workspaceMember.workspaceId, session.workspaceId)
      )
    )
    .where(
      and(
        eq(session.channelId, channelId),
        archived ? isNotNull(session.archivedAt) : isNull(session.archivedAt)
      )
    )
    .orderBy(archived ? desc(session.archivedAt) : desc(lastActivityAt))
    .limit(CHANNEL_SESSION_LIMIT)

  return c.json(
    {
      sessions: rows.map((row) => ({
        id: row.id,
        title: row.title,
        titleEdited: row.titleEditedAt !== null,
        loop: row.loopId !== null,
        repoFullName: row.repoFullName,
        creator:
          row.creatorId && row.creatorName
            ? {
                id: row.creatorId,
                name: row.creatorName,
                image: row.creatorImage,
                avatarColor: row.creatorAvatarColor,
              }
            : null,
        archivedAt: row.archivedAt?.toISOString() ?? null,
        lastActivityAt: row.lastActivityAt.toISOString(),
        running: row.running,
        subscribed: row.subscribed,
      })),
    },
    HttpStatusCodes.OK
  )
}

const WORKSPACE_SESSION_PAGE = 50

// The All sessions page (LOR-205): every session in the chats the caller can
// see plus the ones with no chat, open or archived, so a past session is
// findable and stale ones can be archived (which deletes their sandbox).
export const listWorkspaceSessions: AppRouteHandler<
  ListWorkspaceSessionsRoute
> = async (c) => {
  const me = c.var.user.id
  const workspace = c.var.workspace
  const query = c.req.valid("query")
  const status = query.status ?? "open"
  const offset = query.offset ?? 0

  const channelIds = [...(await listAccessibleChannelIds(me, workspace.id))]
  if (channelIds.length === 0) {
    return c.json(
      { sessions: [], total: 0, nextOffset: null },
      HttpStatusCodes.OK
    )
  }

  const session = schema.agentSession
  const subscribed = sql<boolean>`exists (select 1 from thread_subscription s where s.thread_root_id = ${session.threadRootId} and s.user_id = ${me}::uuid)`
  const pattern = query.q
    ? `%${query.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`
    : null
  const where = and(
    eq(session.workspaceId, workspace.id),
    inArray(session.channelId, channelIds),
    status === "archived"
      ? isNotNull(session.archivedAt)
      : status === "open"
        ? isNull(session.archivedAt)
        : undefined,
    query.scope === "mine"
      ? or(eq(session.creatorId, me), subscribed)
      : undefined,
    pattern
      ? or(ilike(session.title, pattern), ilike(schema.user.name, pattern))
      : undefined
  )
  const lastActivityAt =
    sql<Date>`greatest(${session.createdAt}, (select max(m.created_at) from message m where m.thread_root_id = ${session.threadRootId}))`.mapWith(
      session.createdAt
    )

  const [rows, [counted]] = await Promise.all([
    db
      .select({
        id: session.id,
        channelId: session.channelId,
        threadRootId: session.threadRootId,
        title: session.title,
        titleEditedAt: session.titleEditedAt,
        loopId: session.loopId,
        mode: session.mode,
        repoFullName: session.repoFullName,
        archivedAt: session.archivedAt,
        archivedByName: sql<
          string | null
        >`(select u.name from "user" u where u.id = ${session.archivedById})`,
        lastActivityAt,
        channelName: schema.channel.name,
        channelKind: schema.channel.kind,
        creatorId: schema.user.id,
        creatorName: schema.user.name,
        creatorImage: schema.user.image,
        creatorAvatarColor: schema.workspaceMember.avatarColor,
        running: sql<boolean>`exists (select 1 from agent_run r where r.thread_root_id = ${session.threadRootId} and r.state in ('queued', 'working', 'finalizing'))`,
        subscribed,
      })
      .from(session)
      .innerJoin(schema.channel, eq(schema.channel.id, session.channelId))
      .leftJoin(schema.user, eq(schema.user.id, session.creatorId))
      .leftJoin(
        schema.workspaceMember,
        and(
          eq(schema.workspaceMember.userId, session.creatorId),
          eq(schema.workspaceMember.workspaceId, session.workspaceId)
        )
      )
      .where(where)
      .orderBy(
        status === "archived" ? desc(session.archivedAt) : desc(lastActivityAt),
        desc(session.id)
      )
      .limit(WORKSPACE_SESSION_PAGE)
      .offset(offset),
    db
      .select({ total: count() })
      .from(session)
      .leftJoin(schema.user, eq(schema.user.id, session.creatorId))
      .where(where),
  ])
  const total = counted?.total ?? 0
  const end = offset + rows.length

  return c.json(
    {
      sessions: rows.map((row) => ({
        id: row.id,
        channelId: row.channelId,
        threadRootId: row.threadRootId,
        title: row.title,
        titleEdited: row.titleEditedAt !== null,
        loop: row.loopId !== null,
        code: row.mode === "code",
        repoFullName: row.repoFullName,
        chat:
          row.channelKind === "sessions"
            ? null
            : {
                id: row.channelId,
                name: row.channelName,
                place: row.channelKind === "place",
              },
        creator:
          row.creatorId && row.creatorName
            ? {
                id: row.creatorId,
                name: row.creatorName,
                image: row.creatorImage,
                avatarColor: row.creatorAvatarColor,
              }
            : null,
        archivedAt: row.archivedAt?.toISOString() ?? null,
        archivedByName: row.archivedByName,
        lastActivityAt: row.lastActivityAt.toISOString(),
        running: row.running,
        subscribed: row.subscribed,
      })),
      total,
      nextOffset: end < total ? end : null,
    },
    HttpStatusCodes.OK
  )
}

// Rename (stops generated titles), archive (closes the session for everyone
// and stops Lor), unarchive. Anyone who can write in the channel.
export const updateAgentSession: AppRouteHandler<
  UpdateAgentSessionRoute
> = async (c) => {
  const currentUser = c.var.user
  const { sessionId } = c.req.valid("param")
  const body = c.req.valid("json")

  const session = await db
    .select()
    .from(schema.agentSession)
    .where(eq(schema.agentSession.id, sessionId))
    .limit(1)
    .then((rows) => rows[0])
  const access = session
    ? await resolveChannelAccess(currentUser.id, session.channelId)
    : null
  if (!session || !access?.ok) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (!access.access.canWrite) {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }

  const now = new Date()
  const archiving = body.archived === true && !session.archivedAt
  const patch = {
    ...(body.title !== undefined && {
      title: body.title,
      titleEditedAt: now,
    }),
    ...(archiving && { archivedAt: now, archivedById: currentUser.id }),
    ...(body.archived === false && { archivedAt: null, archivedById: null }),
  }
  // Archiving an already archived session changes nothing, and Drizzle
  // rejects an empty set.
  const updated =
    Object.keys(patch).length === 0
      ? session
      : await db
          .update(schema.agentSession)
          .set(patch)
          .where(eq(schema.agentSession.id, sessionId))
          .returning()
          .then((rows) => rows[0] ?? session)

  // The queue drain drops what is still queued once the session is archived.
  if (archiving) {
    const activeRuns = await db
      .select({
        id: schema.agentRun.id,
        messageId: schema.agentRun.messageId,
        channelId: schema.agentRun.channelId,
        threadRootId: schema.agentRun.threadRootId,
        state: schema.agentRun.state,
      })
      .from(schema.agentRun)
      .where(
        and(
          eq(schema.agentRun.threadRootId, session.threadRootId),
          inArray(schema.agentRun.state, ["queued", "working", "finalizing"]),
          isNotNull(schema.agentRun.messageId)
        )
      )
    for (const run of activeRuns) {
      if (!run.messageId || !run.channelId) continue
      await requestRunStop(
        { ...run, messageId: run.messageId, channelId: run.channelId },
        currentUser.id
      ).catch((err) =>
        logger.warn({ err, runId: run.id }, "Archive run stop failed")
      )
    }
    // Loop sessions keep theirs: archiving one only dismisses it, and the
    // loop keeps running there.
    if (!session.loopId && updated.archivedAt) {
      void enqueueSessionSandboxDelete({
        sessionId,
        archivedAt: updated.archivedAt.toISOString(),
      }).catch((err) =>
        logger.warn({ err, sessionId }, "Session sandbox delete enqueue failed")
      )
    }
  }

  const realtimeSession = toRealtimeAgentSession(updated)
  void getEmitter()
    .then((io) =>
      io
        .to(channelRoom(session.channelId))
        .emit("session:updated", { session: realtimeSession })
    )
    .catch((err) =>
      logger.warn({ err, sessionId }, "Session update broadcast failed")
    )
  notifyWorkspaceActivity(session.workspaceId)
  return c.json({ session: realtimeSession }, HttpStatusCodes.OK)
}

// Fork and rewind: anyone who can write in the session's channel.
async function writableSession(
  sessionId: string,
  userId: string
): Promise<AgentSession | "not_found" | "forbidden"> {
  const session = await db
    .select()
    .from(schema.agentSession)
    .where(eq(schema.agentSession.id, sessionId))
    .limit(1)
    .then((rows) => rows[0])
  const access = session
    ? await resolveChannelAccess(userId, session.channelId)
    : null
  if (!session || !access?.ok) return "not_found"
  return access.access.canWrite ? session : "forbidden"
}

const sessionNotFound = {
  success: false as const,
  message: "Session not found",
}
const forbidden = { success: false as const, message: "Forbidden" }

// A new session from one of Lor's replies (code-sessions-runbook.md chunk 6);
// this one is unchanged.
export const forkAgentSession: AppRouteHandler<ForkAgentSessionRoute> = async (
  c
) => {
  const user = c.var.user
  const { sessionId } = c.req.valid("param")
  const { messageId } = c.req.valid("json")
  const source = await writableSession(sessionId, user.id)
  if (source === "not_found") {
    return c.json(sessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (source === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }

  if (!isHarnessEnabled(source.harness)) {
    return c.json(
      {
        success: false as const,
        message: "This agent is temporarily unavailable",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  let fork: AgentSession
  try {
    fork = await forkSession({ source, messageId, userId: user.id })
  } catch (err) {
    if (!(err instanceof BranchRefusedError)) throw err
    return c.json(
      { success: false as const, message: err.message },
      HttpStatusCodes.BAD_REQUEST
    )
  }

  const realtimeSession = toRealtimeAgentSession(fork)
  void getEmitter()
    .then((io) =>
      io
        .to(channelRoom(fork.channelId))
        .emit("session:updated", { session: realtimeSession })
    )
    .catch((err) =>
      logger.warn({ err, sessionId: fork.id }, "Fork broadcast failed")
    )
  const author = eventAuthor(user)
  void postSessionEvent(
    source,
    author,
    {
      eventType: "session_forked",
      eventPayload: { sessionId: fork.id, fromMessageId: messageId },
    },
    channelEventContent({
      eventType: "session_forked",
      actorName: author.name,
      fromMessageId: messageId,
      threadRootId: fork.threadRootId,
    })
  ).catch((err) => logger.error({ err, sessionId }, "Fork event failed"))
  return c.json({ session: realtimeSession }, HttpStatusCodes.CREATED)
}

// The session goes back to one of Lor's replies, for everyone in it
// (code-sessions-runbook.md chunk 6). Lor's conversation moves back now; a
// code session's files come back in the background like a restore, and
// Lor's next turn waits for them.
export const rewindAgentSession: AppRouteHandler<
  RewindAgentSessionRoute
> = async (c) => {
  const user = c.var.user
  const { sessionId } = c.req.valid("param")
  const { messageId } = c.req.valid("json")
  const session = await writableSession(sessionId, user.id)
  if (session === "not_found") {
    return c.json(sessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (session === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  const refuse = (message: string) =>
    c.json({ success: false as const, message }, HttpStatusCodes.BAD_REQUEST)
  if (restoring.has(session.id)) return refuse(gapMessage.restoring)

  let checkpoint: SessionCheckpointRow | null
  try {
    checkpoint = (await rewindSession({ session, messageId })).checkpoint
  } catch (err) {
    if (!(err instanceof BranchRefusedError)) throw err
    return refuse(err.message)
  }

  const code =
    checkpoint && session.repoFullName && session.baseBranch
      ? {
          ...session,
          repoFullName: session.repoFullName,
          baseBranch: session.baseBranch,
        }
      : null
  if (code && checkpoint) startRewindFiles(code, checkpoint)
  const author = eventAuthor(user)
  // Awaited: clients reload the thread on success and must find the event.
  await postSessionEvent(
    session,
    author,
    {
      eventType: "session_rewound",
      eventPayload: { sessionId, toMessageId: messageId },
    },
    channelEventContent({
      eventType: "session_rewound",
      actorName: author.name,
      toMessageId: messageId,
      code: Boolean(code),
    })
  ).catch((err) => logger.error({ err, sessionId }, "Rewind event failed"))
  return c.json(
    { toMessageId: messageId, restoringFiles: Boolean(code) },
    HttpStatusCodes.OK
  )
}

// ── Code session Changes panel ─────────────────────────

const LOR_ACTIVE_RUN_STATES = ["queued", "working", "finalizing"] as const

function toCodeSession(session: AgentSession | undefined) {
  if (
    !session ||
    session.mode !== "code" ||
    !session.repoFullName ||
    !session.baseBranch
  ) {
    return null
  }
  return {
    ...session,
    repoFullName: session.repoFullName,
    baseBranch: session.baseBranch,
  }
}

// A code session the caller can see. Null otherwise, like findAccessibleSession.
async function findCodeSession(sessionId: string, userId: string) {
  return toCodeSession(
    (await findAccessibleSession(sessionId, userId))?.session
  )
}

// Staging, Commit, Push, Pull and the commit message change the session's
// shared folder or bill the workspace: like fork and rewind, they need write
// access to the channel.
async function findWritableCodeSession(
  sessionId: string,
  userId: string
): Promise<CodeSession | "not_found" | "forbidden"> {
  const row = await findAccessibleSession(sessionId, userId)
  const session = toCodeSession(row?.session)
  if (!(row && session)) return "not_found"
  return row.canWrite ? session : "forbidden"
}

type CodeSession = NonNullable<Awaited<ReturnType<typeof findCodeSession>>>

async function lorWorkingIn(threadRootId: string): Promise<boolean> {
  const [run] = await db
    .select({ id: schema.agentRun.id })
    .from(schema.agentRun)
    .where(
      and(
        eq(schema.agentRun.threadRootId, threadRootId),
        inArray(schema.agentRun.state, [...LOR_ACTIVE_RUN_STATES])
      )
    )
    .limit(1)
  return Boolean(run)
}

// Why there is no work folder to use: gone for good (no checkpoint), not set
// up yet (a new session's first turn clones it), being rebuilt from the
// newest checkpoint, or that rebuild just failed.
type FolderGap = "gone" | "preparing" | "restoring" | "restore_failed"
const FOLDER_GAPS: ReadonlySet<unknown> = new Set([
  "gone",
  "preparing",
  "restoring",
  "restore_failed",
])
const isGap = (value: unknown): value is FolderGap => FOLDER_GAPS.has(value)

const gapMessage: Record<FolderGap, string> = {
  gone: "This session's sandbox no longer exists",
  preparing: "The session's files are being set up. Try again in a moment",
  restoring: "The session's files are being restored. Try again in a moment",
  restore_failed: "Couldn't restore the session's files. Try again shortly",
}

// Restores this API process started, so repeated panel loads start one.
const restoring = new Map<string, Promise<void>>()
const restoreFailedAt = new Map<string, number>()
const RESTORE_RETRY_MS = 30_000

// A gone sandbox or work folder comes back from the newest checkpoint in the
// background (code-sessions-runbook.md chunk 5): callers answer "restoring"
// now, and a changes broadcast refetches every open panel when it ends.
async function startRestore(session: CodeSession): Promise<FolderGap> {
  if (restoring.has(session.id)) return "restoring"
  const failedAt = restoreFailedAt.get(session.id)
  if (failedAt && Date.now() - failedAt < RESTORE_RETRY_MS) {
    return "restore_failed"
  }
  // Without a checkpoint, a turn that is running sets the folder up itself.
  if (!(await hasCheckpoint(session.id))) {
    return (await lorWorkingIn(session.threadRootId)) ? "preparing" : "gone"
  }
  const job = restoreSessionFiles({
    sessionId: session.id,
    repoFullName: session.repoFullName,
  })
    .then(() => {
      restoreFailedAt.delete(session.id)
    })
    .catch((err) => {
      logger.error({ err, sessionId: session.id }, "Session restore failed")
      restoreFailedAt.set(session.id, Date.now())
    })
    .finally(() => {
      restoring.delete(session.id)
      broadcastChangesUpdated(session, "", { filesChanged: true })
    })
  restoring.set(session.id, job)
  return "restoring"
}

// A rewind puts back a turn's files over the live folder, the same way.
function startRewindFiles(
  session: CodeSession,
  checkpoint: SessionCheckpointRow
) {
  const job = rewindWorkFolder({
    sessionId: session.id,
    workspaceId: session.workspaceId,
    repoFullName: session.repoFullName,
    checkpoint,
  })
    .then(() => {
      restoreFailedAt.delete(session.id)
      void refreshUncommittedLines(session).catch((err) =>
        logger.warn(
          { err, sessionId: session.id },
          "Uncommitted lines read failed"
        )
      )
    })
    .catch((err) => {
      logger.error({ err, sessionId: session.id }, "Session rewind failed")
      restoreFailedAt.set(session.id, Date.now())
    })
    .finally(() => {
      restoring.delete(session.id)
      broadcastChangesUpdated(session, "", { filesChanged: true })
    })
  restoring.set(session.id, job)
  broadcastChangesUpdated(session, "", { filesChanged: true })
}

// `snapshot`: an archived session's read from its newest checkpoint in Code
// Storage, used when its sandbox is gone instead of making one to restore
// into (Jacob, 2026-12-12).
async function withCodeSandbox<T>(
  session: CodeSession,
  use: (sandbox: CodeSandbox) => Promise<T>,
  snapshot?: () => Promise<T | null>
): Promise<T | FolderGap> {
  // The live folder is about to be replaced (a rewind, or a restore this
  // process started).
  if (restoring.has(session.id)) return "restoring"
  const sandbox = await attachCodeSandbox(session.id)
  if (sandbox) {
    try {
      return await use(sandbox)
    } catch (err) {
      if (!(err instanceof CodeSandboxMissingError)) throw err
    } finally {
      sandbox.close()
    }
  }
  if (session.archivedAt && snapshot) return (await snapshot()) ?? "gone"
  return startRestore(session)
}

// The sidebar's +/− and the overlap paths follow every read of the files.
// Never fails the caller.
function syncUncommittedLines(sessionId: string, files: ChangedFile[]) {
  void recordUncommittedLines(sessionId, files)
    .then((update) => {
      if (update) notifyUncommittedLines(update)
    })
    .catch((err) =>
      logger.warn({ err, sessionId }, "Uncommitted lines save failed")
    )
  void recordUncommittedPaths(sessionId, files).catch((err) =>
    logger.warn({ err, sessionId }, "Uncommitted paths save failed")
  )
}

// A rewind replaced the files outside a turn, maybe with no panel open.
async function refreshUncommittedLines(session: CodeSession) {
  const sandbox = await attachCodeSandbox(session.id)
  if (!sandbox) return
  try {
    const changes = await readChanges(sandbox, session.baseBranch)
    syncUncommittedLines(session.id, changes.files)
  } finally {
    sandbox.close()
  }
}

async function changesBody(session: CodeSession, sandbox: CodeSandbox) {
  const [changes, lorWorking] = await Promise.all([
    readChanges(sandbox, session.baseBranch),
    lorWorkingIn(session.threadRootId),
  ])
  syncUncommittedLines(session.id, changes.files)
  return {
    state: "ready" as const,
    repoFullName: session.repoFullName,
    baseBranch: session.baseBranch,
    lorWorking,
    ...changes,
  }
}

const codeSessionNotFound = {
  success: false as const,
  message: "Code session not found",
}

export const getSessionChanges: AppRouteHandler<
  GetSessionChangesRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const session = await findCodeSession(sessionId, c.var.user.id)
  if (!session) return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  const body = await withCodeSandbox(
    session,
    (sandbox) => changesBody(session, sandbox),
    async () => {
      const changes = await snapshotChanges(session.id)
      return changes
        ? {
            state: "ready" as const,
            repoFullName: session.repoFullName,
            baseBranch: session.baseBranch,
            lorWorking: false,
            ...changes,
            savedAt: changes.savedAt.toISOString(),
          }
        : null
    }
  )
  return c.json(isGap(body) ? { state: body } : body, HttpStatusCodes.OK)
}

export const getSessionChangeDiff: AppRouteHandler<
  GetSessionChangeDiffRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const query = c.req.valid("query")
  const session = await findCodeSession(sessionId, c.var.user.id)
  if (!session) return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  const file = { path: query.path, oldPath: query.oldPath ?? null }
  const diff = await withCodeSandbox(
    session,
    (sandbox) => readFileDiff(sandbox, file, query.untracked === "true"),
    () => snapshotFileDiff(session.id, file)
  )
  return c.json(isGap(diff) ? { kind: diff } : diff, HttpStatusCodes.OK)
}

export const stageSessionChanges: AppRouteHandler<
  StageSessionChangesRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const body = c.req.valid("json")
  const session = await findWritableCodeSession(sessionId, c.var.user.id)
  if (session === "not_found") {
    return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (session === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  // Lor's own edits and git would race a person's staging.
  if (await lorWorkingIn(session.threadRootId)) {
    return c.json(
      {
        success: false as const,
        message: "Lor is working in this session. Try again when it finishes.",
      },
      HttpStatusCodes.CONFLICT
    )
  }
  const result = await withCodeSandbox(session, async (sandbox) => {
    if (body.hunk) {
      const { path, ...hunk } = body.hunk
      await stageHunk(sandbox, { path, hunk, staged: body.staged })
    } else {
      await stagePaths(sandbox, {
        paths: body.all ? "all" : (body.paths ?? []),
        staged: body.staged,
      })
    }
    return changesBody(session, sandbox)
  })
  if (isGap(result)) return c.json({ state: result }, HttpStatusCodes.OK)
  broadcastChangesUpdated(session, c.var.user.id)
  return c.json(result, HttpStatusCodes.OK)
}

// A person's Commit, Push or Pull changes what a restore must bring back.
// In the background, on its own sandbox connection; a failure only logs.
function checkpointAfter(session: CodeSession) {
  void attachCodeSandbox(session.id)
    .then(async (sandbox) => {
      if (!sandbox) return
      try {
        await writeCheckpoint(sandbox, {
          sessionId: session.id,
          workspaceId: session.workspaceId,
          repoFullName: session.repoFullName,
          runId: null,
        })
      } finally {
        sandbox.close()
      }
    })
    .catch((err) =>
      logger.warn({ err, sessionId: session.id }, "Checkpoint failed")
    )
}

// Everyone else with the session open refetches its changes.
function broadcastChangesUpdated(
  session: CodeSession,
  byUserId: string,
  options?: { filesChanged: boolean }
) {
  void getEmitter()
    .then((io) =>
      io.to(threadRoom(session.threadRootId)).emit("session:changes:updated", {
        sessionId: session.id,
        threadRootId: session.threadRootId,
        byUserId,
        ...(options?.filesChanged ? { filesChanged: true } : {}),
      })
    )
    .catch((err) =>
      logger.warn({ err, sessionId: session.id }, "Changes broadcast failed")
    )
}

export const commitSessionChanges: AppRouteHandler<
  CommitSessionChangesRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const { message } = c.req.valid("json")
  const user = c.var.user
  const session = await findWritableCodeSession(sessionId, user.id)
  if (session === "not_found") {
    return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (session === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  const refuse = (text: string) =>
    c.json(
      { success: false as const, message: text },
      HttpStatusCodes.BAD_REQUEST
    )
  if (await lorWorkingIn(session.threadRootId)) {
    return c.json(
      {
        success: false as const,
        message: "Lor is working in this session. Try again when it finishes.",
      },
      HttpStatusCodes.CONFLICT
    )
  }
  const account = await linkedGithubAccount(user.id)
  if (!account) return refuse("Link your GitHub account to commit as yourself")

  const result = await withCodeSandbox(session, async (sandbox) => {
    const commit = await commitStaged(sandbox, {
      message,
      ...commitIdentity(account),
    })
    return commit.ok
      ? { commit, changes: await changesBody(session, sandbox) }
      : { commit, changes: null }
  })
  if (isGap(result)) return refuse(gapMessage[result])
  if (!result.commit.ok) return refuse(result.commit.detail)

  const { commit, changes } = result
  broadcastChangesUpdated(session, user.id)
  checkpointAfter(session)
  void recordSessionCommit(session, user.id, commit).catch((err) =>
    logger.error({ err, sessionId }, "Session commit record failed")
  )
  const author = eventAuthor(user)
  const eventPayload = {
    sessionId,
    sha: commit.sha,
    subject: commit.subject,
    branch: commit.branch,
    fileCount: commit.fileCount,
  }
  void postSessionEvent(
    session,
    author,
    { eventType: "session_committed", eventPayload },
    channelEventContent({
      eventType: "session_committed",
      actorName: author.name,
      ...eventPayload,
    })
  ).catch((err) => logger.error({ err, sessionId }, "Commit event failed"))
  return c.json(
    {
      commit: { sha: commit.sha, subject: commit.subject },
      changes: changes ?? { state: "gone" as const },
    },
    HttpStatusCodes.OK
  )
}

// Pushing doesn't touch the working tree, so it may run while Lor works.
export const pushSessionChanges: AppRouteHandler<
  PushSessionChangesRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const user = c.var.user
  const session = await findWritableCodeSession(sessionId, user.id)
  if (session === "not_found") {
    return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (session === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  const refuse = (text: string) =>
    c.json(
      { success: false as const, message: text },
      HttpStatusCodes.BAD_REQUEST
    )
  const account = await githubAccountToken(user.id)
  if (account.status === "missing") {
    return refuse("Link your GitHub account to push as yourself")
  }
  if (account.status === "expired") {
    return refuse(
      "Your GitHub link expired. Link it again in Settings → Linked accounts"
    )
  }

  const result = await withCodeSandbox(session, async (sandbox) => {
    const unpushed = await readUnpushedCommits(sandbox, session.baseBranch)
    const failed = (error: string, behind = false) => ({
      ok: false as const,
      error,
      behind,
    })
    if (!unpushed.ok) return failed(unpushed.detail)
    if (unpushed.commits.length === 0) return failed("Nothing to push")
    const pushed = await pushCommits({
      token: account.token,
      repoFullName: session.repoFullName,
      branch: unpushed.branch,
      upstreamSha: unpushed.upstreamSha,
      commits: unpushed.commits,
      sandbox,
    })
    if (!pushed.ok) return failed(pushed.detail, pushed.behind)
    await markPushed(sandbox, unpushed.branch, pushed.headSha)
    return {
      ok: true as const,
      pushed: {
        branch: unpushed.branch,
        commitCount: unpushed.commits.length,
        headSha: pushed.headSha,
      },
      changes: await changesBody(session, sandbox),
    }
  })
  if (isGap(result)) return refuse(gapMessage[result])
  if (!result.ok) {
    // The client offers to pull, then push again.
    return result.behind
      ? c.json(
          { success: false as const, message: result.error },
          HttpStatusCodes.CONFLICT
        )
      : refuse(result.error)
  }

  const pullRequest = await pullRequestLink({
    token: account.token,
    repoFullName: session.repoFullName,
    branch: result.pushed.branch,
    baseBranch: session.baseBranch,
  })
  // A pull request opened before this push is the session's work too; new
  // ones are recorded by the pull_request.opened webhook.
  const openPullRequest = pullRequest?.open
    ? itemFromUrl(pullRequest.url)
    : null
  if (openPullRequest?.kind === "github_pr") {
    void recordSessionPullRequest(session, openPullRequest.value).catch((err) =>
      logger.warn({ err, sessionId }, "Pull request touch failed")
    )
  }
  // Only the session's own branch: the closed webhook clears by newBranch.
  if (pullRequest?.open && result.pushed.branch === session.newBranch) {
    void setSessionOpenPullRequest(session, pullRequest.number).catch((err) =>
      logger.warn({ err, sessionId }, "Open pull request mark failed")
    )
  }
  broadcastChangesUpdated(session, user.id)
  checkpointAfter(session)
  // A session started from Discord shows the pushed branch on its card.
  void updateSessionCard(sessionId, {
    branchUrl: `https://github.com/${session.repoFullName}/tree/${result.pushed.branch.split("/").map(encodeURIComponent).join("/")}`,
    ...(pullRequest?.open ? { pullRequestUrl: pullRequest.url } : {}),
  }).catch((err) => logger.warn({ err, sessionId }, "Session card failed"))
  const author = eventAuthor(user)
  const eventPayload = {
    sessionId,
    repoFullName: session.repoFullName,
    ...result.pushed,
  }
  void postSessionEvent(
    session,
    author,
    { eventType: "session_pushed", eventPayload },
    channelEventContent({
      eventType: "session_pushed",
      actorName: author.name,
      ...eventPayload,
    })
  ).catch((err) => logger.error({ err, sessionId }, "Push event failed"))
  return c.json(
    { pushed: result.pushed, pullRequest, changes: result.changes },
    HttpStatusCodes.OK
  )
}

// Changes files, so it waits for Lor like staging does.
export const pullSessionChanges: AppRouteHandler<
  PullSessionChangesRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const user = c.var.user
  const session = await findWritableCodeSession(sessionId, user.id)
  if (session === "not_found") {
    return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (session === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  const refuse = (text: string) =>
    c.json(
      { success: false as const, message: text },
      HttpStatusCodes.BAD_REQUEST
    )
  if (await lorWorkingIn(session.threadRootId)) {
    return c.json(
      {
        success: false as const,
        message: "Lor is working in this session. Try again when it finishes.",
      },
      HttpStatusCodes.CONFLICT
    )
  }
  // A merge commit is made as the person, like Commit.
  const account = await linkedGithubAccount(user.id)
  if (!account) return refuse("Link your GitHub account to pull as yourself")

  const result = await withCodeSandbox(session, async (sandbox) => {
    const pulled = await pullBranch(sandbox, {
      workspaceId: session.workspaceId,
      repoFullName: session.repoFullName,
      ...commitIdentity(account),
    })
    if (!pulled.ok) return pulled
    return {
      ok: true as const,
      pulled: {
        outcome: pulled.outcome,
        commitCount: pulled.commitCount,
        conflicts: pulled.outcome === "conflicts" ? pulled.conflicts : [],
      },
      changes: await changesBody(session, sandbox),
    }
  })
  if (isGap(result)) return refuse(gapMessage[result])
  if (!result.ok) return refuse(result.detail)
  if (result.pulled.commitCount > 0) {
    broadcastChangesUpdated(session, user.id, { filesChanged: true })
    checkpointAfter(session)
  }
  return c.json(
    { pulled: result.pulled, changes: result.changes },
    HttpStatusCodes.OK
  )
}

export const getRepoTree: AppRouteHandler<GetRepoTreeRoute> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const session = await findCodeSession(sessionId, c.var.user.id)
  if (!session) return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  const tree = await withCodeSandbox(session, readRepoTree, async () => {
    const snapshot = await snapshotTree(session.id)
    return snapshot
      ? { ...snapshot, savedAt: snapshot.savedAt.toISOString() }
      : null
  })
  return c.json(
    isGap(tree) ? { state: tree } : { state: "ready" as const, ...tree },
    HttpStatusCodes.OK
  )
}

export const getRepoFile: AppRouteHandler<GetRepoFileRoute> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const { path } = c.req.valid("query")
  const session = await findCodeSession(sessionId, c.var.user.id)
  if (!session) return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  const file = await withCodeSandbox(
    session,
    (sandbox) => readRepoFile(sandbox, path),
    () => snapshotFile(session.id, path)
  )
  return c.json(isGap(file) ? { kind: file } : file, HttpStatusCodes.OK)
}

export const getRepoImage: AppRouteHandler<GetRepoImageRoute> = async (c) => {
  c.header("Cache-Control", "private, no-store")
  const { sessionId } = c.req.valid("param")
  const { path } = c.req.valid("query")
  const session = await findCodeSession(sessionId, c.var.user.id)
  if (!session) return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  const image = await withCodeSandbox(
    session,
    (sandbox) => readRepoImage(sandbox, path),
    () => snapshotImage(session.id, path)
  )
  if (isGap(image)) {
    return c.json(
      {
        success: false as const,
        message: "The session's files are unavailable. Try again shortly.",
      },
      HttpStatusCodes.CONFLICT
    )
  }
  if (image.kind === "missing") {
    return c.json(
      { success: false as const, message: "File not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (image.kind === "too_large") {
    return c.json(
      {
        success: false as const,
        message: "Image exceeds the 10 MiB preview limit",
      },
      HttpStatusCodes.REQUEST_TOO_LONG
    )
  }
  if (image.kind !== "image") {
    return c.json(
      {
        success: false as const,
        message: "This file is not a supported image",
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  return c.body(new Uint8Array(image.bytes), HttpStatusCodes.OK, {
    "Content-Type": image.mime,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  })
}

export const generateSessionCommitMessage: AppRouteHandler<
  GenerateSessionCommitMessageRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const session = await findWritableCodeSession(sessionId, c.var.user.id)
  if (session === "not_found") {
    return c.json(codeSessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (session === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  const message = await withCodeSandbox(session, (sandbox) =>
    generateCommitMessage(
      sandbox,
      { workspaceId: session.workspaceId, sessionTitle: session.title },
      (usage) => void recordUsage(usage, { channelId: session.channelId })
    )
  )
  return c.json(
    { message: isGap(message) ? null : message },
    HttpStatusCodes.OK
  )
}

export const getActWaiting: AppRouteHandler<GetActWaitingRoute> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  return c.json(
    { count: await countActWaiting(row.session) },
    HttpStatusCodes.OK
  )
}

export const dropActWaiting: AppRouteHandler<DropActWaitingRoute> = async (
  c
) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (!row.canWrite) {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  const { session } = row
  const dropped = await dropWaiting(session)
  const io = await getEmitter()
  io.to(threadRoom(session.threadRootId)).emit("session:act-waiting", {
    channelId: session.channelId,
    threadRootId: session.threadRootId,
  })
  return c.json({ dropped }, HttpStatusCodes.OK)
}

const NO_SANDBOX_MESSAGE =
  "This session has no sandbox yet. Send Lor a message to set one up."

// The Browser tab (reference/dev-environment-runbook.md §3): code sessions
// only. Listing needs channel access; opening a port needs write access, like
// everything else that changes the sandbox (it may start a relay).

export const listSessionPorts: AppRouteHandler<ListSessionPortsRoute> = async (
  c
) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row || row.session.mode !== "code") {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const ports = await listOpenPorts(sessionId)
  return c.json(
    { available: ports !== null, ports: ports ?? [] },
    HttpStatusCodes.OK
  )
}

export const openSessionPort: AppRouteHandler<OpenSessionPortRoute> = async (
  c
) => {
  const { sessionId, port } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row || row.session.mode !== "code") {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (!row.canWrite) {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  const result = await openPort(sessionId, port)
  if (result.status === "no_sandbox") {
    return c.json(
      {
        success: false as const,
        message:
          "This session has no sandbox yet. Send Lor a message to set one up.",
      },
      HttpStatusCodes.CONFLICT
    )
  }
  if (result.status === "not_listening") {
    return c.json(
      {
        success: false as const,
        message: `Nothing is listening on port ${port}.`,
      },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  return c.json({ url: result.url, query: result.query }, HttpStatusCodes.OK)
}

// The repo's run setup (.lor/environment.json): reading it needs channel
// access; starting a service needs write access, like opening a port.

export const getSessionSetup: AppRouteHandler<GetSessionSetupRoute> = async (
  c
) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row || row.session.mode !== "code") {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const setup = await repoSetupStatus(sessionId)
  return c.json(
    {
      status: setup.status,
      error: setup.status === "invalid" ? setup.error : null,
      install: setup.status === "ready" ? setup.install : null,
      services: setup.status === "ready" ? setup.services : [],
    },
    HttpStatusCodes.OK
  )
}

// Write access in a code session, for everything that starts or stops a
// service.
async function serviceSession(sessionId: string, userId: string) {
  const row = await findAccessibleSession(sessionId, userId)
  if (!row || row.session.mode !== "code") {
    return {
      ok: false,
      status: HttpStatusCodes.NOT_FOUND,
      message: "Session not found",
    } as const
  }
  if (!row.canWrite) {
    return {
      ok: false,
      status: HttpStatusCodes.FORBIDDEN,
      message: "Forbidden",
    } as const
  }
  return { ok: true } as const
}

const startSessionServiceWith =
  (
    restart: boolean
  ): AppRouteHandler<StartSessionServiceRoute | RestartSessionServiceRoute> =>
  async (c) => {
    const { sessionId, name } = c.req.valid("param")
    const access = await serviceSession(sessionId, c.var.user.id)
    if (!access.ok) {
      return c.json(
        { success: false as const, message: access.message },
        access.status
      )
    }
    const result = await startService(sessionId, name, { restart })
    switch (result.status) {
      case "started":
      case "running":
        return c.json({ status: result.status }, HttpStatusCodes.OK)
      case "no_sandbox":
        return c.json(
          { success: false as const, message: NO_SANDBOX_MESSAGE },
          HttpStatusCodes.CONFLICT
        )
      case "unknown_service":
        return c.json(
          {
            success: false as const,
            message: `.lor/environment.json has no service named ${name}.`,
          },
          HttpStatusCodes.NOT_FOUND
        )
      case "missing":
        return c.json(
          {
            success: false as const,
            message: "This repo has no .lor/environment.json yet.",
          },
          HttpStatusCodes.BAD_REQUEST
        )
      case "invalid":
        return c.json(
          {
            success: false as const,
            message: `.lor/environment.json is invalid: ${result.error}`,
          },
          HttpStatusCodes.BAD_REQUEST
        )
    }
  }

export const startSessionService: AppRouteHandler<StartSessionServiceRoute> =
  startSessionServiceWith(false)

export const restartSessionService: AppRouteHandler<RestartSessionServiceRoute> =
  startSessionServiceWith(true)

export const stopSessionService: AppRouteHandler<
  StopSessionServiceRoute
> = async (c) => {
  const { sessionId, name } = c.req.valid("param")
  const access = await serviceSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  const result = await stopService(sessionId, name)
  switch (result.status) {
    case "stopped":
    case "not_running":
      return c.json({ status: result.status }, HttpStatusCodes.OK)
    case "no_sandbox":
      return c.json(
        { success: false as const, message: NO_SANDBOX_MESSAGE },
        HttpStatusCodes.CONFLICT
      )
    case "unknown_service":
      return c.json(
        {
          success: false as const,
          message: `.lor/environment.json has no service named ${name}.`,
        },
        HttpStatusCodes.NOT_FOUND
      )
  }
}

// The Terminal tab (reference/dev-environment-runbook.md §4): a root shell in
// the session's sandbox, so it needs write access like Lor's own turns.
export const openSessionTerminal: AppRouteHandler<
  OpenSessionTerminalRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (!row.canWrite) {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  if (row.session.mode !== "code" || row.session.archivedAt) {
    return c.json(
      { success: false as const, message: "Terminals are for code sessions" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  const result = await openTerminal(
    sessionId,
    { key: c.var.user.id, name: c.var.user.name },
    c.req.valid("query").tab
  )
  if (result.status === "no_sandbox") {
    return c.json(
      {
        success: false as const,
        message:
          "This session has no sandbox yet. Send Lor a message to set one up.",
      },
      HttpStatusCodes.CONFLICT
    )
  }
  if (result.status === "not_ready") {
    return c.json(
      { success: false as const, message: "The terminal didn't start" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  return c.json(
    { url: result.url, expiresAt: result.expiresAt },
    HttpStatusCodes.OK
  )
}

// A person's terminal tabs (LOR-150). Each is a root shell, so listing and
// closing them need the same write access as opening one.
async function terminalSession(sessionId: string, userId: string) {
  const row = await findAccessibleSession(sessionId, userId)
  if (!row || row.session.mode !== "code") return "not_found" as const
  return row.canWrite ? row : ("forbidden" as const)
}

export const listSessionTerminals: AppRouteHandler<
  ListSessionTerminalsRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await terminalSession(sessionId, c.var.user.id)
  if (row === "not_found") {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (row === "forbidden") {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  const terminals = row.session.archivedAt
    ? null
    : await listTerminals(sessionId, c.var.user.id)
  return c.json({ terminals: terminals ?? [] }, HttpStatusCodes.OK)
}

export const closeSessionTerminal: AppRouteHandler<
  CloseSessionTerminalRoute
> = async (c) => {
  const { sessionId, tab } = c.req.valid("param")
  const row = await terminalSession(sessionId, c.var.user.id)
  if (row === "not_found") {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (row === "forbidden") {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  if (!row.session.archivedAt) {
    await closeTerminal(sessionId, c.var.user.id, tab)
  }
  return c.json({ closed: true as const }, HttpStatusCodes.OK)
}

// The session browser (reference/planned/sandbox-browser-runbook.md §4): a
// live view of the sandbox's Chromium, so like the terminal it needs write
// access in a live code session.
async function browserSession(sessionId: string, userId: string) {
  const row = await findAccessibleSession(sessionId, userId)
  if (!row) {
    return {
      ok: false,
      status: HttpStatusCodes.NOT_FOUND,
      message: "Session not found",
    } as const
  }
  if (!row.canWrite) {
    return {
      ok: false,
      status: HttpStatusCodes.FORBIDDEN,
      message: "Forbidden",
    } as const
  }
  if (row.session.mode !== "code" || row.session.archivedAt) {
    return {
      ok: false,
      status: HttpStatusCodes.BAD_REQUEST,
      message: "The browser is for code sessions",
    } as const
  }
  return { ok: true, session: row.session } as const
}

const OLD_SANDBOX_MESSAGE =
  "This session's sandbox predates the browser. Start a new session to use it."

export const openSessionBrowser: AppRouteHandler<
  OpenSessionBrowserRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const { watch } = c.req.valid("query")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  // Anyone here can write in the channel, so they annotate and send.
  const result = await openBrowserView(
    sessionId,
    {
      userId: c.var.user.id,
      name: c.var.user.name,
      annotate: true,
      send: true,
    },
    {
      stored: () => storedAnnotations(sessionId),
      ...(watch ? { watchOnly: true } : {}),
    }
  )
  switch (result.status) {
    case "ready": {
      await markBrowserSeen(sessionId)
      const kept = await confirmBrowserViewer(
        sessionId,
        c.var.user.id,
        async () => (await browserSession(sessionId, c.var.user.id)).ok
      )
      if (!kept) {
        return c.json(
          { success: false as const, message: "Forbidden" },
          HttpStatusCodes.FORBIDDEN
        )
      }
      return c.json(
        {
          status: "ready" as const,
          url: result.url,
          role: result.role,
          controller: result.controller,
        },
        HttpStatusCodes.OK
      )
    }
    case "unavailable":
    case "outdated":
      return c.json({ status: "unavailable" as const }, HttpStatusCodes.OK)
    case "no_sandbox":
      return c.json(
        { success: false as const, message: NO_SANDBOX_MESSAGE },
        HttpStatusCodes.CONFLICT
      )
    case "not_ready":
      return c.json(
        { success: false as const, message: "The browser didn't start" },
        HttpStatusCodes.BAD_REQUEST
      )
  }
}

export const getSessionPreview: AppRouteHandler<
  GetSessionPreviewRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row || row.session.mode !== "code") {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  const { session } = row
  const ended = Boolean(session.archivedAt)
  const [merged] = ended
    ? await db
        .select({
          payload: schema.message.eventPayload,
          createdAt: schema.message.createdAt,
        })
        .from(schema.message)
        .where(
          and(
            eq(schema.message.threadRootId, session.threadRootId),
            eq(schema.message.eventType, "session_pr_merged")
          )
        )
        .orderBy(desc(schema.message.createdAt))
        .limit(1)
    : []
  const pull = merged?.payload as SessionPullRequestPayload | undefined
  return c.json(
    {
      picture: session.previewPicture ?? null,
      watched: ended ? false : await browserSeenRecently(sessionId),
      canView: row.canWrite && !ended,
      merged:
        pull && merged
          ? {
              number: pull.pullRequestNumber,
              baseBranch: pull.baseBranch,
              url: pull.pullRequestUrl,
              at: merged.createdAt.toISOString(),
            }
          : null,
    },
    HttpStatusCodes.OK
  )
}

// Preview links (reference/planned/sandbox-browser-runbook.md §8).
const shareBody = (
  link: { token: string; access: "private" | "public"; expiresAt: Date } | null
) => ({
  link:
    link && link.expiresAt.getTime() > Date.now()
      ? {
          token: link.token,
          access: link.access,
          expiresAt: link.expiresAt.toISOString(),
        }
      : null,
})

export const getSessionBrowserShare: AppRouteHandler<
  GetSessionBrowserShareRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  const link = await db
    .select()
    .from(schema.sessionPreviewLink)
    .where(eq(schema.sessionPreviewLink.sessionId, sessionId))
    .limit(1)
    .then((rows) => rows[0] ?? null)
  return c.json(shareBody(link), HttpStatusCodes.OK)
}

export const setSessionBrowserShare: AppRouteHandler<
  SetSessionBrowserShareRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const body = c.req.valid("json")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  // Serialized per session (the session row's lock), so the revocation
  // below sees the access this write actually replaced.
  const { before, link } = await db.transaction(async (tx) => {
    await tx
      .select({ id: schema.agentSession.id })
      .from(schema.agentSession)
      .where(eq(schema.agentSession.id, sessionId))
      .for("update")
    const before = await tx
      .select({ access: schema.sessionPreviewLink.access })
      .from(schema.sessionPreviewLink)
      .where(eq(schema.sessionPreviewLink.sessionId, sessionId))
      .limit(1)
      .then((rows) => rows[0] ?? null)
    // A lapsed link's row is replaced, so its old URL stays dead.
    await tx
      .delete(schema.sessionPreviewLink)
      .where(
        and(
          eq(schema.sessionPreviewLink.sessionId, sessionId),
          lt(schema.sessionPreviewLink.expiresAt, new Date())
        )
      )
    const link = await tx
      .insert(schema.sessionPreviewLink)
      .values({
        sessionId,
        token: newPreviewToken(),
        access: body.access,
        expiresAt: previewExpiry(),
        createdById: c.var.user.id,
      })
      .onConflictDoUpdate({
        target: schema.sessionPreviewLink.sessionId,
        set: { access: body.access, expiresAt: previewExpiry() },
      })
      .returning()
      .then((rows) => rows[0] ?? null)
    return { before, link }
  })
  // Made private: people the link no longer lets in leave.
  if (before?.access === "public" && body.access === "private") {
    endPreviewViewsSoon(sessionId)
  }
  return c.json(shareBody(link), HttpStatusCodes.OK)
}

export const deleteSessionBrowserShare: AppRouteHandler<
  DeleteSessionBrowserShareRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  const removed = await db
    .delete(schema.sessionPreviewLink)
    .where(eq(schema.sessionPreviewLink.sessionId, sessionId))
    .returning({ id: schema.sessionPreviewLink.id })
  if (removed.length > 0) endPreviewViewsSoon(sessionId)
  return c.json(shareBody(null), HttpStatusCodes.OK)
}

export const markSessionBrowserSeen: AppRouteHandler<
  MarkSessionBrowserSeenRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const body = c.req.valid("json")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  await markBrowserSeen(sessionId)
  // Someone is watching, so the sandbox is awake: the chat's preview card
  // gets a fresh picture for when it sleeps.
  refreshPreviewPictureSoon(access.session)
  // Awaited, so a failed copy fails the request and the page asks again.
  if (body.annotations) {
    try {
      await storeAnnotations(sessionId)
    } catch (err) {
      logger.warn(
        { err, sessionId: sessionId },
        "Couldn't store the annotations"
      )
      return c.json(
        { success: false as const, message: "Couldn't store the annotations" },
        HttpStatusCodes.INTERNAL_SERVER_ERROR
      )
    }
  }
  return c.json({ ok: true as const }, HttpStatusCodes.OK)
}

export const setSessionBrowserControl: AppRouteHandler<
  SetSessionBrowserControlRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const { take } = c.req.valid("json")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  const result = await setBrowserControl(
    sessionId,
    { userId: c.var.user.id, name: c.var.user.name },
    take
  )
  switch (result.status) {
    case "no_sandbox":
      return c.json(
        { success: false as const, message: NO_SANDBOX_MESSAGE },
        HttpStatusCodes.CONFLICT
      )
    case "unavailable":
      return c.json(
        { success: false as const, message: OLD_SANDBOX_MESSAGE },
        HttpStatusCodes.BAD_REQUEST
      )
    case "not_controller":
      return c.json(
        {
          success: false as const,
          message: `${result.controller?.name ?? "Someone else"} has control of the browser.`,
        },
        HttpStatusCodes.CONFLICT
      )
    case "ok": {
      const { session } = access
      void getEmitter()
        .then((io) =>
          io
            .to(threadRoom(session.threadRootId))
            .emit("session:browser:control", {
              sessionId: session.id,
              threadRootId: session.threadRootId,
              controller: result.controller,
            })
        )
        .catch((err) =>
          logger.warn({ err, sessionId }, "Browser control broadcast failed")
        )
      return c.json({ controller: result.controller }, HttpStatusCodes.OK)
    }
  }
}

export const openSessionBrowserPage: AppRouteHandler<
  OpenSessionBrowserPageRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const target = c.req.valid("json")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  const result = await openBrowserPage(sessionId, c.var.user.id, target)
  switch (result.status) {
    case "ok":
      return c.json({ status: "ok" as const }, HttpStatusCodes.OK)
    case "busy":
      return c.json(
        {
          success: false as const,
          message: `${result.controller.name} has control of the browser.`,
        },
        HttpStatusCodes.CONFLICT
      )
    case "no_sandbox":
      return c.json(
        { success: false as const, message: NO_SANDBOX_MESSAGE },
        HttpStatusCodes.CONFLICT
      )
    case "unavailable":
      return c.json(
        { success: false as const, message: OLD_SANDBOX_MESSAGE },
        HttpStatusCodes.BAD_REQUEST
      )
    case "not_ready":
      return c.json(
        {
          success: false as const,
          message: "The browser couldn't open that page",
        },
        HttpStatusCodes.BAD_REQUEST
      )
  }
}

// Page annotations (reference/planned/sandbox-browser-runbook.md §5).
export const annotateSessionBrowser: AppRouteHandler<
  AnnotateSessionBrowserRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const body = c.req.valid("json")
  const access = await browserSession(sessionId, c.var.user.id)
  if (!access.ok) {
    return c.json(
      { success: false as const, message: access.message },
      access.status
    )
  }
  const result = await annotateBrowser(sessionId, c.var.user.id, body)
  switch (result.status) {
    case "picked":
      return c.json(
        {
          status: "picked" as const,
          element: result.element,
          image: result.image,
        },
        HttpStatusCodes.OK
      )
    case "reopened":
      return c.json(
        { status: "reopened" as const, id: result.id },
        HttpStatusCodes.OK
      )
    case "saved":
      return c.json(
        { status: "saved" as const, note: result.note },
        HttpStatusCodes.OK
      )
    case "stopped":
      return c.json(
        { status: "stopped" as const, notes: result.notes },
        HttpStatusCodes.OK
      )
    case "timeout":
    case "no_page":
    case "removed":
    case "ok":
      return c.json({ status: result.status }, HttpStatusCodes.OK)
    case "busy":
      return c.json(
        {
          success: false as const,
          message: "Take control of the browser to annotate the page.",
        },
        HttpStatusCodes.CONFLICT
      )
    case "no_sandbox":
      return c.json(
        { success: false as const, message: NO_SANDBOX_MESSAGE },
        HttpStatusCodes.CONFLICT
      )
    case "unavailable":
      return c.json(
        { success: false as const, message: OLD_SANDBOX_MESSAGE },
        HttpStatusCodes.BAD_REQUEST
      )
    case "error":
      return c.json(
        {
          success: false as const,
          message: "Couldn't annotate the page",
        },
        HttpStatusCodes.BAD_REQUEST
      )
  }
}

// A saved environment edit from the session menu, written into the sandbox
// now so a restarted dev server or the terminal sees it before Lor's next turn.
export const applySessionEnvironment: AppRouteHandler<
  ApplySessionEnvironmentRoute
> = async (c) => {
  const { sessionId } = c.req.valid("param")
  const row = await findAccessibleSession(sessionId, c.var.user.id)
  if (!row) {
    return c.json(
      { success: false as const, message: "Session not found" },
      HttpStatusCodes.NOT_FOUND
    )
  }
  if (!row.canWrite) {
    return c.json(
      { success: false as const, message: "Forbidden" },
      HttpStatusCodes.FORBIDDEN
    )
  }
  const { session } = row
  if (
    session.mode !== "code" ||
    session.archivedAt ||
    !session.environmentId ||
    !session.repoFullName
  ) {
    return c.json(
      { success: false as const, message: "This session has no environment" },
      HttpStatusCodes.BAD_REQUEST
    )
  }
  const applied = await applyEnvironment({
    sessionId,
    environmentId: session.environmentId,
    repoFullName: session.repoFullName,
  })
  return c.json({ applied }, HttpStatusCodes.OK)
}

// A fresh checkpoint under the caller's checkpoint lock; false when the work
// folder can't be saved (no storage, no folder, or the write failed).
async function checkpointNow(
  session: CodeSession,
  lockTx: Parameters<Parameters<typeof withCheckpointLock>[1]>[0]
): Promise<boolean> {
  try {
    const sandbox = await attachCodeSandbox(session.id)
    if (!sandbox) return false
    try {
      const result = await writeCheckpoint(
        sandbox,
        {
          sessionId: session.id,
          workspaceId: session.workspaceId,
          repoFullName: session.repoFullName,
          runId: null,
        },
        lockTx
      )
      return result !== "disabled"
    } finally {
      sandbox.close()
    }
  } catch (err) {
    logger.warn({ err, sessionId: session.id }, "Pre-resize checkpoint failed")
    return false
  }
}

// One environment write per session at a time, in request order, so an
// earlier write can't land after a later one (or its null cleanup). Each
// also waits for a restore of the work folder.
const environmentWrites = new Map<string, Promise<void>>()

function queueEnvironmentWrite(
  session: CodeSession,
  environmentId: string | null
) {
  const previous = environmentWrites.get(session.id) ?? Promise.resolve()
  const write = previous
    .then(() => restoring.get(session.id))
    .then(() =>
      applyEnvironment({
        sessionId: session.id,
        environmentId,
        repoFullName: session.repoFullName,
      })
    )
    .then(
      () => {},
      (err) =>
        logger.warn(
          { err, sessionId: session.id },
          "Session environment write failed"
        )
    )
  environmentWrites.set(session.id, write)
  void write.finally(() => {
    if (environmentWrites.get(session.id) === write) {
      environmentWrites.delete(session.id)
    }
  })
}

// The session menu's Environment & sandbox, and Lor's suggestion card
// (LOR-156). A new size replaces the sandbox, so it waits for Lor's turn to
// end; the work folder comes back from the newest checkpoint in the
// background, then gets the environment's files.
export const updateSessionSetup: AppRouteHandler<
  UpdateSessionSetupRoute
> = async (c) => {
  const user = c.var.user
  const { sessionId } = c.req.valid("param")
  const body = c.req.valid("json")
  const found = await writableSession(sessionId, user.id)
  if (found === "not_found") {
    return c.json(sessionNotFound, HttpStatusCodes.NOT_FOUND)
  }
  if (found === "forbidden") {
    return c.json(forbidden, HttpStatusCodes.FORBIDDEN)
  }
  const session = toCodeSession(found)
  const refuse = (message: string) =>
    c.json({ success: false as const, message }, HttpStatusCodes.BAD_REQUEST)
  if (!session || session.archivedAt) {
    return refuse("Only open code sessions have an environment and size")
  }

  const requestedEnvironmentId =
    body.environmentId &&
    (await environmentForRepo(
      session.workspaceId,
      body.environmentId,
      session.repoFullName
    ))
  if (body.environmentId && !requestedEnvironmentId) {
    return refuse(`That environment isn't set up for ${session.repoFullName}`)
  }
  const busy = (message: string) =>
    c.json({ success: false as const, message }, HttpStatusCodes.CONFLICT)

  // Under the checkpoint lock a turn starting meanwhile waits before it opens
  // the sandbox, so none can start between the checks and the delete. The
  // row is read again here: a PATCH queued behind another one decides from
  // what that one saved.
  const outcome = await withCheckpointLock(session.id, async (lockTx) => {
    const current = await db
      .select()
      .from(schema.agentSession)
      .where(eq(schema.agentSession.id, sessionId))
      .limit(1)
      .then((rows) => rows[0])
    if (!current || current.archivedAt) {
      return {
        busy: true as const,
        message: "Only open code sessions have an environment and size",
      }
    }
    const environmentId =
      body.environmentId === undefined
        ? current.environmentId
        : (requestedEnvironmentId ?? null)
    const sandboxMemoryMb =
      body.sandboxMemoryMb === undefined
        ? current.sandboxMemoryMb
        : body.sandboxMemoryMb
    const [before, after] = await Promise.all([
      effectiveSandboxMemoryMb(current),
      effectiveSandboxMemoryMb({ sandboxMemoryMb, environmentId }),
    ])
    const resized = before !== after
    if (resized && restoring.has(session.id)) {
      return { busy: true as const, message: gapMessage.restoring }
    }
    if (resized) {
      if (await lorWorkingIn(session.threadRootId)) {
        return {
          busy: true as const,
          message:
            "Lor is working in this session. Change the size when its turn ends",
        }
      }
      // The replaced sandbox comes back from the newest checkpoint, so it
      // must hold the work folder as it is now, not as of an older turn.
      if (
        (await sessionSandboxExists(session.id)) &&
        !(await checkpointNow(session, lockTx))
      ) {
        return {
          busy: true as const,
          message:
            "Couldn't save this session's files before replacing its sandbox. Try again shortly",
        }
      }
    }

    // Saved before the sandbox goes, so whatever opens it next uses the new
    // size.
    const updated = await db
      .update(schema.agentSession)
      .set({ environmentId, sandboxMemoryMb })
      .where(eq(schema.agentSession.id, sessionId))
      .returning()
      .then((rows) => rows[0] ?? found)

    let replaced = false
    if (resized) {
      try {
        replaced = await dropSessionSandbox(session.id)
      } catch (err) {
        // The sandbox may still be there at its old size: keep the old setup.
        await db
          .update(schema.agentSession)
          .set({
            environmentId: current.environmentId,
            sandboxMemoryMb: current.sandboxMemoryMb,
          })
          .where(eq(schema.agentSession.id, sessionId))
        throw err
      }
    }
    return {
      busy: false as const,
      updated,
      replaced,
      environmentId,
      environmentChanged: environmentId !== current.environmentId,
      resized,
      after,
    }
  })
  if (outcome.busy) return busy(outcome.message)
  const {
    updated,
    replaced,
    environmentId,
    environmentChanged,
    resized,
    after,
  } = outcome

  if (replaced) {
    await startRestore(session)
    // Open sessions show the replacement now, not only when it ends.
    broadcastChangesUpdated(session, "", { filesChanged: true })
  }
  // Null: the manifest cleanup deletes the old environment's files.
  if (environmentChanged || (resized && environmentId)) {
    queueEnvironmentWrite(session, environmentId)
  }

  const realtimeSession = toRealtimeAgentSession(updated)
  void getEmitter()
    .then((io) =>
      io
        .to(channelRoom(session.channelId))
        .emit("session:updated", { session: realtimeSession })
    )
    .catch((err) =>
      logger.warn({ err, sessionId }, "Session update broadcast failed")
    )
  if (environmentChanged || replaced) {
    const environmentName = environmentChanged
      ? environmentId
        ? await db
            .select({ name: schema.environment.name })
            .from(schema.environment)
            .where(eq(schema.environment.id, environmentId))
            .then((rows) => rows[0]?.name ?? null)
        : null
      : undefined
    const author = eventAuthor(user)
    const eventPayload = {
      sessionId,
      ...(environmentName !== undefined ? { environmentName } : {}),
      ...(replaced ? { sandboxMemoryMb: after } : {}),
    }
    void postSessionEvent(
      session,
      author,
      { eventType: "session_setup_changed", eventPayload },
      channelEventContent({
        eventType: "session_setup_changed",
        actorName: author.name,
        ...eventPayload,
      })
    ).catch((err) =>
      logger.error({ err, sessionId }, "Session setup event failed")
    )
  }
  return c.json({ session: realtimeSession, replaced }, HttpStatusCodes.OK)
}
