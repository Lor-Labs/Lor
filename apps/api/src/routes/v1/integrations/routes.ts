import { createRoute } from "@hono/zod-openapi"
import * as HttpStatusCodes from "@/lib/helpers/http/status-codes"
import jsonContent from "@/lib/helpers/openapi/json-content"
import {
  badRequestSchema,
  conflictSchema,
  forbiddenSchema,
  internalServerErrorSchema,
  notFoundSchema,
  unauthorizedSchema,
  validationErrorSchema,
} from "@/lib/helpers/openapi/schemas"
import { sessionAuthMiddleware } from "@/middleware/session-auth"
import { workspaceAuthMiddleware } from "@/middleware/workspace-auth"
import {
  completeGithubSetupRequestSchema,
  completeGithubSetupResponseSchema,
  connectAttioRequestSchema,
  connectAttioResponseSchema,
  connectBetterstackRequestSchema,
  connectBetterstackResponseSchema,
  connectCirclebackRequestSchema,
  connectCirclebackResponseSchema,
  connectCloudwatchRequestSchema,
  connectCloudwatchResponseSchema,
  connectDatadogRequestSchema,
  connectDatadogResponseSchema,
  connectGranolaRequestSchema,
  connectGranolaResponseSchema,
  connectionIdParamsSchema,
  connectLinearRequestSchema,
  connectLinearResponseSchema,
  connectNotionRequestSchema,
  connectNotionResponseSchema,
  connectPosthogRequestSchema,
  connectPosthogResponseSchema,
  connectRailwayRequestSchema,
  connectRailwayResponseSchema,
  createListenerRequestSchema,
  createListenerResponseSchema,
  disconnectResponseSchema,
  integrationOkResponseSchema,
  integrationsWorkspaceParamsSchema,
  listenerActivityResponseSchema,
  listenerParamsSchema,
  listenerSuggestionsResponseSchema,
  listIntegrationsResponseSchema,
  railwayConnectionQuerySchema,
  railwayProjectParamsSchema,
  railwayProjectsResponseSchema,
  railwayWebhookSecretResponseSchema,
  setCirclebackWebhookSecretRequestSchema,
  setCirclebackWebhookSecretResponseSchema,
  setRailwayProjectWebhookRequestSchema,
  setRailwayProjectWebhookResponseSchema,
  startGithubConnectResponseSchema,
  startPosthogConnectResponseSchema,
  updateIntegrationAgentAccessRequestSchema,
  updateIntegrationToolsRequestSchema,
  updateListenerRequestSchema,
} from "@/routes/v1/integrations/schema"

