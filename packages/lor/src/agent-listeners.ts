import {
  CONNECTOR_EVENTS,
  CONNECTORS,
  isConnectorEvent,
} from "@repo/connectors"
import { and, asc, db, eq, isNull, ne, schema } from "@repo/db"
import type { IntegrationProvider, ListenerEventPayload } from "@repo/db/schema"
import type { AgentListenerExecutors } from "./channel-agent"

// An agent's own listeners (reference/agents-and-chats.md, decision 60): it
// chooses which connector events wake it, the way it sets up its own Loops,
// with no approval unless the workspace gates the tools. A listener is a
// `connector_trigger` row that names the agent; what it did is shown by a
// line in the listener's chat and on the agent's Events tab, where people
// change or remove it. Custom webhooks stay with people: their URL holds a
// secret.

type Chat = { id: string; name: string | null }

export type AgentListenerTurn = {
  workspaceId: string
  agentId: string
  agentName: string
  // The chat the turn is about: a new listener's default chat.
  channelId: string | null
  // The person behind the turn, asked to approve what its events start.
  personId: string | null
  postLine: (input: {
    channelId: string
    payload: ListenerEventPayload
  }) => Promise<void>
}

// Connections whose events come through a webhook Lor registers at connect
// time (`integration_connection.webhook_id`); the connector's page shows the
// same gap as its events note.
const NEEDS_OWN_WEBHOOK: ReadonlySet<IntegrationProvider> = new Set([
  "posthog",
  "betterstack",
])

const WEBHOOK_IS_PEOPLES =
  "A custom webhook is made and removed by a person, from a chat's Webhooks tab: its address holds a secret. You can pause one you hear, or change what it is about."

// The chats the agent is in: a listener reports in one of them.
async function agentChats(agentId: string): Promise<Chat[]> {
  return db
    .select({ id: schema.channel.id, name: schema.channel.name })
    .from(schema.channelAgent)
    .innerJoin(
      schema.channel,
      eq(schema.channel.id, schema.channelAgent.channelId)
    )
    .where(
      and(
        eq(schema.channelAgent.agentId, agentId),
        eq(schema.channel.type, "text"),
        isNull(schema.channel.archivedAt)
      )
    )
    .orderBy(asc(schema.channelAgent.createdAt))
}

