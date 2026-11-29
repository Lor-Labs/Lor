import { timingSafeEqual } from "node:crypto"
import { and, db, eq, schema } from "@repo/db"
import { env } from "@repo/env/server"
import {
  decryptRailwayWebhookSecret,
  RAILWAY_WEBHOOK_HEADER,
  railwayDeploymentUrl,
  railwayProjectUrl,
  railwayServiceUrl,
} from "@repo/lor/providers"
import { railwayNotificationEmbed } from "@/lib/connector-notification-embeds"
import {
  dispatchConnectorEvent,
  type EventItem,
} from "@/lib/connector-triggers"
import { createRouter } from "@/lib/helpers/app/create-app"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"

// Railway project webhooks (reference/railway-connector.md). Deliveries are
// not signed: each rule Lor registers carries the connection's secret in
// X-Webhook-Secret, compared in constant time. Delivery is best-effort and
// unordered, retried up to 3 times; the "On Failure" restart policy can send
// a burst of crashes for one deployment, so events are claimed in Redis.
// Always classify from the top-level `type`, never `details.status`.

const railwayRouter = createRouter()

const MAX_WEBHOOK_BYTES = 256 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type RailwayEventKey =
  | "deployment_crashed"
  | "deployment_failed"
  | "resource_alert"

const EVENT_BY_TYPE: Record<string, { event: RailwayEventKey; label: string }> =
  {
    "Deployment.crashed": {
      event: "deployment_crashed",
      label: "Deployment crashed",
    },
    "Deployment.oom_killed": {
      event: "deployment_crashed",
      label: "Out of memory",
    },
    "Deployment.failed": {
      event: "deployment_failed",
      label: "Deployment failed",
    },
    "Monitor.triggered": { event: "resource_alert", label: "Resource alert" },
    "VolumeAlert.triggered": {
      event: "resource_alert",
      label: "Volume usage alert",
    },
  }

// How long one event for the same thing stays quiet. A crash loop restarts
// the same deployment over and over; a failed deployment fails once.
const DEDUP_TTL_SECONDS: Record<RailwayEventKey, number> = {
  deployment_crashed: 15 * 60,
  deployment_failed: 24 * 60 * 60,
  resource_alert: 30 * 60,
}

type Named = { id?: string; name?: string }

type RailwayEvent = {
  type?: string
  details?: Record<string, unknown> | null
  resource?: {
    workspace?: Named
    project?: Named
    environment?: Named & { isEphemeral?: boolean }
    service?: Named
    deployment?: { id?: string }
    volume?: Named
  } | null
  severity?: string
  timestamp?: string
}

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

// Redis trouble → proceed: a duplicate beats a dropped event.
async function claim(key: string, ttl: number): Promise<boolean> {
  try {
    const redis = await getRedisClient()
    return (await redis.set(key, "1", { NX: true, EX: ttl })) === "OK"
  } catch (err) {
    logger.warn({ err, key }, "Railway webhook dedup unavailable")
    return true
  }
}

async function release(key: string): Promise<void> {
  try {
    const redis = await getRedisClient()
    await redis.del(key)
  } catch (err) {
    logger.warn({ err, key }, "Failed to release Railway claim")
  }
}