export const listIntegrations = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations",
  method: "get",
  summary: "List a workspace's integrations",
  description: "Returns each provider's connection status + connect link.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: integrationsWorkspaceParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listIntegrationsResponseSchema,
      description: "Integration statuses",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const startGithubConnect = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/github/connect-url",
  method: "post",
  summary: "Start connecting GitHub",
  description:
    "Records which workspace the caller is connecting and returns the GitHub App install URL with a signed state.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: startGithubConnectResponseSchema,
      description: "Install URL",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const completeGithubSetup = createRoute({
  path: "/integrations/github/setup",
  method: "post",
  summary: "Link a GitHub App installation after install",
  description:
    "Called by the GitHub Setup URL page. The workspace comes from the signed state, else from the caller's recorded connect intent.",
  tags: ["Integrations"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    body: jsonContent({
      schema: completeGithubSetupRequestSchema,
      description: "The installation id and the returned state",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: completeGithubSetupResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
  },
})

export const connectLinear = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/linear/connect",
  method: "post",
  summary: "Link a Linear workspace to a workspace",
  description:
    "Called by the OAuth callback with the authorization code; exchanges it for tokens.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectLinearRequestSchema,
      description: "The Linear OAuth authorization code",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectLinearResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const connectDatadog = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/datadog/connect",
  method: "post",
  summary: "Link a Datadog account to a workspace",
  description:
    "Verifies the pasted API + application keys against the selected site, then stores them encrypted.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectDatadogRequestSchema,
      description: "The Datadog site + API/application keys",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectDatadogResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const connectCloudwatch = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/cloudwatch/connect",
  method: "post",
  summary: "Link an AWS CloudWatch account to a workspace",
  description:
    "Verifies the pasted access key against the selected region (STS identity + logs read), then stores it encrypted.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectCloudwatchRequestSchema,
      description: "The AWS region + access key pair",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectCloudwatchResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const connectAttio = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/attio/connect",
  method: "post",
  summary: "Link an Attio workspace to a workspace",
  description:
    "Exchanges an Attio OAuth authorization code and stores the workspace-scoped token encrypted. Available read/write tools are selected separately.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectAttioRequestSchema,
      description: "The Attio OAuth authorization code",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectAttioResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const connectNotion = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/notion/connect",
  method: "post",
  summary: "Link a Notion authorization to a workspace",
  description:
    "Exchanges a Notion OAuth code and stores the org-shared, page-picker-scoped token pair encrypted. Available tools are selected separately. Requires a Lor workspace admin.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectNotionRequestSchema,
      description: "The Notion OAuth authorization code and signed state",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectNotionResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const createListener = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/listeners",
  method: "post",
  summary: "Add a listener to a connector event",
  description:
    "An agent starts listening to one of the connector's events and reports in a chat it is in. Several agents can listen to the same event, each once.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: connectionIdParamsSchema,
    body: jsonContent({
      schema: createListenerRequestSchema,
      description: "The event, the agent and the chat it reports in",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: createListenerResponseSchema,
      description: "Added",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const updateListener = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/listeners/{listenerId}",
  method: "patch",
  summary: "Update a listener",
  description: "Changes the fields sent; the rest stay as saved.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: listenerParamsSchema,
    body: jsonContent({
      schema: updateListenerRequestSchema,
      description: "The fields to change",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: integrationOkResponseSchema,
      description: "Updated",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const deleteListener = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/listeners/{listenerId}",
  method: "delete",
  summary: "Remove a listener",
  description: "The agent stops listening to the event.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: listenerParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: integrationOkResponseSchema,
      description: "Removed",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listenerSuggestions = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/suggestions",
  method: "get",
  summary: "Suggest which agent listens to each event",
  description:
    "For the connector's events nobody listens to yet: the agent whose role fits each one, and the chat it would report in. Suggestions only; nothing is saved.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: connectionIdParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listenerSuggestionsResponseSchema,
      description: "The suggestions",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const listenerActivity = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/listeners/{listenerId}/activity",
  method: "get",
  summary: "A listener's recent activity",
  description:
    "What arrived for one listener and what became of each: woke the agent, waited, or was turned away by the filter.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: listenerParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listenerActivityResponseSchema,
      description: "The deliveries",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const disconnectIntegration = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}",
  method: "delete",
  summary: "Disconnect an integration",
  description: "Removes the connection; its ingested sources are purged.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: connectionIdParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: disconnectResponseSchema,
      description: "Disconnected",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListIntegrationsRoute = typeof listIntegrations
export type StartGithubConnectRoute = typeof startGithubConnect
export type CompleteGithubSetupRoute = typeof completeGithubSetup
export type ConnectLinearRoute = typeof connectLinear
export type ConnectAttioRoute = typeof connectAttio
export type ConnectNotionRoute = typeof connectNotion
export type ConnectDatadogRoute = typeof connectDatadog
export type ConnectCloudwatchRoute = typeof connectCloudwatch
export type CreateListenerRoute = typeof createListener
export type UpdateListenerRoute = typeof updateListener
export type DeleteListenerRoute = typeof deleteListener
export type ListenerSuggestionsRoute = typeof listenerSuggestions
export type ListenerActivityRoute = typeof listenerActivity
export type DisconnectIntegrationRoute = typeof disconnectIntegration

export const updateIntegrationTools = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/tools",
  method: "patch",
  summary: "Select the tools a connector may use",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: connectionIdParamsSchema,
    body: jsonContent({
      schema: updateIntegrationToolsRequestSchema,
      description: "Explicit tool allowlist",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: integrationOkResponseSchema,
      description: "Tools updated",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})
export type UpdateIntegrationToolsRoute = typeof updateIntegrationTools

export const updateIntegrationAgentAccess = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/{connectionId}/agent-access",
  method: "patch",
  summary: "Let agents work on GitHub as Lor's own app",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: connectionIdParamsSchema,
    body: jsonContent({
      schema: updateIntegrationAgentAccessRequestSchema,
      description: "The switch",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: integrationOkResponseSchema,
      description: "Saved",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})
export type UpdateIntegrationAgentAccessRoute =
  typeof updateIntegrationAgentAccess

export const connectBetterstack = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/betterstack/connect",
  method: "post",
  summary: "Connect a Better Stack account",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectBetterstackRequestSchema,
      description: "Better Stack API token",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectBetterstackResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})
export type ConnectBetterstackRoute = typeof connectBetterstack

export const connectGranola = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/granola/connect",
  method: "post",
  summary: "Connect a Granola workspace",
  description:
    "Takes a Granola workspace API key and registers Lor's webhook with it.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectGranolaRequestSchema,
      description: "Granola workspace API key",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectGranolaResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
  },
})
export type ConnectGranolaRoute = typeof connectGranola

