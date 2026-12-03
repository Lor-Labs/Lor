import { createHash, timingSafeEqual } from "node:crypto"
import type { ConnectorEventKey } from "@repo/connectors"
import { and, db, eq, schema } from "@repo/db"
import type { TriggerSourceMessage } from "@repo/db/schema"
import { env } from "@repo/env/server"
import {
  decryptPosthogWebhookSecret,
  POSTHOG_WEBHOOK_EVENTS,
  POSTHOG_WEBHOOK_HEADER,
  type PosthogRegion,
  posthogProjectUrl,
} from "@repo/lor/providers"
import { z } from "zod"
import { posthogNotificationEmbed } from "@/lib/connector-notification-embeds"
import {
  type DispatchOutcome,
  dispatchConnectorEvent,
  type EventItem,
} from "@/lib/connector-triggers"
import { createRouter } from "@/lib/helpers/app/create-app"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"

// PostHog alerts (reference/posthog-connector.md). Lor's webhook destination
// in the project sends PostHog's internal alert events (new, reopened and
// spiking error issues, insight alerts) as `{ event, project }`. Deliveries
// carry the connection's secret in a header, compared in constant time; the
// destination is PostHog's HTTP Webhook template, which fails (and retries)
// on a non-2xx answer. Property names follow PostHog's own alert templates.

const posthogRouter = createRouter()

const MAX_WEBHOOK_BYTES = 256 * 1024
// One delivery per PostHog event id, across its retries.
const DELIVERY_DEDUP_TTL_SECONDS = 24 * 60 * 60
const CONTENT_MAX = 6000

type PosthogEventKey = keyof typeof POSTHOG_WEBHOOK_EVENTS

const EVENT_BY_NAME = new Map<
  string,
  { event: PosthogEventKey; label: string }
>([
  [
    POSTHOG_WEBHOOK_EVENTS.error_issue_created,
    { event: "error_issue_created", label: "New error" },
  ],
  [
    POSTHOG_WEBHOOK_EVENTS.error_issue_reopened,
    { event: "error_issue_reopened", label: "Error reopened" },
  ],
  [
    POSTHOG_WEBHOOK_EVENTS.error_issue_spiking,
    { event: "error_issue_spiking", label: "Error spiking" },
  ],
  [
    POSTHOG_WEBHOOK_EVENTS.insight_alert_fired,
    { event: "insight_alert_fired", label: "Insight alert fired" },
  ],
])

const payloadSchema = z.object({
  event: z.object({
    uuid: z.string().trim().max(200).nullish(),
    event: z.string().trim().max(200),
    distinct_id: z.string().trim().max(500).nullish(),
    timestamp: z.string().trim().max(100).nullish(),
    properties: z.record(z.string(), z.unknown()).nullish(),
  }),
})

type PosthogEvent = z.infer<typeof payloadSchema>["event"]

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim()
    ? value.trim()
    : typeof value === "number"
      ? String(value)
      : null

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text

function secretMatches(given: string, secret: string): boolean {
  const a = createHash("sha256").update(given).digest()
  const b = createHash("sha256").update(secret).digest()
  return timingSafeEqual(a, b)
}

