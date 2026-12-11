import { relations, sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { createInsertSchema, createSelectSchema } from "drizzle-zod"
import { channel } from "./channels"
import { user } from "./users"

export const messageTypeEnum = pgEnum("message_type", [
  "default",
  "reply",
  // Channel event — an inline system row in the feed ("X created this
  // channel", "Alice was added"). The specific kind lives in eventType,
  // structured copy data in eventPayload, and content always carries the
  // plain-text rendering as the search/forward-compat fallback.
  "event",
  // A plan's card — rendered as the live plan card and acting as the
  // thread root of the plan's conversation. The plan row (see plans.ts) is
  // looked up by cardMessageId.
  "plan_card",
  // A loop's card — the scheduled-run automation's live status card. The
  // loop row (see loops.ts) is looked up by cardMessageId.
  "loop_card",
  // A workspace change proposal's card (see change-proposals.ts) — the
  // reviewable change set, looked up by cardMessageId.
  "proposal_card",
  // Posted each time a loop fires — renders as the compact loop chip inline
  // in the feed, marking the run. referencedMessageId points at the loop's
  // card message so clients resolve the loop row through cardMessageId
  // (falls back to plain content once the loop/card is gone).
  "loop_fire",
  // A voice session's anchor — the thread root of the session chat. The
  // session row (see voice.ts) is looked up by threadRootId.
  "voice_session",
  // Lor's summary of an ended call, posted in its chat. Renders the call's
  // current summary; the session row is looked up by summaryCardMessageId.
  "call_summary",
  // A Lor session's anchor: blank, never shown in chat, the thread root of
  // the session's messages. The row (see agent-sessions.ts) is looked up by
  // threadRootId.
  "agent_session",
  // A forwarded message (Discord-style): `forwarded` holds a snapshot of the
  // original, shown under the forwarder's note (content, may be empty);
  // referencedMessageId points at the original while it exists. Today: a
  // session message forwarded into its channel's chat (Lor never posts
  // there itself); later, chat forwarded between channels.
  "forward",
  // The channel agent speaking in the channel chat: what it sent with
  // send_message (reference/always-on-agents.md). The only Lor
  // message the chat feed shows.
  "agent_post",
])

// Kinds of channel events (message.type = "event"). Adding a kind means a new
// enum value here + a payload shape + emitter + client copy.
export const channelEventTypeEnum = pgEnum("channel_event_type", [
  "channel_created",
  "channel_renamed",
  // Archived for everyone from the chat's settings: read-only, its agents
  // stopped, out of every sidebar.
  "channel_archived",
  "channel_unarchived",
  "member_added",
  "member_removed",
  "member_left",
  "loop_created",
  "loop_paused",
  "loop_completed",
  // An agent changed one of its own Loops.
  "loop_updated",
  // An agent added, changed or removed a listener of its own: a connector
  // event it hears (decision 60).
  "listener_updated",
  // One fire of a loop, the first line of its turn in the loop's session.
  "loop_run",
  // The connector event that started an Act session. Content is the event
  // payload Lor reads; clients show the label.
  "trigger_run",
  // In a session: someone continued it in a new code session.
  "session_continued",
  // In a code session: someone committed its staged files.
  "session_committed",
  // In a code session: someone pushed its commits to GitHub.
  "session_pushed",
  // In a session: someone forked it at one of Lor's replies.
  "session_forked",
  // In a session: someone rewound it to one of Lor's replies. The messages
  // between that reply and this row are the rewound turns.
  "session_rewound",
  // In a code session: someone reviewed the pull request of its branch on
  // GitHub (reference/planned/pr-reviews.md). The card reads the comments live.
  "session_reviewed",
  // In a code session: its pull request's checks finished on the head commit
  // and failed, or passed again after failing. A snapshot of the result.
  "session_checks",
  // In a code session: a pull request from its branch was opened, or merged.
  "session_pr_opened",
  "session_pr_merged",
  // In a code session: someone changed its environment or sandbox size.
  "session_setup_changed",
  // In a session the channel's agent runs: its brief or follow-up, the
  // turn's request (reference/always-on-agents.md §6).
  "agent_task",
  // In the channel chat: the channel's agent started a code session.
  "agent_session_started",
  // In a chat: one of its agents messaged another
  // (reference/agents-and-chats.md, decision 39). The line opens the agents'
  // chat; what was said is in `agent_message`, not here.
  "agent_messaged",
  // A person allowed agents to act on GitHub as them, from the card an agent
  // posted when it couldn't yet (LOR-201). Authored by the person; it wakes
  // the agent that asked, which goes on with the work.
  "github_access_allowed",
  // A person allowed an agent to run code sessions on their own plan, from
  // the card it posted (decision 62). Authored by the person; it wakes the
  // agent that asked, which starts the session.
  "plan_access_allowed",
  // An agent commented on a GitHub issue or pull request as the line's
  // author, who allowed it (LOR-201).
  "github_commented",
])

// Claude Code's own permission modes, picked per message in a Claude Code
// session's composer (code-sessions-runbook.md chunk 7d-4b).
export const claudeCodeModeEnum = pgEnum("claude_code_mode", [
  "auto",
  "default",
  "acceptEdits",
  "plan",
  "bypassPermissions",
])

export type ClaudeCodeMode = (typeof claudeCodeModeEnum.enumValues)[number]

// Lifecycle of a message row. Everything is "complete" except a Lor
// placeholder, which lands as "pending" and flips to "complete"/"failed" when
// the worker finishes — so the thinking indicator survives a reload/late join.
export const messageStatusEnum = pgEnum("message_status", [
  "complete",
  "pending",
  "failed",
])

export const message = pgTable(
  "message",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    authorId: uuid("author_id") // all messages must have an author
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),

    content: text("content"),
    type: messageTypeEnum("type").notNull().default("default"),
    status: messageStatusEnum("status").notNull().default("complete"),

    // Set only when type = "event". authorId is the actor; secondary parties
    // and copy data (old/new name, added user ids, loop name) live in the
    // payload, discriminated by eventType.
    eventType: channelEventTypeEnum("event_type"),
    eventPayload: jsonb("event_payload").$type<ChannelEventPayload>(),

    // for replies — points to the message being replied to
    referencedMessageId: uuid("referenced_message_id").references(
      (): AnyPgColumn => message.id,
      { onDelete: "set null" }
    ),
    // Set only when type = "forward": the original as it was when forwarded.
    forwarded: jsonb("forwarded").$type<ForwardedMessage>(),

    // thread root — when set, this message is a thread reply and does NOT
    // appear in the channel feed. NULL = channel message (may itself host a thread).
    threadRootId: uuid("thread_root_id").references(
      (): AnyPgColumn => message.id,
      { onDelete: "cascade" }
    ),

    // A person's message in a Lor session: whether it went to Lor, decided
    // at send time by the session routing rule. false = for the session's
    // subscribers only (shown as an aside). Null outside sessions and on
    // Lor's own messages.
    routedToLor: boolean("routed_to_lor"),

    // A person's message in a Claude Code session: the mode the sender
    // picked for the turn it starts. It stays with the message while it waits
    // in the session's queue.
    claudeCodeMode: claudeCodeModeEnum("claude_code_mode"),
    // A person's message in a session: the model, effort and fast mode the
    // sender picked for the turn it starts, as the session's harness names
    // them (from its own catalog, never a fixed list here). Null: the
    // harness's default. Fast mode is for subscription harnesses only.
    turnModel: text("turn_model"),
    turnEffort: text("turn_effort"),
    turnFast: boolean("turn_fast"),

    // An agent post that asks the people it mentions for an answer it is
    // waiting on (send_message's awaitsReply): "waiting on you" / Needs you
    // for them until they reply. A mention alone is not a question.
    awaitsReply: boolean("awaits_reply"),
    // The answer it waits on is something a person does on the agent's
    // computer (a sign-in, a 2FA code, a CAPTCHA; LOR-175): the question
    // shows with "Open computer" and "I'm done".
    awaitsComputer: boolean("awaits_computer"),

    // file attachments as JSON array
    // [{ url, filename, size, contentType, width?, height? }]
    attachments: jsonb("attachments").$type<Attachment[]>().default([]),

    // link/media embeds
    // [{ type, url, title?, description?, thumbnail? }]
    embeds: jsonb("embeds").$type<Embed[]>().default([]),

    // Lor's tool-call trail for this answer — the tools it consulted to
    // produce the reply, kept as a durable, legible record. [{ toolCallId,
    // toolName, label }]
    lorToolCalls: jsonb("lor_tool_calls").$type<LorToolCall[]>().default([]),

    // Brain pages Lor saved/updated while producing this answer (explicit
    // "remember this" + the autonomous write-back) — a durable record of what it
    // committed to memory, shown under the reply. Serialized as `remembered`.
    lorMemories: jsonb("lor_memories").$type<LorMemory[]>().default([]),

    // Aggregate reasoning retained for older clients/messages. New replies also
    // store ordered segments so reasoning can be interleaved with tool calls.
    lorReasoning: text("lor_reasoning"),
    lorReasoningSegments: jsonb("lor_reasoning_segments")
      .$type<LorReasoningSegment[]>()
      .default([]),

    // Display identity for webhook/connector messages (Discord-style). The row
    // is authored by the shared app bot user; these override what renders.
    overrideName: text("override_name"),
    overrideAvatarUrl: text("override_avatar_url"),

    // Connector notification messages are pointers — their canonical content
    // lives in `source`. Excluded from Lor's search so retrieval doesn't
    // surface mirrors of what the sources layer already returns.
    excludedFromMemory: boolean("excluded_from_memory")
      .default(false)
      .notNull(),

    pinned: boolean("pinned").default(false).notNull(),

    // Client-generated send nonce, persisted for idempotency: a resend after
    // an ack was lost matches the unique index below and returns the original
    // row instead of double-posting (and double-triggering Lor).
    clientKey: text("client_key"),

    editedAt: timestamp("edited_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("message_channelId_createdAt_idx").on(
      table.channelId,
      table.createdAt
    ),
    uniqueIndex("message_author_channel_clientKey_uidx")
      .on(table.authorId, table.channelId, table.clientKey)
      .where(sql`client_key is not null`),
    index("message_authorId_idx").on(table.authorId),
    index("message_referencedMessageId_idx").on(table.referencedMessageId),
    index("message_threadRootId_createdAt_idx").on(
      table.threadRootId,
      table.createdAt
    ),
    index("message_content_trgm_idx").using(
      "gin",
      sql`${table.content} gin_trgm_ops`
    ),
    // FTS backing Lor's search tool. Expression index (no tsvector column),
    // so queries must match: to_tsvector('english', coalesce(content, '')).
    index("message_content_tsv_idx").using(
      "gin",
      sql`to_tsvector('english', coalesce(${table.content}, ''))`
    ),
    // Supports exact attachment-object containment used by view_image.
    index("message_attachments_gin_idx").using("gin", table.attachments),
  ]
)

