import { APP_USER_ID, and, db, eq, inArray, schema, sql } from "@repo/db"
import type {
  AgentSession,
  Embed,
  SessionCommittedPayload,
  SessionPullRequestPayload,
  SessionPushedPayload,
} from "@repo/db/schema"
import { env } from "@repo/env/server"
import {
  attachCodeSandbox,
  CodeSandboxMissingError,
} from "@repo/lor/code-changes"
import { writeCheckpoint } from "@repo/lor/code-checkpoints"
import { readBrowserPage } from "@repo/lor/dev-env/browser"
import { postAgentToDiscord } from "@repo/lor/discord"
import { updateSessionCard } from "@repo/lor/discord-sessions"
import { resolveWorkspaceGithub } from "@repo/lor/github"
import { branchUrl } from "@repo/lor/github-push"
import {
  type AgentGitExecutors,
  commentAs,
  commitAndPushAs,
  type GitActor,
  type GitSession,
  openPullRequestAs,
  parseGithubRef,
  resolveGitActor,
} from "@repo/lor/session-git"
import {
  recordUncommittedLines,
  recordUncommittedPaths,
} from "@repo/lor/uncommitted-lines"
import { channelEventContent } from "@repo/messaging"
import type { RealtimeMessage } from "@repo/realtime-types"
import { threadRoom } from "@repo/realtime-types/rooms"
import { logger } from "@/lib/logger"
import { type LorMessageDeps, postLorMessage } from "@/lib/lor-messages"
import {
  notifyUncommittedLines,
  notifyWorkspaceActivity,
} from "@/lib/workspace-activity"

// The worker's side of agents acting on GitHub for a person (LOR-201,
// @repo/lor/session-git): who an agent acts as, the lines people read in the
// session, and a session's preview shared in a chat.

const ACTIVE_RUN_STATES = ["queued", "working", "finalizing"] as const

export type GitTurn = {
  workspaceId: string
  // Who did it, in the lines people read: the agent's name, or the coding
  // agent's ("Claude Code").
  agentName: string
  // A coding agent's own turn: its session, which the turn itself is
  // working in. The chat's agent names a session it started or follows.
  own: boolean
  findSession: (sessionId: string | undefined) => Promise<AgentSession | null>
  // The person it is done as, or why nobody is.
  actorId: () => Promise<string | { error: string }>
  // Posts the preview's message where this turn speaks.
  postPreview: (input: {
    session: AgentSession
    content: string
    embed: Embed
    // The same, for a chat that lives in Discord.
    discordContent: string
  }) => Promise<{ messageId: string } | { error: string }>
}

const NO_SESSION = "No session you started or were brought into has that id."
const NOT_CODE = "That session has no repository, so there is nothing to push."
const FILES_AWAY =
  "This session's files aren't loaded right now (its sandbox was put away). Send it a message so they come back, then try again when its turn ends."

function gitSession(session: AgentSession): GitSession | null {
  if (session.mode !== "code" || !session.repoFullName || !session.baseBranch) {
    return null
  }
  return {
    id: session.id,
    workspaceId: session.workspaceId,
    channelId: session.channelId,
    threadRootId: session.threadRootId,
    repoFullName: session.repoFullName,
    baseBranch: session.baseBranch,
    newBranch: session.newBranch,
  }
}

async function turnRunning(threadRootId: string) {
  const [run] = await db
    .select({ id: schema.agentRun.id })
    .from(schema.agentRun)
    .where(
      and(
        eq(schema.agentRun.threadRootId, threadRootId),
        inArray(schema.agentRun.state, [...ACTIVE_RUN_STATES])
      )
    )
    .limit(1)
  return Boolean(run)
}

