import { type CodeSandbox, type LocalCommit, readBlobs } from "./code-changes"
import { GITHUB_API, GITHUB_HEADERS } from "./github-account"
import { logger } from "./logger"

// Push without a token in the sandbox (reference/planned/code-sessions-runbook.md,
// chunk 4c): the server replays the sandbox's commits through GitHub's Git
// Data API with the person's token. Same blobs, trees, authors, dates and
// messages, so GitHub's SHAs equal the sandbox's and the branch
// fast-forwards. The branch moves only after every object matched.

export type PushResult =
  | { ok: true; headSha: string }
  // behind: GitHub's branch has commits the session doesn't; pull first.
  | { ok: false; detail: string; behind?: true }

class GithubError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const BLOB_UPLOADS_AT_ONCE = 6

// GitHub refuses a push that adds or changes a GitHub Actions workflow unless
// the token has the Workflows permission, which Contents write doesn't give.
// Only GitHub's own message says so: a push touching .github/workflows/ can
// also be refused for plain access.
function refusedDetail(err: GithubError, repoFullName: string): string {
  if (/rate limit/i.test(err.message)) {
    return `GitHub is limiting how fast Lor can push to ${repoFullName} (${err.message}). Wait a few minutes and push once; pushing again sooner restarts the wait`
  }
  if (/workflow/i.test(err.message)) {
    return `GitHub refused the push to ${repoFullName} because it changes a workflow file (${err.message}). GitHub only takes workflow files from the Lor GitHub App with its Workflows permission: an owner or manager of the app must request Workflows "Read and write" in the app's registration, then the owner of the organization or personal account it's installed on must approve the update`
  }
  return `GitHub refused the push to ${repoFullName} (${err.message}). Your account needs write access, and the Lor GitHub App needs the Contents write permission`
}

async function github<T>(
  token: string,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      ...GITHUB_HEADERS,
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) {
    const text = await res.text()
    let message = text
    try {
      const body = JSON.parse(text) as {
        message?: string
        errors?: (
          | string
          | { message?: string; field?: string; code?: string }
        )[]
      }
      // A 422's reason is in `errors` ("A pull request already exists…").
      const reasons = (body.errors ?? []).flatMap((error) =>
        typeof error === "string"
          ? [error]
          : error.message
            ? [error.message]
            : error.field && error.code
              ? [`${error.field} ${error.code}`]
              : []
      )
      message = [body.message ?? text, ...reasons].join(": ")
    } catch {}
    throw new GithubError(res.status, message.slice(0, 300))
  }
  return (await res.json()) as T
}

const mismatch = (sha: string) => ({
  ok: false as const,
  detail: `GitHub's copy of commit ${sha.slice(0, 7)} didn't match the sandbox's, so nothing was pushed`,
})

