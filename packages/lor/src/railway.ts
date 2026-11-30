import { and, db, eq, isNotNull, isNull, or, schema } from "@repo/db"
import { tool } from "ai"
import { z } from "zod"
import {
  listRailwayProjects,
  RailwayApiError,
  railwayDeploymentUrl,
  railwayGraphql,
  railwayProjectUrl,
  railwayServiceUrl,
} from "./providers/railway"

// Railway projects, deployments and logs through Login with Railway, plus the
// restart / redeploy / rollback write tools. reference/railway-connector.md.

const PROJECT_DETAILS_BATCH = 50
const PAGE = 100
// Bounds on paging through environments, services and volumes; past them a
// result says it is incomplete.
const PAGES_MAX = 5
// Service summaries per list_railway_services call, across all environments.
const SERVICES_MAX = 100
const DEPLOYMENTS_DEFAULT = 10
const DEPLOYMENTS_MAX = 50
const LOGS_DEFAULT = 100
const LOGS_MAX = 500
const LOG_LINE_MAX = 2_000
const LOGS_OUTPUT_MAX = 60_000

// Services Lor must not restart without the person's go-ahead: databases
// (by image, repo, template or name) and anything with a volume attached.
const DATABASE_HINT =
  /postgres|postgis|pgvector|timescale|mysql|mariadb|redis|valkey|dragonfly|keydb|mongo|clickhouse|minio|elasticsearch|opensearch|rabbitmq|kafka|cockroach|surrealdb|neo4j|cassandra|scylla|influx|qdrant|weaviate|meilisearch|typesense|\bdb\b|database/i

const railwayContext = z.object({
  externalId: z.string(),
  workspaceId: z.string().optional(),
  runId: z.string().optional(),
})