async function hasEnabledListener(
  connectionId: string,
  event: ConnectorEventKey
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

// Redis trouble → proceed: a duplicate beats a dropped alert.
async function claim(key: string, ttl: number): Promise<boolean> {
  try {
    const redis = await getRedisClient()
    return (await redis.set(key, "1", { NX: true, EX: ttl })) === "OK"
  } catch (err) {
    logger.warn({ err, key }, "PostHog webhook dedup unavailable")
    return true
  }
}

async function release(key: string): Promise<void> {
  try {
    const redis = await getRedisClient()
    await redis.del(key)
  } catch (err) {
    logger.warn({ err, key }, "Failed to release PostHog claim")
  }
}

// What earlier attempts of one event delivered, so a retry only reaches the
// listeners that failed (as the Railway route does). Redis trouble → start
// over: stable card and delivery ids still keep effects from repeating.
async function readProgress(key: string) {
  const delivered = new Set<string>()
  const cards = new Map<string, TriggerSourceMessage>()
  try {
    const redis = await getRedisClient()
    const [heard, saved] = await Promise.all([
      redis.sMembers(`${key}:heard`),
      redis.hGetAll(`${key}:cards`),
    ])
    for (const id of heard) delivered.add(id)
    for (const [chatId, json] of Object.entries(saved)) {
      try {
        cards.set(chatId, JSON.parse(json) as TriggerSourceMessage)
      } catch {
        // A card that can't be read is posted again under its stable id.
      }
    }
  } catch (err) {
    logger.warn({ err, key }, "PostHog delivery progress unreadable")
  }
  return { delivered, cards }
}

async function saveProgress(key: string, outcome: DispatchOutcome) {
  try {
    const redis = await getRedisClient()
    const save = redis.multi()
    if (outcome.delivered.length > 0) {
      save
        .sAdd(`${key}:heard`, outcome.delivered)
        .expire(`${key}:heard`, DELIVERY_DEDUP_TTL_SECONDS)
    }
    if (outcome.cards.size > 0) {
      save
        .hSet(
          `${key}:cards`,
          Object.fromEntries(
            [...outcome.cards].map(([chatId, card]) => [
              chatId,
              JSON.stringify(card),
            ])
          )
        )
        .expire(`${key}:cards`, DELIVERY_DEDUP_TTL_SECONDS)
    }
    await save.exec()
  } catch (err) {
    logger.warn({ err, key }, "PostHog delivery progress not saved")
  }
}

// The lines an agent reads, in a fixed order, then the rest of the event.
function content(
  facts: [string, string | null][],
  properties: Record<string, unknown>
): string {
  const lines = facts
    .filter((fact): fact is [string, string] => fact[1] !== null)
    .map(([name, value]) => `${name}: ${value}`)
  let raw = ""
  try {
    raw = JSON.stringify(properties)
  } catch {
    // Unserializable properties add nothing.
  }
  return clip(
    [lines.join("\n"), raw ? `Event properties:\n${raw}` : null]
      .filter(Boolean)
      .join("\n\n"),
    CONTENT_MAX
  )
}

function describeError(event: PosthogEvent, projectUrl: string) {
  const props = event.properties ?? {}
  const name = str(props.name) ?? "Error"
  const description = str(props.description)
  const fingerprint = str(props.fingerprint)
  const seenAt = str(props.exception_timestamp)
  // PostHog's own alert links go through the fingerprint, which survives
  // issue merges.
  const url = fingerprint
    ? `${projectUrl}/error-tracking/fingerprint/${encodeURIComponent(fingerprint)}${
        seenAt ? `?timestamp=${encodeURIComponent(seenAt)}` : ""
      }`
    : `${projectUrl}/error-tracking`
  const severity = str(props.severity)
  return {
    title: clip(description ? `${name}: ${description}` : name, 160),
    url,
    body: description,
    fields: severity
      ? [{ name: "Severity", value: severity, inline: true }]
      : undefined,
    // One Act session per error issue, however often it reopens or spikes.
    subject: `posthog:error:${fingerprint ?? str(event.distinct_id) ?? url}`,
    content: content(
      [
        ["Error", name],
        ["Message", description],
        ["Severity", severity],
        ["Status", str(props.status)],
        ["First seen", str(props.first_seen)],
        ["Issue id", str(event.distinct_id)],
        ["Fingerprint", fingerprint],
      ],
      props
    ),
  }
}

function describeAlert(event: PosthogEvent, projectUrl: string) {
  const props = event.properties ?? {}
  const alertName = str(props.alert_name) ?? "Alert"
  const insightName = str(props.insight_name)
  const insightId = str(props.insight_id)
  const alertId = str(props.alert_id)
  const breaches = str(props.breaches)
  const url = insightId
    ? `${projectUrl}/insights/${encodeURIComponent(insightId)}${
        alertId ? `/alerts?alert_id=${encodeURIComponent(alertId)}` : ""
      }`
    : projectUrl
  return {
    title: clip([alertName, insightName].filter(Boolean).join(" · "), 160),
    url,
    body: breaches,
    fields: undefined,
    subject: `posthog:alert:${alertId ?? insightId ?? url}`,
    content: content(
      [
        ["Alert", alertName],
        ["Insight", insightName],
        ["Breach", breaches],
        ["Last checked", str(props.last_checked_at)],
        ["Insight id", insightId],
        ["Alert id", alertId],
      ],
      props
    ),
  }
}

// Plain (non-OpenAPI) route, authenticated by the secret header. The path
// names the connection by its external id.
posthogRouter.post("/integrations/posthog/webhook/:externalId", async (c) => {
  if (!env.INTEGRATION_ENCRYPTION_KEY) {
    logger.error(
      "INTEGRATION_ENCRYPTION_KEY not set; rejecting PostHog webhook"
    )
    return c.json({ ok: false }, 503)
  }
  if (Number(c.req.header("content-length") ?? 0) > MAX_WEBHOOK_BYTES) {
    return c.json({ ok: false }, 413)
  }

  const connection = await db
    .select({
      id: schema.integrationConnection.id,
      externalId: schema.integrationConnection.externalId,
      webhookSecret: schema.integrationConnection.webhookSecret,
      site: schema.integrationConnection.site,
      projectId: schema.integrationConnection.providerWorkspaceId,
    })
    .from(schema.integrationConnection)
    .where(
      and(
        eq(schema.integrationConnection.provider, "posthog"),
        eq(schema.integrationConnection.externalId, c.req.param("externalId")),
        eq(schema.integrationConnection.status, "active")
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  if (!(connection?.webhookSecret && connection.projectId)) {
    return c.json({ ok: false }, 404)
  }

  let secret: string
  try {
    secret = decryptPosthogWebhookSecret(connection.webhookSecret)
  } catch (err) {
    logger.error({ err }, "PostHog webhook secret decryption failed")
    return c.json({ ok: false }, 500)
  }
  if (!secretMatches(c.req.header(POSTHOG_WEBHOOK_HEADER) ?? "", secret)) {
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
  const { event } = parsed.data

  // Shown nowhere yet; kept so a silent webhook can be told from a quiet one.
  await db
    .update(schema.integrationConnection)
    .set({ webhookReceivedAt: new Date() })
    .where(eq(schema.integrationConnection.id, connection.id))

  const kind = EVENT_BY_NAME.get(event.event)
  if (!kind) return c.json({ ok: true })
  // No listener = event off.
  if (!(await hasEnabledListener(connection.id, kind.event))) {
    return c.json({ ok: true })
  }

  const eventId =
    str(event.uuid) ?? createHash("sha256").update(raw).digest("hex")
  const deliveryKey = `lor:posthog:webhook:${connection.id}:${eventId}`
  if (!(await claim(deliveryKey, DELIVERY_DEDUP_TTL_SECONDS))) {
    return c.json({ ok: true })
  }

  const region: PosthogRegion = connection.site === "eu" ? "eu" : "us"
  const projectUrl = posthogProjectUrl(region, connection.projectId)
  const info =
    kind.event === "insight_alert_fired"
      ? describeAlert(event, projectUrl)
      : describeError(event, projectUrl)
  const progress = await readProgress(deliveryKey)
  let outcome: DispatchOutcome | null
  try {
    outcome = await dispatchConnectorEvent({
      provider: "posthog",
      externalId: connection.externalId,
      event: kind.event,
      label: "PostHog",
      text: `**${kind.label}** [${info.title}](${info.url})`,
      embeds: [
        posthogNotificationEmbed({
          event: kind.label,
          title: info.title,
          url: info.url,
          body: info.body,
          fields: info.fields,
          timestamp: str(event.timestamp),
        }),
      ],
      item: {
        title: `${kind.label}: ${info.title}`,
        url: info.url,
        author: null,
        content: info.content,
      } satisfies EventItem,
      subject: info.subject,
      // The same card, delivery and inbox note ids on every attempt.
      retry: { ...progress, eventId: deliveryKey },
    })
  } catch (err) {
    logger.error({ err }, "PostHog webhook dispatch failed")
    await release(deliveryKey)
    return c.json({ ok: false, retry: true }, 503)
  }
  if (outcome) await saveProgress(deliveryKey, outcome)
  if (outcome?.failed.length) {
    logger.warn(
      { deliveryKey, failed: outcome.failed.length },
      "PostHog event not delivered to every listener; asking PostHog to retry"
    )
    await release(deliveryKey)
    return c.json({ ok: false, retry: true }, 503)
  }
  return c.json({ ok: true })
})

export default posthogRouter
