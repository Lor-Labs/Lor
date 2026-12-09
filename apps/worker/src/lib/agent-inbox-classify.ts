import { recordUsage } from "@repo/billing"
import {
  APP_USER_ID,
  and,
  asc,
  db,
  desc,
  eq,
  inArray,
  isNull,
  LOR_USER_ID,
  lt,
  schema,
  sql,
} from "@repo/db"
import {
  wakeForSessionMessage,
  wakeForWaitingMessage,
} from "@repo/lor/channel-agent"
import {
  decideInboxAddress,
  type InboxAddressInput,
  type SpeakerKind,
} from "@repo/lor/inbox-address"
import { codingAgentName, sessionAuthorName } from "@repo/lor/transcript"
import {
  AGENT_INBOX_BATCH_MS,
  AGENT_INBOX_FLUSH_JOB,
  type AgentInboxClassifyJobData,
} from "@repo/realtime-types/queues"
import type { AgentDeps } from "@/lib/agent-inbox"
import { logger } from "@/lib/logger"

const RECENT_MESSAGES = 12
const WORKING_MAX = 3

// Who wrote a chat line, for Jev. The App user posts for webhooks and
// connectors and for Discord authors with no linked account: a Discord
// person reads as a person, everything else it posts as an automated post.
function speakerKind(line: {
  authorId: string
  authorIsBot: boolean
  agentId: string | null
  discordFromBot: boolean | null
}): SpeakerKind {
  if (line.authorId === APP_USER_ID) {
    return line.discordFromBot === false ? "person" : "bot"
  }
  return line.agentId !== null ||
    line.authorId === LOR_USER_ID ||
    line.authorIsBot
    ? "agent"
    : "person"
}

// A chat message that named no agent waits in every agent's inbox. This
// asks Jev which of them it is meant for and wakes those now: for a person's
// message each in a request of its own, for an automated post in the agent's
// own conversation. The rest keep it for their check-in (LOR-171,
// reference/agents-and-chats.md). The woken agent is told the message did
// not name it and may stay quiet.
export async function classifyInboxMessage(
  deps: Pick<AgentDeps, "queue">,
  data: AgentInboxClassifyJobData
): Promise<void> {
  const [message] = await db
    .select({
      id: schema.message.id,
      content: schema.message.content,
      createdAt: schema.message.createdAt,
      threadRootId: schema.message.threadRootId,
      authorId: schema.message.authorId,
      authorName: sql<string>`coalesce(${schema.agent.name}, ${schema.message.overrideName}, ${schema.user.name})`,
      authorIsBot: schema.user.isBot,
      agentId: schema.agent.id,
      discordFromBot: schema.discordMessage.fromBot,
      type: schema.message.type,
      chatName: schema.channel.name,
      workspaceId: schema.channel.workspaceId,
    })
    .from(schema.message)
    .innerJoin(schema.user, eq(schema.user.id, schema.message.authorId))
    .innerJoin(schema.channel, eq(schema.channel.id, schema.message.channelId))
    .leftJoin(schema.agent, eq(schema.agent.id, schema.message.authorId))
    .leftJoin(
      schema.discordMessage,
      eq(schema.discordMessage.messageId, schema.message.id)
    )
    .where(
      and(
        eq(schema.message.id, data.messageId),
        eq(schema.message.channelId, data.channelId)
      )
    )
  if (!message?.workspaceId) return
  const text = message.content?.trim()
  if (!text) return
  const workspaceId = message.workspaceId
  // A thread reply already reaches the agents in its thread and no others;
  // one in a code session waits for the agents subscribed to it.
  if (message.threadRootId) {
    await classifySessionMessage(deps, {
      workspaceId,
      channelId: data.channelId,
      threadRootId: message.threadRootId,
      message: { ...message, text },
    })
    return
  }

  const context = await loadAddressContext({
    channelId: data.channelId,
    before: message.createdAt,
    exceptAgentId: message.authorId,
  })
  if (context.agents.length === 0) return

  const decision = await decideInboxAddress({
    chatName: message.chatName ?? "chat",
    recent: context.recent,
    message: {
      author: message.authorName,
      kind: speakerKind(message),
      text,
    },
    agents: context.agents,
  })
  if (decision.responded) {
    void recordUsage(
      {
        workspaceId,
        tool: "lor.inbox.classify",
        model: decision.model,
        inputTokens: decision.inputTokens,
        outputTokens: decision.outputTokens,
        costUsd: decision.costUsd,
        wallMs: decision.wallMs,
      },
      { messageId: message.id, channelId: data.channelId }
    )
  }
  const woken: string[] = []
  const automated = speakerKind(message) === "bot"
  for (const agentId of decision.agentIds) {
    const conversationId = await wakeForWaitingMessage({
      workspaceId,
      channelId: data.channelId,
      agentId,
      messageId: message.id,
      automated,
    })
    if (!conversationId) continue
    woken.push(agentId)
    await deps.queue
      .add(
        AGENT_INBOX_FLUSH_JOB,
        { conversationId },
        { delay: AGENT_INBOX_BATCH_MS }
      )
      // The stranded-inbox sweep flushes it; the other agents still wake.
      .catch((err) =>
        logger.warn({ err, conversationId }, "Agent inbox wake flush failed")
      )
  }
  logger.info(
    {
      messageId: message.id,
      scores: decision.scores,
      woken,
      wallMs: decision.wallMs,
      error: decision.error,
    },
    "Agent inbox message classified"
  )
}

