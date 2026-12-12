import type { BuiltinToolGroup, IntegrationProvider } from "@repo/db/schema"

export type ConnectorToolDescriptor = {
  name: string
  label: string
  description: string
  readOnlyHint: boolean
  defaultEnabled: boolean
}

// Upstream names verified against Better Stack's official MCP reference/examples.
type BetterstackToolDescriptor = ConnectorToolDescriptor & {
  upstreamName: string
}

const BETTERSTACK_CATALOG = [
  {
    name: "list_betterstack_applications",
    upstreamName: "applications",
    label: "List applications",
    description: "Discover error-tracking applications.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "list_betterstack_errors",
    upstreamName: "errors",
    label: "List errors",
    description: "List error groups, counts, and triage states.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "fetch_betterstack_error",
    upstreamName: "error",
    label: "Read error",
    description: "Inspect an error, call site, and occurrences.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "list_betterstack_sources",
    upstreamName: "sources",
    label: "List sources",
    description: "Discover telemetry sources.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "fetch_betterstack_source",
    upstreamName: "source",
    label: "Read source",
    description: "Inspect source collections and configuration.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "list_betterstack_source_fields",
    upstreamName: "source_fields",
    label: "List source fields",
    description: "Discover fields for log and span queries.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "get_betterstack_query_help",
    upstreamName: "query_help",
    label: "Read query guidance",
    description: "Get the source-specific logs and spans query syntax.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "get_betterstack_errors_query_help",
    upstreamName: "errors_query_help",
    label: "Read error query guidance",
    description: "Get the exception and error-pattern query syntax.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "plan_betterstack_query_windows",
    upstreamName: "query_windows",
    label: "Plan query windows",
    description: "Estimate scan size and split long-range queries.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "query_betterstack",
    upstreamName: "query",
    label: "Query telemetry",
    description:
      "Read logs, traces, metrics, or exceptions with ClickHouse SQL.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "list_betterstack_incidents",
    upstreamName: "incidents",
    label: "List incidents",
    description: "List uptime and monitoring incidents.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "fetch_betterstack_incident",
    upstreamName: "incident",
    label: "Read incident",
    description: "Inspect an incident and its cause.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "list_betterstack_monitors",
    upstreamName: "monitors",
    label: "List monitors",
    description: "List uptime monitors and current status.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "fetch_betterstack_monitor",
    upstreamName: "monitor",
    label: "Read monitor",
    description: "Inspect an uptime monitor.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  {
    name: "resolve_betterstack_incident",
    upstreamName: "resolve_incident",
    label: "Resolve incident",
    description: "Mark an incident as resolved; this can notify responders.",
    readOnlyHint: false,
    defaultEnabled: false,
  },
  {
    name: "update_betterstack_error_state",
    upstreamName: "update_error_state",
    label: "Update error state",
    description:
      "Resolve, ignore, or reopen an error and change its notification settings.",
    readOnlyHint: false,
    defaultEnabled: false,
  },
] as const satisfies readonly BetterstackToolDescriptor[]

export const BETTERSTACK_TOOLS: readonly BetterstackToolDescriptor[] =
  BETTERSTACK_CATALOG

// PostHog's hosted MCP server lists about 1,400 tools. Lor requests only these
// by name (`session: "tools"`), plus PostHog's single read-only `exec-read`
// tool (`session: "cli"`), which finds and calls any read-only PostHog tool on
// demand. Upstream names checked against PostHog's published tool definitions
// (services/mcp/schema) on 2026-12-03. reference/posthog-connector.md.
type PosthogToolDescriptor = ConnectorToolDescriptor & {
  upstreamName: string
  session: "tools" | "cli"
}

// Generic over the name so each stays a literal in ConnectorToolName.
const posthogRead = <N extends string>(
  name: N,
  upstreamName: string,
  label: string,
  description: string,
  defaultEnabled = true
) => ({
  name,
  upstreamName,
  session: "tools" as const,
  label,
  description,
  readOnlyHint: true,
  defaultEnabled,
})

// Writes start off: a manager turns each on per connection.
const posthogWrite = <N extends string>(
  name: N,
  upstreamName: string,
  label: string,
  description: string
) => ({
  name,
  upstreamName,
  session: "tools" as const,
  label,
  description,
  readOnlyHint: false,
  defaultEnabled: false,
})

