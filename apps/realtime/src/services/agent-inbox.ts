import { and, asc, db, eq, inArray, schema } from "@repo/db"
import { subscribeToThread } from "@repo/db/queries/thread-subscriptions"
import {
  addInboxMessage,
  addSessionInboxMessage,
  agentsInThread,
  soloAgentFor,
} from "@repo/lor/channel-agent"
import { extractDirectMentionUserIds } from "@repo/messaging/mentions"
import type { RealtimeMessage } from "@repo/realtime-types"
import {
  AGENT_INBOX_BATCH_MS,
  AGENT_INBOX_CLASSIFY_JOB,
  AGENT_INBOX_FLUSH_JOB,
  type AgentInboxClassifyJobData,
  type AgentInboxFlushJobData,
} from "@repo/realtime-types/queues"
import type { Queue } from "bullmq"
import { logger } from "@/lib/logger"
import { agentsNamed } from "@/services/lor-routing"

// A message in a chat lands in the inbox of every agent in it
// (reference/always-on-agents.md §3; reference/agents-and-chats.md, decision
// 32). A mention of an agent or a reply to it wakes that agent; for the
// others, and when nobody is named, it waits unread until their next turn
// (decision 8: no "every message" setting). A chat message that names nobody
// is also judged at once by the worker (LOR-171): an agent it reads as meant
// for is woken now, the rest keep it for their check-in. In a human thread a message
// reaches the agents it names, or with none named every agent that is part
// of the thread (each may stay quiet); they answer in that thread, and the
// chat's other agents get nothing. What wakes an agent goes to its
// conversation for the chat, or in a thread to that thread's own, so a chat
// takes turns and threads don't wait behind it (decision 61); what waits
// goes to the agent's own conversation, for its check-in (decisions 26 and
// 28). A chat with no agent is plain human chat: nothing is queued. With one
// person and one agent the message is for it (soloAgentFor): no classifier.
// Returns the agents the message named, for the typing signal.
export async function addChatMessageToAgentInbox(args: {
  workspaceId: string
  channelId: string
  message: RealtimeMessage
  queue: Queue<AgentInboxFlushJobData | AgentInboxClassifyJobData>
}): Promise<{ id: string; name: string }[]> {
  const placed = await db
    .select({ id: schema.agent.id, name: schema.agent.name })
    .from(schema.channelAgent)
    .innerJoin(schema.agent, eq(schema.agent.id, schema.channelAgent.agentId))
    .where(eq(schema.channelAgent.channelId, args.channelId))
    .orderBy(
      asc(schema.channelAgent.createdAt),
      asc(schema.channelAgent.agentId)
    )
  if (placed.length === 0) return []
  const agentIds = placed.map((agent) => agent.id)
  const named = agentsNamed({
    content: args.message.content,
    referencedMessage: args.message.referencedMessage,
    agentIds,
  })
  const threadRootId = args.message.threadRootId
  if (named.size === 0) {
    const solo = await soloAgentFor({
      channelId: args.channelId,
      authorId: args.message.author.id,
      content: args.message.content,
      threadRootId: threadRootId ?? null,
      referencedAuthorId: args.message.referencedMessage?.author.id ?? null,
    })
    if (solo && agentIds.includes(solo)) named.add(solo)
  }
  const inThread =
    threadRootId && named.size === 0
      ? await agentsInThread(threadRootId, agentIds)
      : new Set<string>()
  const addressed: { id: string; name: string }[] = []
  const wakeConversations: string[] = []
  for (const agent of placed) {
    const wakes = named.has(agent.id) || inThread.has(agent.id)
    // A thread reply is not chat an agent outside the thread reads later.
    if (threadRootId && !wakes) continue
    const lane = wakes ? "wake" : "wait"
    const conversationId = await addInboxMessage({
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      agentId: agent.id,
      messageId: args.message.id,
      lane,
    })
    if (!conversationId) continue
    if (lane === "wake") wakeConversations.push(conversationId)
    if (named.has(agent.id)) addressed.push(agent)
  }
  // Every inbox row is written before any wake is queued, so a queue failure
  // can't keep later agents from getting the message; the stranded-inbox
  // sweep flushes a wake that failed to queue.
  for (const conversationId of wakeConversations) {
    // A short delay, so quick messages in a row become one turn.
    await args.queue
      .add(
        AGENT_INBOX_FLUSH_JOB,
        { conversationId },
        { delay: AGENT_INBOX_BATCH_MS }
      )
      .catch((err: unknown) =>
        logger.warn({ err, conversationId }, "Agent inbox wake flush failed")
      )
  }
  if (named.size === 0 && !threadRootId) {
    // Best effort: without it the message waits for the check-in.
    await args.queue
      .add(AGENT_INBOX_CLASSIFY_JOB, {
        channelId: args.channelId,
        messageId: args.message.id,
      })
      .catch(() => {})
  }
  return addressed
}

// A message in a session that names agents, or replies to one, wakes those
// agents there (reference/agents-and-chats.md, decision 57): any agent of
// the workspace, in the session's chat or not. Each is added to the
// session's followers and answers in it, in a conversation of its own for
// the session (its thread root). The coding agent stays out of such a
// message (sessionMessageRunsLor). A message that names nobody wakes no
// agent: the agents subscribed to the session read it unwoken, with the
// coding agent's reply (decision 59). Returns the agents woken, for the
// typing signal.
export async function addSessionMessageToAgentInbox(args: {
  workspaceId: string
  channelId: string
  threadRootId: string
  message: RealtimeMessage
  queue: Queue<AgentInboxFlushJobData | AgentInboxClassifyJobData>
}): Promise<{ id: string; name: string }[]> {
  const wanted = new Set(
    extractDirectMentionUserIds(args.message.content ?? "")
  )
  const repliedTo = args.message.referencedMessage?.author.id
  if (repliedTo) wanted.add(repliedTo)
  wanted.delete(args.message.author.id)
  const agents =
    wanted.size > 0
      ? await db
          .select({ id: schema.agent.id, name: schema.agent.name })
          .from(schema.agent)
          .where(
            and(
              eq(schema.agent.workspaceId, args.workspaceId),
              inArray(schema.agent.id, [...wanted])
            )
          )
      : []
  if (agents.length > 0) {
    await subscribeToThread(
      args.threadRootId,
      agents.map((agent) => agent.id)
    )
  }
  const waits = await addSessionInboxMessage({
    workspaceId: args.workspaceId,
    channelId: args.channelId,
    threadRootId: args.threadRootId,
    messageId: args.message.id,
    except: [args.message.author.id, ...agents.map((agent) => agent.id)],
  }).catch((err: unknown) => {
    logger.warn({ err }, "Session message for subscribed agents failed")
    return false
  })
  // Jev decides whether a subscribed agent should step in, as for session
  // events (session-events.ts).
  if (waits) {
    await args.queue
      .add(AGENT_INBOX_CLASSIFY_JOB, {
        channelId: args.channelId,
        messageId: args.message.id,
      })
      .catch((err: unknown) =>
        logger.warn({ err }, "Session message classification failed")
      )
  }
  const woken: { id: string; name: string }[] = []
  for (const agent of agents) {
    const conversationId = await addInboxMessage({
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      agentId: agent.id,
      messageId: args.message.id,
      lane: "wake",
    })
    if (!conversationId) continue
    woken.push(agent)
    await args.queue
      .add(
        AGENT_INBOX_FLUSH_JOB,
        { conversationId },
        { delay: AGENT_INBOX_BATCH_MS }
      )
      .catch((err: unknown) =>
        logger.warn({ err, conversationId }, "Session agent wake failed")
      )
  }
  return woken
}