// A commit, push or pull request an agent made, as a line in the session:
// authored by the person it was done as, naming the agent that did it.
async function postGitEvent(
  deps: LorMessageDeps,
  session: GitSession,
  actor: GitActor,
  event:
    | { eventType: "session_committed"; eventPayload: SessionCommittedPayload }
    | { eventType: "session_pushed"; eventPayload: SessionPushedPayload }
    | {
        eventType: "session_pr_opened"
        eventPayload: SessionPullRequestPayload
      },
  content: string,
  // Makes the line once-only (the message clientKey index).
  clientKey?: string
) {
  const [row] = await db
    .insert(schema.message)
    .values({
      channelId: session.channelId,
      authorId: actor.userId,
      type: "event",
      ...event,
      content,
      threadRootId: session.threadRootId,
      excludedFromMemory: true,
      clientKey: clientKey ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: schema.message.id, createdAt: schema.message.createdAt })
  if (!row) return
  const message: RealtimeMessage = {
    id: row.id,
    channelId: session.channelId,
    content,
    type: "event",
    ...event,
    pinned: false,
    createdAt: row.createdAt.toISOString(),
    author: {
      id: actor.userId,
      name: actor.name,
      image: actor.image,
      avatarColor: null,
    },
    overrideName: null,
    overrideAvatarUrl: null,
    mentions: [],
    reactions: [],
    attachments: [],
    embeds: [],
    referencedMessage: null,
    threadRootId: session.threadRootId,
  }
  deps.emitter
    .to(threadRoom(session.threadRootId))
    .emit("message:created", message)
  notifyWorkspaceActivity(session.workspaceId)
}

const logFailure = (what: string, sessionId: string) => (err: unknown) =>
  logger.warn({ err, sessionId }, what)