export async function pushCommits(input: {
  token: string
  repoFullName: string
  branch: string
  // The commit the sandbox last saw on GitHub's branch.
  upstreamSha: string
  commits: LocalCommit[]
  sandbox: CodeSandbox
}): Promise<PushResult> {
  const { token, branch, commits } = input
  const first = commits[0]
  const last = commits.at(-1)
  if (!(first && last)) return { ok: false, detail: "Nothing to push" }
  const repo = `/repos/${input.repoFullName}`
  const branchPath = branch.split("/").map(encodeURIComponent).join("/")
  try {
    const remote = await github<{ object: { sha: string } }>(
      token,
      "GET",
      `${repo}/git/ref/heads/${branchPath}`
    ).catch((err) => {
      if (err instanceof GithubError && err.status === 404) return null
      throw err
    })
    // An earlier push landed but the sandbox didn't record it: GitHub's
    // branch is at one of these commits, and the later ones fast-forward it.
    if (remote?.object.sha === last.sha) return { ok: true, headSha: last.sha }
    const landed = commits.some((commit) => commit.sha === remote?.object.sha)
    if (remote && remote.object.sha !== input.upstreamSha && !landed) {
      return {
        ok: false,
        behind: true,
        detail: `${branch} has new commits on GitHub. Pull them in first`,
      }
    }

    const blobShas = [...new Set(commits.flatMap((commit) => commit.newBlobs))]
    const contents = await readBlobs(input.sandbox, blobShas)
    for (let i = 0; i < blobShas.length; i += BLOB_UPLOADS_AT_ONCE) {
      const uploaded = await Promise.all(
        blobShas.slice(i, i + BLOB_UPLOADS_AT_ONCE).map(async (sha) => {
          const blob = await github<{ sha: string }>(
            token,
            "POST",
            `${repo}/git/blobs`,
            { content: contents.get(sha) ?? "", encoding: "base64" }
          )
          return blob.sha === sha
        })
      )
      if (uploaded.includes(false)) return mismatch(first.sha)
    }

    for (const commit of commits) {
      if (commit.changes.length > 0) {
        const tree = await github<{ sha: string }>(
          token,
          "POST",
          `${repo}/git/trees`,
          { base_tree: commit.parentTree, tree: commit.changes }
        )
        if (tree.sha !== commit.tree) return mismatch(commit.sha)
      }
      const created = await github<{ sha: string }>(
        token,
        "POST",
        `${repo}/git/commits`,
        {
          message: commit.message,
          tree: commit.tree,
          parents: commit.parents,
          author: commit.author,
          committer: commit.committer,
        }
      )
      if (created.sha !== commit.sha) return mismatch(commit.sha)
    }

    if (remote) {
      await github(token, "PATCH", `${repo}/git/refs/heads/${branchPath}`, {
        sha: last.sha,
        force: false,
      })
    } else {
      await github(token, "POST", `${repo}/git/refs`, {
        ref: `refs/heads/${branch}`,
        sha: last.sha,
      })
    }
    return { ok: true, headSha: last.sha }
  } catch (err) {
    if (!(err instanceof GithubError)) throw err
    if (err.status === 403 || err.status === 404) {
      logger.warn(
        {
          repoFullName: input.repoFullName,
          branch,
          status: err.status,
          githubMessage: err.message,
        },
        "GitHub refused a session push"
      )
      return {
        ok: false,
        detail: refusedDetail(err, input.repoFullName),
      }
    }
    if (err.status === 422 && /fast.forward/i.test(err.message)) {
      return {
        ok: false,
        behind: true,
        detail: `${branch} changed on GitHub while pushing. Pull the new commits in first`,
      }
    }
    return { ok: false, detail: `GitHub refused the push: ${err.message}` }
  }
}

// After a push, like Zed's "Create Pull Request": the branch's open pull
// request, or GitHub's page for a new one into the branch it was made from
// (e.g. staging), falling back to the default branch. Null on the default
// branch, which has nothing to merge into. Best-effort.
export async function pullRequestLink(input: {
  token: string
  repoFullName: string
  branch: string
  // The branch this one was made from; null or the branch itself: default.
  baseBranch: string | null
}): Promise<
  | { url: string; open: true; number: number }
  | { url: string; open: false }
  | null
> {
  const repo = `/repos/${input.repoFullName}`
  const owner = input.repoFullName.split("/")[0]
  try {
    const info = await github<{ default_branch: string }>(
      input.token,
      "GET",
      repo
    )
    if (info.default_branch === input.branch) return null
    const head = encodeURIComponent(`${owner}:${input.branch}`)
    const [existing] = await github<{ html_url: string; number: number }[]>(
      input.token,
      "GET",
      `${repo}/pulls?state=open&head=${head}&per_page=1`
    )
    if (existing) {
      return { url: existing.html_url, open: true, number: existing.number }
    }
    const base =
      input.baseBranch && input.baseBranch !== input.branch
        ? input.baseBranch
        : info.default_branch
    const path = (branch: string) =>
      branch.split("/").map(encodeURIComponent).join("/")
    return {
      url: `https://github.com/${input.repoFullName}/compare/${path(base)}...${path(input.branch)}?expand=1`,
      open: false,
    }
  } catch {
    return null
  }
}

const branchPath = (branch: string) =>
  branch.split("/").map(encodeURIComponent).join("/")

export type CreatedPullRequest =
  | {
      ok: true
      url: string
      number: number
      title: string
      baseBranch: string
      draft: boolean
      // It was open already: nothing was created.
      existing: boolean
    }
  | { ok: false; detail: string }

