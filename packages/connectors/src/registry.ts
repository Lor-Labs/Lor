import type { IntegrationProvider } from "@repo/db/schema"
import type {
  ConnectorDescriptor,
  ConnectorEventDescriptor,
  ConnectorEventKey,
} from "./types"

// Exhaustive over integrationProviderEnum — adding a provider value without a
// descriptor here is a compile error.
export const CONNECTORS: Record<IntegrationProvider, ConnectorDescriptor> = {
  github: {
    id: "github",
    label: "GitHub",
    description:
      "Search pull requests and issues, analyze connected repositories, and propose changes as draft pull requests.",
    authType: "github-app",
    envKeys: [
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_SLUG",
      "GITHUB_WEBHOOK_SECRET",
    ],
  },
  linear: {
    id: "linear",
    label: "Linear",
    description:
      "Search issues and projects, and create, update, or comment on issues.",
    authType: "oauth",
    envKeys: [
      "LINEAR_CLIENT_ID",
      "LINEAR_CLIENT_SECRET",
      "LINEAR_WEBHOOK_SECRET",
      "INTEGRATION_ENCRYPTION_KEY",
    ],
  },
  datadog: {
    id: "datadog",
    label: "Datadog",
    description: "Search and analyze logs from your Datadog account.",
    authType: "api-key",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
  },
  attio: {
    id: "attio",
    label: "Attio",
    description: "Search and update CRM records, pipelines, notes, and tasks.",
    authType: "oauth",
    envKeys: [
      "ATTIO_CLIENT_ID",
      "ATTIO_CLIENT_SECRET",
      "INTEGRATION_ENCRYPTION_KEY",
    ],
  },
  notion: {
    id: "notion",
    label: "Notion",
    description:
      "Search selected pages and databases, with optional page editing and comments.",
    authType: "oauth",
    envKeys: [
      "NOTION_CLIENT_ID",
      "NOTION_CLIENT_SECRET",
      "INTEGRATION_ENCRYPTION_KEY",
    ],
  },
  cloudwatch: {
    id: "cloudwatch",
    label: "CloudWatch",
    description: "Query logs and metrics from your AWS account.",
    authType: "api-key",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
  },
  // An API token; tools come from Better Stack's hosted MCP server, and its
  // incident webhook is registered at connect time when the token may write.
  // reference/connector-tools.md.
  betterstack: {
    id: "betterstack",
    label: "Better Stack",
    description:
      "Investigate errors, logs, and incidents, and hear when an incident starts, is acknowledged or is resolved. Enable state changes when your team needs them.",
    authType: "api-key",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
  },
  // A Granola workspace API key (Business or Enterprise); its webhook is
  // registered at connect time. reference/granola-connector.md.
  granola: {
    id: "granola",
    label: "Granola",
    description:
      "Search meeting notes and transcripts, and hear about new meetings as they are written up.",
    authType: "api-key",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
  },
  // A read-only Circleback API key; its webhook is set up by hand in a
  // Circleback automation. reference/circleback-connector.md.
  circleback: {
    id: "circleback",
    label: "Circleback",
    description:
      "Search meeting notes, transcripts and action items, and hear about new meetings from a Circleback automation.",
    authType: "api-key",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
  },
  // Login with Railway (OAuth + OIDC); project webhooks are registered from
  // the connector page. reference/railway-connector.md.
  railway: {
    id: "railway",
    label: "Railway",
    description:
      "Read services, deployments and logs, restart or roll back deployments, and hear when one crashes or fails.",
    authType: "oauth",
    envKeys: [
      "RAILWAY_OAUTH_CLIENT_ID",
      "RAILWAY_OAUTH_CLIENT_SECRET",
      "INTEGRATION_ENCRYPTION_KEY",
    ],
  },
  // Sign in with PostHog (OAuth, self-registered client, one project per
  // connection); tools come from PostHog's hosted MCP server and alerts
  // arrive over a webhook destination. reference/posthog-connector.md.
  posthog: {
    id: "posthog",
    label: "PostHog",
    description:
      "Query product analytics, errors, flags, experiments, replays and surveys, optionally change flags and insights, and hear when an error or alert fires.",
    authType: "oauth",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
  },
  // BYO inbound webhooks (reference/automation-primitives.md §3): each webhook
  // a user creates in channel settings is one connection row under this
  // provider + a channel-anchored trigger. Never listed on the connect page.
  webhook: {
    id: "webhook",
    label: "Webhooks",
    description: "Send data into a channel from any app or service.",
    authType: "token",
    envKeys: ["INTEGRATION_ENCRYPTION_KEY"],
    internal: true,
  },
}

