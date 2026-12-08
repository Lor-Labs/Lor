import {
  betterstackErrorKey,
  CONNECTOR_TOOLS,
  type ConnectorToolName,
  circlebackMeetingKey,
  githubItemKey,
  githubRepoKey,
  granolaNoteKey,
  type ItemRef,
  itemFromUrl,
  linearIssueKey,
  normalizeUrl,
  notionPageKey,
  railwayServiceKey,
  STANDALONE_TOOLS,
  type StandaloneToolName,
} from "@repo/connectors"
import { and, asc, db, desc, eq, ne, or, schema, sql } from "@repo/db"
import {
  EMPTY_LOR_RUN_SCOPE,
  resolveLorRunScope,
} from "@repo/db/queries/channel-access"
import type { HarnessKind, TouchAction, TouchKind } from "@repo/db/schema"
import { pageNodeId } from "./brain"
import {
  classifyToken,
  extractCitationTokens,
  prefixedTokenId,
  splitCallToken,
} from "./citations"
import {
  channelFilter,
  dateFilter,
  privateAudienceFilter,
  type SearchFilters,
} from "./retrieval"
import { deniedReason } from "./sandbox/pi-events"
import { claudeToolCalls } from "./session-core/claude-history"
import { codexToolCalls } from "./session-core/codex-history"
import {
  jsonRecord,
  type PiLogChunk,
  type PiToolCallRecord,
  piToolCalls,
} from "./session-core/pi-history"

// What a session's run touched: tool calls and pasted links as the run works,
// citations in the reply once it persists, and the chat it started from. No
// model call.
// reference/planned/session-memory.md Step 5.

type Rec = Record<string, unknown>
type Item = { kind: TouchKind; value: string }
type Touch = Item & { action: TouchAction }
// Brain pages are keyed by node id, resolved from the path after the run.
type BrainPathTouch = { brainPath: string; action: TouchAction }

const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v)

function str(r: unknown, key: string): string | null {
  if (!isRec(r)) return null
  const v = r[key]
  if (typeof v === "number") return String(v)
  return typeof v === "string" && v.trim() ? v.trim() : null
}

const item = (kind: TouchKind, value: string | null): Item | null =>
  value ? { kind, value } : null

const notionPage = (id: string | null) =>
  item("notion_page", id ? notionPageKey(id) : null)

function betterstackError(input: Rec): Item | null {
  const applicationId = str(input, "application_id")
  const pattern = str(input, "pattern")
  return applicationId && pattern
    ? item("betterstack_error", betterstackErrorKey(applicationId, pattern))
    : null
}

const circlebackMeeting = (input: Rec) => {
  const id = str(input, "meetingId")
  return item("circleback_meeting", id ? circlebackMeetingKey(id) : null)
}

// Write tools echo the service they acted on.
const railwayService = (output: Rec) => {
  const id = str(output, "serviceId")
  return item("railway_service", id ? railwayServiceKey(id) : null)
}

const granolaNote = (input: Rec) => {
  const id = str(input, "noteId")
  return item("granola_note", id ? granolaNoteKey(id) : null)
}

// A connector item when the URL names one, else the plain URL.
function urlItem(raw: string): ItemRef | null {
  return itemFromUrl(raw) ?? item("url", normalizeUrl(raw))
}

const linearFromOutput = (_input: Rec, output: Rec) => [
  item("linear_issue", linearIssueKey(str(output, "identifier") ?? "")),
]

// The single item each catalog tool call was about; read or wrote comes from
// the tool's reviewed readOnlyHint. Keyed by the catalog's literal tool names,
// so a new connector tool does not compile until it has an entry. null = the
// tool touches no single item (searches, lists, logs).
const CATALOG_SPECS: Record<
  ConnectorToolName | StandaloneToolName,
  ((input: Rec, output: Rec) => (Item | null)[]) | null
