import { z } from "@hono/zod-openapi"

export const githubAccountSchema = z.object({
  login: z.string(),
  name: z.string().nullable(),
  email: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  // The person lets agents act on GitHub as them (LOR-201): commit, push and
  // open pull requests in code sessions, and comment.
  agentAccess: z.boolean(),
})

export const updateGithubAccountBodySchema = z.object({
  agentAccess: z.boolean(),
})

export const updateGithubAccountResponseSchema = z.object({
  account: githubAccountSchema,
})

export const answerGithubAccessBodySchema = z.object({
  // The message with the card (Embed.githubAccess).
  messageId: z.string().uuid(),
  allow: z.boolean(),
})

export const answerGithubAccessResponseSchema = z.object({
  state: z.enum(["asking", "allowed", "declined"]),
})

export const answerPlanAccessBodySchema = z.object({
  // The message with the card (Embed.planAccess).
  messageId: z.string().uuid(),
  allow: z.boolean(),
  // The plan to use, when the card offers several.
  provider: z.enum(["claude", "chatgpt"]).optional(),
})

export const answerPlanAccessResponseSchema = z.object({
  state: z.enum(["asking", "allowed", "declined"]),
})

// What agents did on GitHub as the person, newest first (LOR-201).
export const githubAgentActivitySchema = z.object({
  items: z.array(
    z.object({
      id: z.string().uuid(),
      kind: z.enum(["pushed", "opened", "commented"]),
      at: z.string(),
      agentName: z.string(),
      // A chat's agent: its face (creature#color). Null for a session's
      // coding agent, which shows its harness.
      face: z.string().nullable(),
      harness: z.enum(["claude_code", "codex"]).nullable(),
      repoFullName: z.string(),
      branch: z.string().nullable(),
      commitCount: z.number().int().nullable(),
      number: z.number().int().nullable(),
      url: z.string().nullable(),
    })
  ),
})

export const claudeAccountSchema = z.object({
  id: z.string().uuid(),
  label: z.string().nullable(),
  unavailableUntil: z.string().nullable(),
  // The token's last four characters.
  tokenHint: z.string(),
  connectedAt: z.string(),
  expiresAt: z.string().nullable(),
})

export const chatgptAccountSchema = z.object({
  id: z.string().uuid(),
  label: z.string().nullable(),
  unavailableUntil: z.string().nullable(),
  // The sign-in's email; null when the token didn't carry one.
  email: z.string().nullable(),
  // The ChatGPT plan ("plus", "pro"), as the token names it.
  plan: z.string().nullable(),
  connectedAt: z.string(),
})

export const personalAccountsResponseSchema = z.object({
  github: z.object({
    // False when the server has no GitHub App OAuth client configured.
    available: z.boolean(),
    account: githubAccountSchema.nullable(),
  }),
  claude: z.object({
    // False when the server can't encrypt tokens.
    available: z.boolean(),
    account: claudeAccountSchema.nullable(),
    accounts: z.array(claudeAccountSchema),
  }),
  chatgpt: z.object({
    // False when Codex is off or the server can't encrypt tokens.
    available: z.boolean(),
    account: chatgptAccountSchema.nullable(),
    accounts: z.array(chatgptAccountSchema),
  }),
})

export const connectClaudeAccountBodySchema = z.object({
  label: z.string().trim().max(80).optional(),
  token: z.string().min(1).max(2_000),
})

export const replaceClaudeAccountParamsSchema = z.object({
  accountId: z
    .string()
    .uuid()
    .openapi({ param: { name: "accountId", in: "path", required: true } }),
})

export const replaceClaudeAccountBodySchema = z.object({
  token: z.string().min(1).max(2_000),
})

export const connectClaudeAccountResponseSchema = z.object({
  account: claudeAccountSchema,
})

export const connectChatgptAccountBodySchema = z.object({
  // The whole auth.json `codex login` saved.
  label: z.string().trim().max(80).optional(),
  authJson: z.string().min(1).max(20_000),
})

export const connectChatgptAccountResponseSchema = z.object({
  account: chatgptAccountSchema,
})

export const githubConnectUrlResponseSchema = z.object({ url: z.string() })

export const connectGithubAccountBodySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
})

export const connectGithubAccountResponseSchema = z.object({
  account: githubAccountSchema,
  // Set when a workspace's GitHub connector started this link; the client
  // continues to that workspace's App install.
  continueToWorkspaceSlug: z.string().nullable(),
})

export const disconnectGithubAccountResponseSchema = z.object({
  success: z.literal(true),
})

export const disconnectHarnessAccountQuerySchema = z.object({
  accountId: z.string().uuid().optional(),
})

// The default validation hook's body for a malformed query.
export const validationErrorResponseSchema = z.object({
  success: z.literal(false),
  error: z.unknown(),
})
