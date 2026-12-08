import type { IntegrationProvider } from "@repo/db/schema"
import { attioProvider } from "./attio"
import { fetchAttioSourceItem } from "./attio-ingest"
import { betterstackProvider } from "./betterstack"
import { circlebackProvider } from "./circleback"
import { cloudwatchProvider } from "./cloudwatch"
import { datadogProvider } from "./datadog"
import { fetchGithubSourceItem, githubProvider } from "./github"
import { fetchGranolaSourceItem, granolaProvider } from "./granola"
import { fetchLinearSourceItem, linearProvider } from "./linear"
import { notionProvider } from "./notion"
import { posthogProvider } from "./posthog"
import { railwayProvider } from "./railway"
import type { SourceFetcher, SourceProvider } from "./types"
import { webhookProvider } from "./webhook"

// Exhaustive over integrationProviderEnum — a new provider value without a
// SourceProvider here is a compile error (was a silent Partial map before).
const providers: Record<IntegrationProvider, SourceProvider> = {
  github: githubProvider,
  linear: linearProvider,
  datadog: datadogProvider,
  attio: attioProvider,
  notion: notionProvider,
  cloudwatch: cloudwatchProvider,
  betterstack: betterstackProvider,
  granola: granolaProvider,
  circleback: circlebackProvider,
  railway: railwayProvider,
  posthog: posthogProvider,
  webhook: webhookProvider,
}

export function getSourceProvider(
  provider: IntegrationProvider
): SourceProvider {
  return providers[provider]
}

// Providers whose items are ingested into `source`, each with its refetch.
// reference/planned/context-engine-phase-2.md.
export const SOURCE_FETCHERS = {
  github: fetchGithubSourceItem,
  linear: fetchLinearSourceItem,
  attio: fetchAttioSourceItem,
  granola: fetchGranolaSourceItem,
} satisfies Partial<Record<IntegrationProvider, SourceFetcher>>

export type IngestedProvider = keyof typeof SOURCE_FETCHERS

export function isIngestedProvider(
  provider: IntegrationProvider
): provider is IngestedProvider {
  return provider in SOURCE_FETCHERS
}

export {
  ATTIO_REQUIRED_READ_SCOPES,
  ATTIO_WEBHOOK_SCOPE,
  ATTIO_WRITE_SCOPES,
  type AttioCallRecording,
  type AttioTranscriptSegment,
  attioRequest,
  connectAttio,
  deleteAttioWebhook,
  fetchAttioCallRecording,
  formatAttioTranscript,
  getAttioAccessToken,
} from "./attio"
export { attioNoteKey, attioRecordingKey } from "./attio-ingest"
export {
  BETTERSTACK_WEBHOOK_HEADER,
  connectBetterstack,
  decryptBetterstackWebhookSecret,
  deleteBetterstackWebhooks,
  getBetterstackApiToken,
  newBetterstackWebhookSecret,
  registerBetterstackWebhooks,
} from "./betterstack"
export {
  CIRCLEBACK_MEETING_KIND,
  type CirclebackMeeting,
  circlebackAttendees,
  circlebackMeetingUrl,
  circlebackMinutes,
  circlebackSourceItem,
  circlebackTitle,
  connectCircleback,
  formatCirclebackActionItems,
  formatCirclebackTranscript,
} from "./circleback"
export { connectCloudwatch } from "./cloudwatch"
export { connectDatadog } from "./datadog"
export {
  type FetchedIssue,
  fetchIssueOrPr,
  getInstallationOverview,
  type InstallationRepo,
  type IssueSearchHit,
  listInstallationRepos,
  searchIssues,
} from "./github"
export {
  connectGranola,
  deleteGranolaWebhook,
  fetchGranolaNote,
  formatGranolaTranscript,
  GRANOLA_MEETING_KIND,
  type GranolaConnectError,
  type GranolaNote,
  getGranolaApiKey,
  granolaAttendees,
  granolaMeetingAt,
  granolaMinutes,
} from "./granola"
export { connectLinear, getLinearAccessToken } from "./linear"
export {
  connectNotion,
  getNotionAccessToken,
  NOTION_API_VERSION,
  NOTION_REQUIRED_CAPABILITIES,
  notionCall,
} from "./notion"
export {
  connectPosthog,
  createPosthogWebhook,
  decryptPosthogWebhookSecret,
  deletePosthogWebhook,
  getPosthogAccessToken,
  newPosthogWebhookSecret,
  POSTHOG_WEBHOOK_EVENTS,
  POSTHOG_WEBHOOK_HEADER,
  type PosthogConnectError,
  type PosthogRegion,
  posthogAuthorizeUrl,
  posthogProjectUrl,
  posthogWebhookActive,
  registerPosthogClient,
} from "./posthog"
export {
  connectRailway,
  createRailwayWebhook,
  decryptRailwayWebhookSecret,
  deleteRailwayWebhook,
  deleteRailwayWebhooksWithToken,
  getRailwayAccessToken,
  listRailwayProjects,
  listRailwayProjectsWithToken,
  RAILWAY_WEBHOOK_HEADER,
  RailwayApiError,
  type RailwayProjectList,
  type RailwayProjectSummary,
  railwayAuthorizeUrl,
  railwayDeploymentUrl,
  railwayGraphqlWithToken,
  railwayProjectUrl,
  railwayServiceUrl,
  updateRailwayWebhook,
} from "./railway"
export type {
  ConnectionRef,
  SourceFetch,
  SourceFetcher,
  SourceProvider,
} from "./types"
