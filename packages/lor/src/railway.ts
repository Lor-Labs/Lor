import { and, db, eq, schema } from "@repo/db"
import { tool } from "ai"
import { z } from "zod"
import {
  listRailwayProjects,
  railwayDeploymentUrl,
  railwayGraphql,
  railwayProjectUrl,
  railwayServiceUrl,
} from "./providers/railway"

// Railway projects, deployments and logs through Login with Railway, plus the
// restart / redeploy / rollback write tools. reference/railway-connector.md.

const PROJECTS_MAX = 50
const DEPLOYMENTS_DEFAULT = 10
const DEPLOYMENTS_MAX = 50
const LOGS_DEFAULT = 100
const LOGS_MAX = 500
const LOG_LINE_MAX = 2_000
const LOGS_OUTPUT_MAX = 60_000

// Services Lor must not restart without the person's go-ahead: databases by
// image, and anything with a volume attached.
const DATABASE_IMAGE =
  /postgres|postgis|pgvector|timescale|mysql|mariadb|redis|valkey|mongo|clickhouse|minio|elasticsearch|opensearch|rabbitmq|kafka/i

const railwayContext = z.object({ externalId: z.string() })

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

type DeploymentMeta = {
  commitHash?: string
  commitMessage?: string
  commitAuthor?: string
  branch?: string
  repo?: string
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
    environment: {
      volumeInstances: { edges: { node: { serviceId: string | null } }[] }
    }
  }>(
    externalId,
    `query LorRailwayServiceInstance($serviceId: String!, $environmentId: String!) {
      serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
        serviceName source { image repo }
        latestDeployment { ${DEPLOYMENT_FIELDS} }
      }
      service(id: $serviceId) { projectId }
      environment(id: $environmentId) {
        volumeInstances(first: 100) { edges { node { serviceId } } }
      }
    }`,
    { serviceId, environmentId }
  )
  const hasVolume = data.environment.volumeInstances.edges.some(
    (e) => e.node.serviceId === serviceId
  )
  const image = data.serviceInstance.source?.image ?? null
  return {
    ...data.serviceInstance,
    projectId: data.service.projectId,
    // Why this service needs the person's explicit go-ahead, if it does.
    guard: hasVolume
      ? "it has a volume attached"
      : image && DATABASE_IMAGE.test(image)
        ? `it runs a database image (${image})`
        : null,
  }
}

function needsConfirmation(service: string, guard: string | null) {
  return guard
    ? {
        error: `Not done: ${service} looks stateful (${guard}). Restarting or redeploying it can drop connections or lose in-flight writes. Ask the person to confirm, then call again with confirmDatabase: true.`,
        needsConfirmation: true,
      }
    : null
}

const confirmDatabaseInput = z
  .boolean()
  .optional()
  .describe(
    "true only after the person explicitly confirmed acting on a database or a service with a volume"
  )

// Same windowing as the Railway CLI's anchored logs (http, environment).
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

