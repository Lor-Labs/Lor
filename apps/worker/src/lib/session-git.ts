import {
  APP_USER_ID,
  and,
  db,
  eq,
  gt,
  inArray,
  LOR_USER_ID,
  schema,
  sql,
} from "@repo/db"
import type {
  AgentSession,
  Embed,
  GithubAccessCard,
  GithubCommentedPayload,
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
import { type DiscordFile, postAgentToDiscord } from "@repo/lor/discord"
import { updateSessionCard } from "@repo/lor/discord-sessions"
import { resolveWorkspaceGithub } from "@repo/lor/github"
import { branchUrl } from "@repo/lor/github-push"
import { takePreviewPicture } from "@repo/lor/preview-picture"
import {
  AGENT_COMMENT_ECHO_SECONDS,
  type AgentGitExecutors,
  agentCommentKey,
  agentCommentMarker,
  commentAs,
  commitAndPushAs,
  type GitActor,
  type GitConsent,
  type GitSession,
  githubAccessAsked,
  githubAccessCardText,
  mergePullRequestAs,
  openPullRequestAs,
  parseGithubRef,
  resolveGitActor,
  resolveLorActor,
  wentOutAsLor,
} from "@repo/lor/session-git"
import {
  recordUncommittedLines,
  recordUncommittedPaths,
} from "@repo/lor/uncommitted-lines"
import { channelEventContent } from "@repo/messaging"
import type { RealtimeMessage } from "@repo/realtime-types"
import { channelRoom, threadRoom } from "@repo/realtime-types/rooms"
import { logger } from "@/lib/logger"
import { type LorMessageDeps, postLorMessage } from "@/lib/lor-messages"
import { deliverSessionLine } from "@/lib/session-inbox"
import {
  notifyUncommittedLines,
  notifyWorkspaceActivity,
} from "@/lib/workspace-activity"

// The worker's side of agents acting on GitHub (LOR-201,
// @repo/lor/session-git): who an agent acts as (the person the work is for,
// when they allowed it, else Lor's GitHub app when the workspace allows
// that), the lines people read in the session, and a session's preview
// shared in a chat.

const ACTIVE_RUN_STATES = ["queued", "working", "finalizing"] as const

export type GitTurn = {
  workspaceId: string
  // Who did it, in the lines people read: the agent's name, or the coding
  // agent's ("Claude Code"). agentId: a chat's agent, whose face shows.
  agentName: string
  agentId?: string
  // A coding agent's own turn: its session, which the turn itself is
  // working in. The chat's agent names a session it started or follows.
  own: boolean
  findSession: (sessionId: string | undefined) => Promise<AgentSession | null>
  // The person who asked in this turn, or why nobody did. With nobody, a
  // session's work is for the person it was started for.
  actorId: () => Promise<string | { error: string }>
  // Posts the preview's message where this turn speaks.
  postPreview: (input: {
    session: AgentSession
    content: string
    embed: Embed
    // The same, for a chat that lives in Discord, with its picture.
    discordContent: string
    discordFiles: DiscordFile[]
  }) => Promise<
    // `discordFailed`: posted in Lor, but the chat's Discord didn't get it.
    { messageId: string; discordFailed?: boolean } | { error: string }
  >
  // Where this turn speaks: the card asking a person to allow GitHub goes
  // there, and a comment's line. Null: nowhere (a turn about no chat).
  place: () => Promise<{
    channelId: string
    threadRootId: string | null
  } | null>
  // Posts the card asking a person to allow GitHub where this turn speaks.
  postCard: (input: {
    content: string
    embed: Embed
    discordContent: string
  }) => Promise<{ messageId: string } | { error: string }>
  // Who goes on after the person allows it: this conversation, or the code
  // session whose own agent asked. Null: nobody can be woken.
  wake: GithubAccessCard["wake"] | null
}

const NO_SESSION = "No session you started or were brought into has that id."
const NOT_CODE =
  "That session has no repository, so it has no branch on GitHub."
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

// A commit, push, pull request, merge or comment an agent made, as a line
// where people read it: authored by the person it was done as, naming the
// agent that did it; by the agent itself when it went out as Lor's app.
async function postGitEvent(
  deps: LorMessageDeps,
  place: {
    workspaceId: string
    channelId: string
    threadRootId: string | null
  },
  actor: GitActor,
  event:
    | { eventType: "session_committed"; eventPayload: SessionCommittedPayload }
    | { eventType: "session_pushed"; eventPayload: SessionPushedPayload }
    | {
        eventType: "session_pr_opened" | "session_pr_merged"
        eventPayload: SessionPullRequestPayload
      }
    | { eventType: "github_commented"; eventPayload: GithubCommentedPayload },
  content: string,
  // Makes the line once-only (the message clientKey index).
  clientKey?: string
  // False: a line with this clientKey was there already.
): Promise<boolean> {
  const [row] = await db
    .insert(schema.message)
    .values({
      channelId: place.channelId,
      authorId: actor.userId,
      type: "event",
      ...event,
      content,
      threadRootId: place.threadRootId,
      excludedFromMemory: true,
      clientKey: clientKey ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: schema.message.id, createdAt: schema.message.createdAt })
  if (!row) return false
  const message: RealtimeMessage = {
    id: row.id,
    channelId: place.channelId,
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
    threadRootId: place.threadRootId,
  }
  deps.emitter
    .to(
      place.threadRootId
        ? threadRoom(place.threadRootId)
        : channelRoom(place.channelId)
    )
    .emit("message:created", message)
  notifyWorkspaceActivity(place.workspaceId)
  if (place.threadRootId) {
    await deliverSessionLine({
      workspaceId: place.workspaceId,
      channelId: place.channelId,
      threadRootId: place.threadRootId,
      messageId: row.id,
      // The agent that did it has it already.
      except: [
        actor.userId,
        ...(typeof event.eventPayload.agentId === "string"
          ? [event.eventPayload.agentId]
          : []),
      ],
    })
  }
  return true
}

// An asking card for this person and this wake, recent enough to still be
// the one they answer: a second request in the same place doesn't post
// another.
const CARD_FRESH_MS = 12 * 60 * 60_000

async function askingCard(
  userId: string,
  wake: GithubAccessCard["wake"]
): Promise<boolean> {
  const [card] = await db
    .select({ id: schema.message.id })
    .from(schema.message)
    .where(
      and(
        gt(schema.message.createdAt, new Date(Date.now() - CARD_FRESH_MS)),
        sql`exists (select 1 from jsonb_array_elements(coalesce(${schema.message.embeds}, '[]'::jsonb)) e where e->'githubAccess'->>'userId' = ${userId} and e->'githubAccess'->>'state' = 'asking' and e->'githubAccess'->'wake' = ${JSON.stringify(wake)}::jsonb)`
      )
    )
    .limit(1)
  return Boolean(card)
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
  // Asks the person with a card where this turn speaks; what the agent
  // reads. Without somewhere to ask, the refusal says how to allow it.
  const askConsent = async (consent: GitConsent, fallback: string) => {
    const wake = turn.wake
    if (!wake) return { error: fallback }
    if (await askingCard(consent.userId, wake)) {
      return {
        waitingFor: consent.name,
        note: githubAccessAsked(consent.name, true),
      }
    }
    const content = githubAccessCardText(consent.login !== null)
    const posted = await turn
      .postCard({
        content,
        embed: {
          type: "rich",
          title:
            "Let agents push, open and merge pull requests and comment as you?",
          githubAccess: {
            userId: consent.userId,
            name: consent.name,
            login: consent.login,
            state: "asking",
            wake,
          },
        },
        discordContent: `${content} ${consent.name} can allow it in Lor, from the card in this chat or under Settings → Linked accounts.`,
      })
      .catch((err: unknown) => {
        logger.warn({ err }, "GitHub access card failed")
        return { error: "not posted" }
      })
    if ("error" in posted) return { error: fallback }
    return {
      waitingFor: consent.name,
      note: githubAccessAsked(consent.name, false),
    }
  }
  // Lor's own GitHub app, when the workspace switched it on.
  const lorActor = (repoFullName: string) =>
    resolveLorActor({
      workspaceId: turn.workspaceId,
      repoFullName,
      author: { userId: turn.agentId ?? LOR_USER_ID, name: turn.agentName },
    }).catch((err: unknown) => {
      logger.warn({ err, repoFullName }, "Lor GitHub actor failed")
      return null
    })
  // Whose name it goes out under (decision 58, simplified 12-07): the
  // person the work is for, with their own account, when they allowed it;
  // otherwise Lor's app when the workspace allows that; otherwise the
  // person is asked. The person is whoever asked in this turn, else whoever
  // the session was started for (a Loop, an event or its pull request's
  // checks woke the turn).
  const actorFor = async (
    session: AgentSession | null,
    repoFullName: string
  ): Promise<
    | { actor: GitActor; asLorNote?: string }
    | { error: string }
    | { waitingFor: string; note: string }
  > => {
    const asked = await turn.actorId()
    const startedFor =
      session?.creatorId &&
      session.creatorId !== LOR_USER_ID &&
      session.creatorId !== APP_USER_ID
        ? session.creatorId
        : null
    const userId = typeof asked === "string" ? asked : startedFor
    if (typeof asked !== "string" && !userId) {
      const lor = await lorActor(repoFullName)
      return lor ? { actor: lor } : asked
    }
    if (!userId) return { error: "Nobody asked for this." }
    const resolved = await resolveGitActor(userId, {
      workspaceId: turn.workspaceId,
      channelId: session?.channelId ?? null,
    })
    if (resolved.ok) return { actor: resolved.actor }
    // Someone who may not have it done at all is refused when they asked.
    if (resolved.denied && typeof asked === "string") {
      return { error: resolved.error }
    }
    const lor = await lorActor(repoFullName)
    if (lor) {
      return {
        actor: lor,
        ...(resolved.why ? { asLorNote: wentOutAsLor(resolved.why) } : {}),
      }
    }
    return resolved.consent
      ? askConsent(resolved.consent, resolved.error)
      : { error: resolved.error }
  }
  // What the agent reads about whose name it went out under.
  const wentOutAs = (acting: { actor: GitActor; asLorNote?: string }) => ({
    as: acting.actor.asLor
      ? `Lor's GitHub app (${acting.actor.login})`
      : `@${acting.actor.login}`,
    ...(acting.asLorNote ? { whyAsLor: acting.asLorNote } : {}),
  })
  const byAgent = (actor: GitActor) => ({
    agentName: turn.agentName,
    ...(turn.agentId ? { agentId: turn.agentId } : {}),
    ...(actor.asLor ? { asLor: true } : {}),
  })
  // One "opened" or "merged" line per pull request. GitHub's
  // pull_request.opened and .closed webhooks post the same line when they get
  // here first (announcePullRequest): that line then gains the agent.
  const announcePullRequestLine = async (
    eventType: "session_pr_opened" | "session_pr_merged",
    session: AgentSession,
    git: GitSession,
    actor: GitActor,
    pr: {
      url: string
      number: number
      title: string
      headBranch: string
      baseBranch: string
    }
  ) => {
    const theLine = and(
      eq(schema.message.threadRootId, session.threadRootId),
      eq(schema.message.eventType, eventType),
      sql`${schema.message.eventPayload}->>'pullRequestUrl' = ${pr.url}`
    )
    const addAgent = () =>
      db
        .update(schema.message)
        .set({
          eventPayload: sql`${schema.message.eventPayload} || ${JSON.stringify(byAgent(actor))}::jsonb`,
        })
        .where(theLine)
    const [posted] = await db
      .select({ id: schema.message.id })
      .from(schema.message)
      .where(theLine)
      .limit(1)
    if (posted) {
      await addAgent()
      return
    }
    const eventPayload = {
      sessionId: session.id,
      repoFullName: git.repoFullName,
      pullRequestNumber: pr.number,
      pullRequestUrl: pr.url,
      title: pr.title,
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      githubLogin: actor.login.replace(/\[bot\]$/, ""),
      ...byAgent(actor),
    }
    const written = await postGitEvent(
      deps,
      git,
      actor,
      { eventType, eventPayload },
      channelEventContent({
        eventType,
        actorName: actor.name,
        ...eventPayload,
      }),
      // The webhook's key (announcePullRequest): when it posts as the same
      // person at the same moment, only one line lands.
      `${eventType}:${session.threadRootId}:${pr.url}`
    )
    // The webhook's line landed in between: it gains the agent too.
    if (!written) await addAgent()
  }

  return {
    push: async ({ sessionId, message, paths }) => {
      const session = await sessionFor(sessionId)
      if (typeof session === "string") return { error: session }
      const git = gitSession(session)
      if (!git) return { error: NOT_CODE }
      // A commit changes the folder a running turn is editing. A coding
      // agent's own call is that turn.
      const working = async () =>
        !turn.own && (await turnRunning(session.threadRootId))
      const WORKING = {
        error:
          "The session is working. Wait for its report, then push what it made.",
      }
      if (await working()) return WORKING
      const acting = await actorFor(session, git.repoFullName)
      if (!("actor" in acting)) return acting
      const { actor } = acting
      const sandbox = await attachCodeSandbox(session.id)
      if (!sandbox) return { error: FILES_AWAY }
      let result: Awaited<ReturnType<typeof commitAndPushAs>>
      try {
        // Asked again: a turn can have started while the actor and the
        // sandbox were being found. Inside the try, so the sandbox is closed
        // whatever this check does.
        if (await working()) return WORKING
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
          ...byAgent(actor),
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
      // What is still uncommitted, for the sidebar's counts and overlap
      // notes: a commit whose push was refused changed it too.
      if (result.files) {
        const files = result.files
        void recordUncommittedLines(session.id, files)
          .then((update) => {
            if (update) notifyUncommittedLines(update)
          })
          .catch(logFailure("Uncommitted lines save failed", session.id))
        void recordUncommittedPaths(session.id, files).catch(
          logFailure("Uncommitted paths save failed", session.id)
        )
      }
      if (!result.ok) {
        return {
          error: commit
            ? `${result.error} The commit ${commit.sha.slice(0, 7)} is made and waits in the session; nothing was pushed.`
            : result.error,
        }
      }
      const onGithub = branchUrl(git.repoFullName, result.branch)
      if (result.pushed) {
        const eventPayload = {
          sessionId: session.id,
          repoFullName: git.repoFullName,
          branch: result.branch,
          ...result.pushed,
          ...byAgent(actor),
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
        ...wentOutAs(acting),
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
        ...(result.files && result.files.length > 0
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
      const acting = await actorFor(session, git.repoFullName)
      if (!("actor" in acting)) return acting
      const { actor } = acting
      const link = await sessionLink(session)
      const opened = await openPullRequestAs(git, actor, {
        title,
        // Reviewers see who wrote it and where the work happened. As Lor's
        // app it names no person: it is Lor's pull request.
        body: `${body.trim()}\n\n---\nOpened by ${turn.agentName}${actor.asLor ? "" : ` for @${actor.login}`}${link ? ` from [a Lor session](${link})` : ""}.`,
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
        // The pull request exists by now: its line in the session is best
        // effort and never fails the call.
        await announcePullRequestLine(
          "session_pr_opened",
          session,
          git,
          actor,
          opened
        ).catch(logFailure("Pull request event failed", session.id))
      }
      return {
        ok: true,
        ...wentOutAs(acting),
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

    merge: async ({ sessionId, method }) => {
      const session = await sessionFor(sessionId)
      if (typeof session === "string") return { error: session }
      const git = gitSession(session)
      if (!git) return { error: NOT_CODE }
      const acting = await actorFor(session, git.repoFullName)
      if (!("actor" in acting)) return acting
      const { actor } = acting
      const merged = await mergePullRequestAs(git, actor, {
        ...(method ? { method } : {}),
      }).catch((err: unknown) => {
        logger.error({ err, sessionId: session.id }, "Agent merge failed")
        return {
          ok: false as const,
          error:
            "GitHub didn't answer. Check whether the pull request merged before trying again.",
          // It may have merged: a retried step replays this, not a merge.
          outcome: "unknown" as const,
        }
      })
      if (!merged.ok)
        return {
          error: merged.error,
          ...("outcome" in merged ? { outcome: merged.outcome } : {}),
        }
      // Merged on GitHub by now: the line is best effort.
      await announcePullRequestLine(
        "session_pr_merged",
        session,
        git,
        actor,
        merged
      ).catch(logFailure("Merge event failed", session.id))
      return {
        ok: true,
        ...wentOutAs(acting),
        url: merged.url,
        number: merged.number,
        into: merged.baseBranch,
        from: merged.headBranch,
        method: merged.method,
        sha: merged.sha.slice(0, 7),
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
      // A write fails closed: a person's token also reaches other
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
      // A coding agent's own turn comments for its session: with nobody
      // asking, that is whoever the session was started for. A chat's agent
      // comments about no session.
      const own = turn.own
        ? await turn.findSession(undefined).catch(() => null)
        : null
      const acting = await actorFor(own, repo.fullName)
      if (!("actor" in acting)) return acting
      const { actor } = acting
      // As a person, GitHub sends it back as their comment: noted first, so
      // this agent's own listeners are not woken by it.
      if (turn.agentId && actor.githubUserId) {
        await deps.redis
          .set(
            agentCommentKey({
              repoFullName: repo.fullName,
              number: target.number,
              body,
            }),
            agentCommentMarker(turn.agentId, actor.githubUserId),
            { EX: AGENT_COMMENT_ECHO_SECONDS }
          )
          .catch(() => {})
      }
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
      if (!posted.ok) return { error: posted.detail }
      const place = await turn.place().catch(() => null)
      if (place) {
        const eventPayload = {
          repoFullName: repo.fullName,
          number: target.number,
          url: posted.url,
          ...byAgent(actor),
        }
        await postGitEvent(
          deps,
          { workspaceId: turn.workspaceId, ...place },
          actor,
          { eventType: "github_commented", eventPayload },
          channelEventContent({
            eventType: "github_commented",
            actorName: actor.name,
            ...eventPayload,
          })
        ).catch((err: unknown) =>
          logger.warn({ err, ref }, "Comment event failed")
        )
      }
      return { ok: true, ...wentOutAs(acting), url: posted.url }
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
      // The card shows it while the sandbox sleeps; Discord gets it. A share
      // without one still posts.
      const picture = await takePreviewPicture(session).catch(
        (err: unknown) => {
          logger.warn({ err, sessionId: session.id }, "Preview picture failed")
          return null
        }
      )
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
            ...(picture
              ? {
                  picture: {
                    url: picture.url,
                    width: picture.width,
                    height: picture.height,
                    capturedAt: picture.capturedAt,
                    page: picture.page,
                  },
                }
              : {}),
          },
        },
        discordContent: `${content}\n[View the preview in Lor](${url}) (sign in to see it live)`,
        discordFiles: picture
          ? [
              {
                filename: "preview.jpg",
                contentType: "image/jpeg",
                data: picture.jpeg,
              },
            ]
          : [],
      })
      if ("error" in posted) return posted
      return {
        ok: true,
        messageId: posted.messageId,
        previewLink: url,
        note: posted.discordFailed
          ? "Shared in Lor: people there see the app running in a card with an Open preview button. The chat's Discord did not get it (the upload failed): say so to whoever asked there, and don't share it again in Lor."
          : "Shared: people in Lor see the app running in a card with an Open preview button; Discord gets a picture and the link. Don't paste the link again.",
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

// The person who asked in a code session's own turn: whoever's message
// started it. A turn an automation or an agent's brief started has nobody,
// and is done for whoever the session was started for (actorFor).
export function sessionTurnActor(
  directUserId: string | null
): string | { error: string } {
  if (!directUserId || directUserId === APP_USER_ID) {
    return {
      error:
        "No person's message started this turn, so there is nobody to do this as. Say what is ready; when a person asks here, it is done as them.",
    }
  }
  return directUserId
}

// A coding agent shares its preview in the chat its session belongs to. A
// session in no chat (the workspace's sessions home) has none.
export function sessionPreviewPoster(
  deps: LorMessageDeps
): GitTurn["postPreview"] {
  return async ({ session, content, embed, discordContent, discordFiles }) => {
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
    const discordFailed = await postAgentToDiscord({
      channelId: session.channelId,
      messageId: posted.messageId,
      content: discordContent,
      files: discordFiles,
      threadRootId: null,
    }).then(
      () => false,
      (err: unknown) => {
        logFailure("Discord preview post failed", session.id)(err)
        return true
      }
    )
    return discordFailed ? { ...posted, discordFailed } : posted
  }
}

// A code session's own agent asks in its session, where the person who
// asked is reading; the card wakes the session's next turn.
export function sessionCardPoster(
  deps: LorMessageDeps,
  findSession: () => Promise<AgentSession | null>
): Pick<GitTurn, "postCard" | "place"> {
  return {
    place: async () => {
      const session = await findSession()
      return session
        ? { channelId: session.channelId, threadRootId: session.threadRootId }
        : null
    },
    postCard: async ({ content, embed, discordContent }) => {
      const session = await findSession()
      if (!session) return { error: "No session." }
      const posted = await postLorMessage(deps, {
        channelId: session.channelId,
        threadRootId: session.threadRootId,
        content,
        embeds: [embed],
      })
      await postAgentToDiscord({
        channelId: session.channelId,
        messageId: posted.messageId,
        content: discordContent,
        threadRootId: session.threadRootId,
      }).catch(logFailure("Discord card post failed", session.id))
      return posted
    },
  }
}