// Opens a pull request from a pushed branch as the person (LOR-201), or
// returns the one already open from it. Needs the App's Pull requests write
// permission and the person's write access to the repository.
export async function createPullRequest(input: {
  token: string
  repoFullName: string
  head: string
  base: string
  title: string
  body: string
  draft: boolean
}): Promise<CreatedPullRequest> {
  const repo = `/repos/${input.repoFullName}`
  const owner = input.repoFullName.split("/")[0]
  type PullRequest = {
    html_url: string
    number: number
    title: string
    draft?: boolean
    base: { ref: string }
  }
  const found = (pr: PullRequest, existing: boolean) => ({
    ok: true as const,
    url: pr.html_url,
    number: pr.number,
    title: pr.title,
    baseBranch: pr.base.ref,
    draft: Boolean(pr.draft),
    existing,
  })
  try {
    const head = encodeURIComponent(`${owner}:${input.head}`)
    const [open] = await github<PullRequest[]>(
      input.token,
      "GET",
      `${repo}/pulls?state=open&head=${head}&per_page=1`
    )
    if (open) return found(open, true)
    const created = await github<PullRequest>(
      input.token,
      "POST",
      `${repo}/pulls`,
      {
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
        draft: input.draft,
      }
    )
    return found(created, false)
  } catch (err) {
    if (!(err instanceof GithubError)) throw err
    logger.warn(
      {
        repoFullName: input.repoFullName,
        head: input.head,
        status: err.status,
        githubMessage: err.message,
      },
      "GitHub refused a session pull request"
    )
    if (err.status === 403 || err.status === 404) {
      return {
        ok: false,
        detail: `GitHub refused the pull request on ${input.repoFullName} (${err.message}). The person's account needs write access, and the Lor GitHub App needs the Pull requests write permission`,
      }
    }
    if (/no commits between/i.test(err.message)) {
      return {
        ok: false,
        detail: `${input.head} has no commits that ${input.base} lacks, so there is nothing to open a pull request for`,
      }
    }
    if (/head.*invalid|head.*missing/i.test(err.message)) {
      return {
        ok: false,
        detail: `${input.head} isn't on GitHub yet. Push it first; a branch with no commits of its own has nothing to open a pull request for`,
      }
    }
    if (/base.*invalid|base.*missing/i.test(err.message)) {
      return {
        ok: false,
        detail: `${input.repoFullName} has no branch named ${input.base} to merge into`,
      }
    }
    return {
      ok: false,
      detail: `GitHub refused the pull request: ${err.message}`,
    }
  }
}

export type MergeMethod = "merge" | "squash" | "rebase"

export type MergedPullRequest =
  | {
      ok: true
      url: string
      number: number
      title: string
      headBranch: string
      baseBranch: string
      method: MergeMethod
      sha: string
    }
  // outcome "unknown": it may have merged (GitHub failed after the merge was
  // sent), so a retried step replays this rather than merging again.
  | { ok: false; detail: string; outcome?: "unknown" }

// mergeable_state values meaning the base branch's rules (required checks,
// reviews, up to date) aren't met. A repository admin's token merges through
// them over the API, so an agent's merge stops here instead.
const BRANCH_RULES_UNMET: Record<string, string> = {
  blocked:
    "the base branch's required checks or reviews haven't passed yet. Wait for them, then merge",
  behind:
    "the base branch's rules require it to be up to date, and it is behind. Someone updates it first (Update branch on GitHub), then it can merge",
}

// GitHub's own default is a merge commit; a repository that turned those off
// takes squash, else rebase. The allow_* fields are absent without push
// access, which leaves GitHub's default.
async function defaultMergeMethod(
  token: string,
  repo: string
): Promise<MergeMethod> {
  const info = await github<{
    allow_merge_commit?: boolean
    allow_squash_merge?: boolean
    allow_rebase_merge?: boolean
  }>(token, "GET", repo)
  if (info.allow_merge_commit !== false) return "merge"
  if (info.allow_squash_merge) return "squash"
  return info.allow_rebase_merge ? "rebase" : "merge"
}