export const messageRelations = relations(message, ({ one }) => ({
  channel: one(channel, {
    fields: [message.channelId],
    references: [channel.id],
  }),
  author: one(user, {
    fields: [message.authorId],
    references: [user.id],
  }),
  referencedMessage: one(message, {
    fields: [message.referencedMessageId],
    references: [message.id],
    relationName: "messageReply",
  }),
  threadRoot: one(message, {
    fields: [message.threadRootId],
    references: [message.id],
    relationName: "threadReplies",
  }),
}))

export const selectMessageSchema = createSelectSchema(message)
export const insertMessageSchema = createInsertSchema(message).omit({
  id: true,
  createdAt: true,
  editedAt: true,
})

export type MessageStatus = (typeof messageStatusEnum.enumValues)[number]
export type ChannelEventType = (typeof channelEventTypeEnum.enumValues)[number]

// Structured data for channel events, keyed by message.eventType. Names that
// must survive referent deletion (loop name, origin channel) are snapshotted;
// user names are not — clients resolve ids like mentions, and the message
// content carries the plain-text fallback.
export type ChannelCreatedPayload = {
  // Set when the channel came from an approved change proposal.
  via?: "proposal"
  originChannelId?: string
  originChannelName?: string
}

export type ChannelRenamedPayload = {
  from: string
  to: string
}