// Datadog is multi-region: the API/MCP hosts derive from the site. Validated at
// the connect endpoint and stored on the connection's `site` column. GovCloud
// sites (ddog-gov.com) are deliberately absent — Datadog's MCP server, which
// backs this connector's tools, doesn't support them.
export const DATADOG_SITES = [
  "datadoghq.com",
  "datadoghq.eu",
  "us3.datadoghq.com",
  "us5.datadoghq.com",
  "ap1.datadoghq.com",
  "ap2.datadoghq.com",
] as const

export type DatadogSite = (typeof DATADOG_SITES)[number]

// CloudWatch is region-scoped: one connection queries one region's logs and
// metrics (stored on the connection's `site` column, like the Datadog site).
// Commercial partitions only — GovCloud and China use different endpoints and
// credentials.
export const AWS_REGIONS = [
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
  "ca-central-1",
  "ca-west-1",
  "mx-central-1",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "eu-central-1",
  "eu-central-2",
  "eu-north-1",
  "eu-south-1",
  "eu-south-2",
  "il-central-1",
  "ap-east-1",
  "ap-east-2",
  "ap-south-1",
  "ap-south-2",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-southeast-3",
  "ap-southeast-4",
  "ap-southeast-5",
  "ap-southeast-7",
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-northeast-3",
  "af-south-1",
  "me-south-1",
  "me-central-1",
  "sa-east-1",
] as const

export type AwsRegion = (typeof AWS_REGIONS)[number]

// Exhaustive over integrationProviderEnum — a new provider must declare its
// notifiable events (empty is fine; Datadog is live-query only).
export const CONNECTOR_EVENTS: Record<
  IntegrationProvider,
  readonly ConnectorEventDescriptor[]
> = {
  github: [
    { key: "pr_opened", label: "Pull request opened" },
    { key: "pr_merged", label: "Pull request merged" },
    { key: "pr_reviewed", label: "Pull request reviewed" },
    { key: "pr_checks_failed", label: "Checks failed on a pull request" },
    { key: "comment_added", label: "Comment on a pull request or issue" },
    { key: "issue_opened", label: "Issue opened" },
    { key: "issue_closed", label: "Issue closed" },
    { key: "release_published", label: "Release published" },
  ],
  linear: [
    { key: "issue_created", label: "Issue created" },
    { key: "issue_completed", label: "Issue completed" },
  ],
  datadog: [],
  attio: [
    { key: "call_recording_ready", label: "Call recording ready" },
    { key: "note_created", label: "Note created" },
    { key: "list_entry_created", label: "Record added to a list" },
  ],
  notion: [],
  cloudwatch: [],
  betterstack: [
    { key: "incident_started", label: "Incident started" },
    { key: "incident_acknowledged", label: "Incident acknowledged" },
    { key: "incident_resolved", label: "Incident resolved" },
  ],
  granola: [{ key: "meeting_ready", label: "Meeting notes ready" }],
  circleback: [{ key: "meeting_ready", label: "Meeting notes ready" }],
  railway: [
    { key: "deployment_crashed", label: "Deployment crashed" },
    { key: "deployment_failed", label: "Deployment failed" },
    { key: "resource_alert", label: "Resource alert" },
  ],
  posthog: [
    { key: "error_issue_created", label: "New error" },
    { key: "error_issue_reopened", label: "Error reopened" },
    { key: "error_issue_spiking", label: "Error spiking" },
    { key: "insight_alert_fired", label: "Insight alert fired" },
  ],
  webhook: [{ key: "data_received", label: "Data received" }],
}

export function isConnectorEvent(
  provider: IntegrationProvider,
  key: string
): key is ConnectorEventKey {
  return CONNECTOR_EVENTS[provider].some((e) => e.key === key)
}

// Internal connectors (webhook) are excluded: they aren't user-connectable
// from the integrations page.
export const CONNECTOR_LIST: ConnectorDescriptor[] = Object.values(
  CONNECTORS
).filter((connector) => !connector.internal)
