import { z } from "@hono/zod-openapi"
import { MAX_CHANNEL_AGENTS } from "@repo/db/constants"
import {
  insertChannelSchema,
  integrationProviderEnum,
  selectChannelSchema,
  updateChannelSchema,
} from "@repo/db/schema"
import {
  listMessagesQuerySchema,
  listMessagesResponseSchema,
  messageWithAuthorSchema,
  threadParticipantSchema,
} from "@/lib/helpers/openapi/message-schemas"

// ── Path Params ──────────────────────────────────────────

export const workspaceSlugParamsSchema = z.object({
  workspaceSlug: z.string().openapi({
    param: {
      name: "workspaceSlug",
      in: "path",
      required: true,
    },
    example: "my-workspace",
  }),
})

export const channelParamsSchema = workspaceSlugParamsSchema.extend({
  channelId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "channelId", in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    }),
})

// A channel as clients get it: its row and the agents in it, in the order
// they were added. Empty: plain human chat (reference/agents-and-chats.md).
const channelSchema = selectChannelSchema.extend({
  agentIds: z.array(z.string().uuid()),
})

// Which agents are in a channel, in the order they were added.
const agentIdsSchema = z.array(z.string().uuid()).max(MAX_CHANNEL_AGENTS)

export const channelResponseSchema = channelSchema

export const channelReadPositionResponseSchema = z.object({
  firstUnreadMessageId: z.string().uuid().nullable(),
})

export const categoryWithChannelsSchema = channelSchema.extend({
  channels: z.array(channelSchema),
})

export const listChannelsResponseSchema = z.object({
  uncategorized: z.array(channelSchema),
  categories: z.array(categoryWithChannelsSchema),
})

// Narrow the create endpoint to workspace-creatable types only.
// DMs / group DMs are created via the /dms route, not generic create-channel.
// `audience`/`memberIds` create a standalone private channel (same membership
// mechanics as a project, minus the lifecycle row). `agentIds` picks the
// channel's agents: left out, the workspace's first agent; empty, none
// (reference/agents-and-chats.md).
export const createChannelRequestSchema = insertChannelSchema.extend({
  agentIds: agentIdsSchema.optional(),
  type: z.enum(["text", "voice", "category"]).default("text"),
  audience: z.enum(["workspace", "members"]).default("workspace"),
  memberIds: z.array(z.string().uuid()).max(200).optional(),
})

export const createChannelResponseSchema = channelSchema

// ── Update / Delete ──────────────────────────────────────────

const updateChannelRequestBaseSchema = updateChannelSchema
  .pick({
    name: true,
    topic: true,
    rateLimitPerUser: true,
  })
  .extend({
    // The agents in the channel; empty removes them. An agent's own settings
    // are the agent's (routes/v1/agents).
    agentIds: agentIdsSchema.optional(),
  })
  .strict()

export const updateChannelRequestSchema = updateChannelRequestBaseSchema.refine(
  (value) => Object.values(value).some((field) => field !== undefined),
  {
    message: "At least one channel field must be provided",
  }
)

export const updateChannelResponseSchema = channelSchema

// ── An agent's instructions for one channel ──────────────────────────

export const channelAgentParamsSchema = channelParamsSchema.extend({
  agentId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "agentId", in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    }),
})

// The team's instructions for an agent in this channel only, readable by
// the people who can see the channel. Where a private channel's
// instructions go: the agent's own brief is readable by every member.
export const channelAgentSchema = z.object({
  agentId: z.string().uuid(),
  brief: z.string().nullable(),
})

export const listChannelAgentsResponseSchema = z.object({
  agents: z.array(channelAgentSchema),
})

export const updateChannelAgentRequestSchema = z
  .object({ brief: z.string().max(4_000).nullable() })
  .strict()

export const deleteChannelResponseSchema = z.object({
  success: z.literal(true),
})

// ── Channel agent wake-ups (Follow-ups) ──────────────────────────────

export const agentWakeUpParamsSchema = channelParamsSchema.extend({
  wakeUpId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "wakeUpId", in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    }),
})

export const listAgentWakeUpsResponseSchema = z.object({
  wakeUps: z.array(
    z.object({
      id: z.string().uuid(),
      dueAt: z.string(),
      note: z.string(),
      createdAt: z.string(),
    })
  ),
})

export const cancelAgentWakeUpResponseSchema = z.object({
  success: z.literal(true),
})

// ── Messages ──────────────────────────────────────────

export {
  messageWithAuthorSchema,
  listMessagesQuerySchema,
  listMessagesResponseSchema,
}

// Thread replies also carry the root message itself, so the panel can render
// it even when the root has scrolled out of the channel feed (e.g. a thread
// reopened from the URL on refresh).
export const listThreadRepliesResponseSchema =
  listMessagesResponseSchema.extend({
    root: messageWithAuthorSchema.nullable(),
    participants: z.array(threadParticipantSchema),
    // Set on a call chat's first page, for its transcript.
    voiceSessionId: z.string().uuid().nullable(),
    // Lor's name for the call once summarized, for the chat's header.
    voiceSessionTitle: z.string().nullable(),
    // An ended call's panel opens on its Summary tab.
    voiceSessionEnded: z.boolean(),
    // Set when the thread is a Lor session: it opens on the session page,
    // never in the thread panel.
    sessionId: z.string().uuid().nullable(),
  })

// ── Pins ──────────────────────────────────────────