> = {
  search_github: null,
  fetch_github: (input, output) => {
    const [repo, number] = (
      str(output, "ref") ??
      str(input, "ref") ??
      ""
    ).split("#")
    if (!repo || !number) return []
    const kind = output.type === "issue" ? "github_issue" : "github_pr"
    return [item(kind, githubItemKey(repo, number))]
  },
  clone_repo: (input, output) => {
    const repo = str(output, "repo") ?? str(input, "repo")
    return [item("github_repo", repo ? githubRepoKey(repo) : null)]
  },
  search_linear: null,
  list_linear_issues: null,
  fetch_linear: linearFromOutput,
  create_linear_issue: linearFromOutput,
  // Comments count as writes to the issue. A UUID input has no key.
  comment_linear: (input) => [
    item("linear_issue", linearIssueKey(str(input, "issueId") ?? "")),
  ],
  update_linear_issue: (input, output) => [
    item(
      "linear_issue",
      linearIssueKey(str(output, "identifier") ?? str(input, "id") ?? "")
    ),
  ],
  search_datadog_logs: null,
  analyze_datadog_logs: null,
  search_attio: null,
  query_attio: null,
  fetch_attio_record: (input) => [item("attio_record", str(input, "recordId"))],
  fetch_attio_activity: (input) => [
    item("attio_record", str(input, "recordId")),
  ],
  create_attio_record: (_input, output) => [
    item("attio_record", str(output, "id")),
  ],
  update_attio_record: (input) => [
    item("attio_record", str(input, "recordId")),
  ],
  create_attio_list_entry: (input, output) => [
    item("attio_record", str(input, "recordId")),
    item("attio_list_entry", str(output, "id")),
  ],
  update_attio_list_entry: (input) => [
    item("attio_list_entry", str(input, "entryId")),
  ],
  create_attio_note: (input) => [item("attio_record", str(input, "recordId"))],
  create_attio_task: (_input, output) => [
    item("attio_task", str(output, "id")),
  ],
  update_attio_task: (input) => [item("attio_task", str(input, "taskId"))],
  search_notion: null,
  list_notion_users: null,
  query_notion_data_source: null,
  fetch_notion_page: (input) => [notionPage(str(input, "pageId"))],
  create_notion_page: (_input, output) => [notionPage(str(output, "id"))],
  append_notion_content: (input) => [notionPage(str(input, "pageId"))],
  edit_notion_content: (input) => [notionPage(str(input, "pageId"))],
  update_notion_properties: (input) => [notionPage(str(input, "pageId"))],
  // A discussion reply carries no page key.
  add_notion_comment: (input) =>
    isRec(input.target) && input.target.type === "page"
      ? [notionPage(str(input.target, "id"))]
      : [],
  list_cloudwatch_log_groups: null,
  search_cloudwatch_logs: null,
  list_cloudwatch_metrics: null,
  get_cloudwatch_metrics: null,
  // Better Stack: incidents and errors only (decision 15), keyed from inputs
  // because its MCP results are untyped text.
  list_betterstack_applications: null,
  list_betterstack_errors: null,
  fetch_betterstack_error: (input) => [betterstackError(input)],
  list_betterstack_sources: null,
  fetch_betterstack_source: null,
  list_betterstack_source_fields: null,
  get_betterstack_query_help: null,
  get_betterstack_errors_query_help: null,
  plan_betterstack_query_windows: null,
  query_betterstack: null,
  list_betterstack_incidents: null,
  fetch_betterstack_incident: (input) => [
    item("betterstack_incident", str(input, "id")),
  ],
  list_betterstack_monitors: null,
  fetch_betterstack_monitor: null,
  resolve_betterstack_incident: (input) => [
    item("betterstack_incident", str(input, "id")),
  ],
  update_betterstack_error_state: (input) => [betterstackError(input)],
  search_granola_meetings: null,
  get_granola_meeting: (input) => [granolaNote(input)],
  get_granola_transcript: (input) => [granolaNote(input)],
  search_circleback_meetings: null,
  get_circleback_meeting: (input) => [circlebackMeeting(input)],
  get_circleback_transcript: (input) => [circlebackMeeting(input)],
  list_circleback_action_items: null,
  list_railway_projects: null,
  list_railway_services: null,
  list_railway_deployments: null,
  get_railway_logs: null,
  restart_railway_service: (_input, output) => [railwayService(output)],
  redeploy_railway_service: (_input, output) => [railwayService(output)],
  rollback_railway_deployment: (_input, output) => [railwayService(output)],
  // PostHog: no item kinds yet; its MCP results are untyped text.
  explore_posthog: null,
  query_posthog: null,
  read_posthog_schema: null,
  list_posthog_insights: null,
  fetch_posthog_insight: null,
  run_posthog_insight: null,
  list_posthog_dashboards: null,
  fetch_posthog_dashboard: null,
  get_posthog_web_overview: null,
  list_posthog_errors: null,
  fetch_posthog_error: null,
  list_posthog_error_events: null,
  list_posthog_flags: null,
  fetch_posthog_flag: null,
  list_posthog_experiments: null,
  get_posthog_experiment_results: null,
  list_posthog_recordings: null,
  fetch_posthog_recording: null,
  list_posthog_persons: null,
  fetch_posthog_person: null,
  list_posthog_surveys: null,
  get_posthog_survey_stats: null,
  list_posthog_survey_responses: null,
  query_posthog_trends: null,
  query_posthog_funnel: null,
  query_posthog_retention: null,
  query_posthog_logs: null,
  list_posthog_llm_traces: null,
  create_posthog_insight: null,
  create_posthog_dashboard: null,
  create_posthog_annotation: null,
  update_posthog_error: null,
  assign_posthog_error: null,
  create_posthog_flag: null,
  update_posthog_flag: null,
  enable_posthog_flag: null,
  disable_posthog_flag: null,
  set_posthog_flag_rollout: null,
  search_web: null,
  // A plain web page is not an item: only a connector link counts.
  fetch_web: (input, output) => [
    itemFromUrl(str(output, "url") ?? str(input, "url") ?? ""),
  ],
  // Sandbox files are private until shared; only a shared file is an item.
  bash: null,
  read: null,
  write: null,
  edit: null,
  grep: null,
  glob: null,
  ls: null,
  share_file: (_input, output) =>
    Array.isArray(output.files)
      ? output.files.map((f) => item("artifact", str(f, "artifactId")))
      : [],
  // What an agent does on its own computer names no single item.
  use_computer: null,
  computer_action: null,
}

