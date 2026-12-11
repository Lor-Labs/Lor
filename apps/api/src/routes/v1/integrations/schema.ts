import { z } from "@hono/zod-openapi"
import { AWS_REGIONS, DATADOG_SITES } from "@repo/connectors"
import { integrationProviderEnum } from "@repo/db/schema"
import { parseGithubInstallationId } from "@repo/utils/github"
import { actCodeSchema, actSessionModeSchema } from "@/lib/act-target"

export const integrationsWorkspaceParamsSchema = z.object({
  workspaceSlug: z.string().openapi({
    param: { name: "workspaceSlug", in: "path", required: true },
  }),
})

export const connectionIdParamsSchema =
  integrationsWorkspaceParamsSchema.extend({
    connectionId: z
      .string()
      .uuid()
      .openapi({ param: { name: "connectionId", in: "path", required: true } }),
  })

// One listener of a connector event (reference/agents-and-chats.md, decisions
// 40 and 42): an agent that hears the event, anchored to the chat it reports
// in.
export const listenerSchema = z.object({
  id: z.string().uuid(),
  // The chat the listening agent reports in.
  channelId: z.string(),
  // The agent that listens (the chat's first agent when none was picked);
  // null when its chat has no agent.
  agentId: z.string().nullable(),
  // A plain-language condition checked before the agent is woken.
  filter: z.string().nullable(),
  post: z.boolean(),
  // Whether the posted event pings the people in the chat.
  notify: z.boolean(),
  // Null = the agent is not woken.
  actInstructions: z.string().nullable(),
  actSessionMode: actSessionModeSchema,
  actCode: actCodeSchema,
  // Act rate shape (reference/automation-primitives.md §5).
  actWindowSeconds: z.number(),
  // Newest Act run on this listener + the handoff note it left for the next
  // run. Read-only; null = never run.
  lastAct: z
    .object({
      note: z.string().nullable(),
      state: z.string(),
      stopReason: z.string().nullable(),
      at: z.string(),
    })
    .nullable(),
})

// One row per integration provider: whether this workspace has it connected,
// and how to connect it.
// A repository the connected installation can access. Repo access is managed
// on GitHub (the App install picker).
export const integrationRepoSchema = z.object({
  fullName: z.string(),
  private: z.boolean(),
  defaultBranch: z.string(),
})

export const integrationStatusSchema = z.object({
  id: z.enum(integrationProviderEnum.enumValues), // provider id, e.g. "github"
  name: z.string(), // display name, e.g. "GitHub"
  description: z.string(),
  tools: z.array(
    z.object({
      name: z.string(),
      label: z.string(),
      description: z.string(),
      readOnlyHint: z.boolean(),
      defaultEnabled: z.boolean(),
    })
  ),
  enabledTools: z.array(z.string()),
  // GitHub: agents may push, open and merge pull requests and comment as Lor's
  // app when no person's account is used (LOR-201).
  agentAccess: z.boolean(),
  connected: z.boolean(),
  accountLogin: z.string().nullable(),
  connectionId: z.string().nullable(),
  // Mirrors ConnectorAuthType — api-key connectors connect via an in-app form
  // instead of a redirect; `token` (BYO webhooks) never appears here but keeps
  // the enum aligned with the registry type.
  authType: z.enum(["github-app", "oauth", "api-key", "token"]),
  // connector:manage: connecting, disconnecting and configuring connectors is
  // admin-only, though every member may use the granted tools.
  canManage: z.boolean(),
  // Whether the server is configured to accept a connection right now.
  available: z.boolean(),
  connectUrl: z.string().nullable(), // null when the provider isn't configured
  // Accessible repos + the GitHub management URL; null when not connected or
  // the installation can't be enumerated (App not configured). `repos` may be
  // capped for payload size — use `repoCount` for the true total.
  repos: z.array(integrationRepoSchema).nullable(),
  repoCount: z.number().nullable(),
  manageUrl: z.string().nullable(),
  // The provider's event kinds (from the connector registry), each with who
  // listens to it; nobody listening = the event is off.
  events: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      listeners: z.array(listenerSchema),
    })
  ),
  // A webhook people set up by hand at the provider (Circleback): the URL to
  // paste there, whether its signing secret is saved, and the last delivery.
  // Null for other connectors, when not connected, or without connector:manage.
  inboundWebhook: z
    .object({
      url: z.string(),
      secretSet: z.boolean(),
      receivedAt: z.string().nullable(),
    })
    .nullable(),
  // Why this connection hears no events (PostHog or Better Stack without its
  // webhook), or null. Listeners can still be set up; they stay quiet until it
  // is fixed.
  eventsNote: z.string().nullable(),
})

