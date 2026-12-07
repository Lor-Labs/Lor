import { createRoute } from "@hono/zod-openapi"
import * as HttpStatusCodes from "@/lib/helpers/http/status-codes"
import jsonContent from "@/lib/helpers/openapi/json-content"
import {
  badRequestSchema,
  conflictSchema,
  forbiddenSchema,
  internalServerErrorSchema,
  notFoundSchema,
  serviceUnavailableSchema,
  unauthorizedSchema,
} from "@/lib/helpers/openapi/schemas"
import { connectorLookupRateLimit } from "@/middleware/rate-limit"
import { workspaceAuthMiddleware } from "@/middleware/workspace-auth"
import {
  agentWakeUpParamsSchema,
  cancelAgentWakeUpResponseSchema,
  channelAgentParamsSchema,
  channelAgentSchema,
  channelAudienceResponseSchema,
  channelConnectorParamsSchema,
  channelParamsSchema,
  channelReadPositionResponseSchema,
  channelResponseSchema,
  codeBranchesQuerySchema,
  codeBranchesResponseSchema,
  codeReposResponseSchema,
  connectorFilesQuerySchema,
  connectorSearchQuerySchema,
  connectorSearchResponseSchema,
  createChannelRequestSchema,
  createChannelResponseSchema,
  deleteChannelResponseSchema,
  linearIssueParamsSchema,
  linearIssuePromptResponseSchema,
  linearIssuesQuerySchema,
  linearIssuesResponseSchema,
  listAgentWakeUpsResponseSchema,
  listChannelAgentsResponseSchema,
  listChannelConnectorsResponseSchema,
  listChannelsResponseSchema,
  listConnectorScopesResponseSchema,
  listMessagesQuerySchema,
  listMessagesResponseSchema,
  listPinnedMessagesResponseSchema,
  listThreadActivityResponseSchema,
  listThreadRepliesResponseSchema,
  markThreadReadResponseSchema,
  messageIdParamsSchema,
  messageLocationParamsSchema,
  messageLocationResponseSchema,
  removeMessageEmbedQuerySchema,
  removeMessageEmbedResponseSchema,
  reorderChannelsRequestSchema,
  reorderChannelsResponseSchema,
  threadReadParamsSchema,
  togglePinResponseSchema,
  updateChannelAgentRequestSchema,
  updateChannelRequestSchema,
  updateChannelResponseSchema,
  workspaceSlugParamsSchema,
} from "@/routes/v1/channels/schema"