export const connectCircleback = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/circleback/connect",
  method: "post",
  summary: "Connect a Circleback account",
  description: "Takes a read-only Circleback API key.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectCirclebackRequestSchema,
      description: "Circleback API key",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectCirclebackResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
  },
})
export type ConnectCirclebackRoute = typeof connectCircleback

export const setCirclebackWebhookSecret = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/circleback/webhook-secret",
  method: "put",
  summary: "Save the signing secret of a Circleback webhook step",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: setCirclebackWebhookSecretRequestSchema,
      description: "The signing secret Circleback shows for the step",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: setCirclebackWebhookSecretResponseSchema,
      description: "Saved",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})
export type SetCirclebackWebhookSecretRoute = typeof setCirclebackWebhookSecret

export const connectRailway = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/railway/connect",
  method: "post",
  summary: "Link a Railway account to a workspace",
  description:
    "Exchanges a Login with Railway authorization code (with PKCE) and stores the tokens encrypted.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectRailwayRequestSchema,
      description: "The Railway OAuth authorization code and state",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectRailwayResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})
export type ConnectRailwayRoute = typeof connectRailway

export const startPosthogConnect = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/posthog/connect-url",
  method: "post",
  summary: "Start connecting PostHog",
  description:
    "Registers an OAuth client with PostHog and returns its authorize URL with a signed state.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: startPosthogConnectResponseSchema,
      description: "Authorize URL",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})
export type StartPosthogConnectRoute = typeof startPosthogConnect

export const connectPosthog = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/posthog/connect",
  method: "post",
  summary: "Link a PostHog project to a workspace",
  description:
    "Exchanges a PostHog authorization code (with PKCE), stores the tokens encrypted and sets up Lor's alert webhook in the project.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    body: jsonContent({
      schema: connectPosthogRequestSchema,
      description: "The PostHog OAuth authorization code and state",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectPosthogResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})
export type ConnectPosthogRoute = typeof connectPosthog

export const listRailwayProjects = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/railway/projects",
  method: "get",
  summary: "List Railway projects and Lor's webhook on each",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: integrationsWorkspaceParamsSchema,
    query: railwayConnectionQuerySchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: railwayProjectsResponseSchema,
      description: "Projects",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: validationErrorSchema,
  },
})
export type ListRailwayProjectsRoute = typeof listRailwayProjects

export const setRailwayProjectWebhook = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/railway/projects/{projectId}/webhook",
  method: "put",
  summary: "Turn Lor's webhook on a Railway project on or off",
  description:
    "Creates, updates or deletes the Railway notification rule that sends this project's crash, failure and resource alert events to Lor.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: railwayProjectParamsSchema,
    body: jsonContent({
      schema: setRailwayProjectWebhookRequestSchema,
      description: "Whether the project sends events, and from PR environments",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: setRailwayProjectWebhookResponseSchema,
      description: "Saved",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})
export type SetRailwayProjectWebhookRoute = typeof setRailwayProjectWebhook

export const getRailwayWebhookSecret = createRoute({
  path: "/workspaces/{workspaceSlug}/integrations/railway/webhook-secret",
  method: "get",
  summary: "Reveal the custom header for a hand-made Railway webhook",
  description:
    "For setting up the webhook in Railway's project settings when Lor can't register it.",
  tags: ["Integrations"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: integrationsWorkspaceParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: railwayWebhookSecretResponseSchema,
      description: "The header name and value",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})
export type GetRailwayWebhookSecretRoute = typeof getRailwayWebhookSecret
