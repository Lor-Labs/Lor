import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import type { ConnectorEventKey } from "@repo/connectors"
import { and, db, eq, schema } from "@repo/db"
import { env } from "@repo/env/server"
import {
  BETTERSTACK_WEBHOOK_HEADER,
  decryptBetterstackWebhookSecret,
} from "@repo/lor/providers"
import { z } from "zod"
import { betterstackNotificationEmbed } from "@/lib/connector-notification-embeds"
import {
  type DispatchOutcome,
  dispatchConnectorEvent,
  type EventItem,
} from "@/lib/connector-triggers"
import { createRouter } from "@/lib/helpers/app/create-app"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"

// Better Stack incidents (reference/connector-tools.md, "Incident events").
// Lor's outgoing webhook, registered at connect time, posts the body Lor
// asked for (INCIDENT_BODY_TEMPLATE) whenever an incident starts, is
// acknowledged, resolved or reopened. Deliveries carry the connection's
// secret in a header, compared in constant time. The payload names no event:
// it is read from the incident's status, and a reopened incident arrives as
// started again.

const betterstackRouter = createRouter()

const MAX_WEBHOOK_BYTES = 64 * 1024
// How long Lor remembers the last thing it heard about an incident, to drop
// a repeated delivery and to tell a reopened incident from a new one.
const INCIDENT_STATE_TTL_SECONDS = 30 * 24 * 60 * 60

type IncidentEventKey = Extract<
  ConnectorEventKey,
  "incident_started" | "incident_acknowledged" | "incident_resolved"
>

const LABELS: Record<IncidentEventKey, string> = {
  incident_started: "Incident started",
  incident_acknowledged: "Incident acknowledged",
  incident_resolved: "Incident resolved",
}

const field = z.string().max(4000).nullish()

const payloadSchema = z.object({
  incident_id: z.string().trim().min(1).max(100),
  incident_url: field,
  name: field,
  status: field,
  cause: field,
  checked_url: field,
  team: field,
  started_at: field,
  acknowledged_at: field,
  acknowledged_by: field,
  resolved_at: field,
  resolved_by: field,
  response: field,
})

type Incident = z.infer<typeof payloadSchema>