const POSTHOG_CATALOG = [
  {
    name: "explore_posthog",
    upstreamName: "exec-read",
    session: "cli",
    label: "Read anything",
    description:
      "Find and call any read-only PostHog tool, across every product. Turn off to limit agents to the reads below.",
    readOnlyHint: true,
    defaultEnabled: true,
  },
  posthogRead(
    "query_posthog",
    "execute-sql",
    "Run SQL",
    "Query events, people, sessions and warehouse tables with SQL."
  ),
  posthogRead(
    "read_posthog_schema",
    "read-data-schema",
    "Read data schema",
    "Look up events, actions and properties before querying."
  ),
  posthogRead(
    "list_posthog_insights",
    "insights-list",
    "List insights",
    "Find saved insights."
  ),
  posthogRead(
    "fetch_posthog_insight",
    "insight-get",
    "Read insight",
    "Read a saved insight's definition."
  ),
  posthogRead(
    "run_posthog_insight",
    "insight-query",
    "Run insight",
    "Get a saved insight's current results."
  ),
  posthogRead(
    "list_posthog_dashboards",
    "dashboards-get-all",
    "List dashboards",
    "Find dashboards."
  ),
  posthogRead(
    "fetch_posthog_dashboard",
    "dashboard-get",
    "Read dashboard",
    "Read a dashboard and its tiles."
  ),
  posthogRead(
    "get_posthog_web_overview",
    "query-web-overview",
    "Web analytics overview",
    "Visitors, views, sessions and bounce rate for a period."
  ),
  posthogRead(
    "list_posthog_errors",
    "query-error-tracking-issues-list",
    "List errors",
    "List error tracking issues with counts and status."
  ),
  posthogRead(
    "fetch_posthog_error",
    "query-error-tracking-issue",
    "Read error",
    "Inspect one error issue and its stack trace."
  ),
  posthogRead(
    "list_posthog_error_events",
    "query-error-tracking-issue-events",
    "List error occurrences",
    "List the exceptions behind an error issue."
  ),
  posthogRead(
    "list_posthog_flags",
    "feature-flag-get-all",
    "List feature flags",
    "List feature flags and whether each is on."
  ),
  posthogRead(
    "fetch_posthog_flag",
    "feature-flag-get-definition",
    "Read feature flag",
    "Read a flag's release conditions and variants."
  ),
  posthogRead(
    "list_posthog_experiments",
    "experiment-list",
    "List experiments",
    "List A/B tests."
  ),
  posthogRead(
    "get_posthog_experiment_results",
    "experiment-results-get",
    "Read experiment results",
    "Get an experiment's metrics and significance."
  ),
  posthogRead(
    "list_posthog_recordings",
    "query-session-recordings-list",
    "List session recordings",
    "Find session replays by person, event or property."
  ),
  posthogRead(
    "fetch_posthog_recording",
    "session-recording-get",
    "Read session recording",
    "Read a session replay's details."
  ),
  posthogRead(
    "list_posthog_persons",
    "persons-list",
    "List people",
    "Find people by email, id or property."
  ),
  posthogRead(
    "fetch_posthog_person",
    "persons-retrieve",
    "Read person",
    "Read one person's properties."
  ),
  posthogRead(
    "list_posthog_surveys",
    "surveys-get-all",
    "List surveys",
    "Find surveys."
  ),
  posthogRead(
    "get_posthog_survey_stats",
    "survey-stats",
    "Read survey stats",
    "Get a survey's response counts and rates."
  ),
  posthogRead(
    "list_posthog_survey_responses",
    "surveys-responses-list",
    "List survey responses",
    "Read individual survey answers."
  ),
  // Off by default: each brings a long query reference into every turn, and
  // SQL, saved insights and Read anything reach the same data.
  posthogRead(
    "query_posthog_trends",
    "query-trends",
    "Query trends",
    "Run a typed trends query. Adds a long query reference to every turn.",
    false
  ),
  posthogRead(
    "query_posthog_funnel",
    "query-funnel",
    "Query funnel",
    "Run a typed funnel query. Adds a long query reference to every turn.",
    false
  ),
  posthogRead(
    "query_posthog_retention",
    "query-retention",
    "Query retention",
    "Run a typed retention query. Adds a long query reference to every turn.",
    false
  ),
  posthogRead(
    "query_posthog_logs",
    "query-logs",
    "Query logs",
    "Search logs. Adds a long query reference to every turn.",
    false
  ),
  posthogRead(
    "list_posthog_llm_traces",
    "query-llm-traces-list",
    "List LLM traces",
    "Find AI traces by cost, latency or error. Adds a long query reference to every turn.",
    false
  ),
  posthogWrite(
    "create_posthog_insight",
    "insight-create",
    "Create insight",
    "Save a query as an insight."
  ),
  posthogWrite(
    "create_posthog_dashboard",
    "dashboard-create",
    "Create dashboard",
    "Create a dashboard."
  ),
  posthogWrite(
    "create_posthog_annotation",
    "annotation-create",
    "Add annotation",
    "Mark a moment, such as a release, on charts."
  ),
  posthogWrite(
    "update_posthog_error",
    "error-tracking-issues-partial-update",
    "Update error",
    "Resolve, suppress or reopen an error issue."
  ),
  posthogWrite(
    "assign_posthog_error",
    "error-tracking-issues-assign-partial-update",
    "Assign error",
    "Assign an error issue to a person or role."
  ),
  posthogWrite(
    "create_posthog_flag",
    "create-feature-flag",
    "Create feature flag",
    "Create a feature flag."
  ),
  posthogWrite(
    "update_posthog_flag",
    "update-feature-flag",
    "Update feature flag",
    "Change a flag's conditions, variants or name; this can change what users see."
  ),
  posthogWrite(
    "enable_posthog_flag",
    "feature-flag-enable",
    "Enable feature flag",
    "Turn a flag on; this changes what users see."
  ),
  posthogWrite(
    "disable_posthog_flag",
    "feature-flag-disable",
    "Disable feature flag",
    "Turn a flag off; this changes what users see."
  ),
  posthogWrite(
    "set_posthog_flag_rollout",
    "feature-flag-set-release-condition-rollout",
    "Set flag rollout",
    "Change a release condition's rollout percentage; this changes what users see."
  ),
] as const satisfies readonly PosthogToolDescriptor[]