export const listChannels = createRoute({
  path: "/workspaces/{workspaceSlug}/channels",
  method: "get",
  summary: "List channels",
  description: "Lists all channels in the specified workspace.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: workspaceSlugParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listChannelsResponseSchema,
      description: "List of channels",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const createChannel = createRoute({
  path: "/workspaces/{workspaceSlug}/channels",
  method: "post",
  summary: "Create a channel",
  description: "Creates a new channel in the specified workspace.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: workspaceSlugParamsSchema,
    body: jsonContent({
      schema: createChannelRequestSchema,
      description: "Channel details",
    }),
  },
  responses: {
    [HttpStatusCodes.CREATED]: jsonContent({
      schema: createChannelResponseSchema,
      description: "Channel created",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const reorderChannels = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/reorder",
  method: "patch",
  summary: "Reorder channels",
  description:
    "Batch-update channel positions and parent categories within the specified workspace.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: workspaceSlugParamsSchema,
    body: jsonContent({
      schema: reorderChannelsRequestSchema,
      description: "Channel positions to update",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: reorderChannelsResponseSchema,
      description: "Channels reordered",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const getChannel = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}",
  method: "get",
  summary: "Get a channel",
  description: "Gets a single channel by ID within the specified workspace.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: channelResponseSchema,
      description: "Channel",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listChannelMessages = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/messages",
  method: "get",
  summary: "List channel messages",
  description: "Returns paginated messages for a channel.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
    query: listMessagesQuerySchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listMessagesResponseSchema,
      description: "Paginated messages",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const updateChannel = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}",
  method: "patch",
  summary: "Update a channel",
  description:
    "Updates a channel's name, topic, or other properties. Requires channel:update permission.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
    body: jsonContent({
      schema: updateChannelRequestSchema,
      description: "Channel fields to update",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: updateChannelResponseSchema,
      description: "Updated channel",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listChannelAgents = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/agents",
  method: "get",
  summary: "List the agents in a channel",
  description:
    "The agents in the channel, each with the team's instructions for it in this channel only (reference/agents-and-chats.md).",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: channelParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listChannelAgentsResponseSchema,
      description: "The channel's agents",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const updateChannelAgent = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/agents/{agentId}",
  method: "patch",
  summary: "Change an agent's instructions for a channel",
  description:
    "Instructions for the agent in this channel only. Only the people who can see the channel can read them.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelAgentParamsSchema,
    body: jsonContent({
      schema: updateChannelAgentRequestSchema,
      description: "The instructions; empty or null removes them",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: channelAgentSchema,
      description: "The agent's instructions here",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const listAgentWakeUps = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/agent-wake-ups",
  method: "get",
  summary: "List the channel agent's pending wake-ups",
  description:
    "The follow-ups the channel's agent set for itself with wake_up (reference/always-on-agents.md, decision 10).",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: channelParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listAgentWakeUpsResponseSchema,
      description: "Pending wake-ups, soonest first",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const cancelAgentWakeUp = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/agent-wake-ups/{wakeUpId}",
  method: "delete",
  summary: "Cancel one of the channel agent's wake-ups",
  description: "Anyone who can see the channel can cancel a wake-up.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: agentWakeUpParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: cancelAgentWakeUpResponseSchema,
      description: "The wake-up was cancelled",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export const getChannelReadPosition = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/read-position",
  method: "get",
  summary: "Get the first unread channel message",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: channelParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: channelReadPositionResponseSchema,
      description: "Unread boundary before marking the channel read",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const deleteChannel = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}",
  method: "delete",
  summary: "Delete a channel",
  description:
    "Permanently deletes a channel and all its messages. A category's channels are not deleted with it: they become uncategorized, keeping the audience and agent profile they inherited from the category. A category that belongs to a project is refused with 409 — archive the project instead. Requires channel:delete permission.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: deleteChannelResponseSchema,
      description: "Channel deleted",
    }),
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const toggleMessagePin = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/messages/{messageId}/pin",
  method: "patch",
  summary: "Toggle message pin",
  description:
    "Pins or unpins a message in the channel. Requires message:pin permission.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: messageIdParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: togglePinResponseSchema,
      description: "Pin toggled",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const removeMessageEmbed = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/messages/{messageId}/embeds",
  method: "delete",
  summary: "Remove a link preview",
  description:
    "Removes a message's link preview for everyone. Allowed for the message author or with message:delete permission.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: messageIdParamsSchema,
    query: removeMessageEmbedQuerySchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: removeMessageEmbedResponseSchema,
      description: "Link preview removed",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listPinnedMessages = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/pins",
  method: "get",
  summary: "List pinned messages",
  description: "Returns all pinned messages in a channel.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listPinnedMessagesResponseSchema,
      description: "Pinned messages",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listThreadReplies = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/messages/{messageId}/thread",
  method: "get",
  summary: "List thread replies",
  description:
    "Returns paginated replies under a thread root, using cursor pagination.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: messageIdParamsSchema,
    query: listMessagesQuerySchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listThreadRepliesResponseSchema,
      description: "Paginated thread replies",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const getChannelAudience = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/audience",
  method: "get",
  summary: "Get channel audience",
  description:
    "Returns the channel's effective audience (inherited from its private project when it has one) and the IDs of everyone who can see it. Composers use it to offer only people who can be mentioned.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: channelAudienceResponseSchema,
      description: "Channel audience",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listThreadActivity = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/thread-activity",
  method: "get",
  summary: "List unread thread activity",
  description:
    "Returns threads in the channel with replies from others that the caller hasn't read, judged against the caller's per-thread read cursor (thread_read_state), for the thread-activity dock.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: channelParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listThreadActivityResponseSchema,
      description: "Unread thread activity",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const markThreadRead = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/threads/{threadRootId}/read",
  method: "post",
  summary: "Mark a thread as read",
  description:
    "Advances the caller's per-thread read cursor to now. Clears the thread from the thread-activity dock on all the caller's devices.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: threadReadParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: markThreadReadResponseSchema,
      description: "Thread marked read",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const getMessageLocation = createRoute({
  path: "/workspaces/{workspaceSlug}/messages/{messageId}",
  method: "get",
  summary: "Resolve a message's location",
  description:
    "Returns the channel (and thread root) a message belongs to, for jump-to-message navigation. Workspace-scoped.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: messageLocationParamsSchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: messageLocationResponseSchema,
      description: "Message location",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listChannelConnectors = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/connectors",
  method: "get",
  summary: "List the connectors attachable in a channel",
  description:
    "Connected workspace connectors that this channel's agent profile grants and that have attachable records. Backs the composer's + menu, which prefetches it so availability shows instantly.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware] as const,
  request: { params: channelParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listChannelConnectorsResponseSchema,
      description: "Attachable connectors",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const searchChannelConnector = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/connectors/{provider}/search",
  method: "get",
  summary: "Search a connector's attachable records",
  description:
    "Returns records (issues, pull requests, pages) as title + url for the composer's attach menu. An empty query returns recent records where the provider supports it. Gated by the same channel capabilities as the connector list.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  request: {
    params: channelConnectorParamsSchema,
    query: connectorSearchQuerySchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectorSearchResponseSchema,
      description: "Matching records",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listConnectorScopes = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/connectors/{provider}/scopes",
  method: "get",
  summary: "List the containers a connector's files live in",
  description:
    "GitHub returns the installation's repositories. Connectors without file browsing return an empty list.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  request: { params: channelConnectorParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listConnectorScopesResponseSchema,
      description: "Available scopes",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const searchConnectorFiles = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/connectors/{provider}/files",
  method: "get",
  summary: "Search a scope's file and folder paths",
  description:
    "Filters the container's full path listing (for GitHub, one cached recursive git tree per repo). An empty query returns the root entries, folders first.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  request: {
    params: channelConnectorParamsSchema,
    query: connectorFilesQuerySchema,
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectorSearchResponseSchema,
      description: "Matching paths",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listLinearIssues = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/connectors/linear/issues",
  method: "get",
  summary: "Browse Linear issues for the composer's issue picker",
  description:
    "Pages of issues with status and assignee. scope=mine (default) lists open issues assigned to the caller, matched by email through the workspace's Linear connection; scope=all lists every issue, most recently updated first. q searches either scope. Gated like the connector search.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  request: { params: channelParamsSchema, query: linearIssuesQuerySchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: linearIssuesResponseSchema,
      description: "A page of issues",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.SERVICE_UNAVAILABLE]: serviceUnavailableSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const getLinearIssuePrompt = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/connectors/linear/issues/{issueId}",
  method: "get",
  summary: "Get a Linear issue for the composer's issue block",
  description:
    "The fields Linear's Copy as prompt includes (identifier, title, description, team, project), so a picked issue is sent as the same block as a pasted one. Gated like the connector search.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  request: { params: linearIssueParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: linearIssuePromptResponseSchema,
      description: "The issue",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.SERVICE_UNAVAILABLE]: serviceUnavailableSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listCodeRepos = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/code/repos",
  method: "get",
  summary: "List the repositories a code session can use",
  description:
    "Repository names for the New session repo picker: every repository the workspace's GitHub installation lists. Tool profiles don't apply.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  hide: true,
  request: { params: channelParamsSchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: codeReposResponseSchema,
      description: "Whether GitHub is connected, and its repositories",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export const listCodeBranches = createRoute({
  path: "/workspaces/{workspaceSlug}/channels/{channelId}/code/branches",
  method: "get",
  summary: "Search a repository's branches for a code session",
  description:
    "Branch names for the New session base branch picker, filtered by name on GitHub. The repo must be one the workspace's GitHub installation lists.",
  tags: ["Channels"],
  middleware: [workspaceAuthMiddleware, connectorLookupRateLimit] as const,
  hide: true,
  request: { params: channelParamsSchema, query: codeBranchesQuerySchema },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: codeBranchesResponseSchema,
      description: "Matching branches",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListChannelsRoute = typeof listChannels
export type CreateChannelRoute = typeof createChannel
export type ReorderChannelsRoute = typeof reorderChannels
export type GetChannelRoute = typeof getChannel
export type GetChannelReadPositionRoute = typeof getChannelReadPosition
export type UpdateChannelRoute = typeof updateChannel
export type DeleteChannelRoute = typeof deleteChannel
export type ListChannelMessagesRoute = typeof listChannelMessages
export type ToggleMessagePinRoute = typeof toggleMessagePin
export type RemoveMessageEmbedRoute = typeof removeMessageEmbed
export type ListPinnedMessagesRoute = typeof listPinnedMessages
export type ListThreadRepliesRoute = typeof listThreadReplies
export type GetChannelAudienceRoute = typeof getChannelAudience
export type ListThreadActivityRoute = typeof listThreadActivity
export type MarkThreadReadRoute = typeof markThreadRead
export type GetMessageLocationRoute = typeof getMessageLocation
export type ListChannelConnectorsRoute = typeof listChannelConnectors
export type SearchChannelConnectorRoute = typeof searchChannelConnector
export type ListConnectorScopesRoute = typeof listConnectorScopes
export type ListAgentWakeUpsRoute = typeof listAgentWakeUps
export type ListChannelAgentsRoute = typeof listChannelAgents
export type UpdateChannelAgentRoute = typeof updateChannelAgent
export type CancelAgentWakeUpRoute = typeof cancelAgentWakeUp
export type SearchConnectorFilesRoute = typeof searchConnectorFiles
export type ListLinearIssuesRoute = typeof listLinearIssues
export type GetLinearIssuePromptRoute = typeof getLinearIssuePrompt
export type ListCodeReposRoute = typeof listCodeRepos
export type ListCodeBranchesRoute = typeof listCodeBranches