export const messageIdParamsSchema = channelParamsSchema.extend({
  messageId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "messageId", in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    }),
})

export const togglePinResponseSchema = z.object({
  success: z.literal(true),
  pinned: z.boolean(),
})

export const removeMessageEmbedQuerySchema = z.object({
  url: z
    .string()
    .min(1)
    .openapi({
      param: { name: "url", in: "query", required: true },
      example: "https://example.com/article",
    }),
})

export const removeMessageEmbedResponseSchema = z.object({
  success: z.literal(true),
})

// ── Message location (jump-to-message) ──────────────────────────────────────

export const messageLocationParamsSchema = workspaceSlugParamsSchema.extend({
  messageId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "messageId", in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    }),
})

export const messageLocationResponseSchema = z.object({
  messageId: z.string().uuid(),
  channelId: z.string().uuid(),
  threadRootId: z.string().uuid().nullable(),
  // Set when the message is in a Lor session (or is its anchor).
  sessionId: z.string().uuid().nullable(),
  // A file it shared opens in the file panel by message and position.
  attachments: messageWithAuthorSchema.shape.attachments,
})

export const listPinnedMessagesResponseSchema = z.object({
  data: z.array(messageWithAuthorSchema),
})

// ── Thread activity (unread thread replies surfaced at feed bottom) ──────────

const threadActivityMentionSchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string().nullable(),
})

export const threadActivityItemSchema = z.object({
  threadRootId: z.string().uuid(),
  replyCount: z.number().int(),
  newReplyCount: z.number().int(),
  lastReplyAt: z.string(),
  participants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      image: z.string().nullable(),
    })
  ),
  lastReply: z.object({
    content: z.string().nullable(),
    author: z.object({
      id: z.string(),
      name: z.string(),
      image: z.string().nullable(),
    }),
    hasAttachments: z.boolean(),
    mentions: z.array(threadActivityMentionSchema),
  }),
})

export const listThreadActivityResponseSchema = z.object({
  data: z.array(threadActivityItemSchema),
})

export const channelAudienceResponseSchema = z.object({
  audience: z.enum(["workspace", "members"]),
  userIds: z.array(z.string()),
})

export const threadReadParamsSchema = channelParamsSchema.extend({
  threadRootId: z
    .string()
    .uuid()
    .openapi({
      param: { name: "threadRootId", in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    }),
})

export const markThreadReadResponseSchema = z.object({
  success: z.literal(true),
  lastReadAt: z.string(),
})

// ── Reorder ──────────────────────────────────────────

export const reorderChannelItemSchema = z.object({
  id: z.string().uuid(),
  position: z.number().int().min(0),
  parentId: z.string().uuid().nullable(),
})

export const reorderChannelsRequestSchema = z.object({
  channels: z.array(reorderChannelItemSchema).min(1),
})

export const reorderChannelsResponseSchema = z.object({
  success: z.literal(true),
})

// ── Connectors ──────────────────────────────────────────

export const channelConnectorParamsSchema = channelParamsSchema.extend({
  provider: z.enum(integrationProviderEnum.enumValues).openapi({
    param: { name: "provider", in: "path", required: true },
  }),
})

export const listChannelConnectorsResponseSchema = z.object({
  connectors: z.array(
    z.object({
      id: z.enum(integrationProviderEnum.enumValues),
      label: z.string(),
      supportsFiles: z.boolean(),
    })
  ),
})

export const listConnectorScopesResponseSchema = z.object({
  // The containers a connector's files live in (GitHub repositories).
  scopes: z.array(z.object({ id: z.string(), label: z.string() })),
})

export const connectorSearchQuerySchema = z.object({
  // Empty is valid: connectors that can list recent records return those.
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(15).optional(),
})

export const connectorFilesQuerySchema = connectorSearchQuerySchema.extend({
  // The container to browse — a GitHub repo as "owner/repo".
  scope: z.string().min(1),
})

export const codeReposResponseSchema = z.object({
  connected: z.boolean(),
  repos: z.array(z.string()),
})

export const codeBranchesQuerySchema = z.object({
  repo: z.string().min(3).max(200),
  q: z.string().max(200).optional(),
})

export const codeBranchesResponseSchema = z.object({
  defaultBranch: z.string().nullable(),
  // The default branch first when it matches, then by name.
  branches: z.array(z.string()),
})

export const connectorSearchResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      subtitle: z.string().nullable(),
      url: z.string(),
    })
  ),
})

export const linearIssuesQuerySchema = z.object({
  q: z.string().max(200).optional(),
  // mine (default): open issues assigned to the caller, matched by email.
  scope: z.enum(["mine", "all"]).optional(),
  cursor: z.string().max(500).optional(),
})

export const linearIssuesResponseSchema = z.object({
  issues: z.array(
    z.object({
      id: z.string(),
      identifier: z.string(),
      title: z.string(),
      url: z.string(),
      state: z.string().nullable(),
      status: z.string().nullable(),
      assignee: z.string().nullable(),
    })
  ),
  nextCursor: z.string().nullable(),
})

export const linearIssueParamsSchema = channelParamsSchema.extend({
  issueId: z
    .string()
    .min(1)
    .max(100)
    .openapi({ param: { name: "issueId", in: "path", required: true } }),
})

export const linearIssuePromptResponseSchema = z.object({
  identifier: z.string(),
  title: z.string(),
  description: z.string(),
  team: z.string().nullable(),
  project: z.object({ name: z.string(), description: z.string() }).nullable(),
})
