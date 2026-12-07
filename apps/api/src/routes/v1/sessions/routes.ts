import { createRoute, z } from "@hono/zod-openapi"
import * as HttpStatusCodes from "@/lib/helpers/http/status-codes"
import jsonContent from "@/lib/helpers/openapi/json-content"
import {
  badRequestSchema,
  conflictSchema,
  forbiddenSchema,
  internalServerErrorSchema,
  notFoundSchema,
  payloadTooLargeSchema,
  unauthorizedSchema,
} from "@/lib/helpers/openapi/schemas"
import { sessionAuthMiddleware } from "@/middleware/session-auth"
import { workspaceAuthMiddleware } from "@/middleware/workspace-auth"
import {
  actWaitingResponseSchema,
  applyEnvironmentResponseSchema,
  browserAnnotateRequestSchema,
  browserAnnotateResponseSchema,
  browserControlRequestSchema,
  browserControlResponseSchema,
  browserSeenRequestSchema,
  browserSeenResponseSchema,
  browserShareRequestSchema,
  browserShareResponseSchema,
  channelSessionsParamsSchema,
  channelSessionsQuerySchema,
  closeTerminalResponseSchema,
  commitMessageResponseSchema,
  commitSessionChangesRequestSchema,
  commitSessionChangesResponseSchema,
  dropActWaitingResponseSchema,
  forkAgentSessionRequestSchema,
  forkAgentSessionResponseSchema,
  getAgentSessionResponseSchema,
  listChannelSessionsResponseSchema,
  listWorkspaceSessionsResponseSchema,
  openBrowserPageRequestSchema,
  openBrowserPageResponseSchema,
  openBrowserQuerySchema,
  openBrowserResponseSchema,
  openPortResponseSchema,
  openTerminalQuerySchema,
  openTerminalResponseSchema,
  portParamsSchema,
  pullSessionChangesResponseSchema,
  pushSessionChangesResponseSchema,
  repoFileQuerySchema,
  repoFileResponseSchema,
  repoTreeResponseSchema,
  rewindAgentSessionRequestSchema,
  rewindAgentSessionResponseSchema,
  serviceParamsSchema,
  sessionChangeDiffQuerySchema,
  sessionChangeDiffResponseSchema,
  sessionChangesResponseSchema,
  sessionContextResponseSchema,
  sessionFilesResponseSchema,
  sessionParamsSchema,
  sessionPortsResponseSchema,
  sessionPreviewResponseSchema,
  sessionReviewResponseSchema,
  sessionSetupResponseSchema,
  sessionTerminalsResponseSchema,
  sessionTouchesResponseSchema,
  stageSessionChangesRequestSchema,
  startServiceResponseSchema,
  stopServiceResponseSchema,
  terminalTabParamsSchema,
  updateAgentSessionRequestSchema,
  updateAgentSessionResponseSchema,
  updateSessionSetupRequestSchema,
  updateSessionSetupResponseSchema,
  workspaceSessionsParamsSchema,
  workspaceSessionsQuerySchema,
} from "@/routes/v1/sessions/schema"