const READ_ONLY = new Map<string, boolean>([
  ...Object.values(CONNECTOR_TOOLS).flatMap((tools) =>
    tools.map((t): [string, boolean] => [t.name, t.readOnlyHint])
  ),
  ...STANDALONE_TOOLS.map((t): [string, boolean] => [t.name, t.readOnlyHint]),
])

// Lor's own tools and Claude Code's page fetch. Unlisted tools (plans,
// reactions, MCP and custom tools) touch nothing.
const CORE_SPECS: Record<
  string,
  (input: Rec, output: Rec) => (Touch | BrainPathTouch | null)[]
> = {
  read_thread: (input) => [touchOf("message", str(input, "messageId"), "read")],
  read_call: (input) => [touchOf("call", str(input, "sessionId"), "read")],
  fetch_source: (input) => [touchOf("source", str(input, "id"), "read")],
  memory_read: (input) => [brainPathOf(str(input, "path"), "read")],
  memory_write: (_input, output) => [brainPathOf(str(output, "path"), "wrote")],
  memory_edit: (_input, output) => [brainPathOf(str(output, "path"), "wrote")],
  // Claude Code's own page fetch, recorded like fetch_web.
  WebFetch: (input) => [
    withAction(itemFromUrl(str(input, "url") ?? ""), "read"),
  ],
}

const withAction = (i: Item | null, action: TouchAction): Touch | null =>
  i ? { ...i, action } : null

function touchOf(
  kind: TouchKind,
  value: string | null,
  action: TouchAction
): Touch | null {
  return value ? { kind, value, action } : null
}

function brainPathOf(
  path: string | null,
  action: TouchAction
): BrainPathTouch | null {
  return path ? { brainPath: path, action } : null
}

const isCatalogTool = (name: string): name is keyof typeof CATALOG_SPECS =>
  Object.hasOwn(CATALOG_SPECS, name)

// A failed call touched nothing. Write guard receipts (`outcome: "completed"`,
// output too large to keep) did happen, so their input keys still count.
function succeeded(output: Rec): boolean {
  return typeof output.error !== "string" || output.outcome === "completed"
}

function touchesForCall(call: ToolCall): (Touch | BrainPathTouch | null)[] {
  if (!succeeded(call.output)) return []
  if (isCatalogTool(call.toolName)) {
    const spec = CATALOG_SPECS[call.toolName]
    if (!spec) return []
    const action = READ_ONLY.get(call.toolName) === false ? "wrote" : "read"
    return spec(call.input, call.output).map((i) =>
      i ? { ...i, action } : null
    )
  }
  return CORE_SPECS[call.toolName]?.(call.input, call.output) ?? []
}

type ToolCall = { toolName: string; input: Rec; output: Rec }

// Each harness saves its own log format; a new harness does not compile until
// it has a reader.
const TOOL_CALL_READERS: Record<
  HarnessKind,
  (chunks: PiLogChunk[]) => PiToolCallRecord[]
> = {
  pi: piToolCalls,
  claude_code: claudeToolCalls,
  codex: codexToolCalls,
}