export const POSTHOG_TOOLS: readonly PosthogToolDescriptor[] = POSTHOG_CATALOG

// This catalog is reviewed by Lor; custom MCP hints remain provider declarations.
// Declared `as const` so tool names form a literal union (ConnectorToolName)
// that other exhaustive maps key on (touch specs, session-memory.md Step 5).
const CONNECTOR_TOOL_CATALOG = {
  github: [
    {
      name: "search_github",
      label: "Search GitHub",
      description: "Search pull requests and issues.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "fetch_github",
      label: "Read GitHub item",
      description: "Read a pull request or issue and discussion.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "clone_repo",
      label: "Clone repository",
      description: "Copy a repository into Lor's sandbox to read its code.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
  ],
  linear: [
    {
      name: "search_linear",
      label: "Search Linear",
      description: "Find issues by keyword.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "list_linear_issues",
      label: "List Linear issues",
      description: "List work by team, state, assignee, or project.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "fetch_linear",
      label: "Read Linear issue",
      description: "Read an issue and its comments.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "create_linear_issue",
      label: "Create issue",
      description: "Create a Linear issue.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "comment_linear",
      label: "Comment on issue",
      description: "Add a comment to an issue.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "update_linear_issue",
      label: "Update issue",
      description: "Change issue fields and workflow state.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
  ],
  datadog: [
    {
      name: "search_datadog_logs",
      label: "Search logs",
      description: "Search indexed Datadog logs.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "analyze_datadog_logs",
      label: "Analyze logs",
      description: "Count and aggregate Datadog logs.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
  ],
  attio: [
    {
      name: "search_attio",
      label: "Search CRM",
      description: "Search CRM records.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "fetch_attio_record",
      label: "Read CRM record",
      description: "Read record values and relationships.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "query_attio",
      label: "Query CRM",
      description: "Read schemas, records, and pipelines.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "fetch_attio_activity",
      label: "Read CRM activity",
      description: "Read notes, meetings, and transcripts.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "create_attio_record",
      label: "Create CRM record",
      description: "Create a person, company, deal, or custom record.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "update_attio_record",
      label: "Update CRM record",
      description: "Update selected fields on an existing record.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "create_attio_list_entry",
      label: "Add record to list",
      description: "Add an existing record to a list or pipeline.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "update_attio_list_entry",
      label: "Update list entry",
      description: "Update a pipeline stage or other list entry fields.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "create_attio_note",
      label: "Add note",
      description: "Add a note to a CRM record.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "create_attio_task",
      label: "Create task",
      description:
        "Create a task with linked records, assignees, and a deadline.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "update_attio_task",
      label: "Update task",
      description:
        "Complete or reopen a task, or update its deadline and assignments.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
  ],
  notion: [
    {
      name: "search_notion",
      label: "Search Notion",
      description: "Find selected pages and data sources.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "fetch_notion_page",
      label: "Read page",
      description: "Read page content, properties, and comments.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "query_notion_data_source",
      label: "Query database",
      description: "Read database schemas and rows.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "list_notion_users",
      label: "List people",
      description: "Resolve workspace people without email addresses.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "create_notion_page",
      label: "Create page",
      description: "Create a page or database entry under a selected parent.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "append_notion_content",
      label: "Append page content",
      description: "Add Markdown to the end of a page.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "edit_notion_content",
      label: "Edit page content",
      description:
        "Make targeted text replacements without rewriting the whole page.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "update_notion_properties",
      label: "Update page properties",
      description:
        "Update a page’s title, status, dates, people, or other editable fields.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
    {
      name: "add_notion_comment",
      label: "Add comment",
      description: "Comment on a page or reply to an existing discussion.",
      readOnlyHint: false,
      defaultEnabled: true,
    },
  ],
  cloudwatch: [
    {
      name: "list_cloudwatch_log_groups",
      label: "List log groups",
      description: "Discover CloudWatch log groups.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "search_cloudwatch_logs",
      label: "Search logs",
      description: "Run a Logs Insights query.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "list_cloudwatch_metrics",
      label: "List metrics",
      description: "Discover metric namespaces and dimensions.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "get_cloudwatch_metrics",
      label: "Read metrics",
      description: "Fetch metric datapoints.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
  ],
  betterstack: BETTERSTACK_CATALOG,
  granola: [
    {
      name: "search_granola_meetings",
      label: "Search meetings",
      description:
        "Find meetings by keyword, attendee, or date, in notes or what was said.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "get_granola_meeting",
      label: "Read meeting notes",
      description: "Read a meeting's notes, attendees, and calendar event.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "get_granola_transcript",
      label: "Read transcript",
      description: "Read what was said in a meeting.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
  ],
  circleback: [
    {
      name: "search_circleback_meetings",
      label: "Search meetings",
      description:
        "Find meetings by keyword in their names, notes and transcripts, or list recent ones.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "get_circleback_meeting",
      label: "Read meeting notes",
      description: "Read a meeting's notes, attendees and action items.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "get_circleback_transcript",
      label: "Read transcript",
      description: "Read what was said in a meeting.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "list_circleback_action_items",
      label: "List action items",
      description:
        "List action items from meetings, by who owns them and whether they're done.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
  ],
  railway: [
    {
      name: "list_railway_projects",
      label: "List projects",
      description: "List projects with their environments and services.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "list_railway_services",
      label: "List services",
      description: "List a project's services with their latest deployment.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "list_railway_deployments",
      label: "List deployments",
      description: "List recent deployments with status, commit and branch.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "get_railway_logs",
      label: "Read logs",
      description: "Read runtime, build, HTTP or environment logs.",
      readOnlyHint: true,
      defaultEnabled: true,
    },
    {
      name: "restart_railway_service",
      label: "Restart service",
      description: "Restart a deployment in place, without rebuilding.",
      readOnlyHint: false,
      defaultEnabled: false,
    },
    {
      name: "redeploy_railway_service",
      label: "Redeploy service",
      description: "Redeploy a service's latest deployment.",
      readOnlyHint: false,
      defaultEnabled: false,
    },
    {
      name: "rollback_railway_deployment",
      label: "Roll back deployment",
      description: "Roll a service back to an earlier deployment.",
      readOnlyHint: false,
      defaultEnabled: false,
    },
  ],
  posthog: POSTHOG_CATALOG,
  webhook: [],
} as const satisfies Record<
  IntegrationProvider,
  readonly ConnectorToolDescriptor[]
>

export const CONNECTOR_TOOLS: Record<
  IntegrationProvider,
  readonly ConnectorToolDescriptor[]
> = CONNECTOR_TOOL_CATALOG

export type ConnectorToolName =
  (typeof CONNECTOR_TOOL_CATALOG)[IntegrationProvider][number]["name"]

export function recommendedConnectorTools(
  provider: IntegrationProvider
): string[] {
  return CONNECTOR_TOOLS[provider]
    .filter((tool) => tool.defaultEnabled)
    .map((tool) => tool.name)
}

export function enabledConnectorTools(
  provider: IntegrationProvider,
  saved: readonly string[]
): string[] {
  const names = new Set(saved)
  return CONNECTOR_TOOLS[provider]
    .filter((tool) => names.has(tool.name))
    .map((tool) => tool.name)
}

export const STANDALONE_TOOLS = [
  {
    name: "search_web",
    group: "web",
    label: "Search web",
    description: "Search the public web.",
    readOnlyHint: true,
  },
  {
    name: "fetch_web",
    group: "web",
    label: "Read web page",
    description: "Read a public web page.",
    readOnlyHint: true,
  },
  // Pi's sandbox tools (public names; find is exposed as glob) and share_file.
  // Not workspace approval targets: the sandbox permission mode governs them
  // (reference/planned/pi-harness-runbook.md §4.6).
  {
    name: "bash",
    group: "sandbox",
    label: "Run commands",
    description: "Run shell commands in the session's sandbox.",
    readOnlyHint: false,
  },
  {
    name: "read",
    group: "sandbox",
    label: "Read files",
    description: "Read files in the sandbox.",
    readOnlyHint: true,
  },
  {
    name: "write",
    group: "sandbox",
    label: "Write files",
    description: "Create or replace files in the sandbox.",
    readOnlyHint: false,
  },
  {
    name: "edit",
    group: "sandbox",
    label: "Edit files",
    description: "Change part of a file in the sandbox.",
    readOnlyHint: false,
  },
  {
    name: "grep",
    group: "sandbox",
    label: "Search files",
    description: "Search file contents in the sandbox.",
    readOnlyHint: true,
  },
  {
    name: "glob",
    group: "sandbox",
    label: "Find files",
    description: "Find files by name in the sandbox.",
    readOnlyHint: true,
  },
  {
    name: "ls",
    group: "sandbox",
    label: "List folders",
    description: "List folders in the sandbox.",
    readOnlyHint: true,
  },
  {
    name: "share_file",
    group: "sandbox",
    label: "Share files",
    description: "Publish a sandbox file to the session's Files panel.",
    readOnlyHint: false,
  },
  // An agent's own computer (reference/agent-computer.md). Unlike the
  // session sandbox's tools they are workspace approval targets.
  {
    name: "use_computer",
    group: "computer",
    label: "Run commands on its computer",
    description:
      "Run shell commands on the agent's own computer: install things, run scripts, make files.",
    readOnlyHint: false,
  },
  {
    name: "computer_action",
    group: "computer",
    label: "Use its computer's screen",
    description:
      "Use websites and desktop apps on the agent's own computer, with the logins people gave it.",
    readOnlyHint: false,
  },
] as const satisfies readonly {
  name: string
  group: BuiltinToolGroup
  label: string
  description: string
  readOnlyHint: boolean
}[]

export type StandaloneToolName = (typeof STANDALONE_TOOLS)[number]["name"]

export const BUILTIN_GROUPS: Record<
  BuiltinToolGroup,
  { label: string; description: string }
> = {
  web: { label: "Web", description: "Search the web and read public pages." },
  // No tools since create_artifacts was removed (2026-10-21); the key stays
  // so saved profiles keep parsing. Groups without tools are not listed.
  artifacts: {
    label: "Artifacts",
    description: "Create documents, data and code files in a sandbox.",
  },
  sandbox: {
    label: "Sandbox",
    description:
      "A private computer for each session: run code, work with files and share them.",
  },
  computer: {
    label: "Computer",
    description:
      "A computer of the agent's own: it installs what it needs and uses websites and apps with its own logins. Its running time uses credits. On unless you turn it off.",
  },
}

type BuiltinTool = {
  name: string
  label: string
  description: string
  readOnlyHint: boolean
  provider: IntegrationProvider | null
}

// An agent's own Loop tools (reference/agents-and-chats.md, decision 46):
// every agent has them and they need no approval, unless the workspace puts
// them behind an approval gate. They are in no profile tool group, so they
// are listed here only as gate targets.
export const AGENT_LOOP_GATE_GROUP = {
  key: "loops",
  label: "Loops",
} as const

export const AGENT_LOOP_GATE_TOOLS = [
  {
    name: "create_loop",
    label: "Set up a Loop",
    description:
      "An agent sets up a Loop of its own: work it does on a schedule.",
    readOnlyHint: false,
  },
  {
    name: "update_loop",
    label: "Change a Loop",
    description: "An agent changes, pauses or resumes one of its own Loops.",
    readOnlyHint: false,
  },
] as const

// An agent's own listeners (decision 60): free unless the workspace gates
// them, like its Loops.
export const AGENT_LISTENER_GATE_GROUP = {
  key: "listeners",
  label: "Listeners",
} as const
export const AGENT_LISTENER_GATE_TOOLS = [
  {
    name: "create_listener",
    label: "Start hearing an event",
    description:
      "An agent starts hearing an event from a connected service, which then wakes it.",
    readOnlyHint: false,
  },
  {
    name: "update_listener",
    label: "Change a listener",
    description: "An agent changes, pauses or resumes one of its listeners.",
    readOnlyHint: false,
  },
  {
    name: "remove_listener",
    label: "Remove a listener",
    description: "An agent stops hearing an event.",
    readOnlyHint: false,
  },
] as const

// GitHub done by an agent (LOR-201): a code session's push, pull request and
// merge, and comments, as a person who opted in or as Lor's own app. The person's
// switch (Settings → Linked accounts) or the workspace's (the GitHub
// connector) is what allows them; they are in no profile tool group, so they
// are listed here only as gate targets for a workspace that also wants an
// approval each time.
export const AGENT_GITHUB_GATE_GROUP = {
  key: "github-as-person",
  label: "GitHub, as a person or as Lor",
} as const

export const AGENT_GITHUB_GATE_TOOLS = [
  {
    name: "push_changes",
    label: "Commit and push",
    description:
      "An agent commits a code session's changes and pushes its branch, as a person who allowed it or as Lor's GitHub app.",
    readOnlyHint: false,
  },
  {
    name: "open_pull_request",
    label: "Open a pull request",
    description:
      "An agent opens the pull request from a code session's branch, as a person who allowed it or as Lor's GitHub app.",
    readOnlyHint: false,
  },
  {
    name: "merge_pull_request",
    label: "Merge a pull request",
    description:
      "An agent merges a code session's pull request once GitHub shows its required checks and reviews passed, as a person who allowed it or as Lor's GitHub app.",
    readOnlyHint: false,
  },
  {
    name: "comment_github",
    label: "Comment on GitHub",
    description:
      "An agent comments on a pull request or issue, as a person who allowed it or as Lor's GitHub app.",
    readOnlyHint: false,
  },
] as const

const BUILTIN_TOOLS_BY_NAME: ReadonlyMap<string, BuiltinTool> = new Map<
  string,
  BuiltinTool
>([
  ...Object.entries(CONNECTOR_TOOLS).flatMap(([provider, tools]) =>
    tools.map((tool): [string, BuiltinTool] => [
      tool.name,
      { ...tool, provider: provider as IntegrationProvider },
    ])
  ),
  ...STANDALONE_TOOLS.filter((tool) => tool.group !== "sandbox").map(
    (tool): [string, BuiltinTool] => [tool.name, { ...tool, provider: null }]
  ),
  ...[
    ...AGENT_LOOP_GATE_TOOLS,
    ...AGENT_LISTENER_GATE_TOOLS,
    ...AGENT_GITHUB_GATE_TOOLS,
  ].map((tool): [string, BuiltinTool] => [
    tool.name,
    { ...tool, provider: null },
  ]),
])

// Every connector catalog tool name: profile selection filters these, and
// custom tools may not reuse them.
export const CONNECTOR_TOOL_NAMES: ReadonlySet<string> = new Set(
  Object.values(CONNECTOR_TOOLS).flatMap((tools) =>
    tools.map((tool) => tool.name)
  )
)

export function builtinApprovalTool(name: string): BuiltinTool | null {
  return BUILTIN_TOOLS_BY_NAME.get(name) ?? null
}