export type MemberAddedPayload = {
  // Users added; the adder is the message author.
  userIds: string[]
}

export type MemberRemovedPayload = {
  // User removed; the remover is the message author. member_left carries no
  // payload — the author is the leaver.
  userId: string
}

export type LoopEventPayload = {
  loopId: string
  loopName: string
  // loop_paused only
  reason?: "failures" | "out_of_credits" | "agent_left"
  via?: "proposal"
  // loop_updated only: what the agent changed.
  changes?: LoopChange[]
}

// listener_updated: which event of which connected service, and what the
// agent did. `about` is its plain-language condition, when it set one.
export type ListenerEventPayload = {
  listenerId: string
  // "GitHub", and the event's label: "Pull request merged".
  source: string
  event: string
  change: "added" | "changed" | "paused" | "resumed" | "removed"
  about?: string | null
}

export type LoopChange =
  | "name"
  | "instructions"
  | "schedule"
  | "end"
  | "chat"
  | "paused"
  | "resumed"

// A forwarded message's snapshot (message.forwarded). Self-contained so the
// target channel can read it even when its members can't open the source
// (channel-to-channel forwards), and after the source changes or is deleted.
export type ForwardedMessage = {
  messageId: string
  author: { id: string; name: string; image: string | null }
  content: string | null
  // Resolves stored mention tokens without access to the source.
  mentions: { id: string; name: string; image: string | null }[]
  createdAt: string
  // Where it was posted: a channel's chat, or a session in it.
  source: {
    channelId: string
    channelName: string | null
    sessionId: string | null
    sessionTitle: string | null
  }
}