export const railwayTools = {
  list_railway_projects: tool({
    description:
      "List the Railway projects the connected Railway account shared with Lor, with each project's workspace, environments and services. Start here to find project, environment and service ids. PR (ephemeral) environments are left out unless includePreview is true.",
    inputSchema: z.object({
      includePreview: z
        .boolean()
        .optional()
        .describe("also list PR (ephemeral) environments"),
    }),
    contextSchema: railwayContext,
    execute: async ({ includePreview }, { context }) => {
      try {
        const projects = (await listRailwayProjects(context.externalId)).slice(
          0,
          PROJECTS_MAX
        )
        if (projects.length === 0) return { projects: [] }
        const data = await railwayGraphql<{
          projectsByIds: {
            id: string
            environments: {
              edges: {
                node: { id: string; name: string; isEphemeral: boolean }
              }[]
            }
            services: { edges: { node: { id: string; name: string } }[] }
          }[]
        }>(
          context.externalId,
          `query LorRailwayProjects($ids: [String!]!) {
            projectsByIds(ids: $ids) {
              id
              environments(first: 50) { edges { node { id name isEphemeral } } }
              services(first: 100) { edges { node { id name } } }
            }
          }`,
          { ids: projects.map((p) => p.id) }
        )
        const details = new Map(data.projectsByIds.map((p) => [p.id, p]))
        return {
          projects: projects.map((p) => {
            const detail = details.get(p.id)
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
            }
          }),
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  list_railway_services: tool({
    description:
      "List a Railway project's services per environment with each one's latest deployment (status, commit, branch, time) and source image or repo. Use it to check what is up, crashed or failing before acting.",
    inputSchema: z.object({
      projectId: idInput("the project's id from list_railway_projects"),
      environmentId: idInput("only this environment").optional(),
      includePreview: z
        .boolean()
        .optional()
        .describe("also include PR (ephemeral) environments"),
    }),
    contextSchema: railwayContext,
    execute: async (
      { projectId, environmentId, includePreview },
      { context }
    ) => {
      try {
        const data = await railwayGraphql<{
          project: {
            id: string
            name: string
            environments: {
              edges: {
                node: {
                  id: string
                  name: string
                  isEphemeral: boolean
                  serviceInstances: {
                    edges: {
                      node: {
                        serviceId: string
                        serviceName: string
                        source: {
                          image: string | null
                          repo: string | null
                        } | null
                        latestDeployment: DeploymentNode | null
                      }
                    }[]
                  }
                }
              }[]
            }
          }
        }>(
          context.externalId,
          `query LorRailwayServices($projectId: String!) {
            project(id: $projectId) {
              id name
              environments(first: 50) { edges { node {
                id name isEphemeral
                serviceInstances(first: 100) { edges { node {
                  serviceId serviceName source { image repo }
                  latestDeployment { ${DEPLOYMENT_FIELDS} }
                } } }
              } } }
            }
          }`,
          { projectId }
        )
        const environments = data.project.environments.edges
          .map((e) => e.node)
          .filter((e) =>
            environmentId
              ? e.id === environmentId
              : includePreview || !e.isEphemeral
          )
        return {
          project: data.project.name,
          url: railwayProjectUrl(data.project.id),
          environments: environments.map((env) => ({
            id: env.id,
            name: env.name,
            services: env.serviceInstances.edges.map(({ node }) => ({
              id: node.serviceId,
              name: node.serviceName,
              source: node.source?.image ?? node.source?.repo ?? null,
              url: railwayServiceUrl(data.project.id, node.serviceId, env.id),
              latestDeployment: node.latestDeployment
                ? deploymentSummary(node.latestDeployment)
                : null,
            })),
          })),
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  list_railway_deployments: tool({
    description:
      "List recent Railway deployments, newest first, for a project, service and/or environment, optionally by status. Each has its status, commit, branch, times, whether it can be rolled back to (canRollback) and a dashboard link.",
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
    }),
    contextSchema: railwayContext,
    execute: async (input, { context }) => {
      if (!(input.projectId || input.serviceId)) {
        return { error: "Pass a projectId or a serviceId." }
      }
      try {
        const data = await railwayGraphql<{
          deployments: { edges: { node: DeploymentNode }[] }
        }>(
          context.externalId,
          `query LorRailwayDeployments($input: DeploymentListInput!, $first: Int) {
            deployments(input: $input, first: $first) { edges { node { ${DEPLOYMENT_FIELDS} } } }
          }`,
          {
            first: input.limit ?? DEPLOYMENTS_DEFAULT,
            input: {
              projectId: input.projectId,
              serviceId: input.serviceId,
              environmentId: input.environmentId,
              ...(input.status?.length ? { status: { in: input.status } } : {}),
            },
          }
        )
        return {
          deployments: data.deployments.edges.map((e) =>
            deploymentSummary(e.node)
          ),
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  get_railway_logs: tool({
    description:
      "Read Railway logs. type runtime (a deployment's app output, the default), build (its build), http (its HTTP requests) or environment (every service in an environment). Pass a deploymentId, or a serviceId with an environmentId for its latest deployment; environment logs need an environmentId. filter takes Railway's log syntax, e.g. `@level:error`, `\"timeout\"`, `@httpStatus:>=500`, `@path:/api` with AND / OR / -. Bound the window with startDate/endDate (ISO) and keep limit small.",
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
      "Restart a Railway deployment in place, without rebuilding (deploymentRestart). Pass a deploymentId, or a serviceId with an environmentId to restart its latest deployment. Read its status and logs first. A database or a service with a volume is refused until the person explicitly confirms (confirmDatabase).",
    inputSchema: z.object({
      deploymentId: idInput("the deployment to restart").optional(),
      serviceId: idInput("the service, with environmentId").optional(),
      environmentId: idInput("the environment").optional(),
      confirmDatabase: confirmDatabaseInput,
    }),
    contextSchema: railwayContext,
    execute: async (input, { context }) => {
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
        if (!deployment) return { error: "That service has no deployment yet." }
        if (!input.confirmDatabase) {
          const refused = needsConfirmation(
            instance.serviceName,
            instance.guard
          )
          if (refused) return refused
        }
        await railwayGraphql(
          context.externalId,
          "mutation LorRailwayRestart($id: String!) { deploymentRestart(id: $id) }",
          { id: deployment.id }
        )
        return {
          restarted: true,
          service: instance.serviceName,
          serviceId,
          environment: deployment.environment?.name ?? null,
          deploymentId: deployment.id,
          url: railwayDeploymentUrl({
            projectId: instance.projectId,
            serviceId,
            environmentId,
            deploymentId: deployment.id,
          }),
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  redeploy_railway_service: tool({
    description:
      "Redeploy a Railway service's latest deployment in one environment (serviceInstanceRedeploy): Railway builds and deploys it again with the current variables. Read status and logs first. A database or a service with a volume is refused until the person explicitly confirms (confirmDatabase).",
    inputSchema: z.object({
      serviceId: idInput("the service to redeploy"),
      environmentId: idInput("the environment"),
      confirmDatabase: confirmDatabaseInput,
    }),
    contextSchema: railwayContext,
    execute: async (input, { context }) => {
      try {
        const instance = await getServiceInstance(
          context.externalId,
          input.serviceId,
          input.environmentId
        )
        if (!input.confirmDatabase) {
          const refused = needsConfirmation(
            instance.serviceName,
            instance.guard
          )
          if (refused) return refused
        }
        await railwayGraphql(
          context.externalId,
          `mutation LorRailwayRedeploy($serviceId: String!, $environmentId: String!) {
            serviceInstanceRedeploy(serviceId: $serviceId, environmentId: $environmentId)
          }`,
          { serviceId: input.serviceId, environmentId: input.environmentId }
        )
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
      } catch (err) {
        return errorOf(err)
      }
    },
  }),

  rollback_railway_deployment: tool({
    description:
      "Roll a Railway service back to an earlier deployment (deploymentRollback): pass the id of the deployment to go back to, from list_railway_deployments, where canRollback must be true. A database or a service with a volume is refused until the person explicitly confirms (confirmDatabase).",
    inputSchema: z.object({
      deploymentId: idInput("the earlier deployment to roll back to"),
      confirmDatabase: confirmDatabaseInput,
    }),
    contextSchema: railwayContext,
    execute: async (input, { context }) => {
      try {
        const target = await getDeployment(
          context.externalId,
          input.deploymentId
        )
        if (!target.canRollback) {
          return {
            error: `Railway can't roll back to deployment ${target.id} (status ${target.status}). Pick one with canRollback: true from list_railway_deployments.`,
          }
        }
        if (!target.serviceId)
          return { error: "That deployment has no service." }
        const instance = await getServiceInstance(
          context.externalId,
          target.serviceId,
          target.environmentId
        )
        if (!input.confirmDatabase) {
          const refused = needsConfirmation(
            instance.serviceName,
            instance.guard
          )
          if (refused) return refused
        }
        await railwayGraphql(
          context.externalId,
          "mutation LorRailwayRollback($id: String!) { deploymentRollback(id: $id) }",
          { id: target.id }
        )
        return {
          rolledBack: true,
          service: instance.serviceName,
          serviceId: target.serviceId,
          environment: target.environment?.name ?? null,
          toDeployment: deploymentSummary(target),
          url: railwayServiceUrl(
            target.projectId,
            target.serviceId,
            target.environmentId
          ),
        }
      } catch (err) {
        return errorOf(err)
      }
    },
  }),
}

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
