import { and, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm"
import { db } from "../index"
import {
  type AgentConversation,
  agentConversation,
  agentConversationPost,
} from "../schemas/agent-conversations"
import { agentSession } from "../schemas/agent-sessions"
import { channelAgent } from "../schemas/agents"
import { discordThread } from "../schemas/discord"
import { message } from "../schemas/messages"

// An agent's conversations (reference/agents-and-chats.md, decision 28):
// finding or making the one a piece of work belongs to.

type Executor = Pick<typeof db, "select" | "insert">

// The agent's conversations, for `inArray`.
export const agentConversationIds = (agentId: string) =>
  db
    .select({ id: agentConversation.id })
    .from(agentConversation)
    .where(eq(agentConversation.agentId, agentId))

// The origin "agent" sessions this agent started: those one of its
// conversations started. A legacy session with no conversation counts for
// the agents of its chat. With several agents in a chat, agent B never
// steers or reports on A's sessions.
export function sessionStartedByAgent(agentId: string): SQL {
  return and(
    eq(agentSession.origin, "agent"),
    or(
      inArray(agentSession.conversationId, agentConversationIds(agentId)),
      and(
        isNull(agentSession.conversationId),
        inArray(
          agentSession.channelId,
          db
            .select({ id: channelAgent.channelId })
            .from(channelAgent)
            .where(eq(channelAgent.agentId, agentId))
        )
      )
    )
  ) as SQL
}

export async function loadConversation(
  conversationId: string,
  executor: Pick<typeof db, "select"> = db
): Promise<AgentConversation | null> {
  const [row] = await executor
    .select()
    .from(agentConversation)
    .where(eq(agentConversation.id, conversationId))
  return row ?? null
}

// The agent's own conversation, made on first use: where its check-in,
// loops, events and its own wake-ups run.
export async function ownConversation(
  input: { workspaceId: string; agentId: string },
  executor: Executor = db
): Promise<AgentConversation> {
  const own = and(
    eq(agentConversation.agentId, input.agentId),
    eq(agentConversation.kind, "own")
  )
  const [existing] = await executor.select().from(agentConversation).where(own)
  if (existing) return existing
  await executor
    .insert(agentConversation)
    .values({ ...input, kind: "own" })
    .onConflictDoNothing()
  const [made] = await executor.select().from(agentConversation).where(own)
  if (!made) throw new Error("Agent conversation insert returned no row")
  return made
}

// The agent's one running conversation in a chat (decision 61), made on
// first use: every message there outside a thread that is for the agent,
// from a person or an automated post, so they share a transcript and a
// queue the way messages to one teammate do.
export async function channelConversation(
  input: { workspaceId: string; agentId: string; channelId: string },
  executor: Executor = db
): Promise<AgentConversation> {
  const mine = and(
    eq(agentConversation.agentId, input.agentId),
    eq(agentConversation.channelId, input.channelId),
    eq(agentConversation.kind, "channel")
  )
  const [existing] = await executor.select().from(agentConversation).where(mine)
  if (existing) return existing
  await executor
    .insert(agentConversation)
    .values({ ...input, kind: "channel" })
    .onConflictDoNothing()
  const [made] = await executor.select().from(agentConversation).where(mine)
  if (!made) throw new Error("Agent conversation insert returned no row")
  return made
}

// The conversation of a thread (or of a request from before decision 61),
// rooted on a message and made on first use.
export async function threadConversation(
  input: {
    workspaceId: string
    agentId: string
    channelId: string
    rootMessageId: string
    startedById: string | null
  },
  executor: Executor = db
): Promise<AgentConversation> {
  return requestConversation(input, executor)
}

// The conversation of the request that started from this message, made on
// first use.
async function requestConversation(
  input: {
    workspaceId: string
    agentId: string
    channelId: string
    rootMessageId: string
    startedById: string | null
  },
  executor: Executor
): Promise<AgentConversation> {
  const mine = and(
    eq(agentConversation.agentId, input.agentId),
    eq(agentConversation.rootMessageId, input.rootMessageId)
  )
  const [existing] = await executor.select().from(agentConversation).where(mine)
  if (existing) return existing
  await executor
    .insert(agentConversation)
    .values({ ...input, kind: "request" })
    .onConflictDoNothing()
  const [made] = await executor.select().from(agentConversation).where(mine)
  if (!made) throw new Error("Agent conversation insert returned no row")
  return made
}

// The request one of the agent's own chat posts came from.
async function postConversation(
  agentId: string,
  messageId: string,
  executor: Executor
): Promise<AgentConversation | null> {
  const [row] = await executor
    .select({ conversation: agentConversation })
    .from(agentConversationPost)
    .innerJoin(
      agentConversation,
      eq(agentConversation.id, agentConversationPost.conversationId)
    )
    .where(
      and(
        eq(agentConversationPost.messageId, messageId),
        eq(agentConversation.agentId, agentId),
        eq(agentConversation.kind, "request")
      )
    )
  return row?.conversation ?? null
}

// The request an agent started a code session from, which is where it goes
// on reading that session as its subscriber (decision 59).
async function sessionConversation(
  agentId: string,
  threadRootId: string,
  executor: Executor
): Promise<AgentConversation | null> {
  const [row] = await executor
    .select({ conversation: agentConversation })
    .from(agentSession)
    .innerJoin(
      agentConversation,
      eq(agentConversation.id, agentSession.conversationId)
    )
    .where(
      and(
        eq(agentSession.threadRootId, threadRootId),
        eq(agentConversation.agentId, agentId),
        eq(agentConversation.kind, "request")
      )
    )
  return row?.conversation ?? null
}

// Which conversation a message addressed to the agent belongs to (decision
// 61). Outside a thread, the chat's one conversation: people's messages and
// automated posts there share it and take turns. In a thread, the thread's
// own conversation, so a thread never waits behind the chat or another
// thread: the one rooted on it, else the request whose post or session it
// sits under (from before decision 61, or handed to it), else a new one.
export async function conversationForMessage(
  input: {
    workspaceId: string
    agentId: string
    channelId: string
    message: {
      id: string
      threadRootId: string | null
      referencedMessageId: string | null
      authorId: string | null
    }
  },
  executor: Executor = db
): Promise<AgentConversation> {
  const { message, ...place } = input
  const start = (rootMessageId: string) =>
    requestConversation(
      { ...place, rootMessageId, startedById: message.authorId },
      executor
    )
  if (message.threadRootId) {
    const [existing] = await executor
      .select()
      .from(agentConversation)
      .where(
        and(
          eq(agentConversation.agentId, input.agentId),
          eq(agentConversation.rootMessageId, message.threadRootId)
        )
      )
    return (
      existing ??
      (await postConversation(input.agentId, message.threadRootId, executor)) ??
      (await sessionConversation(
        input.agentId,
        message.threadRootId,
        executor
      )) ??
      start(message.threadRootId)
    )
  }
  return channelConversation(place, executor)
}

// Where a request is being answered: the thread of the agent's latest post
// for it, or null for the chat. A turn woken only by a note (a session's
// report, a wake-up) has no message to place it, so it answers here instead
// of out of the thread in the main chat (LOR-200).
export async function requestAnswerThread(
  conversation: Pick<
    AgentConversation,
    "id" | "kind" | "agentId" | "channelId" | "rootMessageId"
  >
): Promise<string | null> {
  if (conversation.kind !== "request" || !conversation.channelId) return null
  const posts = (
    await db
      .select({ id: agentConversationPost.messageId })
      .from(agentConversationPost)
      .where(eq(agentConversationPost.conversationId, conversation.id))
  ).map((row) => row.id)
  const roots = [
    ...(conversation.rootMessageId ? [conversation.rootMessageId] : []),
    ...posts,
  ]
  if (roots.length === 0) return null
  const [[latest], [discord]] = await Promise.all([
    db
      .select({ threadRootId: message.threadRootId, at: message.createdAt })
      .from(message)
      .where(
        and(
          eq(message.authorId, conversation.agentId),
          eq(message.channelId, conversation.channelId),
          or(
            inArray(message.threadRootId, roots),
            posts.length > 0 ? inArray(message.id, posts) : undefined
          )
        )
      )
      .orderBy(desc(message.createdAt))
      .limit(1),
    // A Discord session card moves the request into a thread before the
    // agent has posted there.
    db
      .select({
        threadRootId: discordThread.threadRootId,
        at: discordThread.createdAt,
      })
      .from(discordThread)
      .where(
        and(
          eq(discordThread.channelId, conversation.channelId),
          inArray(discordThread.threadRootId, roots)
        )
      )
      .orderBy(desc(discordThread.createdAt))
      .limit(1),
  ])
  if (discord && (!latest || discord.at > latest.at)) {
    return discord.threadRootId
  }
  return latest?.threadRootId ?? null
}

// Remembers which request a post in the channel's chat came from.
export async function recordConversationPost(
  messageId: string,
  conversationId: string
): Promise<void> {
  await db
    .insert(agentConversationPost)
    .values({ messageId, conversationId })
    .onConflictDoNothing()
}