export type TriggerRunPayload = {
  triggerId: string
  // Event source label, e.g. "GitHub · Pull request merged".
  label: string
  sourceMessages?: TriggerSourceMessage[]
  omittedMessages?: number
}

// The original automation message, retained even when POST is off or the
// channel message is later deleted. Rendered like an asked-about message.
export type TriggerSourceMessage = {
  id: string
  content: string | null
  createdAt: string
  author: { id: string; name: string; image: string | null }
  overrideName: string | null
  overrideAvatarUrl: string | null
  mentions: { id: string; name: string; image: string | null }[]
  attachments: Attachment[]
  embeds: Embed[]
}

export type SessionContinuedPayload = {
  // The new code session.
  sessionId: string
  repoFullName: string | null
}

export type SessionCommittedPayload = {
  sessionId: string
  sha: string
  subject: string
  // Null on a detached HEAD.
  branch: string | null
  fileCount: number
  // Set when an agent did it for the message's author (LOR-201); agentId
  // when it was a chat's agent rather than a session's coding agent. asLor:
  // it went out as Lor's GitHub app, not as a person; the author is then
  // the agent.
  agentName?: string
  agentId?: string
  asLor?: boolean
}

export type SessionPushedPayload = {
  sessionId: string
  repoFullName: string
  branch: string
  commitCount: number
  headSha: string
  agentName?: string
  agentId?: string
  asLor?: boolean
}

export type SessionForkedPayload = {
  // The new session.
  sessionId: string
  // The Lor reply it was forked at.
  fromMessageId: string
}

export type SessionRewoundPayload = {
  sessionId: string
  // The Lor reply the session went back to.
  toMessageId: string
}

// Set fields are what changed: `environmentName` (null: none) or
// `sandboxMemoryMb` (the sandbox was replaced at that size).
export type SessionSetupChangedPayload = {
  sessionId: string
  environmentName?: string | null
  sandboxMemoryMb?: number
}

export type SessionReviewedPayload = {
  sessionId: string
  repoFullName: string
  pullRequestNumber: number
  pullRequestUrl: string
  reviewId: number
  // GitHub login; a bot's without the "[bot]" suffix.
  reviewer: string
  reviewerBot: boolean
  state: "approved" | "changes_requested" | "commented"
}

// session_checks. `failed` holds the failed checks at posting time (empty
// when they passed); the Details panel's Checks list reads them live.
export type SessionChecksPayload = {
  sessionId: string
  repoFullName: string
  pullRequestNumber: number
  pullRequestUrl: string
  headSha: string
  outcome: "failed" | "passed"
  total: number
  failed: { name: string; url: string | null }[]
}

// session_pr_opened / session_pr_merged. The author is the workspace member
// whose linked GitHub account did it, else the app user (githubLogin names
// them).
export type SessionPullRequestPayload = {
  sessionId: string
  repoFullName: string
  pullRequestNumber: number
  pullRequestUrl: string
  title: string
  headBranch: string
  baseBranch: string
  githubLogin: string
  // session_pr_opened: an agent opened it for the message's author (LOR-201).
  agentName?: string
  agentId?: string
  asLor?: boolean
}

// agent_task: which channel's agent wrote it, or the agent brought into the
// session that wrote it (decision 57; the message is then its own).
export type AgentTaskPayload = {
  channelName: string | null
  agentId?: string
  agentName?: string
  // The person the agent wrote the brief for: whoever asked it. When the
  // brief's turn reports, the agent may act on GitHub as them (LOR-201).
  askedById?: string
}