function findChat(chats: Chat[], ref: string): Chat | string {
  const wanted = ref.trim().replace(/^#/, "").toLowerCase()
  return (
    chats.find(
      (chat) => chat.id === wanted || chat.name?.toLowerCase() === wanted
    ) ??
    `You are in no chat named ${ref}. Your chats: ${chats.map((chat) => chat.name ?? chat.id).join(", ") || "none"}.`
  )
}

const eventLabel = (
  provider: keyof typeof CONNECTOR_EVENTS,
  key: string
): string =>
  CONNECTOR_EVENTS[provider].find((event) => event.key === key)?.label ?? key

// A webhook goes by the name a person gave it.
const sourceLabel = (connection: {
  provider: keyof typeof CONNECTORS
  accountLogin: string | null
}) =>
  connection.provider === "webhook"
    ? `the webhook "${connection.accountLogin ?? "webhook"}"`
    : CONNECTORS[connection.provider].label

// One of the agent's listeners, with its connection.
async function ownListener(turn: AgentListenerTurn, listenerId: string) {
  const [row] = await db
    .select({
      trigger: schema.connectorTrigger,
      provider: schema.integrationConnection.provider,
      accountLogin: schema.integrationConnection.accountLogin,
    })
    .from(schema.connectorTrigger)
    .innerJoin(
      schema.integrationConnection,
      eq(schema.integrationConnection.id, schema.connectorTrigger.connectionId)
    )
    .where(
      and(
        eq(schema.connectorTrigger.id, listenerId),
        eq(schema.connectorTrigger.agentId, turn.agentId),
        eq(schema.integrationConnection.workspaceId, turn.workspaceId)
      )
    )
  return row ?? null
}

const NOT_YOURS =
  "You have no listener with that id. list_listeners shows yours."

export function agentListenerExecutors(
  turn: AgentListenerTurn
): AgentListenerExecutors {
  const ownNote = (note: string) => `${turn.agentName}'s own note: ${note}`
  return {
    list: async () => {
      const [connections, mine] = await Promise.all([
        db
          .select({
            id: schema.integrationConnection.id,
            provider: schema.integrationConnection.provider,
            accountLogin: schema.integrationConnection.accountLogin,
            webhookId: schema.integrationConnection.webhookId,
          })
          .from(schema.integrationConnection)
          .where(
            and(
              eq(schema.integrationConnection.workspaceId, turn.workspaceId),
              eq(schema.integrationConnection.status, "active"),
              ne(schema.integrationConnection.provider, "webhook")
            )
          )
          .orderBy(asc(schema.integrationConnection.createdAt)),
        db
          .select({
            trigger: schema.connectorTrigger,
            provider: schema.integrationConnection.provider,
            accountLogin: schema.integrationConnection.accountLogin,
            chat: schema.channel.name,
          })
          .from(schema.connectorTrigger)
          .innerJoin(
            schema.integrationConnection,
            eq(
              schema.integrationConnection.id,
              schema.connectorTrigger.connectionId
            )
          )
          .innerJoin(
            schema.channel,
            eq(schema.channel.id, schema.connectorTrigger.channelId)
          )
          .where(
            and(
              eq(schema.connectorTrigger.agentId, turn.agentId),
              eq(schema.integrationConnection.workspaceId, turn.workspaceId)
            )
          )
          .orderBy(asc(schema.connectorTrigger.createdAt)),
      ])
      const canHear = connections
        .filter(
          (connection) => CONNECTOR_EVENTS[connection.provider].length > 0
        )
        .map((connection) => ({
          connectionId: connection.id,
          service: CONNECTORS[connection.provider].label,
          account: connection.accountLogin,
          events: CONNECTOR_EVENTS[connection.provider].map((event) => ({
            event: event.key,
            what: event.label,
          })),
          // These services send events through a webhook Lor registers when
          // a person connects them; without it a listener stays silent.
          ...(NEEDS_OWN_WEBHOOK.has(connection.provider) &&
          !connection.webhookId
            ? {
                quiet: `Nothing arrives from ${CONNECTORS[connection.provider].label} yet: Lor's webhook isn't set up there. A person fixes it by reconnecting ${CONNECTORS[connection.provider].label} in Workspace settings → Connectors (with access that can write). A listener made now starts hearing once they do; tell them if you are waiting on it.`,
              }
            : {}),
        }))
      return {
        canHear,
        yours: mine.map((row) => ({
          listenerId: row.trigger.id,
          from: sourceLabel(row),
          event: eventLabel(row.provider, row.trigger.event),
          about: row.trigger.filter,
          note: row.trigger.actInstructions,
          chat: row.chat,
          paused: !row.trigger.enabled,
        })),
        ...(canHear.length === 0
          ? {
              note: "No connected service sends events yet. A person connects one in Workspace settings → Connectors; anything else can reach you through a custom webhook a person makes in a chat's Webhooks tab.",
            }
          : {}),
      }
    },

    create: async (input) => {
      const [connection] = await db
        .select({
          id: schema.integrationConnection.id,
          provider: schema.integrationConnection.provider,
          accountLogin: schema.integrationConnection.accountLogin,
        })
        .from(schema.integrationConnection)
        .where(
          and(
            eq(schema.integrationConnection.id, input.connectionId),
            eq(schema.integrationConnection.workspaceId, turn.workspaceId),
            eq(schema.integrationConnection.status, "active")
          )
        )
      if (!connection) {
        return {
          ok: false,
          error:
            "No connected service has that connection id. list_listeners shows them.",
        }
      }
      if (connection.provider === "webhook") {
        return { ok: false, error: WEBHOOK_IS_PEOPLES }
      }
      if (!isConnectorEvent(connection.provider, input.event)) {
        return {
          ok: false,
          error: `${CONNECTORS[connection.provider].label} sends no event "${input.event}". It sends: ${
            CONNECTOR_EVENTS[connection.provider]
              .map((event) => `${event.key} (${event.label})`)
              .join(", ") || "none"
          }.`,
        }
      }
      const chats = await agentChats(turn.agentId)
      const ref = input.chat ?? turn.channelId
      if (!ref) {
        return {
          ok: false,
          error: `This turn is about no chat, so name the chat this listener reports in with \`chat\`. Your chats: ${chats.map((chat) => chat.name ?? chat.id).join(", ") || "none"}.`,
        }
      }
      const chat = findChat(chats, ref)
      if (typeof chat === "string") return { ok: false, error: chat }
      const about = input.about?.trim() || null
      const [made] = await db
        .insert(schema.connectorTrigger)
        .values({
          connectionId: connection.id,
          event: input.event,
          channelId: chat.id,
          agentId: turn.agentId,
          filter: about,
          // Heard quietly: the agent decides what the chat needs to know.
          post: false,
          actInstructions: ownNote(input.note.trim()),
          configuredById: turn.personId,
        })
        .onConflictDoNothing()
        .returning({ id: schema.connectorTrigger.id })
      if (!made) {
        const [existing] = await db
          .select({ id: schema.connectorTrigger.id })
          .from(schema.connectorTrigger)
          .where(
            and(
              eq(schema.connectorTrigger.connectionId, connection.id),
              eq(schema.connectorTrigger.event, input.event),
              eq(schema.connectorTrigger.agentId, turn.agentId)
            )
          )
        return {
          ok: false,
          error: `You already hear this event${existing ? ` (listener ${existing.id})` : ""}. Widen or change what it is about with update_listener.`,
        }
      }
      const label = eventLabel(connection.provider, input.event)
      await turn.postLine({
        channelId: chat.id,
        payload: {
          listenerId: made.id,
          source: sourceLabel(connection),
          event: label,
          change: "added",
          about,
        },
      })
      return {
        ok: true,
        listenerId: made.id,
        note: `You now hear "${label}" from ${sourceLabel(connection)}${about ? `, when: ${about}` : ", every time it happens"}. A line in ${chat.name ? `#${chat.name}` : "the chat"} says so. Remove it with remove_listener when what you were waiting for is over.`,
      }
    },

    update: async (input) => {
      const row = await ownListener(turn, input.listenerId)
      if (!row) return { ok: false, error: NOT_YOURS }
      // Where a custom webhook posts and what it is told to do were set by
      // a person, with their access to that chat checked.
      if (
        row.provider === "webhook" &&
        (input.chat !== undefined || input.note !== undefined)
      ) {
        return { ok: false, error: WEBHOOK_IS_PEOPLES }
      }
      const values: Partial<typeof schema.connectorTrigger.$inferInsert> = {}
      if (input.about !== undefined) {
        const about = input.about?.trim() || null
        if (about !== row.trigger.filter) values.filter = about
      }
      if (input.note !== undefined) {
        values.actInstructions = ownNote(input.note.trim())
      }
      if (input.chat !== undefined) {
        const chat = findChat(await agentChats(turn.agentId), input.chat)
        if (typeof chat === "string") return { ok: false, error: chat }
        if (chat.id !== row.trigger.channelId) values.channelId = chat.id
      }
      if (input.paused !== undefined && input.paused === row.trigger.enabled) {
        values.enabled = !input.paused
      }
      const fields = Object.keys(values)
      if (fields.length === 0) return { ok: true, note: "Nothing changed." }
      await db
        .update(schema.connectorTrigger)
        .set(values)
        .where(eq(schema.connectorTrigger.id, row.trigger.id))
      const onlyPause = fields.length === 1 && values.enabled !== undefined
      await turn.postLine({
        channelId: values.channelId ?? row.trigger.channelId,
        payload: {
          listenerId: row.trigger.id,
          source: sourceLabel(row),
          event: eventLabel(row.provider, row.trigger.event),
          change: onlyPause
            ? values.enabled
              ? "resumed"
              : "paused"
            : "changed",
          about:
            values.filter !== undefined ? values.filter : row.trigger.filter,
        },
      })
      return { ok: true }
    },

    remove: async ({ listenerId }) => {
      const row = await ownListener(turn, listenerId)
      if (!row) return { ok: false, error: NOT_YOURS }
      if (row.provider === "webhook") {
        return { ok: false, error: WEBHOOK_IS_PEOPLES }
      }
      await db
        .delete(schema.connectorTrigger)
        .where(eq(schema.connectorTrigger.id, row.trigger.id))
      await turn.postLine({
        channelId: row.trigger.channelId,
        payload: {
          listenerId: row.trigger.id,
          source: sourceLabel(row),
          event: eventLabel(row.provider, row.trigger.event),
          change: "removed",
        },
      })
      return { ok: true }
    },
  }
}
