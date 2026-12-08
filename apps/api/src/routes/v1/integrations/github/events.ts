import type { Webhooks } from "@octokit/webhooks"
import {
  type ConnectorEventKey,
  githubItemKey,
  githubRepoKey,
} from "@repo/connectors"
import { and, db, eq, schema } from "@repo/db"
import { reviewStartsThreads } from "@repo/lor/pr-reviews"
import { agentCommentEcho, agentCommentKey } from "@repo/lor/session-git"
import { tombstoneSource, tombstoneSourcesWithPrefix } from "@repo/lor/sources"
import { githubNotificationEmbed } from "@/lib/connector-notification-embeds"
import {
  dispatchConnectorEvent,
  type EventItem,
} from "@/lib/connector-triggers"
import { invalidateGithubRepoCache } from "@/lib/github-repo-cache"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"
import {
  announceChecks,
  announcePullRequest,
  announceReview,
  announceStatusChecks,
  broadcastReviewUpdated,
  clearClosedPullRequest,
  type PullRequestRef,
  recordSessionPullRequest,
  sessionForPullRequest,
  setSessionOpenPullRequest,
} from "@/lib/session-reviews"
import {
  enqueueSourceIngest,
  ingestConnection,
} from "@/lib/source-ingest-queue"

function pullRequestRef(payload: {
  installation?: { id: number }
  repository: { full_name: string }
  pull_request: {
    head: { ref: string; repo: { full_name: string } | null }
  }
}): PullRequestRef {
  return {
    installationId: payload.installation?.id,
    repoFullName: payload.repository.full_name,
    headRef: payload.pull_request.head.ref,
    headRepoFullName: payload.pull_request.head.repo?.full_name ?? null,
  }
}

function ingestConnectionFor(installationId: number | undefined) {
  return installationId === undefined
    ? Promise.resolve(null)
    : ingestConnection("github", String(installationId))
}

// Ingestion runs whether or not a trigger exists: any change to a PR or issue
// or its discussion refetches the item. See
// reference/planned/context-engine-phase-2.md Step 3.
async function ingestItem(
  installationId: number | undefined,
  repo: string,
  number: number,
  kind: "pull_request" | "issue"
): Promise<void> {
  const connection = await ingestConnectionFor(installationId)
  if (!connection) return
  await enqueueSourceIngest(connection.id, kind, githubItemKey(repo, number))
}

// Fan the event out to its trigger's configured effects (POST / Act).
// Skips silently when the install isn't mapped to a workspace or the event
// has no trigger — no row = event off.
async function dispatchForInstallation(
  installationId: number | undefined,
  event: ConnectorEventKey,
  text: string,
  embed: ReturnType<typeof githubNotificationEmbed>,
  item: EventItem,
  ingested: boolean,
  // The agent whose own action this event is; its listeners don't hear it.
  exceptAgentId?: string | null
): Promise<void> {
  if (installationId === undefined) return
  await dispatchConnectorEvent({
    provider: "github",
    externalId: String(installationId),
    event,
    label: "GitHub",
    text,
    embeds: [embed],
    item,
    ingested,
    ...(exceptAgentId ? { exceptAgentId } : {}),
  })
}

// The agent that posted this comment as a person (comment_github), noted by
// the worker just before it posted, when the comment is by the GitHub user it
// posted as. Null: someone's own comment, even with the same words.
async function agentCommentAuthor(
  repoFullName: string,
  number: number,
  body: string,
  githubUserId: number | null | undefined
): Promise<string | null> {
  try {
    const redis = await getRedisClient()
    const marker = await redis.get(
      agentCommentKey({ repoFullName, number, body })
    )
    return agentCommentEcho(marker, githubUserId)
  } catch {
    return null
  }
}

// Best-effort: a failed mark must not fail the webhook delivery.
async function markOpenPullRequest(
  session: { id: string; workspaceId: string },
  pullRequestNumber: number
) {
  await setSessionOpenPullRequest(session, pullRequestNumber).catch((err) =>
    logger.warn(
      { err, sessionId: session.id, pullRequestNumber },
      "Marking a code session's open pull request failed"
    )
  )
}

