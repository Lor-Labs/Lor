import type { Embed } from "@repo/db/schema"

const GITHUB_BRAND = "#24292f"
const LINEAR_BRAND = "#5e6ad2"
const ATTIO_BRAND = "#d01e48"

function clipBody(body?: string | null): string | undefined {
  const normalized = body?.trim()
  if (!normalized) return undefined
  return normalized.length > 1400
    ? `${normalized.slice(0, 1400).trimEnd()}…`
    : normalized
}

export function githubNotificationEmbed(input: {
  event: string
  title: string
  url: string
  repository: string
  reference?: string
  body?: string | null
  actor?: {
    name: string
    url?: string | null
    avatarUrl?: string | null
  } | null
}): Embed {
  const description = clipBody(input.body)
  return {
    type: "rich",
    url: input.url,
    eventLabel: input.event,
    ...(input.actor
      ? {
          author: {
            name: input.actor.name,
            ...(input.actor.url ? { url: input.actor.url } : {}),
            ...(input.actor.avatarUrl
              ? { iconUrl: input.actor.avatarUrl }
              : {}),
          },
        }
      : {}),
    title: `${input.repository}${
      input.reference ? `#${input.reference}` : ""
    } · ${input.title}`,
    ...(description ? { description } : {}),
    siteName: "GitHub",
    color: GITHUB_BRAND,
  }
}

export function linearNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  identifier?: string | null
  body?: string | null
  actor?: {
    name: string
    url?: string | null
    avatarUrl?: string | null
  } | null
}): Embed {
  const description = clipBody(input.body)
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    ...(input.actor
      ? {
          author: {
            name: input.actor.name,
            ...(input.actor.url ? { url: input.actor.url } : {}),
            ...(input.actor.avatarUrl
              ? { iconUrl: input.actor.avatarUrl }
              : {}),
          },
        }
      : {}),
    eventLabel: input.event,
    title: `${input.identifier ? `${input.identifier} · ` : ""}${input.title}`,
    ...(description ? { description } : {}),
    siteName: "Linear",
    color: LINEAR_BRAND,
  }
}

export function attioNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  body?: string | null
  fields?: Embed["fields"]
}): Embed {
  const description = clipBody(input.body)
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    eventLabel: input.event,
    title: input.title,
    ...(description ? { description } : {}),
    ...(input.fields?.length ? { fields: input.fields } : {}),
    siteName: "Attio",
    color: ATTIO_BRAND,
  }
}

const GRANOLA_BRAND = "#b2c248"

export function granolaNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  body?: string | null
  fields?: Embed["fields"]
}): Embed {
  const description = clipBody(input.body)
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    eventLabel: input.event,
    title: input.title,
    ...(description ? { description } : {}),
    ...(input.fields?.length ? { fields: input.fields } : {}),
    siteName: "Granola",
    color: GRANOLA_BRAND,
  }
}

const CIRCLEBACK_BRAND = "#f24e1d"

export function circlebackNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  fields?: Embed["fields"]
}): Embed {
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    eventLabel: input.event,
    title: input.title,
    ...(input.fields?.length ? { fields: input.fields } : {}),
    siteName: "Circleback",
    color: CIRCLEBACK_BRAND,
  }
}

const RAILWAY_BRAND = "#853bce"

export function railwayNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  body?: string | null
  fields?: Embed["fields"]
  timestamp?: string | null
}): Embed {
  const description = clipBody(input.body)
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    eventLabel: input.event,
    title: input.title,
    ...(description ? { description } : {}),
    ...(input.fields?.length ? { fields: input.fields } : {}),
    ...(input.timestamp ? { timestamp: input.timestamp } : {}),
    siteName: "Railway",
    color: RAILWAY_BRAND,
  }
}

const POSTHOG_BRAND = "#f54e00"

export function posthogNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  body?: string | null
  fields?: Embed["fields"]
  timestamp?: string | null
}): Embed {
  const description = clipBody(input.body)
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    eventLabel: input.event,
    title: input.title,
    ...(description ? { description } : {}),
    ...(input.fields?.length ? { fields: input.fields } : {}),
    ...(input.timestamp ? { timestamp: input.timestamp } : {}),
    siteName: "PostHog",
    color: POSTHOG_BRAND,
  }
}

const BETTERSTACK_BRAND = "#18181b"

export function betterstackNotificationEmbed(input: {
  event: string
  title: string
  url?: string | null
  fields?: Embed["fields"]
  timestamp?: string | null
}): Embed {
  return {
    type: "rich",
    ...(input.url ? { url: input.url } : {}),
    eventLabel: input.event,
    title: input.title,
    ...(input.fields?.length ? { fields: input.fields } : {}),
    ...(input.timestamp ? { timestamp: input.timestamp } : {}),
    siteName: "Better Stack",
    color: BETTERSTACK_BRAND,
  }
}