// The session's tool calls from its saved harness log, without failed or
// refused calls. Text results (built-in tools, MCP) carry no typed fields.
async function sessionToolCalls(
  sessionId: string
): Promise<PiToolCallRecord[]> {
  const chunks = await db
    .select({
      content: schema.harnessLog.content,
      runId: schema.harnessLog.runId,
      kind: schema.harnessState.kind,
    })
    .from(schema.harnessLog)
    .innerJoin(
      schema.harnessState,
      eq(schema.harnessLog.harnessStateId, schema.harnessState.id)
    )
    .where(eq(schema.harnessState.sessionId, sessionId))
    .orderBy(asc(schema.harnessLog.seq))
  const kind = chunks[0]?.kind
  const calls = kind ? TOOL_CALL_READERS[kind](chunks) : []
  return calls.filter(
    (call) => !call.isError && deniedReason(call.outputText) === null
  )
}

const callTouches = (call: PiToolCallRecord) =>
  touchesForCall({
    toolName: call.toolName,
    input: call.input,
    output: call.output ?? {},
  })

const MARKDOWN_LINK = /\]\((https?:\/\/[^\s)]+)\)|<(https?:\/\/[^\s>]+)>/g
const BARE_URL = /https?:\/\/[^\s<>()[\]"']+/g
const ANY_URL = new RegExp(`${MARKDOWN_LINK.source}|${BARE_URL.source}`, "g")

// A Markdown or <…> link keeps its whole destination, as reply links do; only
// a URL in prose drops trailing sentence punctuation.
const bareUrls = (text: string) =>
  [...text.matchAll(ANY_URL)].map(
    (m) => m[1] ?? m[2] ?? m[0].replace(/[.,;:!?]+$/, "")
  )

// Hash and host case are already dropped by the item key; a trailing slash
// often differs between a pasted link and the one Lor writes.
const linkKey = (i: Item) => `${i.kind}|${i.value.replace(/\/+$/, "")}`

// Reply links that count as cited. A plain web link counts only when someone
// pasted it into the session: docs Lor found itself repeat the reply's
// sources and would link unrelated sessions. A connector item counts when the
// session's tools returned or fetched it or the session touched it before.
// A made-up link records nothing.
async function citableLinks(
  sessionId: string,
  calls: PiToolCallRecord[]
): Promise<Set<string>> {
  const keys = new Set<string>()
  const add = (i: Item | BrainPathTouch | null) => {
    if (i && !("brainPath" in i)) keys.add(linkKey(i))
  }
  for (const call of calls) {
    bareUrls(call.outputText).forEach((url) => add(itemFromUrl(url)))
    callTouches(call).forEach(add)
  }
  const touched = await db
    .select({
      kind: schema.touch.kind,
      value: schema.touch.value,
      action: schema.touch.action,
    })
    .from(schema.touch)
    .where(eq(schema.touch.sessionId, sessionId))
  for (const t of touched) {
    if (t.kind !== "url" || t.action === "mentioned") add(t)
  }
  return keys
}

function linkTouches(reply: string, citable: Set<string>): (Touch | null)[] {
  return [...reply.matchAll(MARKDOWN_LINK)].map((m) => {
    const found = urlItem(m[1] ?? m[2] ?? "")
    return found && citable.has(linkKey(found))
      ? withAction(found, "cited")
      : null
  })
}

// Links people pasted into the turn's prompts.
function mentionTouches(prompts: string[]): (Touch | null)[] {
  return prompts.flatMap((text) =>
    bareUrls(text).map((url) => withAction(urlItem(url), "mentioned"))
  )
}

function citationTouches(text: string): (Touch | BrainPathTouch | null)[] {
  return [...extractCitationTokens(text)].map((token) => {
    switch (classifyToken(token)) {
      case "msg":
        return touchOf("message", prefixedTokenId(token), "cited")
      case "src":
        return touchOf("source", prefixedTokenId(token), "cited")
      case "call":
        return touchOf("call", splitCallToken(token).sessionId, "cited")
      case "page":
        return brainPathOf(token.split("|")[0]?.trim() ?? null, "cited")
    }
  })
}

// Where a run's touches are saved.
export type TouchTarget = {
  workspaceId: string
  channelId: string
  sessionId: string
  runId: string | null
}

// Saves touches, resolving brain paths to node ids. True when any was new.
async function saveTouches(
  target: TouchTarget,
  found: (Touch | BrainPathTouch | null)[]
): Promise<boolean> {
  const scope = found.some((t) => t && "brainPath" in t)
    ? await resolveLorRunScope(target.channelId)
    : EMPTY_LOR_RUN_SCOPE
  const resolved = await Promise.all(
    found.map(async (t): Promise<Touch | null> => {
      if (!t || !("brainPath" in t)) return t
      const id = await pageNodeId(
        target.workspaceId,
        t.brainPath,
        scope.memoryScopeChannelId
      )
      return touchOf("brain_page", id, t.action)
    })
  )

  const unique = new Map<string, Touch>()
  for (const t of resolved) {
    if (t) unique.set(`${t.kind}|${t.value}|${t.action}`, t)
  }
  if (unique.size === 0) return false
  const inserted = await db
    .insert(schema.touch)
    .values(
      [...unique.values()].map((t) => ({
        workspaceId: target.workspaceId,
        sessionId: target.sessionId,
        runId: target.runId,
        ...t,
      }))
    )
    .onConflictDoNothing()
    .returning({ id: schema.touch.id })
  return inserted.length > 0
}

const asRec = (v: unknown): Rec =>
  isRec(v) ? v : typeof v === "string" ? (jsonRecord(v) ?? {}) : {}

// Recorded as each tool result arrives, so the session panel fills in while
// the run works and a stopped or failed run keeps what it already touched.
export function recordToolTouches(
  target: TouchTarget,
  call: { toolName: string; input: unknown; output: unknown }
): Promise<boolean> {
  return saveTouches(
    target,
    touchesForCall({
      toolName: call.toolName,
      input: asRec(call.input),
      output: asRec(call.output),
    })
  )
}

// Links people pasted into the run's prompts (and steered messages, as they
// land) plus the chat the session started from.
export async function recordPromptTouches(
  target: TouchTarget,
  promptTexts: string[]
): Promise<boolean> {
  const context = await db
    .select({ messageId: schema.agentSessionContext.messageId })
    .from(schema.agentSessionContext)
    .where(eq(schema.agentSessionContext.sessionId, target.sessionId))
  return saveTouches(target, [
    ...mentionTouches(promptTexts),
    ...context.map((c) => touchOf("message", c.messageId, "started_from")),
  ])
}

// After the reply persists: citations and links in it. The session's tool
// calls are read back from the saved log to check links against, and the
// run's are saved again in case a live record was missed.
export async function recordRunTouches(args: {
  workspaceId: string
  channelId: string
  threadRootId: string
  runId: string | null
  // The persisted (grounded) reply, so only verified citations count.
  replyText: string
}): Promise<boolean> {
  const session = await db
    .select({ id: schema.agentSession.id })
    .from(schema.agentSession)
    .where(eq(schema.agentSession.threadRootId, args.threadRootId))
    .limit(1)
    .then((r) => r[0])
  if (!session) return false

  const calls = await sessionToolCalls(session.id)
  const runCalls = args.runId
    ? calls.filter((call) => call.runId === args.runId)
    : []
  return saveTouches(
    {
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      sessionId: session.id,
      runId: args.runId,
    },
    [
      ...runCalls.flatMap(callTouches),
      ...citationTouches(args.replyText),
      ...linkTouches(args.replyText, await citableLinks(session.id, calls)),
    ]
  )
}

// Strongest first when ranking sessions that touched the same item.
const ACTION_RANK: Record<TouchAction, number> = {
  wrote: 0,
  cited: 1,
  read: 2,
  started_from: 3,
  mentioned: 4,
}
const LOOKUP_ROWS_MAX = 200
const QUERY_ITEMS_MAX = 20

export type SessionHit = {
  // The session's anchor message: read_thread reads the session from it.
  messageId: string
  title: string
  channel: string | null
  when: string
  action: TouchAction
  item: string
}

// Sessions that touched any of the items, one hit per session (its strongest
// action, then recency), under the same audience filter as message search.
export async function sessionsTouching(args: {
  workspaceId: string
  items: ItemRef[]
  privateContainerChannelId: string | null
  excludeThreadRootId: string | null
  limit: number
  // `search` filters: the session's channel, and when the touch happened.
  filters?: SearchFilters
}): Promise<SessionHit[]> {
  if (args.items.length === 0) return []
  const filters = args.filters ?? {}
  const rows = await db
    .select({
      threadRootId: schema.agentSession.threadRootId,
      title: schema.agentSession.title,
      channel: schema.channel.name,
      action: schema.touch.action,
      value: schema.touch.value,
      createdAt: schema.touch.createdAt,
    })
    .from(schema.touch)
    .innerJoin(
      schema.agentSession,
      eq(schema.agentSession.id, schema.touch.sessionId)
    )
    .innerJoin(
      schema.channel,
      eq(schema.channel.id, schema.agentSession.channelId)
    )
    .where(
      and(
        eq(schema.touch.workspaceId, args.workspaceId),
        or(
          ...args.items.map((i) =>
            and(eq(schema.touch.kind, i.kind), eq(schema.touch.value, i.value))
          )
        ),
        privateAudienceFilter(args.privateContainerChannelId),
        args.excludeThreadRootId
          ? ne(schema.agentSession.threadRootId, args.excludeThreadRootId)
          : sql`true`,
        channelFilter(filters.channel),
        dateFilter(schema.touch.createdAt, filters)
      )
    )
    .orderBy(desc(schema.touch.createdAt))
    .limit(LOOKUP_ROWS_MAX)

  const best = new Map<string, (typeof rows)[number]>()
  for (const row of rows) {
    const prev = best.get(row.threadRootId)
    if (!prev || ACTION_RANK[row.action] < ACTION_RANK[prev.action]) {
      best.set(row.threadRootId, row)
    }
  }
  return [...best.values()]
    .sort(
      (a, b) =>
        ACTION_RANK[a.action] - ACTION_RANK[b.action] ||
        b.createdAt.getTime() - a.createdAt.getTime()
    )
    .slice(0, args.limit)
    .map((row) => ({
      messageId: row.threadRootId,
      title: row.title,
      channel: row.channel,
      when: row.createdAt.toISOString(),
      action: row.action,
      item: row.value,
    }))
}

const ISSUE_KEY = /\b[A-Za-z][A-Za-z0-9]*-\d+\b/g
const GITHUB_REF = /\b([\w.-]+\/[\w.-]+)#(\d+)\b/g

// Item keys named in free text: links, issue keys and owner/repo#n refs.
// Lookup only: a false match like UTF-8 finds no touches, so it costs nothing.
export function itemsInText(text: string): ItemRef[] {
  const items = new Map<string, ItemRef>()
  const add = (i: ItemRef | null) => {
    if (i) items.set(`${i.kind}|${i.value}`, i)
  }
  for (const url of bareUrls(text)) add(urlItem(url))
  for (const m of text.matchAll(ISSUE_KEY)) {
    add(item("linear_issue", linearIssueKey(m[0].toUpperCase())))
  }
  for (const m of text.matchAll(GITHUB_REF)) {
    if (!m[1] || !m[2]) continue
    // owner/repo#n can be either; the lookup tries both.
    add(item("github_pr", githubItemKey(m[1], m[2])))
    add(item("github_issue", githubItemKey(m[1], m[2])))
  }
  return [...items.values()].slice(0, QUERY_ITEMS_MAX)
}

type AnyToolExecute = (
  input: unknown,
  options: unknown
) => Promise<unknown> | unknown

const HINTS_MAX = 3

// Reverse hints: a connector read lists earlier sessions that touched the same
// item, so Lor learns about past work without deciding to search. Titles,
// dates and actions only, on a result Lor asked for; nothing is preloaded.
export function withTouchHints<T extends Record<string, unknown>>(
  tools: T,
  scope: {
    workspaceId: string
    privateContainerChannelId: string | null
    threadRootId: string | null
  }
): T {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => {
      const original = (t as { execute?: AnyToolExecute }).execute
      if (
        typeof original !== "function" ||
        !isCatalogTool(name) ||
        !CATALOG_SPECS[name] ||
        READ_ONLY.get(name) !== true
      ) {
        return [name, t]
      }
      const execute: AnyToolExecute = async (input, options) => {
        const output = await original(input, options)
        if (!isRec(output)) return output
        const items = touchesForCall({
          toolName: name,
          input: isRec(input) ? input : {},
          output,
        }).flatMap((x) => (x && !("brainPath" in x) ? [x] : []))
        if (items.length === 0) return output
        const earlier = await sessionsTouching({
          workspaceId: scope.workspaceId,
          items,
          privateContainerChannelId: scope.privateContainerChannelId,
          excludeThreadRootId: scope.threadRootId,
          limit: HINTS_MAX,
        }).catch(() => [])
        return earlier.length > 0
          ? { ...output, earlierSessions: earlier }
          : output
      }
      return [name, { ...(t as object), execute }]
    })
  ) as T
}