// agent_session_started: the session the channel's agent started.
export type AgentSessionStartedPayload = {
  sessionId: string
  title: string
  repoFullName: string | null
}

export type AgentMessagedPayload = {
  // The agent that started the run, and the first agent it named (none
  // when it posted to the room).
  fromAgentId: string
  toAgentId?: string
  // The agent_message the line was posted for, to open the agents' chat at.
  agentMessageId: string
  // Everyone in the run of messages the line stands for, and who wrote:
  // one line covers a back-and-forth until something else is said.
  agentIds?: string[]
  senderIds?: string[]
  // The run has a post to the whole room (naming nobody, or everyone).
  room?: boolean
  // That post was for everyone, and who was in the room besides its writer.
  everyone?: boolean
  roomIds?: string[]
}

export type GithubAccessAllowedPayload = {
  login: string
  // The card it answered.
  cardMessageId: string
}

export type PlanAccessAllowedPayload = {
  agentId: string
  agentName: string
  provider: "claude" | "chatgpt"
  // The card it answered.
  cardMessageId: string
}

export type GithubCommentedPayload = {
  repoFullName: string
  number: number
  url: string
  agentName: string
  agentId?: string
  asLor?: boolean
}

export type ChannelEventPayload =
  | AgentTaskPayload
  | GithubAccessAllowedPayload
  | PlanAccessAllowedPayload
  | GithubCommentedPayload
  | AgentMessagedPayload
  | AgentSessionStartedPayload
  | ChannelCreatedPayload
  | ChannelRenamedPayload
  | MemberAddedPayload
  | MemberRemovedPayload
  | LoopEventPayload
  | ListenerEventPayload
  | TriggerRunPayload
  | SessionContinuedPayload
  | SessionCommittedPayload
  | SessionPushedPayload
  | SessionForkedPayload
  | SessionRewoundPayload
  | SessionReviewedPayload
  | SessionChecksPayload
  | SessionPullRequestPayload
  | SessionSetupChangedPayload
  | null

// Type definitions for the JSONB fields
export type Attachment = {
  url: string
  filename: string
  size: number
  contentType: string
  width?: number
  height?: number
}

export type EmbedField = {
  name: string
  value: string
  inline?: boolean
}

export type Embed = {
  type: "link" | "image" | "video" | "rich"
  // Optional for "rich" (webhook cards can be link-less); always set for
  // link/media unfurls.
  url?: string
  title?: string
  description?: string
  // First-party connector activity label, e.g. "Pull request opened".
  eventLabel?: string
  thumbnail?: string
  siteName?: string
  // Rich (webhook-card) extras — Discord embeds / Slack attachments map here.
  author?: { name: string; url?: string; iconUrl?: string }
  fields?: EmbedField[]
  image?: string
  footer?: string
  timestamp?: string
  // Normalized #rrggbb accent (Discord int / Slack hex-or-alias, sender-chosen).
  color?: string
  meeting?: {
    recordingId: string
    meetingId: string
    durationMinutes: number
    participants: string[]
    transcript: string
    transcriptTruncated: boolean
    summary?: string
    followUps: { label: string; prompt: string }[]
  }
  // A code session's live preview an agent shared in a chat (share_preview,
  // LOR-201): clients show a card that opens the session's preview. `url`
  // is the session's own link, for clients that only know link embeds.
  preview?: {
    sessionId: string
    channelId: string
    threadRootId: string
    repoFullName: string | null
    branch: string | null
    // The page it showed when shared, without the scheme.
    page: string | null
    // Its picture when shared: what the card shows while the preview sleeps,
    // and what Discord gets.
    picture?: PreviewPicture
  }
  // An agent asking a person to let agents act on GitHub as them (LOR-201).
  // Only that person answers; Allow wakes `wake` to go on.
  githubAccess?: GithubAccessCard
  // An agent asking a person to let it run code sessions on their own Claude
  // Code or Codex plan (decision 62). Only that person answers; Allow is
  // remembered for that agent and wakes `wake` to start the session.
  planAccess?: PlanAccessCard
}

// A still of a code session's preview (agent_session.preview_picture).
export type PreviewPicture = {
  url: string
  width: number
  height: number
  capturedAt: string
  // The page, without the scheme.
  page: string | null
}