// Something happened in a code session and waits unread for the agents
// subscribed to it (decision 59): the coding agent's reply to a person, a
// review or checks card. Jev says which of them should step in now; the
// rest read it on their next turn in the session.
async function classifySessionMessage(
  deps: Pick<AgentDeps, "queue">,
  data: {
    workspaceId: string
    channelId: string
    threadRootId: string
    message: {
      id: string
      createdAt: Date
      authorId: string
      authorName: string
      authorIsBot: boolean
      agentId: string | null
      discordFromBot: boolean | null
      type: string | null
      text: string
    }
  }
): Promise<void> {
  const [session] = await db
    .select({
      title: schema.agentSession.title,
      harness: schema.agentSession.harness,
      startedBy: schema.agentConversation.agentId,
    })
    .from(schema.agentSession)
    .leftJoin(
      schema.agentConversation,
      eq(schema.agentConversation.id, schema.agentSession.conversationId)
    )
    .where(eq(schema.agentSession.threadRootId, data.threadRootId))
  if (!session) return
  // Only the agents it still waits for: a named one was woken already.
  const agents = await db
    .select({
      id: schema.agent.id,
      name: schema.agent.name,
      role: schema.agent.role,
      brief: schema.agent.brief,
    })
    .from(schema.agentInbox)
    .innerJoin(
      schema.agentConversation,
      eq(schema.agentConversation.id, schema.agentInbox.conversationId)
    )
    .innerJoin(
      schema.agent,
      eq(schema.agent.id, schema.agentConversation.agentId)
    )
    .where(
      and(
        eq(schema.agentInbox.source, "message"),
        eq(schema.agentInbox.sourceId, data.message.id),
        eq(schema.agentInbox.status, "pending"),
        eq(schema.agentInbox.lane, "wait"),
        eq(schema.agentConversation.kind, "request")
      )
    )
  if (agents.length === 0) return
  const recent = await db
    .select({
      content: schema.message.content,
      authorId: schema.message.authorId,
      authorName: sql<string>`coalesce(${schema.agent.name}, ${schema.message.overrideName}, ${schema.user.name})`,
      authorIsBot: schema.user.isBot,
      agentId: schema.agent.id,
      discordFromBot: schema.discordMessage.fromBot,
      type: schema.message.type,
    })
    .from(schema.message)
    .innerJoin(schema.user, eq(schema.user.id, schema.message.authorId))
    .leftJoin(schema.agent, eq(schema.agent.id, schema.message.authorId))
    .leftJoin(
      schema.discordMessage,
      eq(schema.discordMessage.messageId, schema.message.id)
    )
    .where(
      and(
        eq(schema.message.threadRootId, data.threadRootId),
        lt(schema.message.createdAt, data.message.createdAt),
        sql`btrim(coalesce(${schema.message.content}, '')) <> ''`
      )
    )
    .orderBy(desc(schema.message.createdAt))
    .limit(RECENT_MESSAGES)
  const speaker = (line: {
    authorId: string
    authorName: string
    authorIsBot: boolean
    agentId: string | null
    discordFromBot: boolean | null
    type: string | null
  }) => ({
    author: sessionAuthorName(line, line.authorName, session.harness),
    kind: speakerKind(line),
  })
  const title = session.title ?? "Session"
  const decision = await decideInboxAddress({
    chatName: title,
    session: { title, codingAgent: codingAgentName(session.harness) },
    recent: recent
      .reverse()
      .map((line) => ({ ...speaker(line), text: line.content ?? "" })),
    message: { ...speaker(data.message), text: data.message.text },
    agents: agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      brief: agent.brief,
      working:
        agent.id === session.startedBy
          ? [`this session, which it started`]
          : [],
    })),
  })
  if (decision.responded) {
    void recordUsage(
      {
        workspaceId: data.workspaceId,
        tool: "lor.inbox.classify",
        model: decision.model,
        inputTokens: decision.inputTokens,
        outputTokens: decision.outputTokens,
        costUsd: decision.costUsd,
        wallMs: decision.wallMs,
      },
      { messageId: data.message.id, channelId: data.channelId }
    )
  }
  const woken: string[] = []
  for (const agentId of decision.agentIds) {
    const conversationId = await wakeForSessionMessage({
      agentId,
      messageId: data.message.id,
    })
    if (!conversationId) continue
    woken.push(agentId)
    await deps.queue
      .add(
        AGENT_INBOX_FLUSH_JOB,
        { conversationId },
        { delay: AGENT_INBOX_BATCH_MS }
      )
      // The stranded-inbox sweep flushes it.
      .catch((err) =>
        logger.warn({ err, conversationId }, "Agent inbox wake flush failed")
      )
  }
  logger.info(
    {
      messageId: data.message.id,
      scores: decision.scores,
      woken,
      wallMs: decision.wallMs,
      error: decision.error,
    },
    "Session message classified for its subscribed agents"
  )
}