export function sessionGitExecutors(
  deps: LorMessageDeps,
  turn: GitTurn
): AgentGitExecutors {
  // The session a call is about, as a code session; a string says why not.
  const sessionFor = async (sessionId: string | undefined) => {
    const session = await turn.findSession(sessionId)
    if (!session) return NO_SESSION
    if (session.archivedAt) return "That session is archived."
    return session
  }
  const actorFor = async (session: AgentSession | null) => {
    const userId = await turn.actorId()
    if (typeof userId !== "string") return userId
    const resolved = await resolveGitActor(userId, {
      workspaceId: turn.workspaceId,
      channelId: session?.channelId ?? null,
    })
    return resolved.ok ? resolved.actor : { error: resolved.error }
  }

  return {
    push: async ({ sessionId, message, paths }) => {
      const session = await sessionFor(sessionId)
      if (typeof session === "string") return { error: session }
      const git = gitSession(session)
      if (!git) return { error: NOT_CODE }
      // A commit changes the folder a running turn is editing. A coding
      // agent's own call is that turn.
      if (!turn.own && (await turnRunning(session.threadRootId))) {
        return {
          error:
            "The session is working. Wait for its report, then push what it made.",
        }
      }
      const actor = await actorFor(session)
      if ("error" in actor) return actor
      const sandbox = await attachCodeSandbox(session.id)
      if (!sandbox) return { error: FILES_AWAY }
      let result: Awaited<ReturnType<typeof commitAndPushAs>>
      try {
        result = await commitAndPushAs(sandbox, git, actor, {
          ...(message ? { message } : {}),
          ...(paths?.length ? { paths } : {}),
        })
        // The session's own turn checkpoints when it ends. A commit whose
        // push was refused still changes what a restore brings back.
        if (!turn.own && (result.commit || (result.ok && result.pushed))) {
          await writeCheckpoint(sandbox, {
            sessionId: session.id,
            workspaceId: session.workspaceId,
            repoFullName: git.repoFullName,
            runId: null,
          }).catch(logFailure("Checkpoint failed", session.id))
        }
      } catch (err) {
        if (err instanceof CodeSandboxMissingError) return { error: FILES_AWAY }
        logger.error({ err, sessionId: session.id }, "Agent push failed")
        return {
          error: `The push didn't finish: ${err instanceof Error ? err.message.slice(0, 300) : "unknown error"}`,
        }
      } finally {
        sandbox.close()
      }

      const commit = result.commit ?? null
      if (commit) {
        const eventPayload = {
          sessionId: session.id,
          sha: commit.sha,
          subject: commit.subject,
          branch: commit.branch,
          fileCount: commit.fileCount,
          agentName: turn.agentName,
        }
        await postGitEvent(
          deps,
          git,
          actor,
          { eventType: "session_committed", eventPayload },
          channelEventContent({
            eventType: "session_committed",
            actorName: actor.name,
            ...eventPayload,
          })
        ).catch(logFailure("Commit event failed", session.id))
      }
      if (commit || (result.ok && result.pushed)) {
        deps.emitter
          .to(threadRoom(session.threadRootId))
          .emit("session:changes:updated", {
            sessionId: session.id,
            threadRootId: session.threadRootId,
            byUserId: actor.userId,
          })
      }
      if (!result.ok) {
        return {
          error: commit
            ? `${result.error} The commit ${commit.sha.slice(0, 7)} is made and waits in the session; nothing was pushed.`
            : result.error,
        }
      }
      void recordUncommittedLines(session.id, result.files)
        .then((update) => {
          if (update) notifyUncommittedLines(update)
        })
        .catch(logFailure("Uncommitted lines save failed", session.id))
      void recordUncommittedPaths(session.id, result.files).catch(
        logFailure("Uncommitted paths save failed", session.id)
      )
      const onGithub = branchUrl(git.repoFullName, result.branch)
      if (result.pushed) {
        const eventPayload = {
          sessionId: session.id,
          repoFullName: git.repoFullName,
          branch: result.branch,
          ...result.pushed,
          agentName: turn.agentName,
        }
        await postGitEvent(
          deps,
          git,
          actor,
          { eventType: "session_pushed", eventPayload },
          channelEventContent({
            eventType: "session_pushed",
            actorName: actor.name,
            ...eventPayload,
          })
        ).catch(logFailure("Push event failed", session.id))
        // A session started from Discord shows the pushed branch on its card.
        void updateSessionCard(session.id, {
          branchUrl: onGithub,
          ...(result.pullRequest
            ? { pullRequestUrl: result.pullRequest.url }
            : {}),
        }).catch(logFailure("Session card failed", session.id))
      }
      if (result.pullRequest) {
        deps.emitter
          .to(threadRoom(session.threadRootId))
          .emit("session:touches:updated", {
            threadRootId: session.threadRootId,
          })
        notifyWorkspaceActivity(session.workspaceId)
      }
      return {
        ok: true,
        as: `@${actor.login}`,
        branch: result.branch,
        branchUrl: onGithub,
        ...(commit
          ? {
              committed: {
                sha: commit.sha.slice(0, 7),
                subject: commit.subject,
                files: commit.fileCount,
              },
            }
          : {}),
        ...(result.pushed
          ? { pushedCommits: result.pushed.commitCount }
          : {
              note: "Nothing was committed or pushed: there are no uncommitted changes and no commits GitHub lacks.",
            }),
        ...(result.files.length > 0
          ? { stillUncommittedFiles: result.files.length }
          : {}),
        ...(result.pullRequest
          ? { openPullRequest: result.pullRequest.url }
          : result.pushed
            ? {
                next: "No pull request is open from this branch. open_pull_request opens one.",
              }
            : {}),
      }
    },

    openPullRequest: async ({ sessionId, title, body, base, draft }) => {
      const session = await sessionFor(sessionId)
      if (typeof session === "string") return { error: session }
      const git = gitSession(session)
      if (!git) return { error: NOT_CODE }
      const actor = await actorFor(session)
      if ("error" in actor) return actor
      const link = await sessionLink(session)
      const opened = await openPullRequestAs(git, actor, {
        title,
        // Reviewers see who wrote it and where the work happened.
        body: `${body.trim()}\n\n---\nOpened by ${turn.agentName} for @${actor.login}${link ? ` from [a Lor session](${link})` : ""}.`,
        ...(base ? { base } : {}),
        ...(draft === undefined ? {} : { draft }),
      }).catch((err: unknown) => {
        logger.error(
          { err, sessionId: session.id },
          "Agent pull request failed"
        )
        return {
          ok: false as const,
          error:
            "GitHub didn't answer. Check whether the pull request exists before trying again.",
        }
      })
      if (!opened.ok) return { error: opened.error }
      deps.emitter
        .to(threadRoom(session.threadRootId))
        .emit("session:touches:updated", { threadRootId: session.threadRootId })
      notifyWorkspaceActivity(session.workspaceId)
      void updateSessionCard(session.id, {
        branchUrl: branchUrl(git.repoFullName, opened.headBranch),
        pullRequestUrl: opened.url,
      }).catch(logFailure("Session card failed", session.id))
      if (!opened.existing) {
        // GitHub's pull_request.opened webhook posts the same line when it
        // gets here first (announcePullRequest): one line per pull request.
        const [posted] = await db
          .select({ id: schema.message.id })
          .from(schema.message)
          .where(
            and(
              eq(schema.message.threadRootId, session.threadRootId),
              eq(schema.message.eventType, "session_pr_opened"),
              sql`${schema.message.eventPayload}->>'pullRequestUrl' = ${opened.url}`
            )
          )
          .limit(1)
        if (!posted) {
          const eventPayload = {
            sessionId: session.id,
            repoFullName: git.repoFullName,
            pullRequestNumber: opened.number,
            pullRequestUrl: opened.url,
            title: opened.title,
            headBranch: opened.headBranch,
            baseBranch: opened.baseBranch,
            githubLogin: actor.login,
            agentName: turn.agentName,
          }
          await postGitEvent(
            deps,
            git,
            actor,
            { eventType: "session_pr_opened", eventPayload },
            channelEventContent({
              eventType: "session_pr_opened",
              actorName: actor.name,
              ...eventPayload,
            }),
            // The webhook's key (announcePullRequest): when it posts as the
            // same person at the same moment, only one line lands.
            `session_pr_opened:${session.threadRootId}:${opened.url}`
          ).catch(logFailure("Pull request event failed", session.id))
        }
      }
      return {
        ok: true,
        as: `@${actor.login}`,
        url: opened.url,
        number: opened.number,
        into: opened.baseBranch,
        from: opened.headBranch,
        ...(opened.draft ? { draft: true } : {}),
        ...(opened.existing
          ? {
              note: "A pull request was open from this branch already; this is it. Nothing new was opened.",
            }
          : {}),
      }
    },

    comment: async ({ ref, body }) => {
      const target = parseGithubRef(ref)
      if (!target) {
        return { error: "Pass the pull request or issue as owner/repo#number." }
      }
      const github = await resolveWorkspaceGithub(turn.workspaceId).catch(
        () => null
      )
      if (!github) {
        return {
          error:
            "GitHub is not connected. A workspace admin can connect it in Settings → Connectors.",
        }
      }
      const repo = github.repos.find(
        (candidate) =>
          candidate.fullName.toLowerCase() === target.repoFullName.toLowerCase()
      )
      // A write as a person fails closed: their token also reaches other
      // installations' repositories, so an empty (failed) listing refuses.
      if (!repo) {
        return {
          error:
            github.repos.length > 0
              ? `${target.repoFullName} isn't a connected repository. Connected: ${github.repos
                  .slice(0, 30)
                  .map((candidate) => candidate.fullName)
                  .join(", ")}`
              : "Lor can't list the connected repositories right now, so it can't check that one. Try again shortly.",
        }
      }
      const actor = await actorFor(null)
      if ("error" in actor) return actor
      const posted = await commentAs(actor, {
        repoFullName: repo.fullName,
        number: target.number,
        body,
      }).catch((err: unknown) => {
        logger.error({ err, ref }, "Agent comment failed")
        return {
          ok: false as const,
          detail:
            "GitHub didn't answer. Check whether the comment is there before trying again.",
        }
      })
      return posted.ok
        ? { ok: true, as: `@${actor.login}`, url: posted.url }
        : { error: posted.detail }
    },

    sharePreview: async ({ sessionId, note }) => {
      const session = await sessionFor(sessionId)
      if (typeof session === "string") return { error: session }
      if (session.mode !== "code") {
        return { error: "Only a code session has a preview." }
      }
      const page = await readBrowserPage(session.id).catch(() => null)
      const own = turn.own
      if (!page || page.status === "no_sandbox") {
        return {
          error: own
            ? "The preview isn't reachable right now. Try again in a moment."
            : FILES_AWAY,
        }
      }
      if (page.status !== "ok") {
        return {
          error:
            page.status === "unavailable"
              ? "This session's sandbox predates the preview, so there is nothing to share."
              : own
                ? "Nothing is open in the preview yet. Start the app and open the page to show (lor-browser open http://localhost:<port>/path), then share it."
                : "Nothing is open in that session's preview yet. Ask it with message_session to start the app and open the page to show, then share it when its turn ends.",
        }
      }
      const link = await sessionLink(session)
      if (!link) return { error: "Couldn't make the preview's link." }
      const url = `${link}?side=preview`
      const title = session.title ?? "Code session"
      const content = note?.trim() || `Live preview of ${title}`
      const posted = await turn.postPreview({
        session,
        content,
        embed: {
          type: "link",
          url,
          title,
          siteName: "Lor",
          description: "Live preview",
          preview: {
            sessionId: session.id,
            channelId: session.channelId,
            threadRootId: session.threadRootId,
            repoFullName: session.repoFullName,
            branch: session.newBranch ?? session.baseBranch,
            page: page.url.replace(/^https?:\/\//, "").replace(/\/$/, ""),
          },
        },
        discordContent: `${content}\n[View the preview](${url}) (opens in Lor; sign in to see it)`,
      })
      if ("error" in posted) return posted
      return {
        ok: true,
        messageId: posted.messageId,
        previewLink: url,
        note: "Shared: a card with a View preview button in Lor, and the link in Discord when the chat lives there. Don't paste the link again.",
      }
    },
  }
}

// `…/<workspace>/session/<id>`, the link people open a session by.
export async function sessionLink(
  session: Pick<AgentSession, "id" | "workspaceId">
): Promise<string | null> {
  const [workspace] = await db
    .select({ slug: schema.workspace.slug })
    .from(schema.workspace)
    .where(eq(schema.workspace.id, session.workspaceId))
  return workspace
    ? `${env.APP_BASE_URL}/${workspace.slug}/session/${session.id}`
    : null
}

// The person a code session's own turn acts as: whoever's message started
// it. A turn an automation or an agent's brief started has nobody.
export async function sessionTurnActor(
  directUserId: string | null
): Promise<string | { error: string }> {
  if (directUserId && directUserId !== APP_USER_ID) return directUserId
  return {
    error:
      "No person's message started this turn, so there is nobody to do this as. Say what is ready; when a person asks here, it is done as them.",
  }
}

// A coding agent shares its preview in the chat its session belongs to. A
// session in no chat (the workspace's sessions home) has none.
export function sessionPreviewPoster(
  deps: LorMessageDeps
): GitTurn["postPreview"] {
  return async ({ session, content, embed, discordContent }) => {
    const [channel] = await db
      .select({
        kind: schema.channel.kind,
        archivedAt: schema.channel.archivedAt,
      })
      .from(schema.channel)
      .where(eq(schema.channel.id, session.channelId))
    if (!channel || channel.kind === "sessions") {
      return {
        error:
          "This session belongs to no chat, so there is nowhere to share it. `lor-browser show` shows the preview to the people in this session.",
      }
    }
    if (channel.archivedAt) {
      return {
        error: "This session's chat is archived, so nothing posts there.",
      }
    }
    const posted = await postLorMessage(deps, {
      channelId: session.channelId,
      content,
      type: "agent_post",
      embeds: [embed],
    })
    await postAgentToDiscord({
      channelId: session.channelId,
      messageId: posted.messageId,
      content: discordContent,
      threadRootId: null,
    }).catch(logFailure("Discord preview post failed", session.id))
    return posted
  }
}