export type GithubAccessCard = {
  userId: string
  // Their name when asked, for the line everyone else sees.
  name: string
  // Null while their GitHub isn't linked.
  login: string | null
  state: "asking" | "allowed" | "declined"
  decidedAt?: string
  // Who goes on after Allow: the chat agent's conversation, or the code
  // session whose own agent asked.
  wake:
    | { kind: "conversation"; conversationId: string }
    | { kind: "session"; sessionId: string; threadRootId: string }
}

export type PlanAccessCard = {
  userId: string
  // Their name when asked, for the line everyone else sees.
  name: string
  agentId: string
  agentName: string
  // The plans they have linked, to pick from when there are several.
  providers: ("claude" | "chatgpt")[]
  state: "asking" | "allowed" | "declined"
  // The plan they picked.
  provider?: "claude" | "chatgpt"
  decidedAt?: string
  // The conversation of the agent that asked, which goes on after Allow.
  wake: { kind: "conversation"; conversationId: string }
  // Other conversations of the agent in this chat that waited on the same
  // card, each with the thread it waits in (null: the chat): Allow wakes
  // them too, each with the person's line in its own place.
  alsoWake?: { conversationId: string; threadRootId: string | null }[]
}

export type LorToolCall = {
  toolCallId: string
  toolName: string
  // Human status line, e.g. "Searching connected sources for …".
  label: string
  // Character offset into the message `content` where this call occurred, so the
  // UI can render text and tool groups in the order the model produced them.
  at?: number
  // Relative order among reasoning/tool events at the same content offset.
  order?: number
  // Compact, bounded result for the expandable detail panel (filled on
  // completion; absent while the call is still in flight or for tools whose
  // label already says everything).
  detail?: {
    summary?: string
    // favicon: site icon url for web results — rendered on the item's badge.
    items?: { title: string; url?: string; favicon?: string }[]
  }
  // File change a sandbox write/edit made: line counts for the row label and
  // a bounded diff for the expandable view.
  diff?: {
    path: string
    additions: number
    deletions: number
    patch?: string
    truncated?: boolean
  }
  // Artifact deliverables this call produced (share_file) — presented
  // as file cards at the end of the message, opening the artifact viewer.
  files?: {
    artifactId: string
    path: string
    contentType: string
    size: number
    url: string
  }[]
  // A suggested environment or sandbox size for the code session
  // (suggest_session_setup), shown as a card a person applies.
  setup?: {
    sessionId: string
    environmentId?: string
    environmentName?: string
    sandboxMemoryMb?: number
    reason: string
  }
  // "stopped": cut off by the person's Stop, not a failure.
  status?: "ok" | "error" | "stopped"
  // The call that started this one: a step a Claude Code subagent took points
  // at its Agent call, and the trail nests it there.
  parentToolCallId?: string
  // Background work this call started in Claude Code (LOR-137): a subagent,
  // or a command or monitor left running. The turn stays open while it is
  // "running", so it can report back.
  task?: LorToolTask
}

export type LorToolTask = {
  kind: "agent" | "command" | "monitor"
  status: "running" | "completed" | "failed" | "stopped"
  // The subagent's type, as Claude Code names it ("Explore").
  agentType?: string
  // The main agent went on without waiting for it.
  background?: boolean
  toolUses?: number
  tokens?: number
  durationMs?: number
  // Its latest progress line, then what it reported back.
  summary?: string
}

// Streamed tool-trail frame: a start/result frame carries the full row, a
// mid-flight update (sandbox summary text, diffs) may be partial — merged
// onto the existing row by toolCallId.
export type LorToolCallUpdate = Partial<LorToolCall> & {
  toolCallId: string
}

export type LorReasoningSegment = {
  text: string
  // Character offset into message content when this reasoning was produced.
  at: number
  // Relative order among reasoning/tool events at the same content offset.
  order: number
}

// A brain page Lor wrote during an answer. nodeId references the brain
// node durably (paths go stale on move/rename); optional — rows written
// before it existed carry only the path.
export type LorMemory = {
  path: string
  action: "created" | "updated"
  nodeId?: string
}

// Retry checkpoints for bot notifications, inserted atomically with the message.
export const botMessageFanout = pgTable("bot_message_fanout", {
  messageId: uuid("message_id")
    .primaryKey()
    .references(() => message.id, { onDelete: "cascade" }),
  plan: jsonb("plan").$type<unknown>(),
  completed: text("completed").array().notNull().default([]),
})