// Merges the pull request open from a session's branch as the person, or as
// Lor's app. Merges only the head GitHub showed, so a push in between isn't
// merged unseen. Needs the App's Contents and Pull requests write.
export async function mergePullRequest(input: {
  token: string
  repoFullName: string
  head: string
  method?: MergeMethod
}): Promise<MergedPullRequest> {
  const repo = `/repos/${input.repoFullName}`
  const owner = input.repoFullName.split("/")[0]
  type PullRequest = {
    html_url: string
    number: number
    title: string
    head: { ref: string; sha: string }
    base: { ref: string }
    mergeable: boolean | null
    mergeable_state: string
  }
  // Set once the merge itself is sent: a server error after it may have
  // merged.
  let sent = false
  try {
    const head = encodeURIComponent(`${owner}:${input.head}`)
    const openPulls = await github<PullRequest[]>(
      input.token,
      "GET",
      `${repo}/pulls?state=open&head=${head}&per_page=10`
    )
    const [open] = openPulls
    if (!open) {
      return {
        ok: false,
        detail: `No pull request is open from ${input.head}, so there is nothing to merge`,
      }
    }
    // One branch can have pull requests open into several bases.
    if (openPulls.length > 1) {
      return {
        ok: false,
        detail: `${openPulls.length} pull requests are open from ${input.head} (${openPulls.map((pr) => `#${pr.number} into ${pr.base.ref}`).join(", ")}), so it isn't clear which to merge. A person merges the right one on GitHub`,
      }
    }
    const read = () =>
      github<PullRequest>(input.token, "GET", `${repo}/pulls/${open.number}`)
    // GitHub works mergeability out after each change: null until then.
    let pr = await read()
    for (let tries = 0; pr.mergeable === null && tries < 3; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      pr = await read()
    }
    if (pr.mergeable === null) {
      return {
        ok: false,
        detail: `GitHub is still working out whether #${pr.number} can be merged. Try again in a minute`,
      }
    }
    const unmet = BRANCH_RULES_UNMET[pr.mergeable_state]
    if (unmet) {
      return {
        ok: false,
        detail: `#${pr.number} can't be merged yet: ${unmet}`,
      }
    }
    const method = input.method ?? (await defaultMergeMethod(input.token, repo))
    sent = true
    const merged = await github<{
      merged: boolean
      sha: string
      message: string
    }>(input.token, "PUT", `${repo}/pulls/${pr.number}/merge`, {
      sha: pr.head.sha,
      merge_method: method,
    })
    if (!merged.merged) {
      return {
        ok: false,
        detail: `GitHub didn't merge #${pr.number}: ${merged.message}`,
      }
    }
    return {
      ok: true,
      url: pr.html_url,
      number: pr.number,
      title: pr.title,
      headBranch: pr.head.ref,
      baseBranch: pr.base.ref,
      method,
      sha: merged.sha,
    }
  } catch (err) {
    if (!(err instanceof GithubError)) throw err
    logger.warn(
      {
        repoFullName: input.repoFullName,
        head: input.head,
        status: err.status,
        githubMessage: err.message,
      },
      "GitHub refused a session merge"
    )
    if (sent && err.status >= 500) {
      return {
        ok: false,
        detail: `GitHub answered with an error (${err.status}) while merging. Check whether the pull request merged before trying again`,
        outcome: "unknown",
      }
    }
    if (err.status === 409) {
      return {
        ok: false,
        detail: `${input.head} changed on GitHub while merging (${err.message}). Look at what was pushed before merging again`,
      }
    }
    // A draft, conflicts, a merge method the repository turned off, or a
    // merge queue: GitHub's message says which.
    if (err.status === 405) {
      return { ok: false, detail: `GitHub won't merge it: ${err.message}` }
    }
    if (err.status === 403 || err.status === 404) {
      return {
        ok: false,
        detail: `GitHub refused the merge on ${input.repoFullName} (${err.message}). The account needs write access to the base branch, and the Lor GitHub App needs the Contents and Pull requests write permissions`,
      }
    }
    return { ok: false, detail: `GitHub refused the merge: ${err.message}` }
  }
}

export type PostedComment =
  | { ok: true; url: string }
  | { ok: false; detail: string }

// A comment on an issue or pull request as the person (LOR-201). Pull
// requests take it with the App's Pull requests write permission; issues
// need Issues write.
export async function commentOnIssue(input: {
  token: string
  repoFullName: string
  number: number
  body: string
}): Promise<PostedComment> {
  try {
    const comment = await github<{ html_url: string }>(
      input.token,
      "POST",
      `/repos/${input.repoFullName}/issues/${input.number}/comments`,
      { body: input.body }
    )
    return { ok: true, url: comment.html_url }
  } catch (err) {
    if (!(err instanceof GithubError)) throw err
    logger.warn(
      {
        repoFullName: input.repoFullName,
        number: input.number,
        status: err.status,
        githubMessage: err.message,
      },
      "GitHub refused a comment"
    )
    if (err.status === 404) {
      return {
        ok: false,
        detail: `${input.repoFullName}#${input.number} wasn't found, or the person's GitHub account can't see it`,
      }
    }
    if (err.status === 403) {
      return {
        ok: false,
        detail: `GitHub refused the comment on ${input.repoFullName}#${input.number} (${err.message}). The Lor GitHub App needs the Issues and Pull requests write permissions, approved by the owner of the account it is installed on`,
      }
    }
    return { ok: false, detail: `GitHub refused the comment: ${err.message}` }
  }
}

export const branchUrl = (repoFullName: string, branch: string) =>
  `https://github.com/${repoFullName}/tree/${branchPath(branch)}`
