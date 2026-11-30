import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { and, db, eq, isNull, schema } from "@repo/db"
import type { TriggerSourceMessage } from "@repo/db/schema"
import { env } from "@repo/env/server"
import {
  decryptRailwayWebhookSecret,
  RAILWAY_WEBHOOK_HEADER,
  railwayDeploymentUrl,
  railwayProjectUrl,
  railwayServiceUrl,
} from "@repo/lor/providers"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { railwayNotificationEmbed } from "@/lib/connector-notification-embeds"
import {
  dispatchConnectorEvent,
  type EventItem,
} from "@/lib/connector-triggers"
import { createRouter } from "@/lib/helpers/app/create-app"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"

// Railway project webhooks (reference/railway-connector.md). Deliveries are
// not signed: each rule carries the connection's secret in X-Webhook-Secret,
// compared in constant time. Only projects tracked in `railway_webhook` for
// the connection are heard. Delivery is best-effort and unordered, retried up
// to 3 times; the "On Failure" restart policy can send a burst of crashes for
// one deployment. Classify from the top-level `type`, never `details.status`.
//
// An event is acknowledged only once every listener has it: listeners that
// got it, and the cards posted per chat, are remembered in Redis and reused
// on Railway's retry, and the dedupe marker that silences repeats is set only
// after all of them did.

const railwayRouter = createRouter()

const MAX_WEBHOOK_BYTES = 256 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Holds one in-flight delivery of an event; a crash mid-delivery frees it.
// The owner renews it while dispatching and only ever releases its own claim.
const IN_FLIGHT_SECONDS = 120
const RENEW_EVERY_MS = 40_000

const RELEASE_IF_OWNER = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`
const RENEW_IF_OWNER = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end`

type RailwayEventKey =
  | "deployment_crashed"
  | "deployment_failed"
  | "resource_alert"

const EVENT_BY_TYPE = new Map<
  string,
  { event: RailwayEventKey; label: string; deployment: boolean }
>([
  [
    "Deployment.crashed",
    {
      event: "deployment_crashed",
      label: "Deployment crashed",
      deployment: true,
    },
  ],
  [
    "Deployment.oom_killed",
    { event: "deployment_crashed", label: "Out of memory", deployment: true },
  ],
  [
    "Deployment.failed",
    {
      event: "deployment_failed",
      label: "Deployment failed",
      deployment: true,
    },
  ],
  [
    "Monitor.triggered",
    { event: "resource_alert", label: "Resource alert", deployment: false },
  ],
  [
    "VolumeAlert.triggered",
    { event: "resource_alert", label: "Volume usage alert", deployment: false },
  ],
])

// How long one event for the same thing stays quiet. A crash loop restarts
// the same deployment over and over; a failed deployment fails once.
const DEDUP_TTL_SECONDS: Record<RailwayEventKey, number> = {
  deployment_crashed: 15 * 60,
  deployment_failed: 24 * 60 * 60,
  resource_alert: 30 * 60,
}

const text = (max: number) => z.string().trim().max(max)
const named = z
  .object({ id: text(200).optional(), name: text(500).optional() })
  .nullish()

const payloadSchema = z.object({
  type: text(100),
  severity: text(50).nullish(),
  timestamp: text(100).nullish(),
  details: z.record(z.string(), z.unknown()).nullish(),
  resource: z
    .object({
      workspace: named,
      project: named,
      environment: z
        .object({
          id: text(200).optional(),
          name: text(500).optional(),
          isEphemeral: z.boolean().nullish(),
        })
        .nullish(),
      service: named,
      deployment: z.object({ id: text(200).optional() }).nullish(),
      volume: named,
    })
    .nullish(),
})

type RailwayEvent = z.infer<typeof payloadSchema>

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null