// What Jev is shown to judge who a message is for: the chat's agents (but
// its writer) with their role, brief and open sessions, and what was said
// in the chat before it. Shared with the agents' room (agent-messages.ts).
export async function loadAddressContext(data: {
  channelId: string
  before: Date
  exceptAgentId: string
}): Promise<Pick<InboxAddressInput, "agents" | "recent">> {
  const agents = (
    await db
      .select({
        id: schema.agent.id,
        name: schema.agent.name,
        role: schema.agent.role,
        brief: schema.agent.brief,
        chatBrief: schema.channelAgent.brief,
      })
      .from(schema.channelAgent)
      .innerJoin(schema.agent, eq(schema.agent.id, schema.channelAgent.agentId))
      .where(eq(schema.channelAgent.channelId, data.channelId))
      .orderBy(
        asc(schema.channelAgent.createdAt),
        asc(schema.channelAgent.agentId)
      )
  ).filter((agent) => agent.id !== data.exceptAgentId)
  if (agents.length === 0) return { agents: [], recent: [] }
  const agentIds = agents.map((agent) => agent.id)

  const [recent, sessions] = await Promise.all([
    db
      .select({
        content: schema.message.content,
        authorId: schema.message.authorId,
        authorName: sql<string>`coalesce(${schema.agent.name}, ${schema.message.overrideName}, ${schema.user.name})`,
        authorIsBot: schema.user.isBot,
        agentId: schema.agent.id,
        discordFromBot: schema.discordMessage.fromBot,
      })
      .from(schema.message)
      .innerJoin(schema.user, eq(schema.user.id, schema.message.authorId))
      .leftJoin(schema.agent, eq(schema.agent.id, schema.message.authorId))
      .leftJoin(
        schema.discordMessage,
        eq(schema.discordMessage.messageId, schema.message.id)
      )
      .where(
        and(
          eq(schema.message.channelId, data.channelId),
          isNull(schema.message.threadRootId),
          inArray(schema.message.type, ["default", "reply", "agent_post"]),
          lt(schema.message.createdAt, data.before),
          sql`btrim(coalesce(${schema.message.content}, '')) <> ''`
        )
      )
      .orderBy(desc(schema.message.createdAt))
      .limit(RECENT_MESSAGES),
    // What each agent has going in this chat: the code sessions it started.
    db
      .select({
        agentId: schema.agentConversation.agentId,
        title: schema.agentSession.title,
      })
      .from(schema.agentSession)
      .innerJoin(
        schema.agentConversation,
        eq(schema.agentConversation.id, schema.agentSession.conversationId)
      )
      .where(
        and(
          eq(schema.agentSession.channelId, data.channelId),
          eq(schema.agentSession.origin, "agent"),
          isNull(schema.agentSession.archivedAt),
          inArray(schema.agentConversation.agentId, agentIds)
        )
      )
      .orderBy(desc(schema.agentSession.createdAt))
      .limit(WORKING_MAX * agentIds.length),
  ])
  return {
    recent: recent.reverse().map((line) => ({
      author: line.authorName,
      kind: speakerKind(line),
      text: line.content ?? "",
    })),
    agents: agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      brief: [agent.brief, agent.chatBrief].filter(Boolean).join(" ") || null,
      working: sessions
        .filter((session) => session.agentId === agent.id)
        .slice(0, WORKING_MAX)
        .map((session) => session.title),
    })),
  }
}