// Register the salient events. Payloads are fully typed by @octokit/webhooks.
export function registerGithubHandlers(webhooks: Webhooks): void {
  webhooks.on("pull_request.opened", async ({ payload }) => {
    const pr = payload.pull_request
    const repo = payload.repository.full_name
    await dispatchForInstallation(
      payload.installation?.id,
      "pr_opened",
      `**${pr.draft ? "Draft PR" : "PR"} opened** [${repo}#${pr.number}](${pr.html_url}) ${pr.title}${pr.user ? ` — by ${pr.user.login}` : ""}`,
      githubNotificationEmbed({
        event: `${pr.draft ? "Draft pull request" : "Pull request"} opened`,
        title: pr.title,
        url: pr.html_url,
        repository: repo,
        reference: String(pr.number),
        body: pr.body,
        actor: pr.user
          ? {
              name: pr.user.login,
              url: pr.user.html_url,
              avatarUrl: pr.user.avatar_url,
            }
          : null,
      }),
      {
        title: pr.title,
        url: pr.html_url,
        author: pr.user?.login ?? null,
        content: `${pr.title}\n\n${pr.body ?? ""}`,
      },
      true
    )
  })

  // Merged PRs — high-signal units of change.
  webhooks.on("pull_request.closed", async ({ payload }) => {
    const pr = payload.pull_request
    if (!pr.merged) return
    const repo = payload.repository.full_name
    await dispatchForInstallation(
      payload.installation?.id,
      "pr_merged",
      `**PR merged** [${repo}#${pr.number}](${pr.html_url}) ${pr.title}${pr.user ? ` — by ${pr.user.login}` : ""}`,
      githubNotificationEmbed({
        event: "Pull request merged",
        title: pr.title,
        url: pr.html_url,
        repository: repo,
        reference: String(pr.number),
        body: pr.body,
        actor: pr.user
          ? {
              name: pr.user.login,
              url: pr.user.html_url,
              avatarUrl: pr.user.avatar_url,
            }
          : null,
      }),
      {
        title: pr.title,
        url: pr.html_url,
        author: pr.user?.login ?? null,
        content: `${pr.title}\n\n${pr.body ?? ""}`,
      },
      true
    )
  })

  webhooks.on(["issues.opened", "issues.closed"], async ({ payload }) => {
    const issue = payload.issue
    const repo = payload.repository.full_name
    await dispatchForInstallation(
      payload.installation?.id,
      payload.action === "opened" ? "issue_opened" : "issue_closed",
      `**Issue ${payload.action}** [${repo}#${issue.number}](${issue.html_url}) ${issue.title}${issue.user ? ` — by ${issue.user.login}` : ""}`,
      githubNotificationEmbed({
        event: `Issue ${payload.action}`,
        title: issue.title,
        url: issue.html_url,
        repository: repo,
        reference: String(issue.number),
        body: issue.body,
        actor: issue.user
          ? {
              name: issue.user.login,
              url: issue.user.html_url,
              avatarUrl: issue.user.avatar_url,
            }
          : null,
      }),
      {
        title: issue.title,
        url: issue.html_url,
        author: issue.user?.login ?? null,
        content: `${issue.title}\n\n${issue.body ?? ""}`,
      },
      true
    )
  })

  webhooks.on("release.published", async ({ payload }) => {
    const release = payload.release
    const repo = payload.repository.full_name
    const title = release.name ?? release.tag_name
    await dispatchForInstallation(
      payload.installation?.id,
      "release_published",
      `**Release published** [${title}](${release.html_url}) — ${repo}`,
      githubNotificationEmbed({
        event: "Release published",
        title,
        url: release.html_url,
        repository: repo,
        body: release.body,
        actor: release.author
          ? {
              name: release.author.login,
              url: release.author.html_url,
              avatarUrl: release.author.avatar_url,
            }
          : null,
      }),
      {
        title,
        url: release.html_url,
        author: release.author?.login ?? null,
        content: `${title}\n\n${release.body ?? ""}`,
      },
      false
    )
  })

  // Repo access changed on GitHub's side (admin added/removed repos) — drop the
  // cached repo list so the next query reflects it; the TTL is only a backstop.
  webhooks.on(
    ["installation_repositories.added", "installation_repositories.removed"],
    async ({ payload }) => {
      await invalidateGithubRepoCache(String(payload.installation.id))
    }
  )

  // Ingestion signals. The fetch reads the whole item, so the action only
  // says something changed.
  webhooks.on(
    [
      "pull_request.opened",
      "pull_request.edited",
      "pull_request.closed",
      "pull_request.reopened",
      "pull_request.ready_for_review",
      "pull_request.converted_to_draft",
      "pull_request_review.submitted",
      "pull_request_review.edited",
      "pull_request_review.dismissed",
      "pull_request_review_comment.created",
      "pull_request_review_comment.edited",
      "pull_request_review_comment.deleted",
    ],
    ({ payload }) =>
      ingestItem(
        payload.installation?.id,
        payload.repository.full_name,
        payload.pull_request.number,
        "pull_request"
      )
  )

  webhooks.on(
    [
      "issues.opened",
      "issues.edited",
      "issues.closed",
      "issues.reopened",
      "issue_comment.created",
      "issue_comment.edited",
      "issue_comment.deleted",
    ],
    ({ payload }) =>
      ingestItem(
        payload.installation?.id,
        payload.repository.full_name,
        payload.issue.number,
        payload.issue.pull_request ? "pull_request" : "issue"
      )
  )

  // Deleted, or moved to another repo: the old key is gone. A transferred
  // issue is fetched under its new key.
  webhooks.on(["issues.deleted", "issues.transferred"], async ({ payload }) => {
    const connection = await ingestConnectionFor(payload.installation?.id)
    if (!connection) return
    await tombstoneSource(
      connection.id,
      githubItemKey(payload.repository.full_name, payload.issue.number)
    )
    if (payload.action === "transferred") {
      await enqueueSourceIngest(
        connection.id,
        "issue",
        githubItemKey(
          payload.changes.new_repository.full_name,
          payload.changes.new_issue.number
        )
      )
    }
  })

  webhooks.on("installation_repositories.removed", async ({ payload }) => {
    const connection = await ingestConnectionFor(payload.installation.id)
    if (!connection) return
    for (const repo of payload.repositories_removed) {
      await tombstoneSourcesWithPrefix(
        connection.id,
        `${githubRepoKey(repo.full_name)}#`
      )
    }
  })

  // A pull request from a code session's branch joins its touched items and
  // posts a line in the session; so does its merge. While it is open the
  // session stays in the sidebar's Active view (LOR-204).
  webhooks.on("pull_request.opened", async ({ payload }) => {
    const session = await sessionForPullRequest(pullRequestRef(payload))
    if (!session) return
    const pr = payload.pull_request
    await markOpenPullRequest(session, pr.number)
    const key = githubItemKey(payload.repository.full_name, pr.number)
    // Best-effort: a failed touch must not fail the webhook delivery.
    await recordSessionPullRequest(session, key).catch((err) =>
      logger.warn(
        {
          err,
          sessionId: session.id,
          threadRootId: session.threadRootId,
          key,
        },
        "Recording a code session's pull request failed"
      )
    )
    await announcePullRequest({
      session,
      eventType: "session_pr_opened",
      pullRequest: {
        number: pr.number,
        url: pr.html_url,
        title: pr.title,
        headRef: pr.head.ref,
        baseRef: pr.base.ref,
      },
      actor: pr.user ? { id: pr.user.id, login: pr.user.login } : null,
    })
  })

  webhooks.on("pull_request.reopened", async ({ payload }) => {
    const session = await sessionForPullRequest(pullRequestRef(payload))
    if (session) await markOpenPullRequest(session, payload.pull_request.number)
  })

  webhooks.on("pull_request.closed", async ({ payload }) => {
    const pr = payload.pull_request
    await clearClosedPullRequest({
      repoFullName: payload.repository.full_name,
      headRef: pr.head.ref,
      number: pr.number,
    }).catch((err) =>
      logger.warn(
        { err, repo: payload.repository.full_name, number: pr.number },
        "Clearing a closed pull request from its sessions failed"
      )
    )
    if (!pr.merged) return
    const session = await sessionForPullRequest(pullRequestRef(payload))
    if (!session) return
    await announcePullRequest({
      session,
      eventType: "session_pr_merged",
      pullRequest: {
        number: pr.number,
        url: pr.html_url,
        title: pr.title,
        headRef: pr.head.ref,
        baseRef: pr.base.ref,
      },
      actor: pr.merged_by
        ? { id: pr.merged_by.id, login: pr.merged_by.login }
        : null,
    })
  })

  // Code session reviews (reference/planned/pr-reviews.md): a submitted
  // review posts a card in the session of the pull request's branch; any
  // change to its reviews or threads refreshes open cards.
  webhooks.on("pull_request_review.submitted", async ({ payload }) => {
    const session = await sessionForPullRequest(pullRequestRef(payload))
    if (!session || payload.installation?.id === undefined) return
    // Open cards refetch even when the card can't be posted; the error still
    // reaches the webhook handler.
    try {
      await announceReview({
        session,
        installationId: payload.installation.id,
        pullRequest: {
          number: payload.pull_request.number,
          url: payload.pull_request.html_url,
        },
        review: {
          id: payload.review.id,
          state: payload.review.state,
          body: payload.review.body,
          login: payload.review.user?.login ?? "ghost",
          bot: payload.review.user?.type === "Bot",
        },
      })
    } finally {
      broadcastReviewUpdated(session)
    }
  })

  webhooks.on(
    [
      "pull_request_review.edited",
      "pull_request_review.dismissed",
      "pull_request_review_comment.created",
      "pull_request_review_comment.edited",
      "pull_request_review_comment.deleted",
      "pull_request_review_thread.resolved",
      "pull_request_review_thread.unresolved",
      "pull_request.synchronize",
      "pull_request.closed",
      "pull_request.reopened",
    ],
    async ({ payload }) => {
      const session = await sessionForPullRequest(pullRequestRef(payload))
      if (session) broadcastReviewUpdated(session)
    }
  )

  // CI on a code session's pull request (needs the App's Checks: read and the
  // check_run, check_suite and status subscriptions). A finished check suite
  // may post a checks card; every change refreshes the Details panel's list.
  // Fork pull requests list no pull_requests here, so they match nothing.
  webhooks.on("check_suite.completed", async ({ payload }) => {
    const suite = payload.check_suite
    const pr = suite.pull_requests.find(
      (item) => item.head.repo.id === payload.repository.id
    )
    if (!pr || !suite.head_branch || payload.installation?.id === undefined) {
      return
    }
    const session = await sessionForPullRequest({
      installationId: payload.installation.id,
      repoFullName: payload.repository.full_name,
      headRef: suite.head_branch,
      headRepoFullName: payload.repository.full_name,
    })
    if (!session) return
    try {
      // A suite for an older commit only refreshes.
      if (pr.head.sha === suite.head_sha) {
        await announceChecks({
          session,
          installationId: payload.installation.id,
          pullRequest: {
            number: pr.number,
            url: `${payload.repository.html_url}/pull/${pr.number}`,
          },
          headSha: suite.head_sha,
        })
      }
    } finally {
      broadcastReviewUpdated(session)
    }
  })

  webhooks.on(
    ["check_run.created", "check_run.completed", "check_run.rerequested"],
    async ({ payload }) => {
      const branch = payload.check_run.check_suite.head_branch
      if (!branch || payload.check_run.pull_requests.length === 0) return
      const session = await sessionForPullRequest({
        installationId: payload.installation?.id,
        repoFullName: payload.repository.full_name,
        headRef: branch,
        headRepoFullName: payload.repository.full_name,
      })
      if (session) broadcastReviewUpdated(session)
    }
  )

  webhooks.on("status", async ({ payload }) => {
    const installationId = payload.installation?.id
    for (const branch of payload.branches.slice(0, 5)) {
      const session = await sessionForPullRequest({
        installationId,
        repoFullName: payload.repository.full_name,
        headRef: branch.name,
        headRepoFullName: payload.repository.full_name,
      })
      if (!session) continue
      try {
        if (payload.state !== "pending" && installationId !== undefined) {
          await announceStatusChecks({
            session,
            installationId,
            sha: payload.sha,
          })
        }
      } finally {
        broadcastReviewUpdated(session)
      }
    }
  })

  // App lifecycle: uninstall drops the connection (sources cascade-purge);
  // Suspension revokes access; reconnect must prove ownership again.
  webhooks.on(
    ["installation.deleted", "installation.suspend", "installation.unsuspend"],
    async ({ payload }) => {
      // Drop the cached repo list regardless of action (gone/revoked/restored).
      await invalidateGithubRepoCache(String(payload.installation.id))
      const where = and(
        eq(schema.integrationConnection.provider, "github"),
        eq(
          schema.integrationConnection.externalId,
          String(payload.installation.id)
        )
      )
      if (payload.action === "deleted") {
        await db.delete(schema.integrationConnection).where(where)
        return
      }
      if (payload.action === "unsuspend") return
      // A retired installation gives up the "agents work as Lor" grant too.
      await db
        .update(schema.integrationConnection)
        .set({ status: "revoked", agentAccess: false })
        .where(where)
    }
  )

  // Events agents and people can listen to beyond a pull request's opening
  // and merge (decision 60): a review, failed checks, a comment. The
  // session cards above are separate; these reach listeners only.
  webhooks.on("pull_request_review.submitted", async ({ payload }) => {
    const pr = payload.pull_request
    const review = payload.review
    const state = review.state.toLowerCase()
    if (!["approved", "changes_requested", "commented"].includes(state)) return
    const repo = payload.repository.full_name
    // A reply in a thread is a bodyless "commented" review: not a review.
    // One with only inline comments is, as the session's card treats it.
    if (state === "commented" && !review.body?.trim()) {
      const installationId = payload.installation?.id
      if (!installationId) return
      const starts = await reviewStartsThreads(
        String(installationId),
        repo,
        pr.number,
        review.id
      ).catch((err: unknown) => {
        // Most bodyless reviews are thread replies, so a failed lookup stays
        // quiet rather than sending each reply to listeners as a review.
        logger.warn(
          { err, repo, pullRequest: pr.number, reviewId: review.id },
          "Review thread lookup failed; pr_reviewed not sent"
        )
        return false
      })
      if (!starts) return
    }
    const by = review.user?.login ?? "ghost"
    const what =
      state === "approved"
        ? "approved"
        : state === "changes_requested"
          ? "requested changes on"
          : "reviewed"
    await dispatchForInstallation(
      payload.installation?.id,
      "pr_reviewed",
      `**${by} ${what}** [${repo}#${pr.number}](${review.html_url}) ${pr.title}`,
      githubNotificationEmbed({
        event: `Pull request ${state === "changes_requested" ? "changes requested" : state}`,
        title: pr.title,
        url: review.html_url,
        repository: repo,
        reference: String(pr.number),
        body: review.body,
        actor: review.user
          ? {
              name: review.user.login,
              url: review.user.html_url,
              avatarUrl: review.user.avatar_url,
            }
          : null,
      }),
      {
        title: pr.title,
        url: pr.html_url,
        author: by,
        content: `${by} ${what} pull request ${repo}#${pr.number} "${pr.title}" (branch ${pr.head.ref}).\n\n${review.body ?? ""}`,
      },
      true
    )
  })

  webhooks.on("check_suite.completed", async ({ payload }) => {
    const suite = payload.check_suite
    if (suite.conclusion !== "failure" && suite.conclusion !== "timed_out") {
      return
    }
    const pr = suite.pull_requests.find(
      (item) => item.head.repo.id === payload.repository.id
    )
    // Only the pull request's current commit: an older one's result is stale.
    if (!pr || pr.head.sha !== suite.head_sha) return
    const repo = payload.repository.full_name
    const url = `${payload.repository.html_url}/pull/${pr.number}`
    const app = suite.app?.name ?? "Checks"
    const title = `${app} failed on ${repo}#${pr.number}`
    await dispatchForInstallation(
      payload.installation?.id,
      "pr_checks_failed",
      `**Checks failed** [${repo}#${pr.number}](${url}) ${app}${suite.head_branch ? ` on ${suite.head_branch}` : ""}`,
      githubNotificationEmbed({
        event: "Checks failed",
        title,
        url,
        repository: repo,
        reference: String(pr.number),
      }),
      {
        title,
        url,
        author: null,
        content: `${title}${suite.head_branch ? ` (branch ${suite.head_branch})` : ""}, commit ${suite.head_sha.slice(0, 7)}. fetch_github on the pull request lists the failed checks.`,
      },
      false
    )
  })

  webhooks.on("issue_comment.created", async ({ payload }) => {
    const issue = payload.issue
    const comment = payload.comment
    // A bot's comment (CI, review bots) is not a person's: too noisy to offer.
    if (comment.user?.type === "Bot") return
    const repo = payload.repository.full_name
    const by = comment.user?.login ?? "ghost"
    const kind = issue.pull_request ? "pull request" : "issue"
    await dispatchForInstallation(
      payload.installation?.id,
      "comment_added",
      `**${by} commented** on [${repo}#${issue.number}](${comment.html_url}) ${issue.title}`,
      githubNotificationEmbed({
        event: `Comment on ${kind === "issue" ? "an issue" : "a pull request"}`,
        title: issue.title,
        url: comment.html_url,
        repository: repo,
        reference: String(issue.number),
        body: comment.body,
        actor: comment.user
          ? {
              name: comment.user.login,
              url: comment.user.html_url,
              avatarUrl: comment.user.avatar_url,
            }
          : null,
      }),
      {
        title: issue.title,
        url: issue.html_url,
        author: by,
        content: `${by} commented on ${kind} ${repo}#${issue.number} "${issue.title}".\n\n${comment.body}`,
      },
      true,
      await agentCommentAuthor(
        repo,
        issue.number,
        comment.body,
        comment.user?.id
      )
    )
  })
}
