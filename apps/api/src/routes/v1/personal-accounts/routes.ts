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
} from "@/lib/helpers/openapi/schemas"
import { sessionAuthMiddleware } from "@/middleware/session-auth"
import {
  answerGithubAccessBodySchema,
  answerGithubAccessResponseSchema,
  answerPlanAccessBodySchema,
  answerPlanAccessResponseSchema,
  connectChatgptAccountBodySchema,
  connectChatgptAccountResponseSchema,
  connectClaudeAccountBodySchema,
  connectClaudeAccountResponseSchema,
  connectGithubAccountBodySchema,
  connectGithubAccountResponseSchema,
  disconnectGithubAccountResponseSchema,
  disconnectHarnessAccountQuerySchema,
  githubAgentActivitySchema,
  githubConnectUrlResponseSchema,
  personalAccountsResponseSchema,
  replaceClaudeAccountBodySchema,
  replaceClaudeAccountParamsSchema,
  updateGithubAccountBodySchema,
  updateGithubAccountResponseSchema,
  validationErrorResponseSchema,
} from "@/routes/v1/personal-accounts/schema"

const invalidAccountId = jsonContent({
  schema: validationErrorResponseSchema,
  description: "Malformed account ID",
})

export const getPersonalAccounts = createRoute({
  path: "/personal-accounts",
  method: "get",
  summary: "List your accounts",
  description:
    "The current user's own accounts (GitHub, a Claude subscription, a ChatGPT plan), used only for turns they start and actions they take. Never shared with the workspace.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: personalAccountsResponseSchema,
      description: "Your accounts",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetPersonalAccountsRoute = typeof getPersonalAccounts

export const startGithubAccountConnect = createRoute({
  path: "/personal-accounts/github/connect-url",
  method: "post",
  summary: "Start connecting your GitHub account",
  description:
    "Returns the GitHub App's user authorization URL with a signed state bound to the current user.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: githubConnectUrlResponseSchema,
      description: "Authorization URL",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  },
})

export type StartGithubAccountConnectRoute = typeof startGithubAccountConnect

export const connectGithubAccount = createRoute({
  path: "/personal-accounts/github/connect",
  method: "post",
  summary: "Connect your GitHub account",
  description:
    "Called by the OAuth callback page: exchanges the code and stores the person's GitHub tokens, encrypted.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  hide: true,
  request: {
    body: jsonContent({
      schema: connectGithubAccountBodySchema,
      description: "The authorization code and the returned state",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectGithubAccountResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  },
})

export type ConnectGithubAccountRoute = typeof connectGithubAccount

export const disconnectGithubAccount = createRoute({
  path: "/personal-accounts/github",
  method: "delete",
  summary: "Disconnect your GitHub account",
  description:
    "Deletes the stored tokens and revokes them at GitHub. The GitHub App stays installed on the workspace's repositories.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: disconnectGithubAccountResponseSchema,
      description: "Disconnected",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  },
})

export type DisconnectGithubAccountRoute = typeof disconnectGithubAccount

export const updateGithubAccount = createRoute({
  path: "/personal-accounts/github",
  method: "patch",
  summary: "Let agents act on GitHub as you",
  description:
    "Switches whether agents may commit, push, open and merge pull requests and comment on GitHub as the current user, with their linked account. Off by default.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    body: jsonContent({
      schema: updateGithubAccountBodySchema,
      description: "The new setting",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: updateGithubAccountResponseSchema,
      description: "Saved",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export type UpdateGithubAccountRoute = typeof updateGithubAccount

export const answerGithubAccess = createRoute({
  path: "/personal-accounts/github/agent-access/answer",
  method: "post",
  summary: "Answer an agent asking to act on GitHub as you",
  description:
    "Allow or Not now on the card an agent posted in a chat when it couldn't yet act on GitHub as you. Allow switches agent access on for your linked GitHub account and lets the agent go on with what you asked. Only the person the card asks can answer it.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    body: jsonContent({
      schema: answerGithubAccessBodySchema,
      description: "The card and the answer",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: answerGithubAccessResponseSchema,
      description: "The card's state",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
  },
})

export type AnswerGithubAccessRoute = typeof answerGithubAccess

export const answerPlanAccess = createRoute({
  path: "/personal-accounts/plan-access/answer",
  method: "post",
  summary: "Answer an agent asking to use your own plan",
  description:
    "Allow or Not now on the card an agent posted in a chat when a code session you asked for would run on your own Claude Code or Codex plan and you hadn't allowed that agent to use it. Allow is remembered for that agent, with the plan you pick, and lets it start the session. Only the person the card asks can answer it.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    body: jsonContent({
      schema: answerPlanAccessBodySchema,
      description: "The card and the answer",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: answerPlanAccessResponseSchema,
      description: "The card's state",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
  },
})

export type AnswerPlanAccessRoute = typeof answerPlanAccess

export const getGithubAgentActivity = createRoute({
  path: "/personal-accounts/github/agent-activity",
  method: "get",
  summary: "What agents did on GitHub as you",
  description:
    "The last few pushes, pull requests and comments agents made with your linked GitHub account, newest first.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: githubAgentActivitySchema,
      description: "Recent activity",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  },
})

export type GetGithubAgentActivityRoute = typeof getGithubAgentActivity

export const connectClaudeAccount = createRoute({
  path: "/personal-accounts/claude",
  method: "post",
  summary: "Connect your Claude subscription",
  description:
    "Stores the token `claude setup-token` printed, encrypted, after checking it with Anthropic. Used only for Claude Code turns started by the caller's own messages.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    body: jsonContent({
      schema: connectClaudeAccountBodySchema,
      description: "The pasted token",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectClaudeAccountResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  },
})