export async function resolveWorkspaceRailway(
  workspaceId: string
): Promise<{ externalId: string } | null> {
  const conn = await db
    .select({ externalId: schema.integrationConnection.externalId })
    .from(schema.integrationConnection)
    .where(
      and(
        eq(schema.integrationConnection.workspaceId, workspaceId),
        eq(schema.integrationConnection.provider, "railway"),
        eq(schema.integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((r) => r[0])
  return conn ? { externalId: conn.externalId } : null
}

const idInput = (what: string) =>
  z.string().trim().min(1).max(100).describe(what)

const errorOf = (err: unknown) => ({
  error: err instanceof Error ? err.message : "Railway request failed",
})

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text

type PageInfo = { hasNextPage: boolean; endCursor: string | null }
const PAGE_INFO = "pageInfo { hasNextPage endCursor }"

type DeploymentMeta = {
  commitHash?: string
  commitMessage?: string
  commitAuthor?: string
  branch?: string
  repo?: string
  image?: string
  serviceManifest?: { source?: { image?: string; repo?: string } }
}

const DEPLOYMENT_FIELDS = `id status createdAt updatedAt statusUpdatedAt staticUrl
  canRollback canRedeploy meta projectId serviceId environmentId
  service { name } environment { name isEphemeral }`

type DeploymentNode = {
  id: string
  status: string
  createdAt: string
  updatedAt: string
  statusUpdatedAt: string | null
  staticUrl: string | null
  canRollback: boolean
  canRedeploy: boolean
  meta: DeploymentMeta | null
  projectId: string
  serviceId: string | null
  environmentId: string
  service: { name: string } | null
  environment: { name: string; isEphemeral: boolean } | null
}

function deploymentSummary(d: DeploymentNode) {
  const meta = d.meta ?? {}
  return {
    id: d.id,
    status: d.status,
    service: d.service?.name ?? null,
    serviceId: d.serviceId,
    environment: d.environment?.name ?? null,
    environmentId: d.environmentId,
    createdAt: d.createdAt,
    statusUpdatedAt: d.statusUpdatedAt,
    branch: meta.branch ?? null,
    commit: meta.commitHash ? meta.commitHash.slice(0, 7) : null,
    commitMessage: meta.commitMessage
      ? clip(meta.commitMessage.split("\n")[0] ?? "", 160)
      : null,
    commitAuthor: meta.commitAuthor ?? null,
    canRollback: d.canRollback,
    canRedeploy: d.canRedeploy,
    appUrl: d.staticUrl ? `https://${d.staticUrl}` : null,
    url: d.serviceId
      ? railwayDeploymentUrl({
          projectId: d.projectId,
          serviceId: d.serviceId,
          environmentId: d.environmentId,
          deploymentId: d.id,
        })
      : railwayProjectUrl(d.projectId),
  }
}

async function getDeployment(externalId: string, id: string) {
  const data = await railwayGraphql<{ deployment: DeploymentNode }>(
    externalId,
    `query LorRailwayDeployment($id: String!) { deployment(id: $id) { ${DEPLOYMENT_FIELDS} } }`,
    { id }
  )
  return data.deployment
}

type ServiceInstanceInfo = {
  serviceName: string
  source: { image: string | null; repo: string | null } | null
  latestDeployment: DeploymentNode | null
}

async function getServiceInstance(
  externalId: string,
  serviceId: string,
  environmentId: string
) {
  const data = await railwayGraphql<{
    serviceInstance: ServiceInstanceInfo
    service: { projectId: string }
  }>(
    externalId,
    `query LorRailwayServiceInstance($serviceId: String!, $environmentId: String!) {
      serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
        serviceName source { image repo }
        latestDeployment { ${DEPLOYMENT_FIELDS} }
      }
      service(id: $serviceId) { projectId }
    }`,
    { serviceId, environmentId }
  )
  return { ...data.serviceInstance, projectId: data.service.projectId }
}

// Whether any volume in the environment is mounted on the service. null when
// the volumes couldn't all be read (more than the page bound).
async function hasVolume(
  externalId: string,
  serviceId: string,
  environmentId: string
): Promise<boolean | null> {
  let after: string | null = null
  for (let page = 0; page < PAGES_MAX; page++) {
    const data: {
      environment: {
        volumeInstances: {
          edges: { node: { serviceId: string | null } }[]
          pageInfo: PageInfo
        }
      }
    } = await railwayGraphql(
      externalId,
      `query LorRailwayVolumes($environmentId: String!, $first: Int, $after: String) {
        environment(id: $environmentId) {
          volumeInstances(first: $first, after: $after) { edges { node { serviceId } } ${PAGE_INFO} }
        }
      }`,
      { environmentId, first: PAGE, after }
    )
    const { edges, pageInfo } = data.environment.volumeInstances
    if (edges.some((e) => e.node.serviceId === serviceId)) return true
    if (!(pageInfo.hasNextPage && pageInfo.endCursor)) return false
    after = pageInfo.endCursor
  }
  return null
}

// Why acting on this service needs the person's explicit go-ahead, or null.
// Fails safe: anything that can't be established counts as stateful. The
// target deployment's own metadata is checked too, for restarts and rollbacks
// of a deployment other than the current config.
async function statefulReason(
  externalId: string,
  instance: ServiceInstanceInfo,
  serviceId: string,
  environmentId: string,
  target: DeploymentNode | null
): Promise<string | null> {
  let volume: boolean | null
  try {
    volume = await hasVolume(externalId, serviceId, environmentId)
  } catch {
    volume = null
  }
  if (volume === true) return "it has a volume attached"
  if (volume === null) {
    return "Lor couldn't check all of the environment's volumes"
  }
  // The target and the running deployment are both checked: either one
  // being a database is reason enough.
  const metas = [target?.meta, instance.latestDeployment?.meta]
  const candidates = [
    instance.source?.image,
    instance.source?.repo,
    instance.serviceName,
    ...metas.flatMap((meta) => [
      meta?.image,
      meta?.repo,
      meta?.serviceManifest?.source?.image,
      meta?.serviceManifest?.source?.repo,
    ]),
  ].filter((value): value is string => typeof value === "string")
  const hit = candidates.find((value) => DATABASE_HINT.test(value))
  return hit ? `it looks like a database (${clip(hit, 80)})` : null
}

// A model flag is not consent. Either the paused tool itself was approved,
// or a discretionary request with the exact action+target was approved in this
// run. The worker has checked the resolver and claimed that decision for it.
// Claimed atomically (executed_at) before Railway is called, so one approval
// authorizes at most one write attempt whatever its outcome; null: none left.
async function claimConfirmation(
  context: z.infer<typeof railwayContext>,
  toolCallId: string,
  toolName: string,
  action: string
): Promise<string | null> {
  if (!context.workspaceId || !context.runId) return null
  const unused = and(
    eq(schema.approval.workspaceId, context.workspaceId),
    eq(schema.approval.consumedByRunId, context.runId),
    eq(schema.approval.status, "approved"),
    isNotNull(schema.approval.resolvedBy),
    isNull(schema.approval.executedAt)
  )
  const candidates = await db
    .select({ id: schema.approval.id })
    .from(schema.approval)
    .where(
      and(
        unused,
        or(
          and(
            eq(schema.approval.kind, "policy"),
            eq(schema.approval.toolName, toolName),
            eq(schema.approval.toolCallId, toolCallId)
          ),
          and(
            eq(schema.approval.kind, "request"),
            eq(schema.approval.action, action)
          )
        )
      )
    )
    .limit(5)
  for (const candidate of candidates) {
    const claimed = await db
      .update(schema.approval)
      .set({ executedAt: new Date() })
      .where(and(eq(schema.approval.id, candidate.id), unused))
      .returning({ id: schema.approval.id })
    if (claimed[0]) return claimed[0].id
  }
  return null
}

function needsConfirmation(service: string, reason: string, action: string) {
  const description = `Confirm ${action} on ${service}: it may be stateful (${reason}). This can drop connections or lose in-flight writes.`
  return {
    error:
      "Not done: this stateful action needs a recorded approval. Call request_approval with the action and description below, then retry after it is approved. If request_approval is unavailable, a workspace admin can enable this tool's approval gate in Settings.",
    action,
    description,
    outcome: "failed" as const,
    needsConfirmation: true,
  }
}

const confirmDatabaseInput = z
  .boolean()
  .optional()
  .describe(
    "Legacy hint only; stateful writes require a recorded approval for the action and target"
  )

// One write mutation, never retried automatically: a timeout or 5xx may
// follow an applied change. Railway returns true when it accepted it. A
// claimed approval stays spent on every outcome.
async function runWrite(
  externalId: string,
  query: string,
  variables: Record<string, unknown>,
  field: string
): Promise<{ ok: true } | { error: string; outcome: "failed" | "unknown" }> {
  try {
    const data = await railwayGraphql<Record<string, unknown>>(
      externalId,
      query,
      variables
    )
    if (data[field] === true) return { ok: true }
    if (data[field] === false) {
      return { error: "Railway declined the change.", outcome: "failed" }
    }
    return {
      error:
        "Railway didn't confirm whether the change applied. Check the service's latest deployment with list_railway_deployments before doing anything else; do not automatically repeat this action.",
      outcome: "unknown",
    }
  } catch (err) {
    if (err instanceof RailwayApiError && err.unknownOutcome) {
      return {
        error: `${err.message} The change may or may not have applied. Check the service's latest deployment with list_railway_deployments before doing anything else; do not automatically repeat this action.`,
        outcome: "unknown",
      }
    }
    return { ...errorOf(err), outcome: "failed" }
  }
}

// Same windowing as the Railway CLI's anchored logs (http, environment).
// Callers validate start <= end first.
function anchoredWindow(limit: number, start?: string, end?: string) {
  if (!(start || end)) return { beforeLimit: limit }
  const anchor = end ?? new Date().toISOString()
  return {
    beforeLimit: limit,
    beforeDate: start ?? new Date(0).toISOString(),
    anchorDate: anchor,
    afterDate: anchor,
    afterLimit: 0,
  }
}

function invalidWindow(start?: string, end?: string): string | null {
  const from = start ? Date.parse(start) : null
  const to = end ? Date.parse(end) : null
  if (from !== null && to !== null && from > to) {
    return "startDate is after endDate. Swap them or pick a window where startDate comes first."
  }
  if (from !== null && to === null && from > Date.now()) {
    return "startDate is in the future. Pick a startDate in the past, or pass an endDate."
  }
  return null
}

const LOG_FIELDS = "timestamp message severity attributes { key value }"

type LogLine = {
  timestamp: string
  message: string
  severity: string | null
  attributes: { key: string; value: string }[]
}

type HttpLogLine = {
  timestamp: string
  method: string
  path: string
  httpStatus: number
  totalDuration: number
  host: string
  requestId: string
  upstreamErrors: string
  edgeRegion: string
}

function fitLogs<T>(lines: T[]): { lines: T[]; truncated: boolean } {
  const kept: T[] = []
  let size = 0
  // Newest last: keep the most recent lines when the output is too big.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as T
    size += JSON.stringify(line).length
    if (size > LOGS_OUTPUT_MAX)
      return { lines: kept.reverse(), truncated: true }
    kept.push(line)
  }
  return { lines: kept.reverse(), truncated: false }
}

type EnvironmentNode = { id: string; name: string; isEphemeral: boolean }

type ServiceInstanceNode = {
  serviceId: string
  serviceName: string
  source: { image: string | null; repo: string | null } | null
  latestDeployment: DeploymentNode | null
}

const SERVICE_INSTANCE_FIELDS = `serviceId serviceName source { image repo }
  latestDeployment { ${DEPLOYMENT_FIELDS} }`

// A project's environments, paged within PAGES_MAX.
async function projectEnvironments(
  externalId: string,
  projectId: string,
  environmentId?: string
) {
  if (environmentId) {
    const data = await railwayGraphql<{
      environment: (EnvironmentNode & { projectId: string }) | null
    }>(
      externalId,
      `query LorRailwayEnvironment($id: String!) { environment(id: $id) { id name isEphemeral projectId } }`,
      { id: environmentId }
    )
    return {
      environments:
        data.environment?.projectId === projectId ? [data.environment] : [],
      truncated: false,
    }
  }
  const environments: EnvironmentNode[] = []
  let after: string | null = null
  for (let page = 0; page < PAGES_MAX; page++) {
    const data: {
      environments: { edges: { node: EnvironmentNode }[]; pageInfo: PageInfo }
    } = await railwayGraphql(
      externalId,
      `query LorRailwayEnvironments($projectId: String!, $first: Int, $after: String) {
        environments(projectId: $projectId, first: $first, after: $after) {
          edges { node { id name isEphemeral } } ${PAGE_INFO}
        }
      }`,
      { projectId, first: PAGE, after }
    )
    environments.push(...data.environments.edges.map((e) => e.node))
    const { pageInfo } = data.environments
    if (!(pageInfo.hasNextPage && pageInfo.endCursor)) {
      return { environments, truncated: false }
    }
    after = pageInfo.endCursor
  }
  return { environments, truncated: true }
}

// Up to `limit` of one environment's services from `after`; `next` is the
// cursor for the rest, or null when the environment is done.
async function environmentServices(
  externalId: string,
  environmentId: string,
  after: string | null,
  limit: number
) {
  const services: ServiceInstanceNode[] = []
  while (services.length < limit) {
    const data: {
      environment: {
        serviceInstances: {
          edges: { node: ServiceInstanceNode }[]
          pageInfo: PageInfo
        }
      }
    } = await railwayGraphql(
      externalId,
      `query LorRailwayEnvironmentServices($environmentId: String!, $first: Int, $after: String) {
        environment(id: $environmentId) {
          serviceInstances(first: $first, after: $after) {
            edges { node { ${SERVICE_INSTANCE_FIELDS} } } ${PAGE_INFO}
          }
        }
      }`,
      { environmentId, first: Math.min(PAGE, limit - services.length), after }
    )
    const { edges, pageInfo } = data.environment.serviceInstances
    services.push(...edges.map((e) => e.node))
    if (!(pageInfo.hasNextPage && pageInfo.endCursor)) {
      return { services, next: null }
    }
    after = pageInfo.endCursor
  }
  return { services, next: after }
}

// list_railway_services' continuation: the environment to resume in and the
// service cursor inside it.
const servicesCursor = z.object({ e: z.string(), a: z.string().nullable() })

function encodeServicesCursor(value: z.infer<typeof servicesCursor>) {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function decodeServicesCursor(raw: string) {
  try {
    return servicesCursor.parse(
      JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))
    )
  } catch {
    return null
  }
}

export const railwayTools = {
  list_railway_projects: tool({
    description:
      "List the Railway projects the connected Railway account shared with Lor, with each project's workspace, environments and services. Start here to find project, environment and service ids. PR (ephemeral) environments are left out unless includePreview is true. When truncated is true some projects, environments or services are missing; use list_railway_services for one project's full list.",
    inputSchema: z.object({
      includePreview: z
        .boolean()
        .optional()
        .describe("also list PR (ephemeral) environments"),
    }),
    contextSchema: railwayContext,
    execute: async ({ includePreview }, { context }) => {
      try {
        const listed = await listRailwayProjects(context.externalId)
        if (listed.projects.length === 0) {
          return { projects: [], truncated: listed.truncated }
        }
        type Detail = {
          id: string
          environments: {
            edges: { node: EnvironmentNode }[]
            pageInfo: PageInfo
          }
          services: {
            edges: { node: { id: string; name: string } }[]
            pageInfo: PageInfo
          }
        }
        const details = new Map<string, Detail>()
        for (
          let i = 0;
          i < listed.projects.length;
          i += PROJECT_DETAILS_BATCH
        ) {
          const batch = listed.projects.slice(i, i + PROJECT_DETAILS_BATCH)
          const data = await railwayGraphql<{ projectsByIds: Detail[] }>(
            context.externalId,
            `query LorRailwayProjects($ids: [String!]!) {
              projectsByIds(ids: $ids) {
                id
                environments(first: ${PAGE}) { edges { node { id name isEphemeral } } ${PAGE_INFO} }
                services(first: ${PAGE}) { edges { node { id name } } ${PAGE_INFO} }
              }
            }`,
            { ids: batch.map((p) => p.id) }
          )
          for (const detail of data.projectsByIds) {
            details.set(detail.id, detail)
          }
        }
        let truncated = listed.truncated
        const projects = listed.projects.map((p) => {
          const detail = details.get(p.id)
          const moreEnvironments = detail?.environments.pageInfo.hasNextPage
          const moreServices = detail?.services.pageInfo.hasNextPage
          if (moreEnvironments || moreServices) truncated = true
          return {
            id: p.id,
            name: p.name,
            workspace: p.workspaceName,
            url: railwayProjectUrl(p.id),
            environments: (detail?.environments.edges ?? [])
              .map((e) => e.node)
              .filter((e) => includePreview || !e.isEphemeral)
              .map((e) => ({
                id: e.id,
                name: e.name,
                ...(e.isEphemeral ? { preview: true } : {}),
              })),
            services: (detail?.services.edges ?? []).map((e) => e.node),
            ...(moreEnvironments || moreServices
              ? { moreInListRailwayServices: true }
              : {}),
          }
        })
        return { projects, truncated }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  list_railway_services: tool({
    description:
      "List a Railway project's services per environment with each one's latest deployment (status, commit, branch, time) and source image or repo. Use it to check what is up, crashed or failing before acting. Returns up to 100 services per call; when nextCursor is set, pass it as cursor for the rest. When truncated is true some environments are missing; narrow with environmentId.",
    inputSchema: z.object({
      projectId: idInput("the project's id from list_railway_projects"),
      environmentId: idInput("only this environment").optional(),
      includePreview: z
        .boolean()
        .optional()
        .describe("also include PR (ephemeral) environments"),
      cursor: z
        .string()
        .max(2000)
        .optional()
        .describe("nextCursor from a previous call, with the same filters"),
    }),
    contextSchema: railwayContext,
    execute: async (
      { projectId, environmentId, includePreview, cursor },
      { context }
    ) => {
      const resume = cursor ? decodeServicesCursor(cursor) : null
      if (cursor && !resume) {
        return { error: "That cursor isn't valid; start again without it." }
      }
      try {
        const listed = await projectEnvironments(
          context.externalId,
          projectId,
          environmentId
        )
        const environments = listed.environments.filter((e) =>
          environmentId
            ? e.id === environmentId
            : includePreview || !e.isEphemeral
        )
        if (environmentId && environments.length === 0) {
          return {
            error: listed.truncated
              ? "That environment wasn't among the project's first environments Lor read."
              : "That environment isn't in this project.",
          }
        }
        const truncated = listed.truncated && !environmentId
        let start = 0
        if (resume) {
          start = environments.findIndex((e) => e.id === resume.e)
          if (start < 0) {
            return {
              error:
                "That cursor's environment is gone; start again without it.",
            }
          }
        }
        const result = []
        let budget = SERVICES_MAX
        let nextCursor: string | null = null
        for (let i = start; i < environments.length; i++) {
          const env = environments[i]
          if (!env) break
          if (budget === 0) {
            nextCursor = encodeServicesCursor({ e: env.id, a: null })
            break
          }
          const { services, next } = await environmentServices(
            context.externalId,
            env.id,
            i === start ? (resume?.a ?? null) : null,
            budget
          )
          budget -= services.length
          if (next) nextCursor = encodeServicesCursor({ e: env.id, a: next })
          result.push({
            id: env.id,
            name: env.name,
            services: services.map((node) => ({
              id: node.serviceId,
              name: node.serviceName,
              source: node.source?.image ?? node.source?.repo ?? null,
              url: railwayServiceUrl(projectId, node.serviceId, env.id),
              latestDeployment: node.latestDeployment
                ? deploymentSummary(node.latestDeployment)
                : null,
            })),
          })
          if (next) break
        }
        return {
          url: railwayProjectUrl(projectId),
          environments: result,
          truncated,
          nextCursor,
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  list_railway_deployments: tool({
    description:
      "List recent Railway deployments, newest first, for a project, service and/or environment, optionally by status. Each has its status, commit, branch, times, whether it can be rolled back to (canRollback) and a dashboard link. When nextCursor is set there are more; pass it as cursor for the next page.",
    inputSchema: z.object({
      projectId: idInput("the project's id").optional(),
      serviceId: idInput("the service's id").optional(),
      environmentId: idInput("the environment's id").optional(),
      status: z
        .array(
          z.enum([
            "BUILDING",
            "CRASHED",
            "DEPLOYING",
            "FAILED",
            "INITIALIZING",
            "NEEDS_APPROVAL",
            "QUEUED",
            "REMOVED",
            "REMOVING",
            "SKIPPED",
            "SLEEPING",
            "SUCCESS",
            "WAITING",
          ])
        )
        .max(13)
        .optional()
        .describe("only deployments in these statuses"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(DEPLOYMENTS_MAX)
        .optional()
        .describe(`how many (default ${DEPLOYMENTS_DEFAULT})`),
      cursor: z
        .string()
        .max(500)
        .optional()
        .describe("nextCursor from a previous call"),
    }),
    contextSchema: railwayContext,
    execute: async (input, { context }) => {
      if (!(input.projectId || input.serviceId)) {
        return { error: "Pass a projectId or a serviceId." }
      }
      try {
        const data = await railwayGraphql<{
          deployments: {
            edges: { node: DeploymentNode }[]
            pageInfo: PageInfo
          }
        }>(
          context.externalId,
          `query LorRailwayDeployments($input: DeploymentListInput!, $first: Int, $after: String) {
            deployments(input: $input, first: $first, after: $after) {
              edges { node { ${DEPLOYMENT_FIELDS} } } ${PAGE_INFO}
            }
          }`,
          {
            first: input.limit ?? DEPLOYMENTS_DEFAULT,
            after: input.cursor,
            input: {
              projectId: input.projectId,
              serviceId: input.serviceId,
              environmentId: input.environmentId,
              ...(input.status?.length ? { status: { in: input.status } } : {}),
            },
          }
        )
        const { pageInfo } = data.deployments
        return {
          deployments: data.deployments.edges.map((e) =>
            deploymentSummary(e.node)
          ),
          nextCursor: pageInfo.hasNextPage ? pageInfo.endCursor : null,
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  get_railway_logs: tool({
    description:
      "Read Railway logs. type runtime (a deployment's app output, the default), build (its build), http (its HTTP requests) or environment (every service in an environment). Pass a deploymentId, or a serviceId with an environmentId for its latest deployment; environment logs need an environmentId. filter takes Railway's log syntax, e.g. `@level:error`, `\"timeout\"`, `@httpStatus:>=500`, `@path:/api` with AND / OR / -. Bound the window with startDate/endDate (ISO, startDate first) and keep limit small.",
    inputSchema: z.object({
      type: z
        .enum(["runtime", "build", "http", "environment"])
        .optional()
        .describe("which logs (default runtime)"),
      deploymentId: idInput("the deployment's id").optional(),
      serviceId: idInput("the service's id, with environmentId").optional(),
      environmentId: idInput("the environment's id").optional(),
      filter: z
        .string()
        .trim()
        .max(500)
        .optional()
        .describe("Railway log filter, e.g. @level:error"),
      startDate: z
        .string()
        .datetime({ offset: true })
        .optional()
        .describe("ISO time: logs from"),
      endDate: z
        .string()
        .datetime({ offset: true })
        .optional()
        .describe("ISO time: logs until"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(LOGS_MAX)
        .optional()
        .describe(`how many lines (default ${LOGS_DEFAULT}, max ${LOGS_MAX})`),
    }),
    contextSchema: railwayContext,
    execute: async (input, { context }) => {
      const type = input.type ?? "runtime"
      const limit = input.limit ?? LOGS_DEFAULT
      const badWindow = invalidWindow(input.startDate, input.endDate)
      if (badWindow) return { error: badWindow }
      try {
        if (type === "environment") {
          if (!input.environmentId) {
            return { error: "Environment logs need an environmentId." }
          }
          const data = await railwayGraphql<{ environmentLogs: LogLine[] }>(
            context.externalId,
            `query LorRailwayEnvironmentLogs($environmentId: String!, $filter: String, $beforeLimit: Int, $beforeDate: String, $anchorDate: String, $afterDate: String, $afterLimit: Int) {
              environmentLogs(environmentId: $environmentId, filter: $filter, beforeLimit: $beforeLimit, beforeDate: $beforeDate, anchorDate: $anchorDate, afterDate: $afterDate, afterLimit: $afterLimit) { ${LOG_FIELDS} }
            }`,
            {
              environmentId: input.environmentId,
              filter: input.filter,
              ...anchoredWindow(limit, input.startDate, input.endDate),
            }
          )
          return logLines(type, data.environmentLogs.slice(-limit))
        }

        let deploymentId = input.deploymentId
        if (!deploymentId) {
          if (!(input.serviceId && input.environmentId)) {
            return {
              error:
                "Pass a deploymentId, or a serviceId with an environmentId.",
            }
          }
          const instance = await getServiceInstance(
            context.externalId,
            input.serviceId,
            input.environmentId
          )
          deploymentId = instance.latestDeployment?.id
          if (!deploymentId)
            return { error: "That service has no deployment yet." }
        }

        if (type === "http") {
          const data = await railwayGraphql<{ httpLogs: HttpLogLine[] }>(
            context.externalId,
            `query LorRailwayHttpLogs($deploymentId: String!, $filter: String, $beforeLimit: Int, $beforeDate: String, $anchorDate: String, $afterDate: String, $afterLimit: Int) {
              httpLogs(deploymentId: $deploymentId, filter: $filter, beforeLimit: $beforeLimit, beforeDate: $beforeDate, anchorDate: $anchorDate, afterDate: $afterDate, afterLimit: $afterLimit) {
                timestamp method path httpStatus totalDuration host requestId upstreamErrors edgeRegion
              }
            }`,
            {
              deploymentId,
              filter: input.filter,
              ...anchoredWindow(limit, input.startDate, input.endDate),
            }
          )
          const { lines, truncated } = fitLogs(
            data.httpLogs.slice(-limit).map((l) => ({
              timestamp: l.timestamp,
              request: `${l.method} ${l.host}${l.path}`,
              status: l.httpStatus,
              durationMs: l.totalDuration,
              requestId: l.requestId,
              ...(l.upstreamErrors ? { upstreamErrors: l.upstreamErrors } : {}),
            }))
          )
          return {
            type,
            deploymentId,
            count: lines.length,
            truncated,
            logs: lines,
          }
        }

        const field = type === "build" ? "buildLogs" : "deploymentLogs"
        const data = await railwayGraphql<Record<string, LogLine[]>>(
          context.externalId,
          `query LorRailwayLogs($deploymentId: String!, $limit: Int, $filter: String, $startDate: DateTime, $endDate: DateTime) {
            ${field}(deploymentId: $deploymentId, limit: $limit, filter: $filter, startDate: $startDate, endDate: $endDate) { ${LOG_FIELDS} }
          }`,
          {
            deploymentId,
            limit,
            filter: input.filter,
            startDate: input.startDate,
            endDate: input.endDate,
          }
        )
        return { ...logLines(type, data[field] ?? []), deploymentId }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  restart_railway_service: tool({
    description:
      "Restart a Railway deployment in place, without rebuilding (deploymentRestart). Pass a deploymentId, or a serviceId with an environmentId to restart its latest deployment. Read its status and logs first. A database, a service with a volume, or one Lor can't confirm is stateless is refused until the person gives recorded approval for this action and target through request_approval or the tool approval gate. Never automatically repeat after an unknown outcome.",
    inputSchema: z.object({
      deploymentId: idInput("the deployment to restart").optional(),
      serviceId: idInput("the service, with environmentId").optional(),
      environmentId: idInput("the environment").optional(),
      confirmDatabase: confirmDatabaseInput,
    }),
    contextSchema: railwayContext,
    execute: async (input, { context, toolCallId }) => {
      let target: {
        deployment: DeploymentNode
        instance: Awaited<ReturnType<typeof getServiceInstance>>
        serviceId: string
        environmentId: string
        reason: string | null
      }
      try {
        let deployment: DeploymentNode | null = null
        if (input.deploymentId) {
          deployment = await getDeployment(
            context.externalId,
            input.deploymentId
          )
        }
        const serviceId = deployment?.serviceId ?? input.serviceId
        const environmentId = deployment?.environmentId ?? input.environmentId
        if (!(serviceId && environmentId)) {
          return {
            error: "Pass a deploymentId, or a serviceId with an environmentId.",
          }
        }
        const instance = await getServiceInstance(
          context.externalId,
          serviceId,
          environmentId
        )
        deployment ??= instance.latestDeployment
        if (!deployment) {
          return { error: "That service has no deployment yet." }
        }
        target = {
          deployment,
          instance,
          serviceId,
          environmentId,
          reason: await statefulReason(
            context.externalId,
            instance,
            serviceId,
            environmentId,
            deployment
          ),
        }
      } catch (err) {
        return { ...errorOf(err), outcome: "failed" as const }
      }
      const action = `railway_restart:${target.deployment.id}`
      const approvalId = target.reason
        ? await claimConfirmation(
            context,
            toolCallId,
            "restart_railway_service",
            action
          )
        : null
      if (target.reason && !approvalId) {
        return needsConfirmation(
          target.instance.serviceName,
          target.reason,
          action
        )
      }
      const written = await runWrite(
        context.externalId,
        "mutation LorRailwayRestart($id: String!) { deploymentRestart(id: $id) }",
        { id: target.deployment.id },
        "deploymentRestart"
      )
      if (!("ok" in written)) return written
      return {
        restarted: true,
        service: target.instance.serviceName,
        serviceId: target.serviceId,
        environment: target.deployment.environment?.name ?? null,
        deploymentId: target.deployment.id,
        url: railwayDeploymentUrl({
          projectId: target.instance.projectId,
          serviceId: target.serviceId,
          environmentId: target.environmentId,
          deploymentId: target.deployment.id,
        }),
      }
    },
  }),

  redeploy_railway_service: tool({
    description:
      "Redeploy a Railway service's latest deployment in one environment (serviceInstanceRedeploy): Railway builds and deploys it again with the current variables. Read status and logs first. A database, a service with a volume, or one Lor can't confirm is stateless is refused until the person gives recorded approval for this action and target through request_approval or the tool approval gate. Never automatically repeat after an unknown outcome.",
    inputSchema: z.object({
      serviceId: idInput("the service to redeploy"),
      environmentId: idInput("the environment"),
      confirmDatabase: confirmDatabaseInput,
    }),
    contextSchema: railwayContext,
    execute: async (input, { context, toolCallId }) => {
      let instance: Awaited<ReturnType<typeof getServiceInstance>>
      let reason: string | null
      try {
        instance = await getServiceInstance(
          context.externalId,
          input.serviceId,
          input.environmentId
        )
        reason = await statefulReason(
          context.externalId,
          instance,
          input.serviceId,
          input.environmentId,
          instance.latestDeployment
        )
      } catch (err) {
        return { ...errorOf(err), outcome: "failed" as const }
      }
      const action = `railway_redeploy:${input.serviceId}:${input.environmentId}`
      const approvalId = reason
        ? await claimConfirmation(
            context,
            toolCallId,
            "redeploy_railway_service",
            action
          )
        : null
      if (reason && !approvalId) {
        return needsConfirmation(instance.serviceName, reason, action)
      }
      const written = await runWrite(
        context.externalId,
        `mutation LorRailwayRedeploy($serviceId: String!, $environmentId: String!) {
          serviceInstanceRedeploy(serviceId: $serviceId, environmentId: $environmentId)
        }`,
        { serviceId: input.serviceId, environmentId: input.environmentId },
        "serviceInstanceRedeploy"
      )
      if (!("ok" in written)) return written
      return {
        redeployed: true,
        service: instance.serviceName,
        serviceId: input.serviceId,
        environment: instance.latestDeployment?.environment?.name ?? null,
        previousDeploymentId: instance.latestDeployment?.id ?? null,
        url: railwayServiceUrl(
          instance.projectId,
          input.serviceId,
          input.environmentId
        ),
      }
    },
  }),

  rollback_railway_deployment: tool({
    description:
      "Roll a Railway service back to an earlier deployment (deploymentRollback): pass the id of the deployment to go back to, from list_railway_deployments, where canRollback must be true. A database, a service with a volume, or one Lor can't confirm is stateless is refused until the person gives recorded approval for this action and target through request_approval or the tool approval gate. Never automatically repeat after an unknown outcome.",
    inputSchema: z.object({
      deploymentId: idInput("the earlier deployment to roll back to"),
      confirmDatabase: confirmDatabaseInput,
    }),
    contextSchema: railwayContext,
    execute: async (input, { context, toolCallId }) => {
      let deployment: DeploymentNode
      let instance: Awaited<ReturnType<typeof getServiceInstance>>
      let reason: string | null
      try {
        deployment = await getDeployment(context.externalId, input.deploymentId)
        if (!deployment.canRollback) {
          return {
            error: `Railway can't roll back to deployment ${deployment.id} (status ${deployment.status}). Pick one with canRollback: true from list_railway_deployments.`,
            outcome: "failed" as const,
          }
        }
        if (!deployment.serviceId) {
          return {
            error: "That deployment has no service.",
            outcome: "failed" as const,
          }
        }
        instance = await getServiceInstance(
          context.externalId,
          deployment.serviceId,
          deployment.environmentId
        )
        reason = await statefulReason(
          context.externalId,
          instance,
          deployment.serviceId,
          deployment.environmentId,
          deployment
        )
      } catch (err) {
        return { ...errorOf(err), outcome: "failed" as const }
      }
      const action = `railway_rollback:${deployment.id}`
      const approvalId = reason
        ? await claimConfirmation(
            context,
            toolCallId,
            "rollback_railway_deployment",
            action
          )
        : null
      if (reason && !approvalId) {
        return needsConfirmation(instance.serviceName, reason, action)
      }
      const serviceId = deployment.serviceId
      if (!serviceId) return { error: "That deployment has no service." }
      const written = await runWrite(
        context.externalId,
        "mutation LorRailwayRollback($id: String!) { deploymentRollback(id: $id) }",
        { id: deployment.id },
        "deploymentRollback"
      )
      if (!("ok" in written)) return written
      return {
        rolledBack: true,
        service: instance.serviceName,
        serviceId,
        environment: deployment.environment?.name ?? null,
        toDeployment: deploymentSummary(deployment),
        url: railwayServiceUrl(
          deployment.projectId,
          serviceId,
          deployment.environmentId
        ),
      }
    },
  }),
}

Object.assign(railwayTools.restart_railway_service, {
  normalizeExecutionInput: async (raw: unknown, options: unknown) => {
    const input = z
      .object({
        deploymentId: z.string().optional(),
        serviceId: z.string().optional(),
        environmentId: z.string().optional(),
        confirmDatabase: z.boolean().optional(),
      })
      .parse(raw)
    if (input.deploymentId || !input.serviceId || !input.environmentId)
      return input
    const { context } = options as { context: z.infer<typeof railwayContext> }
    const instance = await getServiceInstance(
      context.externalId,
      input.serviceId,
      input.environmentId
    )
    return instance.latestDeployment
      ? { ...input, deploymentId: instance.latestDeployment.id }
      : input
  },
})

function logLines(type: string, raw: LogLine[]) {
  const { lines, truncated } = fitLogs(
    raw.map((l) => {
      const attributes = l.attributes.filter(
        (a) => a.key !== "level" && a.value !== ""
      )
      return {
        timestamp: l.timestamp,
        ...(l.severity ? { level: l.severity } : {}),
        message: clip(l.message, LOG_LINE_MAX),
        ...(attributes.length > 0
          ? {
              attributes: Object.fromEntries(
                attributes.slice(0, 12).map((a) => [a.key, clip(a.value, 200)])
              ),
            }
          : {}),
      }
    })
  )
  return { type, count: lines.length, truncated, logs: lines }
}