export const listIntegrationsResponseSchema = z.object({
  providers: z.array(integrationStatusSchema),
})

export const startGithubConnectResponseSchema = z.object({
  url: z.string(),
  // "account": the person links their own GitHub account first.
  step: z.enum(["account", "install"]),
})

export const completeGithubSetupRequestSchema = z.object({
  // GitHub App installation ids are numeric; reject anything else up front.
  installationId: z
    .string()
    .max(16)
    .refine(
      (value) => parseGithubInstallationId(value) !== null,
      "Invalid GitHub installation ID"
    ),
  // The signed state from the install URL. GitHub's configure-page redirect
  // can omit it; the server then uses the recorded connect intent.
  state: z.string().min(1).optional(),
})

export const completeGithubSetupResponseSchema = z.object({
  success: z.literal(true),
  workspaceSlug: z.string(),
  accountLogin: z.string().nullable(),
})

export const connectLinearRequestSchema = z.object({
  // The OAuth authorization code from Linear's callback.
  code: z.string().min(1),
  // The signed `state` Linear echoed back, verified server-side (CSRF).
  state: z.string().min(1),
})

export const connectLinearResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
})

export const connectAttioRequestSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
})

export const connectAttioResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
})

export const connectNotionRequestSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
})

export const connectNotionResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
})

export const connectDatadogRequestSchema = z.object({
  site: z.enum(DATADOG_SITES),
  apiKey: z.string().min(1),
  // A scoped application key with logs read access, ideally from a service account.
  appKey: z.string().min(1),
})

export const connectDatadogResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
})

export const connectCloudwatchRequestSchema = z.object({
  region: z.enum(AWS_REGIONS),
  accessKeyId: z.string().min(1),
  // The secret for a read-only IAM user (logs + cloudwatch read), ideally
  // scoped to just DescribeLogGroups/StartQuery/GetQueryResults/GetMetricData.
  secretAccessKey: z.string().min(1),
})

export const connectCloudwatchResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
})

// The fields of a listener a person can set. All optional on an update:
// absent keeps the saved value.
const listenerFieldsSchema = z.object({
  // The chat the agent reports in, and where the event is posted.
  channelId: z.string().uuid(),
  // Null or empty clears it.
  filter: z.string().trim().max(500).nullable(),
  post: z.boolean(),
  notify: z.boolean(),
  // Instructions for the agent; null = the agent is not woken.
  actInstructions: z.string().trim().max(4000).nullable(),
  actSessionMode: actSessionModeSchema,
  // Null = chat sessions.
  actCode: actCodeSchema,
  actWindowSeconds: z.number().int().min(0).max(3600),
})

export const createListenerRequestSchema = listenerFieldsSchema
  .partial()
  .required({ channelId: true })
  .extend({
    // One of the provider's event keys from the connector registry.
    event: z.string().min(1),
    // The agent that listens; it must be in the chat. Null: nobody is
    // named, and the event is only posted.
    agentId: z.string().uuid().nullable(),
  })

export const createListenerResponseSchema = z.object({
  success: z.literal(true),
  id: z.string().uuid(),
})

export const updateListenerRequestSchema = listenerFieldsSchema.partial()

export const listenerParamsSchema = connectionIdParamsSchema.extend({
  listenerId: z
    .string()
    .uuid()
    .openapi({ param: { name: "listenerId", in: "path", required: true } }),
})

export const integrationOkResponseSchema = z.object({
  success: z.literal(true),
})

// Which agent fits each of a connector's events that nobody listens to yet,
// and the chat it would report in.
export const listenerSuggestionsResponseSchema = z.object({
  suggestions: z.array(
    z.object({
      event: z.string(),
      agentId: z.string().uuid(),
      channelId: z.string().uuid(),
    })
  ),
})

// What arrived for a listener and what became of it, newest first.
export const listenerActivityResponseSchema = z.object({
  deliveries: z.array(
    z.object({
      id: z.string().uuid(),
      at: z.string(),
      // "wake", "wait", "filtered", "off", "error", …
      outcome: z.string().nullable(),
      posted: z.boolean(),
      subject: z.string().nullable(),
    })
  ),
})