export type ConnectClaudeAccountRoute = typeof connectClaudeAccount

export const replaceClaudeAccount = createRoute({
  path: "/personal-accounts/claude/{accountId}",
  method: "put",
  summary: "Replace the token of your Claude subscription",
  description:
    "Checks a new `claude setup-token` token with Anthropic and stores it on the existing account, keeping its ID, name and priority.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: replaceClaudeAccountParamsSchema,
    body: {
      ...jsonContent({
        schema: replaceClaudeAccountBodySchema,
        description: "The pasted token",
      }),
      required: true,
    },
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectClaudeAccountResponseSchema,
      description: "Token replaced",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: invalidAccountId,
  },
})

export type ReplaceClaudeAccountRoute = typeof replaceClaudeAccount

export const disconnectClaudeAccount = createRoute({
  path: "/personal-accounts/claude",
  method: "delete",
  summary: "Disconnect your Claude subscription",
  description:
    "Deletes the stored token. It stays valid at Anthropic until it expires or is revoked there.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: { query: disconnectHarnessAccountQuerySchema },
  responses: {
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.OK]: jsonContent({
      schema: disconnectGithubAccountResponseSchema,
      description: "Disconnected",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: invalidAccountId,
  },
})

export type DisconnectClaudeAccountRoute = typeof disconnectClaudeAccount

export const connectChatgptAccount = createRoute({
  path: "/personal-accounts/chatgpt",
  method: "post",
  summary: "Connect your ChatGPT plan",
  description:
    "Stores the ChatGPT sign-in from the auth.json `codex login` saved, encrypted, after refreshing it with OpenAI. Used only for Codex turns started by the caller's own messages.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    body: jsonContent({
      schema: connectChatgptAccountBodySchema,
      description: "The pasted auth.json",
    }),
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: connectChatgptAccountResponseSchema,
      description: "Connected",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  },
})

export type ConnectChatgptAccountRoute = typeof connectChatgptAccount

export const disconnectChatgptAccount = createRoute({
  path: "/personal-accounts/chatgpt",
  method: "delete",
  summary: "Disconnect your ChatGPT plan",
  description: "Deletes the stored sign-in and its tokens.",
  tags: ["Personal Accounts"],
  middleware: [sessionAuthMiddleware] as const,
  request: { query: disconnectHarnessAccountQuerySchema },
  responses: {
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.OK]: jsonContent({
      schema: disconnectGithubAccountResponseSchema,
      description: "Disconnected",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.UNPROCESSABLE_ENTITY]: invalidAccountId,
  },
})

export type DisconnectChatgptAccountRoute = typeof disconnectChatgptAccount