// A template variable Better Stack had nothing for arrives empty; one it
// did not fill arrives as written ("$NAME").
const val = (value: string | null | undefined): string | null => {
  const text = value?.replace(/\s+/g, " ").trim()
  return text && !text.startsWith("$") && text !== "null" ? text : null
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text

const link = (value: string | null | undefined): string | null => {
  const url = val(value)
  return url && /^https:\/\/\S+$/.test(url) ? url : null
}

// The status says what happened; an incident still being confirmed
// ("Validating", "Unconfirmed") is not one yet. An unknown status falls back
// to which times are set.
function eventOf(incident: Incident): IncidentEventKey | null {
  const status = val(incident.status)?.toLowerCase()
  if (status === "resolved") return "incident_resolved"
  if (status === "acknowledged") return "incident_acknowledged"
  if (status === "started") return "incident_started"
  if (status === "validating" || status === "unconfirmed") return null
  if (val(incident.resolved_at)) return "incident_resolved"
  if (val(incident.acknowledged_at)) return "incident_acknowledged"
  return "incident_started"
}

function secretMatches(given: string, secret: string): boolean {
  const a = createHash("sha256").update(given).digest()
  const b = createHash("sha256").update(secret).digest()
  return timingSafeEqual(a, b)
}

async function hasEnabledListener(
  connectionId: string,
  event: IncidentEventKey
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

// Saves what Lor now knows about the incident and returns what it knew
// before (null: nothing). Redis trouble → undefined, and the event is
// delivered: a duplicate beats a dropped incident.
async function swapState(
  key: string,
  state: string
): Promise<string | null | undefined> {
  try {
    const redis = await getRedisClient()
    return await redis.set(key, state, {
      GET: true,
      EX: INCIDENT_STATE_TTL_SECONDS,
    })
  } catch (err) {
    logger.warn({ err }, "Better Stack webhook dedup unavailable")
    return undefined
  }
}

// The id of one "started" transition until it is delivered. Without Redis a
// fresh one each time.
async function cycleFor(key: string): Promise<string> {
  const fresh = randomUUID()
  try {
    const redis = await getRedisClient()
    const kept = await redis.set(key, fresh, {
      NX: true,
      GET: true,
      EX: INCIDENT_STATE_TTL_SECONDS,
    })
    return kept ?? fresh
  } catch {
    return fresh
  }
}

async function forgetCycle(key: string) {
  try {
    const redis = await getRedisClient()
    await redis.del(key)
  } catch {
    // It expires.
  }
}

// After a failed delivery, so Better Stack's retry is not taken for a repeat.
async function restoreState(key: string, prior: string | null | undefined) {
  if (prior === undefined) return
  try {
    const redis = await getRedisClient()
    if (prior === null) await redis.del(key)
    else await redis.set(key, prior, { EX: INCIDENT_STATE_TTL_SECONDS })
  } catch (err) {
    logger.warn({ err }, "Better Stack incident state not restored")
  }
}

function describe(incident: Incident, event: IncidentEventKey, again: boolean) {
  const name = val(incident.name)
  const cause = val(incident.cause)
  const title = clip(
    [name, cause].filter(Boolean).join(": ") ||
      `Incident ${incident.incident_id}`,
    160
  )
  const by =
    event === "incident_resolved"
      ? val(incident.resolved_by)
      : event === "incident_acknowledged"
        ? val(incident.acknowledged_by)
        : null
  const team = val(incident.team)
  const checked = val(incident.checked_url)
  const response = val(incident.response)
  const label = again ? "Incident reopened" : LABELS[event]
  const at = (time: string | null | undefined, who: string | null) =>
    val(time) ? `${val(time)}${who ? ` by ${who}` : ""}` : null
  const facts: [string, string | null][] = [
    ["Name", name],
    ["Cause", cause],
    ["Checked URL", checked],
    ["Team", team],
    ["Started at", at(incident.started_at, null)],
    [
      "Acknowledged at",
      at(incident.acknowledged_at, val(incident.acknowledged_by)),
    ],
    ["Resolved at", at(incident.resolved_at, val(incident.resolved_by))],
    ["Response", response ? clip(response, 1500) : null],
  ]
  return {
    label,
    title,
    by,
    url: link(incident.incident_url),
    fields: [
      team ? { name: "Team", value: clip(team, 100), inline: true } : null,
      by ? { name: "By", value: clip(by, 100), inline: true } : null,
    ].filter((entry) => entry !== null),
    // A reopened incident keeps its first start time; the card shows now.
    timestamp: again
      ? null
      : val(
          event === "incident_resolved"
            ? incident.resolved_at
            : event === "incident_acknowledged"
              ? incident.acknowledged_at
              : incident.started_at
        ),
    content: [
      `Better Stack incident ${incident.incident_id}: ${label.toLowerCase()}${again ? " after it had been resolved" : ""}.`,
      ...facts
        .filter((fact): fact is [string, string] => fact[1] !== null)
        .map(([key, value]) => `${key}: ${value}`),
    ].join("\n"),
  }
}

// Plain (non-OpenAPI) route, authenticated by the secret header. The path
// names the connection by its token fingerprint.
betterstackRouter.post(
  "/integrations/betterstack/webhook/:externalId",
  async (c) => {
    if (!env.INTEGRATION_ENCRYPTION_KEY) {
      logger.error(
        "INTEGRATION_ENCRYPTION_KEY not set; rejecting Better Stack webhook"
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
      })
      .from(schema.integrationConnection)
      .where(
        and(
          eq(schema.integrationConnection.provider, "betterstack"),
          eq(
            schema.integrationConnection.externalId,
            c.req.param("externalId")
          ),
          eq(schema.integrationConnection.status, "active")
        )
      )
      .limit(1)
      .then((rows) => rows[0])
    if (!connection?.webhookSecret) return c.json({ ok: false }, 404)

    let secret: string
    try {
      secret = decryptBetterstackWebhookSecret(connection.webhookSecret)
    } catch (err) {
      logger.error({ err }, "Better Stack webhook secret decryption failed")
      return c.json({ ok: false }, 500)
    }
    if (
      !secretMatches(c.req.header(BETTERSTACK_WEBHOOK_HEADER) ?? "", secret)
    ) {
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
    if (!parsed.success || !val(parsed.data.incident_id)) {
      return c.json({ ok: false }, 400)
    }
    const incident = parsed.data

    // Kept so a silent webhook can be told from a quiet one.
    await db
      .update(schema.integrationConnection)
      .set({ webhookReceivedAt: new Date() })
      .where(eq(schema.integrationConnection.id, connection.id))

    const event = eventOf(incident)
    if (!event) return c.json({ ok: true })

    // What happened and when: the same delivery twice is the same state.
    const stamp = val(
      event === "incident_resolved"
        ? incident.resolved_at
        : event === "incident_acknowledged"
          ? incident.acknowledged_at
          : incident.started_at
    )
    const state = `${event}|${stamp ?? ""}`
    const stateKey = `lor:betterstack:incident:${connection.id}:${incident.incident_id}`
    // Saved whether or not anyone listens, so a reopened incident is known
    // as one even when only "started" has a listener.
    const prior = await swapState(stateKey, state)
    if (prior === state) return c.json({ ok: true })
    const retry = async () => {
      await restoreState(stateKey, prior)
      return c.json({ ok: false, retry: true }, 503)
    }
    let listening: boolean
    try {
      listening = await hasEnabledListener(connection.id, event)
    } catch (err) {
      logger.error({ err }, "Better Stack listener lookup failed")
      return retry()
    }
    // No listener = event off.
    if (!listening) return c.json({ ok: true })

    const again =
      event === "incident_started" &&
      typeof prior === "string" &&
      prior.startsWith("incident_resolved|")
    const info = describe(incident, event, again)
    const subject = `betterstack:incident:${connection.id}:${incident.incident_id}`
    // A reopened incident keeps its start time, so "started" needs more to
    // name the change: an id of its own, kept until it is delivered, so
    // Better Stack's retries of this one share it (across midnight too) and
    // a later reopening gets another. Without Redis nothing tells a reopening
    // from a repeat, and a duplicate beats a dropped incident.
    const cycleKey = `${stateKey}:cycle:${state}:${prior ?? ""}`
    const cycle =
      event !== "incident_started" ? "" : `:${await cycleFor(cycleKey)}`
    let outcome: DispatchOutcome | null
    try {
      outcome = await dispatchConnectorEvent({
        provider: "betterstack",
        externalId: connection.externalId,
        event,
        label: "Better Stack",
        text: `**${info.label}** ${info.url ? `[${info.title}](${info.url})` : info.title}${info.by ? ` by ${info.by}` : ""}`,
        embeds: [
          betterstackNotificationEmbed({
            event: info.label,
            title: info.title,
            url: info.url,
            fields: info.fields,
            timestamp: info.timestamp,
          }),
        ],
        item: {
          title: `${info.label}: ${info.title}`,
          url: info.url,
          author: info.by,
          content: info.content,
        } satisfies EventItem,
        // One Act session per incident, from start to resolution.
        subject,
        // The same card, delivery and inbox note ids when Better Stack sends
        // this change again; a reopening is a change of its own.
        retry: {
          delivered: new Set(),
          cards: new Map(),
          eventId: `${subject}:${state}${cycle}`,
        },
      })
    } catch (err) {
      logger.error({ err }, "Better Stack webhook dispatch failed")
      return retry()
    }
    if (outcome?.failed.length) {
      logger.warn(
        { failed: outcome.failed.length },
        "Better Stack incident not delivered to every listener; asking for a retry"
      )
      return retry()
    }
    if (cycle) await forgetCycle(cycleKey)
    return c.json({ ok: true })
  }
)

export default betterstackRouter
