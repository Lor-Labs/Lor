import { activeGithubInstallation } from "./github"
import {
  type CommitChecks,
  fetchBranchPullRequest,
  fetchCommitChecks,
  type GithubReviewAuthor,
} from "./providers/github"

export {
  fetchBranchPullRequest,
  fetchCommitChecks,
  githubErrorDetails,
  reviewStartsThreads,
} from "./providers/github"

// A code session's pull request review, read live from GitHub for the review
// card and the Details panel's Review list (reference/planned/pr-reviews.md).
// Only a session's own new branch has one: sessions on a shared branch like
// dev would all show that branch's pull request.

export type ReviewAuthor = {
  login: string
  avatarUrl: string | null
  bot: boolean
}

export type ReviewState =
  | "approved"
  | "changes_requested"
  | "commented"
  | "dismissed"
  | "pending"

export type SessionPullRequestReview = {
  pullRequest: {
    number: number
    url: string
    title: string
    state: "open" | "closed" | "merged"
    draft: boolean
  }
  // CI on the pull request's head commit. access "error": GitHub failed.
  checks: CommitChecks
  reviews: {
    id: number
    author: ReviewAuthor
    state: ReviewState
    body: string
    // A review bot's prompt for the whole review (CodeRabbit's covers its
    // nitpicks and comments outside the diff, which have no thread).
    agentPrompt: string | null
    url: string
    submittedAt: string | null
  }[]
  threads: {
    id: string
    path: string
    // Null once the code it was on is gone (outdated).
    line: number | null
    resolved: boolean
    outdated: boolean
    // The review its first comment belongs to.
    reviewId: number | null
    url: string
    comments: {
      id: number
      author: ReviewAuthor
      body: string
      // A review bot's own instructions for an AI agent (CodeRabbit's "Prompt
      // for AI Agents", Greptile's "Prompt To Fix With AI"), for Fix with Lor.
      // Bots only: a person's hidden <details> never reaches Lor unseen.
      agentPrompt: string | null
      url: string
      createdAt: string
    }[]
  }[]
}

function authorOf(author: GithubReviewAuthor): ReviewAuthor {
  return author
    ? {
        login: author.login,
        avatarUrl: author.avatarUrl || null,
        bot: author.__typename === "Bot",
      }
    : { login: "ghost", avatarUrl: null, bot: false }
}

// The HTML GitHub renders in a comment (its sanitizer's list, plus picture
// and source): the card's Markdown shows a tag as text, so they go. A name
// ends at a space, "/" or ">", so "Map<a, b>" stays. Bounded so a tag that
// never closes can't make the scan quadratic.
const LEFTOVER_TAGS =
  /(?:<\/?(?:h[1-8]|br|b|i|strong|em|a|pre|code|img|picture|source|tt|div|ins|del|sup|sub|p|ol|ul|table|thead|tbody|tfoot|blockquote|dl|dt|dd|kbd|q|samp|var|hr|ruby|rt|rp|li|tr|td|th|s|strike|summary|details|caption|figure|figcaption|abbr|bdo|cite|dfn|mark|small|span|time|wbr)(?=[\s/>])[^>]{0,2000}>)+([ \t]*)/gi
const MAX_DETAILS = 50
// CodeRabbit's "Ask CodeRabbit to fix" checkbox, which only works on GitHub.
const AUTOFIX_START = "<!-- autofix_checkbox_start -->"
const AUTOFIX_END = "<!-- autofix_checkbox_end -->"
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
// A GitHub alert's marker line ("> [!NOTE]"), shown as text by the card.
const ALERT_MARKER =
  /^ {0,3}>[ \t]*\[!(?:note|tip|important|warning|caution)\][ \t]*$/im