async function hasEnabledListener(
  connectionId: string,
  event: RailwayEventKey
): Promise<boolean> {
  const row = await db
    .select({ id: schema.connectorTrigger.id })
    .from(schema.connectorTrigger)
    .where(
      and(
        eq(schema.connectorTrigger.connectionId, connectionId),
        eq(schema.connectorTrigger.event, event),
        eq(schema.connectorTrigger.enabled, true)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  return !!row
}

// PR environments are skipped unless the project's rule opted in. Railway
// filters them itself for rules Lor made; this covers hand-made webhooks.
async function previewAllowed(
  connectionId: string,
  projectId: string | null
): Promise<boolean> {
  if (!projectId) return false
  const row = await db
    .select({ includePreview: schema.railwayWebhook.includePreview })
    .from(schema.railwayWebhook)
    .where(
      and(
        eq(schema.railwayWebhook.connectionId, connectionId),
        eq(schema.railwayWebhook.projectId, projectId)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  return row?.includePreview ?? false
}

// Monitor and volume alert details vary; keep their plain values.
function detailLines(details: Record<string, unknown>): string[] {
  return Object.entries(details)
    .filter(
      ([, value]) =>
        (typeof value === "string" && value.trim() && value.length < 300) ||
        typeof value === "number" ||
        typeof value === "boolean"
    )
    .slice(0, 12)
    .map(([key, value]) => `${key}: ${value}`)
}

function describe(payload: RailwayEvent, label: string) {
  const resource = payload.resource ?? {}
  const details = payload.details ?? {}
  const project = resource.project
  const environment = resource.environment
  const service = resource.service
  const projectId = str(project?.id)
  const serviceId = str(service?.id)
  const environmentId = str(environment?.id)
  const deploymentId = str(resource.deployment?.id) ?? str(details.id)
  const isDeployment = payload.type?.startsWith("Deployment.") ?? false

  const url =
    projectId && serviceId && deploymentId && isDeployment
      ? railwayDeploymentUrl({
          projectId,
          serviceId,
          environmentId,
          deploymentId,
        })
      : projectId && serviceId
        ? railwayServiceUrl(projectId, serviceId, environmentId)
        : projectId
          ? railwayProjectUrl(projectId)
          : null

  const subjectName =
    str(service?.name) ??
    str(resource.volume?.name) ??
    str(details.resourceName) ??
    str(project?.name) ??
    "Railway"
  const title = [subjectName, str(environment?.name)]
    .filter(Boolean)
    .join(" · ")
  const commit = str(details.commitHash)?.slice(0, 7) ?? null
  const branch = str(details.branch)
  const commitMessage = str(details.commitMessage)?.split("\n")[0] ?? null
  const author = str(details.commitAuthor)
  // Monitor alerts name what crossed its threshold.
  const measurement = str(details.measurement)
  const alertLabel =
    payload.type === "Monitor.triggered" && measurement
      ? /cpu/i.test(measurement)
        ? "High CPU usage"
        : /mem/i.test(measurement)
          ? "High memory usage"
          : `High ${measurement} usage`
      : label

  const fields = [
    str(project?.name) && {
      name: "Project",
      value: String(project?.name),
      inline: true,
    },
    commit && {
      name: "Commit",
      value: branch ? `\`${commit}\` on ${branch}` : `\`${commit}\``,
      inline: true,
    },
    str(payload.severity) && {
      name: "Severity",
      value: String(payload.severity).toLowerCase(),
      inline: true,
    },
  ].filter((field): field is { name: string; value: string; inline: boolean } =>
    Boolean(field)
  )

  const content = [
    `Railway event ${payload.type} (severity ${payload.severity ?? "unknown"}) at ${payload.timestamp ?? "unknown time"}.`,
    `Workspace: ${resource.workspace?.name ?? "?"}`,
    `Project: ${project?.name ?? "?"} (projectId ${projectId ?? "?"})`,
    `Environment: ${environment?.name ?? "?"} (environmentId ${environmentId ?? "?"})${environment?.isEphemeral ? ", a PR environment" : ""}`,
    service
      ? `Service: ${service.name ?? "?"} (serviceId ${serviceId ?? "?"})`
      : null,
    deploymentId && isDeployment ? `Deployment: ${deploymentId}` : null,
    commit
      ? `Commit ${commit}${branch ? ` on ${branch}` : ""}${author ? ` by ${author}` : ""}${commitMessage ? `: ${commitMessage}` : ""}`
      : null,
    isDeployment ? null : detailLines(details).join("\n") || null,
    url ? `Dashboard: ${url}` : null,
  ]
    .filter(Boolean)
    .join("\n")

  return {
    label: alertLabel,
    title,
    url,
    projectId,
    serviceId,
    environmentId,
    deploymentId,
    commitMessage,
    fields,
    content,
  }
}

function dedupKey(
  connectionId: string,
  event: RailwayEventKey,
  payload: RailwayEvent,
  info: ReturnType<typeof describe>
): string {
  const details = payload.details ?? {}
  const subject =
    event === "resource_alert"
      ? [
          payload.type,
          str(details.monitorId) ??
            str(details.volumeId) ??
            str(payload.resource?.volume?.id) ??
            info.serviceId,
          info.environmentId,
        ].join(":")
      : (info.deploymentId ?? `${info.serviceId}:${info.environmentId}`)
  return `lor:railway:event:${connectionId}:${event}:${subject}`
}

railwayRouter.post("/integrations/railway/webhook/:connectionId", async (c) => {
  if (!env.INTEGRATION_ENCRYPTION_KEY) {
    logger.error(
      "INTEGRATION_ENCRYPTION_KEY not set; rejecting Railway webhook"
    )
    return c.json({ ok: false }, 503)
  }
  const connectionId = c.req.param("connectionId")
  if (!UUID.test(connectionId)) return c.json({ ok: false }, 404)
  if (Number(c.req.header("content-length") ?? 0) > MAX_WEBHOOK_BYTES) {
    return c.json({ ok: false }, 413)
  }

  const connection = await db
    .select({
      id: schema.integrationConnection.id,
      externalId: schema.integrationConnection.externalId,
      webhookSecret: schema.integrationConnection.webhookSecret,
    })
    .from(schema.integrationConnection)
    .where(
      and(
        eq(schema.integrationConnection.id, connectionId),
        eq(schema.integrationConnection.provider, "railway"),
        eq(schema.integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!connection?.webhookSecret) return c.json({ ok: false }, 404)

  let secret: string
  try {
    secret = decryptRailwayWebhookSecret(connection.webhookSecret)
  } catch (err) {
    logger.error({ err }, "Railway webhook secret decryption failed")
    return c.json({ ok: false }, 500)
  }
  if (!secretMatches(c.req.header(RAILWAY_WEBHOOK_HEADER) ?? "", secret)) {
    return c.json({ ok: false }, 401)
  }

  const raw = await c.req.text()
  if (Buffer.byteLength(raw) > MAX_WEBHOOK_BYTES)
    return c.json({ ok: false }, 413)
  let payload: RailwayEvent
  try {
    payload = JSON.parse(raw) as RailwayEvent
  } catch {
    return c.json({ ok: false }, 400)
  }
  if (!payload || typeof payload !== "object") return c.json({ ok: false }, 400)

  // Shown on the connector page, so people can tell the webhook works
  // (Railway's Test Webhook counts too).
  await db
    .update(schema.integrationConnection)
    .set({ webhookReceivedAt: new Date() })
    .where(eq(schema.integrationConnection.id, connection.id))

  const kind = payload.type ? EVENT_BY_TYPE[payload.type] : undefined
  if (!kind) return c.json({ ok: true })
  const info = describe(payload, kind.label)
  if (
    payload.resource?.environment?.isEphemeral &&
    !(await previewAllowed(connection.id, info.projectId))
  ) {
    return c.json({ ok: true })
  }
  if (!(await hasEnabledListener(connection.id, kind.event))) {
    return c.json({ ok: true })
  }
  const key = dedupKey(connection.id, kind.event, payload, info)
  if (!(await claim(key, DEDUP_TTL_SECONDS[kind.event]))) {
    return c.json({ ok: true })
  }

  try {
    await dispatchConnectorEvent({
      provider: "railway",
      externalId: connection.externalId,
      event: kind.event,
      label: "Railway",
      text: `**${info.label}** ${info.url ? `[${info.title}](${info.url})` : info.title}`,
      embeds: [
        railwayNotificationEmbed({
          event: info.label,
          title: info.title,
          url: info.url,
          body: info.commitMessage,
          fields: info.fields,
          timestamp: str(payload.timestamp),
        }),
      ],
      item: {
        title: `${info.label}: ${info.title}`,
        url: info.url,
        author: null,
        content: info.content,
      } satisfies EventItem,
      // One Act session per service and environment, not per deployment.
      subject:
        info.serviceId && info.environmentId
          ? `railway:${info.serviceId}:${info.environmentId}`
          : (info.url ?? undefined),
    })
  } catch (err) {
    logger.error({ err }, "Railway webhook dispatch failed")
    await release(key)
    return c.json({ ok: false, retry: true }, 503)
  }
  return c.json({ ok: true })
})

export default railwayRouter