const uuid = (value: unknown): string | null => {
  const s = str(value)
  return s && UUID.test(s) ? s : null
}

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function redisOrNull() {
  try {
    return await getRedisClient()
  } catch (err) {
    logger.warn({ err }, "Railway webhook dedup unavailable")
    return null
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

// The project's registration for this connection, unless it is being removed.
async function trackedProject(connectionId: string, projectId: string) {
  return db
    .select({ includePreview: schema.railwayWebhook.includePreview })
    .from(schema.railwayWebhook)
    .where(
      and(
        eq(schema.railwayWebhook.connectionId, connectionId),
        eq(schema.railwayWebhook.projectId, projectId),
        isNull(schema.railwayWebhook.removingSince)
      )
    )
    .limit(1)
    .then((rows) => rows[0] ?? null)
}

// Railway's Test Webhook button sends a sample: environment "env-sample" in
// "Sample Workspace", with no service or deployment.
function isTestPayload(payload: RailwayEvent): boolean {
  return payload.resource?.environment?.id === "env-sample"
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

type Ids = {
  projectId: string
  environmentId: string
  serviceId: string | null
  deploymentId: string | null
}

// Real ids, or null for a payload that names no project and environment (or,
// for a deployment event, no service and deployment).
function idsOf(payload: RailwayEvent, deployment: boolean): Ids | null {
  const resource = payload.resource
  const projectId = uuid(resource?.project?.id)
  const environmentId = uuid(resource?.environment?.id)
  const serviceId = uuid(resource?.service?.id)
  const deploymentId =
    uuid(resource?.deployment?.id) ?? uuid(payload.details?.id)
  if (!(projectId && environmentId)) return null
  if (deployment && !(serviceId && deploymentId)) return null
  return { projectId, environmentId, serviceId, deploymentId }
}

function describe(
  payload: RailwayEvent,
  kind: { label: string; deployment: boolean },
  ids: Ids
) {
  const resource = payload.resource ?? {}
  const details = payload.details ?? {}
  const { projectId, environmentId, serviceId, deploymentId } = ids
  const environment = resource.environment
  const url =
    serviceId && deploymentId && kind.deployment
      ? railwayDeploymentUrl({
          projectId,
          serviceId,
          environmentId,
          deploymentId,
        })
      : serviceId
        ? railwayServiceUrl(projectId, serviceId, environmentId)
        : railwayProjectUrl(projectId)

  const subjectName =
    str(resource.service?.name) ??
    str(resource.volume?.name) ??
    str(details.resourceName) ??
    str(resource.project?.name) ??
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
  const label =
    payload.type === "Monitor.triggered" && measurement
      ? /cpu/i.test(measurement)
        ? "High CPU usage"
        : /mem/i.test(measurement)
          ? "High memory usage"
          : `High ${measurement} usage`
      : kind.label

  const projectName = str(resource.project?.name)
  const severity = str(payload.severity)
  const fields = [
    projectName ? { name: "Project", value: projectName, inline: true } : null,
    commit
      ? {
          name: "Commit",
          value: branch ? `\`${commit}\` on ${branch}` : `\`${commit}\``,
          inline: true,
        }
      : null,
    severity
      ? { name: "Severity", value: severity.toLowerCase(), inline: true }
      : null,
  ].filter((field) => field !== null)

  const content = [
    `Railway event ${payload.type} (severity ${severity ?? "unknown"}) at ${payload.timestamp ?? "unknown time"}.`,
    `Workspace: ${resource.workspace?.name ?? "?"}`,
    `Project: ${projectName ?? "?"} (projectId ${projectId})`,
    `Environment: ${environment?.name ?? "?"} (environmentId ${environmentId})${environment?.isEphemeral ? ", a PR environment" : ""}`,
    serviceId
      ? `Service: ${resource.service?.name ?? "?"} (serviceId ${serviceId})`
      : null,
    deploymentId && kind.deployment ? `Deployment: ${deploymentId}` : null,
    commit
      ? `Commit ${commit}${branch ? ` on ${branch}` : ""}${author ? ` by ${author}` : ""}${commitMessage ? `: ${commitMessage}` : ""}`
      : null,
    kind.deployment ? null : detailLines(details).join("\n") || null,
    `Dashboard: ${url}`,
  ]
    .filter(Boolean)
    .join("\n")

  return { label, title, url, commitMessage, fields, content }
}

function dedupKey(
  connectionId: string,
  event: RailwayEventKey,
  payload: RailwayEvent,
  ids: Ids
): string {
  const details = payload.details ?? {}
  const subject =
    event === "resource_alert"
      ? [
          payload.type,
          str(details.monitorId) ??
            str(details.volumeId) ??
            str(payload.resource?.volume?.id) ??
            ids.serviceId,
          ids.environmentId,
        ].join(":")
      : (ids.deploymentId ?? `${ids.serviceId}:${ids.environmentId}`)
  return `lor:railway:event:${connectionId}:${event}:${subject}`
}

railwayRouter.post(
  "/integrations/railway/webhook/:connectionId",
  bodyLimit({
    maxSize: MAX_WEBHOOK_BYTES,
    onError: (c) => c.json({ ok: false }, 413),
  }),
  async (c) => {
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
    if (Buffer.byteLength(raw) > MAX_WEBHOOK_BYTES) {
      return c.json({ ok: false }, 413)
    }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return c.json({ ok: false }, 400)
    }
    const parsed = payloadSchema.safeParse(json)
    if (!parsed.success) return c.json({ ok: false }, 400)
    const payload = parsed.data

    // Shown on the connector page, so people can tell the webhook works.
    await db
      .update(schema.integrationConnection)
      .set({ webhookReceivedAt: new Date() })
      .where(eq(schema.integrationConnection.id, connection.id))

    // A connectivity check (Railway's Test Webhook, or a payload without real
    // ids) reaches no listener and sets no dedupe key.
    const kind = EVENT_BY_TYPE.get(payload.type)
    if (!kind || isTestPayload(payload)) return c.json({ ok: true })
    const ids = idsOf(payload, kind.deployment)
    if (!ids) return c.json({ ok: true })

    // Only projects this connection tracks; one turned off (or no longer
    // shared) is ignored even if its Railway rule still delivers.
    const tracked = await trackedProject(connection.id, ids.projectId)
    if (!tracked) return c.json({ ok: true })
    if (payload.resource?.environment?.isEphemeral && !tracked.includePreview) {
      return c.json({ ok: true })
    }
    if (!(await hasEnabledListener(connection.id, kind.event))) {
      return c.json({ ok: true })
    }

    const suppressionKey = `${dedupKey(connection.id, kind.event, payload, ids)}:${payload.type}:quiet`
    // Delivery progress belongs to one payload. Crash-loop quieting is separate.
    const eventId = createHash("sha256")
      .update(`${connection.id}:${JSON.stringify(payload)}`)
      .digest("hex")
    const key = `lor:railway:delivery:${eventId}`
    const doneKey = `${key}:done`
    const heardKey = `${key}:heard`
    // Per Railway type: an oom_killed retry must not reuse a "crashed" card.
    const cardsKey = `${key}:cards`
    // One id per event until it is done, so a retried listener's inbox note
    // is the same note, not a second one.
    const idKey = `${key}:id`
    const lockKey = `${key}:lock`
    const claim = randomUUID()
    const ttl = DEDUP_TTL_SECONDS[kind.event]
    // Redis trouble → deliver anyway: a duplicate beats a dropped event.
    const redis = await redisOrNull()
    if (redis) {
      try {
        if (await redis.exists(doneKey)) return c.json({ ok: true })
        // An incomplete payload always resumes, even if a later crash completed.
        if (
          !(await redis.exists(idKey)) &&
          (await redis.exists(suppressionKey))
        ) {
          return c.json({ ok: true })
        }
        await redis.set(idKey, eventId, { NX: true, EX: ttl })
        const locked = await redis.set(lockKey, claim, {
          NX: true,
          EX: IN_FLIGHT_SECONDS,
        })
        // Another delivery of this event is in flight; Railway retries later.
        if (locked !== "OK") return c.json({ ok: false, retry: true }, 503)
        // It may have finished just before the claim was taken.
        if (await redis.exists(doneKey)) {
          await redis
            .eval(RELEASE_IF_OWNER, { keys: [lockKey], arguments: [claim] })
            .catch(() => {})
          return c.json({ ok: true })
        }
      } catch (err) {
        logger.warn({ err, key }, "Railway webhook dedup unavailable")
      }
    }
    const renew = redis
      ? setInterval(() => {
          void redis
            .eval(RENEW_IF_OWNER, {
              keys: [lockKey],
              arguments: [claim, String(IN_FLIGHT_SECONDS)],
            })
            .then((renewed) => {
              if (renewed !== 1) {
                logger.warn(
                  { key },
                  "Railway delivery lost its in-flight claim"
                )
              }
            })
            .catch(() => {})
        }, RENEW_EVERY_MS)
      : null
    const unlock = async () => {
      if (renew) clearInterval(renew)
      await redis
        ?.eval(RELEASE_IF_OWNER, { keys: [lockKey], arguments: [claim] })
        .catch(() => {})
    }
    let heard: string[] = []
    const cards = new Map<string, TriggerSourceMessage>()
    if (redis) {
      // A failed read is not an empty one: delivering anyway would repeat the
      // listeners that already have the event.
      let saved: Record<string, string>
      try {
        ;[heard, saved] = await Promise.all([
          redis.sMembers(heardKey),
          redis.hGetAll(cardsKey),
        ])
      } catch (err) {
        logger.warn({ err, key }, "Railway retry state unreadable")
        await unlock()
        return c.json({ ok: false, retry: true }, 503)
      }
      for (const [chatId, json] of Object.entries(saved)) {
        try {
          cards.set(chatId, JSON.parse(json) as TriggerSourceMessage)
        } catch {
          // A card that can't be read is posted again.
        }
      }
    }

    const info = describe(payload, kind, ids)
    let outcome: Awaited<ReturnType<typeof dispatchConnectorEvent>>
    try {
      outcome = await dispatchConnectorEvent({
        provider: "railway",
        externalId: connection.externalId,
        event: kind.event,
        label: "Railway",
        text: `**${info.label}** [${info.title}](${info.url})`,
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
        subject: ids.serviceId
          ? `railway:${ids.serviceId}:${ids.environmentId}`
          : info.url,
        retry: { delivered: new Set(heard), cards, eventId },
      })
    } catch (err) {
      logger.error({ err }, "Railway webhook dispatch failed")
      await unlock()
      return c.json({ ok: false, retry: true }, 503)
    }

    if (redis && outcome) {
      const save = redis.multi()
      if (outcome.delivered.length > 0) {
        save.sAdd(heardKey, outcome.delivered).expire(heardKey, ttl)
      }
      if (outcome.cards.size > 0) {
        save
          .hSet(
            cardsKey,
            Object.fromEntries(
              [...outcome.cards].map(([chatId, card]) => [
                chatId,
                JSON.stringify(card),
              ])
            )
          )
          .expire(cardsKey, ttl)
      }
      await save
        .exec()
        .catch((err) =>
          logger.warn({ err, key }, "Railway delivery progress not saved")
        )
    }
    if (outcome?.failed.length) {
      logger.warn(
        { key, failed: outcome.failed.length },
        "Railway event not delivered to every listener; asking Railway to retry"
      )
      await unlock()
      return c.json({ ok: false, retry: true }, 503)
    }
    if (redis) {
      await redis
        .multi()
        .set(doneKey, "1", { EX: ttl })
        .set(suppressionKey, eventId, { EX: ttl })
        .exec()
        .catch((err) => logger.warn({ err, key }, "Railway dedupe not saved"))
    }
    await unlock()
    return c.json({ ok: true })
  }
)

export default railwayRouter