export const disconnectResponseSchema = z.object({
  success: z.literal(true),
  // Something the provider didn't clean up (Railway webhooks), for a toast.
  warning: z.string().optional(),
})

export const updateIntegrationToolsRequestSchema = z.object({
  enabledTools: z.array(z.string().trim().min(1).max(128)).max(200),
})

export const updateIntegrationAgentAccessRequestSchema = z.object({
  enabled: z.boolean(),
})

export const connectBetterstackRequestSchema = z.object({
  apiToken: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine(
      (value) => !/\s/.test(value),
      "API tokens cannot contain whitespace"
    ),
})

export const connectBetterstackResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
  // False when Lor's incident webhook isn't set up in Better Stack; `warning`
  // says why (absent in local development, where it can't be reached).
  events: z.boolean(),
  warning: z.string().optional(),
})

export const connectGranolaRequestSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine((value) => !/\s/.test(value), "API keys cannot contain whitespace"),
})

export const connectGranolaResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
  // False in local development, where Granola can't reach the API.
  events: z.boolean(),
})

export const connectCirclebackRequestSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine((value) => !/\s/.test(value), "API keys cannot contain whitespace"),
})

export const connectCirclebackResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
})

export const setCirclebackWebhookSecretRequestSchema = z.object({
  secret: z
    .string()
    .trim()
    .min(8)
    .max(512)
    .refine((value) => !/\s/.test(value), "Secrets cannot contain whitespace"),
})

export const setCirclebackWebhookSecretResponseSchema = z.object({
  success: z.literal(true),
})

export const connectRailwayRequestSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
})

export const connectRailwayResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
  // Project webhooks Railway didn't confirm removing.
  warning: z.string().optional(),
})

export const startPosthogConnectResponseSchema = z.object({
  url: z.string(),
})

export const connectPosthogRequestSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
})

export const connectPosthogResponseSchema = z.object({
  success: z.literal(true),
  accountLogin: z.string().nullable(),
  // False when Lor's alert webhook isn't set up in PostHog; `warning` says why.
  events: z.boolean(),
  warning: z.string().optional(),
})

export const railwayProjectParamsSchema =
  integrationsWorkspaceParamsSchema.extend({
    projectId: z
      .string()
      .min(1)
      .max(100)
      .openapi({ param: { name: "projectId", in: "path", required: true } }),
  })

// Lor's webhook on one Railway project. `manual`: set up by hand in Railway
// (no rule Lor registered). `removing`: turned off, Railway hasn't confirmed.
export const railwayProjectWebhookSchema = z.object({
  includePreview: z.boolean(),
  manual: z.boolean(),
  removing: z.boolean(),
})

export const setRailwayProjectWebhookResponseSchema = z.object({
  success: z.literal(true),
  webhook: railwayProjectWebhookSchema.nullable(),
  warning: z.string().optional(),
})

// The Railway projects a connection reaches, each with Lor's webhook on it
// (reference/railway-connector.md). `autoRegister` is false when Railway can't
// reach this server (no public HTTPS API URL): the manual setup is shown.
export const railwayProjectsResponseSchema = z.object({
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      workspaceName: z.string(),
      webhook: railwayProjectWebhookSchema.nullable(),
    })
  ),
  // Some projects may be missing (a paging bound, or one of Railway's two
  // project lists failed).
  truncated: z.boolean(),
  // Set when Railway couldn't list the projects (expired authorization).
  error: z.string().nullable(),
  webhook: z.object({
    url: z.string(),
    headerName: z.string(),
    autoRegister: z.boolean(),
    receivedAt: z.string().nullable(),
  }),
})

export const railwayConnectionQuerySchema = z.object({ connectionId: z.uuid() })

export const setRailwayProjectWebhookRequestSchema = z.object({
  connectionId: z.uuid(),
  enabled: z.boolean(),
  includePreview: z.boolean().default(false),
  // Track the project for a webhook the manager made in Railway by hand,
  // without Lor creating one (when Railway refused Lor's).
  manual: z.boolean().default(false),
})

export const railwayWebhookSecretResponseSchema = z.object({
  headerName: z.string(),
  secret: z.string(),
})