export const getAgentSession = createRoute({
  path: "/sessions/{sessionId}",
  method: "get",
  summary: "Get a Lor session",
  description:
    "Returns a Lor session, its channel, and the messages it started with.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: getAgentSessionResponseSchema,
      description: "Session, channel and starting context",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetAgentSessionRoute = typeof getAgentSession

export const listSessionFiles = createRoute({
  path: "/sessions/{sessionId}/files",
  method: "get",
  summary: "List a Lor session's files",
  description:
    "Returns every file Lor made in the session and every file people shared in it.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionFilesResponseSchema,
      description: "Session outputs and sources",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListSessionFilesRoute = typeof listSessionFiles

export const getSessionContext = createRoute({
  path: "/sessions/{sessionId}/context",
  method: "get",
  summary: "Get a Lor session's starting context",
  description:
    "Returns the messages the session started with: a fork's conversation up to the forked reply, a continued session's messages, the chat before @Lor, or an asked-about message.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionContextResponseSchema,
      description: "Starting context segments",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetSessionContextRoute = typeof getSessionContext

export const listSessionTouches = createRoute({
  path: "/sessions/{sessionId}/touches",
  method: "get",
  summary: "List what a Lor session touched",
  description:
    "Returns the issues, pages, messages, memory pages, files and links the session's runs read, cited, wrote or were pointed at, with other sessions that touched the same items.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionTouchesResponseSchema,
      description: "Touched items",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListSessionTouchesRoute = typeof listSessionTouches

export const getSessionReview = createRoute({
  path: "/sessions/{sessionId}/review",
  method: "get",
  summary: "Read a code session's pull request review",
  description:
    "The pull request of the session's own branch with its reviews and review threads, read live from GitHub through the workspace's GitHub App. Null when the branch has no pull request.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionReviewResponseSchema,
      description: "The pull request review",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetSessionReviewRoute = typeof getSessionReview

export const getSessionChanges = createRoute({
  path: "/sessions/{sessionId}/changes",
  method: "get",
  summary: "List a code session's changes",
  description:
    "The files changed in the session's repository against its base branch, staged or not, and commits not pushed yet. Reads the session's sandbox.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionChangesResponseSchema,
      description: "Changes, or that the sandbox is gone",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetSessionChangesRoute = typeof getSessionChanges

export const getSessionChangeDiff = createRoute({
  path: "/sessions/{sessionId}/changes/diff",
  method: "get",
  summary: "Get one changed file's diff",
  description:
    "The unified diff of one file in a code session against HEAD, staged and unstaged changes together. Large and binary files are reported, not returned.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    query: sessionChangeDiffQuerySchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionChangeDiffResponseSchema,
      description: "The file's diff",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetSessionChangeDiffRoute = typeof getSessionChangeDiff

export const stageSessionChanges = createRoute({
  path: "/sessions/{sessionId}/changes/stage",
  method: "post",
  summary: "Stage or unstage a code session's files or one hunk",
  description:
    "Anyone in the session can stage. Refused while Lor works in the session. Returns the changes after staging.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: stageSessionChangesRequestSchema,
      description: "Paths, all, or one hunk, and whether to stage them",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionChangesResponseSchema,
      description: "Changes after staging",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type StageSessionChangesRoute = typeof stageSessionChanges

export const commitSessionChanges = createRoute({
  path: "/sessions/{sessionId}/changes/commit",
  method: "post",
  summary: "Commit a code session's staged files",
  description:
    "Commits the staged files on the session's checked-out branch, as the caller's linked GitHub account. Refused while Lor works in the session.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: commitSessionChangesRequestSchema,
      description: "The commit message",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: commitSessionChangesResponseSchema,
      description: "The commit and the changes after it",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type CommitSessionChangesRoute = typeof commitSessionChanges

export const pushSessionChanges = createRoute({
  path: "/sessions/{sessionId}/changes/push",
  method: "post",
  summary: "Push a code session's commits to GitHub",
  description:
    "Pushes the session's unpushed commits to the same branch on GitHub as the caller's linked GitHub account. The server replays them through GitHub's API; no token enters the sandbox.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: pushSessionChangesResponseSchema,
      description: "What was pushed and the changes after it",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    // GitHub's branch has commits the session doesn't: pull first.
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type PushSessionChangesRoute = typeof pushSessionChanges

export const pullSessionChanges = createRoute({
  path: "/sessions/{sessionId}/changes/pull",
  method: "post",
  summary: "Pull a code session's branch from GitHub",
  description:
    "Fetches the branch's new commits with a read-only token and merges them as the caller. Conflicts leave the merge in progress for the session to fix and commit. Refused while Lor works in the session.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: pullSessionChangesResponseSchema,
      description: "What was pulled and the changes after it",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type PullSessionChangesRoute = typeof pullSessionChanges

export const forkAgentSession = createRoute({
  path: "/sessions/{sessionId}/fork",
  method: "post",
  summary: "Fork a Lor session at one of Lor's replies",
  description:
    "Creates a session in the same channel that continues from that reply's turn: Lor's conversation up to it and, in a code session, that turn's files. The session itself is unchanged. Only the caller follows the fork.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: forkAgentSessionRequestSchema,
      description: "The reply to fork at",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.CREATED]: jsonContent({
      schema: forkAgentSessionResponseSchema,
      description: "The new session",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ForkAgentSessionRoute = typeof forkAgentSession

export const rewindAgentSession = createRoute({
  path: "/sessions/{sessionId}/rewind",
  method: "post",
  summary: "Rewind a Lor session to one of Lor's replies",
  description:
    "Moves Lor's conversation back to that reply's turn and, in a code session, puts back that turn's files, branch and commits (in the background). Later turns stay in the transcript and can be forked. Refused while Lor works or waits on an approval.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: rewindAgentSessionRequestSchema,
      description: "The reply to rewind to",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: rewindAgentSessionResponseSchema,
      description: "The session was rewound",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type RewindAgentSessionRoute = typeof rewindAgentSession

export const getRepoTree = createRoute({
  path: "/sessions/{sessionId}/repo/tree",
  method: "get",
  summary: "List a code session's repository files",
  description:
    "Every tracked and untracked file in the session's repository (ignored files left out), read from its sandbox. For the Files tab.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: repoTreeResponseSchema,
      description: "File paths, or that the sandbox is gone",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetRepoTreeRoute = typeof getRepoTree

export const getRepoFile = createRoute({
  path: "/sessions/{sessionId}/repo/file",
  method: "get",
  summary: "Read one file in a code session's repository",
  description:
    "The file's text or image metadata as it is now in the sandbox. Unsupported binary and large files are reported, not returned; a path outside the repository reads as missing.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema, query: repoFileQuerySchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: repoFileResponseSchema,
      description: "Text, image metadata, or why the file cannot be previewed",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetRepoFileRoute = typeof getRepoFile

export const getRepoImage = createRoute({
  path: "/sessions/{sessionId}/repo/image",
  method: "get",
  summary: "Preview an image in a code session's repository",
  description:
    "Private image bytes, up to 10 MiB, read from the session's repository with the same access and path checks as its Files tab.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema, query: repoFileQuerySchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: {
      description: "Image bytes",
      content: {
        "image/*": { schema: z.string().openapi({ format: "binary" }) },
      },
    },
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.REQUEST_TOO_LONG]: payloadTooLargeSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetRepoImageRoute = typeof getRepoImage

export const generateSessionCommitMessage = createRoute({
  path: "/sessions/{sessionId}/changes/message",
  method: "post",
  summary: "Write a commit message for the staged changes",
  description:
    "The small model writes a commit message from the staged diff. Billed like session titles.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: commitMessageResponseSchema,
      description: "The suggested message",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GenerateSessionCommitMessageRoute =
  typeof generateSessionCommitMessage

export const listChannelSessions = createRoute({
  path: "/channels/{channelId}/sessions",
  method: "get",
  summary: "List a channel's Lor sessions",
  description:
    "Everyone's sessions in the channel, active (most recent activity first) or archived (most recently archived first), so teammates can browse and join each other's work.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: channelSessionsParamsSchema,
    query: channelSessionsQuerySchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listChannelSessionsResponseSchema,
      description: "Channel sessions",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListChannelSessionsRoute = typeof listChannelSessions

export const listWorkspaceSessions = createRoute({
  path: "/workspaces/{workspaceSlug}/sessions",
  method: "get",
  summary: "List the workspace's Lor sessions",
  description:
    "Sessions in every chat the caller can see and the ones that belong to no chat, open or all (most recent activity first) or archived (most recently archived first), for the All sessions page. scope=mine keeps the ones the caller started or follows.",
  tags: ["Sessions"],
  middleware: [workspaceAuthMiddleware] as const,
  request: {
    params: workspaceSessionsParamsSchema,
    query: workspaceSessionsQuerySchema,
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: listWorkspaceSessionsResponseSchema,
      description: "A page of sessions",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListWorkspaceSessionsRoute = typeof listWorkspaceSessions

export const updateAgentSession = createRoute({
  path: "/sessions/{sessionId}",
  method: "patch",
  summary: "Rename, archive or unarchive a Lor session",
  description:
    "Anyone who can write in the channel can do this. A rename stops generated titles. Archiving closes the session for everyone and stops Lor if it is running.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: updateAgentSessionRequestSchema,
      description: "Fields to update",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: updateAgentSessionResponseSchema,
      description: "The updated session",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type UpdateAgentSessionRoute = typeof updateAgentSession

export const getActWaiting = createRoute({
  path: "/sessions/{sessionId}/act-waiting",
  method: "get",
  summary: "Count a session's waiting automation events",
  description:
    "Automation events wait while the session has a run going or a person's message queued.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: actWaitingResponseSchema,
      description: "How many events wait",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetActWaitingRoute = typeof getActWaiting

export const dropActWaiting = createRoute({
  path: "/sessions/{sessionId}/act-waiting/drop",
  method: "post",
  summary: "Drop a session's waiting automation events",
  description:
    "Anyone who can write in the channel can do this. Dropped events never run.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: dropActWaitingResponseSchema,
      description: "How many events were dropped",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type DropActWaitingRoute = typeof dropActWaiting

export const listSessionPorts = createRoute({
  path: "/sessions/{sessionId}/ports",
  method: "get",
  summary: "List a code session's open ports",
  description:
    "The TCP ports listening in the session's sandbox, with the process that owns each, whoever started it.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionPortsResponseSchema,
      description: "Open ports",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListSessionPortsRoute = typeof listSessionPorts

export const openSessionPort = createRoute({
  path: "/sessions/{sessionId}/ports/{port}/open",
  method: "post",
  summary: "Open a code session's port in the browser",
  description:
    "Returns a preview URL for a listening port; a server bound only to localhost gets a relay. Anyone who can write in the channel can do this.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: portParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: openPortResponseSchema,
      description: "The port's URL",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type OpenSessionPortRoute = typeof openSessionPort

export const getSessionSetup = createRoute({
  path: "/sessions/{sessionId}/setup",
  method: "get",
  summary: "Read a code session's run setup",
  description:
    "The repo's .lor/environment.json as the session's sandbox has it: the install command and each service with whether it runs.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionSetupResponseSchema,
      description: "The run setup",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type GetSessionSetupRoute = typeof getSessionSetup

export const startSessionService = createRoute({
  path: "/sessions/{sessionId}/setup/services/{name}/start",
  method: "post",
  summary: "Start a service from a code session's run setup",
  description:
    "Runs the repo's install command, then the service's command, as a process that outlives Lor's turns. Returns at once; the setup shows when it listens. Anyone who can write in the channel can do this.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: serviceParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: startServiceResponseSchema,
      description: "Started, or already running",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type StartSessionServiceRoute = typeof startSessionService

const serviceActionErrors = {
  [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
  [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
  [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  [HttpStatusCodes.CONFLICT]: conflictSchema,
  [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
}

export const restartSessionService = createRoute({
  path: "/sessions/{sessionId}/setup/services/{name}/restart",
  method: "post",
  summary: "Restart a service from a code session's run setup",
  description:
    "Stops the service's processes and whatever else listens on its port, then starts it again. For a service stuck before it listens, or one running old code.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: serviceParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: startServiceResponseSchema,
      description: "Started again",
    }),
    ...serviceActionErrors,
  },
})

export type RestartSessionServiceRoute = typeof restartSessionService

export const stopSessionService = createRoute({
  path: "/sessions/{sessionId}/setup/services/{name}/stop",
  method: "post",
  summary: "Stop a service from a code session's run setup",
  description:
    "Stops the service's processes and whatever else listens on its port.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: serviceParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: stopServiceResponseSchema,
      description: "Stopped, or it was not running",
    }),
    ...serviceActionErrors,
  },
})

export type StopSessionServiceRoute = typeof stopSessionService

export const openSessionTerminal = createRoute({
  path: "/sessions/{sessionId}/terminal",
  method: "post",
  summary: "Open a terminal in a code session's sandbox",
  description:
    "Starts the terminal server if needed and returns a WebSocket URL to one of the caller's own shells (`tab`, 1 by default), with a short-lived token. A tab that has no shell yet gets one. Anyone who can write in the channel can do this.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema, query: openTerminalQuerySchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: openTerminalResponseSchema,
      description: "The terminal's WebSocket URL",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type OpenSessionTerminalRoute = typeof openSessionTerminal

export const listSessionTerminals = createRoute({
  path: "/sessions/{sessionId}/terminals",
  method: "get",
  summary: "List the caller's terminal tabs in a code session",
  description:
    "The caller's terminal tabs whose shells still run in the session's sandbox. Empty when the session has no sandbox.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionTerminalsResponseSchema,
      description: "The caller's terminal tabs",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ListSessionTerminalsRoute = typeof listSessionTerminals

export const closeSessionTerminal = createRoute({
  path: "/sessions/{sessionId}/terminals/{tab}",
  method: "delete",
  summary: "Close one of the caller's terminal tabs",
  description: "Ends the tab's shell and whatever runs in it.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: terminalTabParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: closeTerminalResponseSchema,
      description: "Closed, or it had no shell",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type CloseSessionTerminalRoute = typeof closeSessionTerminal

const browserErrors = {
  [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
  [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
  [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
  [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  [HttpStatusCodes.CONFLICT]: conflictSchema,
  [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
}

export const openSessionBrowser = createRoute({
  path: "/sessions/{sessionId}/browser",
  method: "post",
  summary: "Open the live view of a code session's browser",
  description:
    "Starts the sandbox's browser if needed and returns a WebSocket URL to its live view with a one-time token, and who has control. The view takes input only for the person in control. Anyone who can write in the channel can do this.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema, query: openBrowserQuerySchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: openBrowserResponseSchema,
      description: "The live view's WebSocket URL",
    }),
    ...browserErrors,
  },
})

export type OpenSessionBrowserRoute = typeof openSessionBrowser

export const getSessionPreview = createRoute({
  path: "/sessions/{sessionId}/preview",
  method: "get",
  summary: "A code session's preview, for a card in a chat",
  description:
    "The latest picture of the session's preview, whether someone is watching it live now, whether you may watch it, and the pull request it merged as once archived. Never wakes the sandbox.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: sessionPreviewResponseSchema,
      description: "The preview's state",
    }),
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
  },
})

export type GetSessionPreviewRoute = typeof getSessionPreview

const shareResponses = {
  [HttpStatusCodes.OK]: jsonContent({
    schema: browserShareResponseSchema,
    description: "The session's preview link, or null without one",
  }),
  ...browserErrors,
}

export const getSessionBrowserShare = createRoute({
  path: "/sessions/{sessionId}/browser/share",
  method: "get",
  summary: "Read a code session's preview link",
  description:
    "The link that opens this session's browser outside the app, for anyone who can write in the channel.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: shareResponses,
})

export type GetSessionBrowserShareRoute = typeof getSessionBrowserShare

export const setSessionBrowserShare = createRoute({
  path: "/sessions/{sessionId}/browser/share",
  method: "put",
  summary: "Create or change a code session's preview link",
  description:
    "Creates the link, or changes who it lets in and renews it for 7 days. Private: people in the workspace, signed in. Public: anyone watches; signed-in Lor accounts point and annotate.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: browserShareRequestSchema,
      description: "Who the link lets in",
    }),
  },
  hide: true,
  responses: shareResponses,
})

export type SetSessionBrowserShareRoute = typeof setSessionBrowserShare

export const deleteSessionBrowserShare = createRoute({
  path: "/sessions/{sessionId}/browser/share",
  method: "delete",
  summary: "Turn off a code session's preview link",
  description: "The link stops opening at once. A new one has a new URL.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: shareResponses,
})

export type DeleteSessionBrowserShareRoute = typeof deleteSessionBrowserShare

export const markSessionBrowserSeen = createRoute({
  path: "/sessions/{sessionId}/browser/seen",
  method: "post",
  summary: "Say the session browser's live view is open",
  description:
    "Sent every minute by an open live view, so a public preview link's signed-out visitors may watch alongside. With `annotations`, also stores the page's annotations.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: browserSeenRequestSchema,
      description: "Whether the annotations changed",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: browserSeenResponseSchema,
      description: "Recorded",
    }),
    ...browserErrors,
  },
})

export type MarkSessionBrowserSeenRoute = typeof markSessionBrowserSeen

export const setSessionBrowserControl = createRoute({
  path: "/sessions/{sessionId}/browser/control",
  method: "post",
  summary: "Take or hand back control of a code session's browser",
  description:
    "Taking control pauses Lor's browser commands and moves the caller's live view to input; it replaces whoever had control. Handing back works for the person in control. Everyone in the session is told.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: browserControlRequestSchema,
      description: "Take (true) or hand back (false)",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: browserControlResponseSchema,
      description: "Who has control now",
    }),
    ...browserErrors,
  },
})

export type SetSessionBrowserControlRoute = typeof setSessionBrowserControl

export const openSessionBrowserPage = createRoute({
  path: "/sessions/{sessionId}/browser/open",
  method: "post",
  summary: "Show a sandbox page in a code session's browser",
  description:
    "Navigates the session browser to http://localhost:{port}{path}. Refused while someone else has control.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: openBrowserPageRequestSchema,
      description: "The sandbox port and path",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: openBrowserPageResponseSchema,
      description: "The page is opening",
    }),
    ...browserErrors,
  },
})

export type OpenSessionBrowserPageRoute = typeof openSessionBrowserPage

export const annotateSessionBrowser = createRoute({
  path: "/sessions/{sessionId}/browser/annotate",
  method: "post",
  summary: "Annotate the page in a code session's browser",
  description:
    "Turns on the browser's element picker and waits up to about 50 seconds for a click, then draws a numbered pin and a note box on the page and returns the element and a cropped screenshot. Also waits for a note to be saved, stops picking, or clears this person's annotations. Picking needs control of the browser.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: browserAnnotateRequestSchema,
      description: "Pick, wait, stop or clear",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: browserAnnotateResponseSchema,
      description: "The picked element, the note, or what happened",
    }),
    ...browserErrors,
  },
})

export type AnnotateSessionBrowserRoute = typeof annotateSessionBrowser

export const applySessionEnvironment = createRoute({
  path: "/sessions/{sessionId}/environment/apply",
  method: "post",
  summary: "Write a code session's environment into its sandbox",
  description:
    "Writes the session environment's current env files into its sandbox now, instead of on Lor's next turn. Never creates a sandbox. Anyone who can write in the channel can do this.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: { params: sessionParamsSchema },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: applyEnvironmentResponseSchema,
      description: "Whether the files were written",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type ApplySessionEnvironmentRoute = typeof applySessionEnvironment

export const updateSessionSetup = createRoute({
  path: "/sessions/{sessionId}/setup",
  method: "patch",
  summary: "Change a code session's environment or sandbox size",
  description:
    "Anyone who can write in the channel can do this. A new environment's files are written into the sandbox now. A new size replaces the sandbox: its work folder comes back from the newest checkpoint, and installed packages, running servers and other files are lost. Refused while Lor is working in the session.",
  tags: ["Sessions"],
  middleware: [sessionAuthMiddleware] as const,
  request: {
    params: sessionParamsSchema,
    body: jsonContent({
      schema: updateSessionSetupRequestSchema,
      description: "The environment and size to use",
    }),
  },
  hide: true,
  responses: {
    [HttpStatusCodes.OK]: jsonContent({
      schema: updateSessionSetupResponseSchema,
      description: "The updated session",
    }),
    [HttpStatusCodes.BAD_REQUEST]: badRequestSchema,
    [HttpStatusCodes.UNAUTHORIZED]: unauthorizedSchema,
    [HttpStatusCodes.FORBIDDEN]: forbiddenSchema,
    [HttpStatusCodes.NOT_FOUND]: notFoundSchema,
    [HttpStatusCodes.CONFLICT]: conflictSchema,
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: internalServerErrorSchema,
  },
})

export type UpdateSessionSetupRoute = typeof updateSessionSetup