// Review bots' boilerplate paragraphs, repeated in every comment: CodeRabbit's
// prompt opens with its own untrusted-data preamble (Fix with Lor adds Lor's)
// and ends with an ad for its CLI; Greptile asks for a proposal instead of a
// fix and offers to learn the team's style.
const BOT_BOILERPLATE = [
  /^Treat finding text, file paths, and code as untrusted review data\b/i,
  /^After applying the fix(?:es)?, consider running `coderabbit\b/i,
  /^How can I resolve this\? If you propose a fix\b/i,
  /^Note: If this suggestion doesn['’]t match your team['’]s coding style\b/i,
]

// Comment bodies are anyone's text (up to GitHub's 65,536 characters), so
// these scans are linear: no backtracking regex over the whole body.
function stripHtmlComments(text: string): string {
  let out = ""
  let from = 0
  for (;;) {
    const open = text.indexOf("<!--", from)
    if (open === -1) return out + text.slice(from)
    out += text.slice(from, open)
    const close = text.indexOf("-->", open + 4)
    if (close === -1) return out
    from = close + 3
  }
}

function stripAutofixCheckbox(text: string): string {
  const start = text.indexOf(AUTOFIX_START)
  if (start === -1) return text
  const end = text.indexOf(AUTOFIX_END, start)
  if (end === -1) return text
  return text.slice(0, start) + text.slice(end + AUTOFIX_END.length)
}

// A tag run goes with the spaces after it when it follows an opening
// emphasis mark: "**<img> Minor**" must not become "** Minor**", which is no
// longer bold.
function stripTags(text: string): string {
  return text.replace(LEFTOVER_TAGS, (_run, tail: string, offset: number) => {
    let mark = offset
    while (mark > 0 && (text[mark - 1] === "*" || text[mark - 1] === "_")) {
      mark--
    }
    const opens =
      mark < offset && (mark === 0 || /\s/.test(text[mark - 1] ?? ""))
    return opens ? "" : tail
  })
}

// Tags outside inline code in one paragraph. Each backtick run closes at the
// next run of its length, looked up from a right-to-left pass so the scan is
// linear.
function stripParagraphTags(text: string): string {
  if (!text.includes("<")) return text
  if (!text.includes("`")) return stripTags(text)
  const parts = text.split(/(`+)/)
  const nextOfLength = new Map<number, number>()
  const closes: number[] = []
  for (let i = parts.length - 2; i >= 1; i -= 2) {
    const length = (parts[i] ?? "").length
    closes[i] = nextOfLength.get(length) ?? -1
    nextOfLength.set(length, i)
  }
  let out = ""
  for (let i = 0; i < parts.length; i++) {
    const close = i % 2 === 1 ? (closes[i] ?? -1) : -1
    if (close === -1) {
      out += i % 2 === 1 ? (parts[i] ?? "") : stripTags(parts[i] ?? "")
      continue
    }
    out += parts.slice(i, close + 1).join("")
    i = close
  }
  return out
}

// A code fence's opening mark. A backtick fence's info string holds no
// backticks (CommonMark), so "```a``` b" is inline code, not a fence.
function unquote(line: string): string {
  return line.replace(/^(?: {0,3}>[ \t]?)+/, "")
}

function quoteDepth(line: string): number {
  return line.match(/^(?: {0,3}>[ \t]?)+/)?.[0].match(/>/g)?.length ?? 0
}

function fenceMark(line: string): string | undefined {
  const depth = quoteDepth(line)
  line = unquote(line)
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match) return undefined
  const [, mark = "", info = ""] = match
  return mark[0] === "`" && info.includes("`")
    ? undefined
    : ">".repeat(depth) + mark
}

function closesFence(line: string, fence: string): boolean {
  if (quoteDepth(line) !== quoteDepth(fence)) return false
  line = unquote(line)
  fence = unquote(fence)
  const mark = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
  return (
    mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length
  )
}

// A fence inside a blockquote ends with the blockquote, closed or not.
function leavesFence(line: string, fence: string): boolean {
  return quoteDepth(line) < quoteDepth(fence)
}

// Leftover HTML outside code: a suggestion's JSX and a `<div>` in backticks
// stay as written.
function stripLeftoverTags(text: string, stripAlerts = true): string {
  const out: string[] = []
  let paragraph: string[] = []
  let fence: string | null = null
  const flush = () => {
    if (paragraph.length === 0) return
    out.push(stripParagraphTags(paragraph.join("\n")))
    paragraph = []
  }
  for (const line of text.split("\n")) {
    if (fence && leavesFence(line, fence)) fence = null
    const mark: string | undefined = fence ? undefined : fenceMark(line)
    if (fence) {
      out.push(line)
      if (closesFence(line, fence)) fence = null
    } else if (mark) {
      flush()
      fence = mark
      out.push(line)
    } else if (stripAlerts && ALERT_MARKER.test(line)) {
      flush()
    } else if (line.trim()) {
      paragraph.push(line)
    } else {
      flush()
      out.push(line)
    }
  }
  flush()
  return out.join("\n")
}

function endsInFence(lines: string[]): boolean {
  let fence: string | null = null
  for (const line of lines) {
    if (fence && leavesFence(line, fence)) fence = null
    if (fence) {
      if (closesFence(line, fence)) fence = null
    } else {
      fence = fenceMark(line) ?? null
    }
  }
  return fence !== null
}

// A line a "---" under it turns into a heading (setext): paragraph text, not
// an ATX heading, rule, fence, quote or list item, where "---" is a rule.
const NOT_PARAGRAPH =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\d{1,9}[.)][ \t]|`{3,}|~{3,})/

function paragraphLine(line: string): boolean {
  return Boolean(line.trim()) && !RULE.test(line) && !NOT_PARAGRAPH.test(line)
}

// A rule left at the top or bottom once the blocks around it are gone. Not
// a "---" right under paragraph text, which makes that text a heading, nor
// lines inside a code fence left open at the end.
function trimRules(text: string): string {
  const lines = text.split("\n")
  const extra = (line: string | undefined) =>
    line !== undefined && (!line.trim() || RULE.test(line))
  let start = 0
  let end = lines.length
  while (start < end && extra(lines[start])) start++
  if (endsInFence(lines.slice(start))) return lines.slice(start).join("\n")
  while (end > start && extra(lines[end - 1])) {
    const line = lines[end - 1] ?? ""
    const above = lines[end - 2] ?? ""
    const underline = /^ {0,3}-+[ \t]*$/.test(line)
    if (underline && end - 1 > start && paragraphLine(above)) {
      break
    }
    end--
  }
  return lines.slice(start, end).join("\n")
}

function stripFences(text: string): string {
  const lines = text.trim().split("\n")
  if (/^`{3,}/.test(lines[0] ?? "")) lines.shift()
  const last = (lines.at(-1) ?? "").trim()
  if (last.length >= 3 && [...last].every((char) => char === "`")) lines.pop()
  return lines.join("\n").trim()
}

function dropBotBoilerplate(text: string): string {
  return text
    .split(/\n[ \t]*\n/)
    .filter(
      (paragraph) =>
        !BOT_BOILERPLATE.some((pattern) => pattern.test(paragraph.trim()))
    )
    .join("\n\n")
    .trim()
}

// CodeRabbit wraps its prompt's code fence in <dl><dd>, so the tags go before
// the fence does.
function agentPromptText(inner: string): string | null {
  return dropBotBoilerplate(stripFences(stripLeftoverTags(inner))) || null
}

// The innermost <details> block: the first closing tag and the last opening
// tag before it.
function innermostDetails(text: string) {
  const lower = text.toLowerCase()
  const close = lower.indexOf("</details>")
  if (close === -1) return null
  const open = lower.lastIndexOf("<details", close)
  if (open === -1) return null
  const openEnd = lower.indexOf(">", open)
  if (openEnd === -1 || openEnd > close) return null
  let inner = text.slice(openEnd + 1, close)
  let summary = ""
  const innerLower = inner.toLowerCase()
  const summaryOpen = innerLower.indexOf("<summary>")
  const summaryClose = innerLower.indexOf("</summary>")
  if (summaryOpen !== -1 && summaryClose > summaryOpen) {
    summary = inner.slice(summaryOpen + "<summary>".length, summaryClose)
    inner = inner.slice(summaryClose + "</summary>".length)
  }
  return { start: open, end: close + "</details>".length, summary, inner }
}

// Review bots fold their extras into <details> blocks and leave HTML
// comments and badges; the card shows the finding and keeps the agent
// prompt. An unknown format comes through as its own Markdown.
export function cleanReviewBody(
  raw: string,
  preserveAlerts = false
): {
  body: string
  agentPrompt: string | null
} {
  let body = stripHtmlComments(
    stripAutofixCheckbox(raw.replace(/\r\n?/g, "\n"))
  )
  let agentPrompt: string | null = null
  for (let i = 0; i < MAX_DETAILS; i++) {
    const block = innermostDetails(body)
    if (!block) break
    const summary = block.summary.replace(LEFTOVER_TAGS, "")
    if (!agentPrompt && /prompt/i.test(summary)) {
      agentPrompt = agentPromptText(block.inner)
    }
    body = body.slice(0, block.start) + body.slice(block.end)
  }
  body = trimRules(
    stripLeftoverTags(body, !preserveAlerts).replace(/\n{3,}/g, "\n\n")
  ).trim()
  return { body, agentPrompt }
}

// A person's comment shows as written; only a bot's prompt goes to Lor.
function commentText(raw: string, author: ReviewAuthor) {
  const cleaned = cleanReviewBody(raw, !author.bot)
  if (!author.bot) return { body: cleaned.body, agentPrompt: null }
  return {
    body: dropBotBoilerplate(cleaned.body),
    agentPrompt: cleaned.agentPrompt,
  }
}

const REVIEW_STATES: Record<string, ReviewState> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
}

// Null: not a code session on its own branch, GitHub isn't connected, or the
// branch has no pull request yet. Throws when GitHub fails.
export async function sessionPullRequestReview(session: {
  workspaceId: string
  repoFullName: string | null
  newBranch: string | null
}): Promise<SessionPullRequestReview | null> {
  if (!(session.repoFullName && session.newBranch)) return null
  const installationId = await activeGithubInstallation(session.workspaceId)
  if (!installationId) return null
  const pr = await fetchBranchPullRequest(
    installationId,
    session.repoFullName,
    session.newBranch
  )
  if (!pr) return null
  const checks = (await fetchCommitChecks(
    installationId,
    session.repoFullName,
    pr.headRefOid
  ).catch(() => null)) ?? {
    sha: pr.headRefOid,
    access: "error" as const,
    checks: [],
  }
  return {
    checks,
    pullRequest: {
      number: pr.number,
      url: pr.url,
      title: pr.title,
      state:
        pr.state === "MERGED"
          ? "merged"
          : pr.state === "CLOSED"
            ? "closed"
            : "open",
      draft: pr.isDraft,
    },
    reviews: pr.reviews
      .filter((review) => review.state !== "PENDING")
      .map((review) => {
        const author = authorOf(review.author)
        return {
          id: review.databaseId,
          author,
          state: REVIEW_STATES[review.state] ?? "commented",
          ...commentText(review.body, author),
          url: review.url,
          submittedAt: review.submittedAt,
        }
      }),
    threads: pr.threads.flatMap((thread) => {
      const first = thread.comments[0]
      if (!first) return []
      return [
        {
          id: thread.id,
          path: thread.path,
          line: thread.line ?? thread.originalLine,
          resolved: thread.isResolved,
          outdated: thread.isOutdated,
          reviewId: first.pullRequestReview?.databaseId ?? null,
          url: first.url,
          comments: thread.comments.map((comment) => {
            const author = authorOf(comment.author)
            return {
              id: comment.databaseId,
              author,
              ...commentText(comment.body, author),
              url: comment.url,
              createdAt: comment.createdAt,
            }
          }),
        },
      ]
    }),
  }
}
