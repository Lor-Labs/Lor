import { z } from "@hono/zod-openapi"
import { type CreatureId, creaturesOffered } from "@repo/utils/bestiary"

const uuidParam = (name: string) =>
  z
    .string()
    .uuid()
    .openapi({
      param: { name, in: "path", required: true },
      example: "00000000-0000-0000-0000-000000000000",
    })

export const agentWorkspaceParamsSchema = z.object({
  workspaceSlug: z
    .string()
    .min(1)
    .openapi({
      param: { name: "workspaceSlug", in: "path", required: true },
      example: "acme",
    }),
})

export const agentParamsSchema = agentWorkspaceParamsSchema.extend({
  agentId: uuidParam("agentId"),
})

export const agentFactParamsSchema = agentParamsSchema.extend({
  factId: uuidParam("factId"),
})

// The faces a person can pick (decision 55). An agent's stored creature is
// read as any string: one from before the set shrank still loads.
const creatureSchema = z.enum(
  creaturesOffered().map((creature) => creature.id) as [
    CreatureId,
    ...CreatureId[],
  ]
)

// The colour an agent wears (LOR-179): any `#rrggbb`, stored lowercase.
const faceColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((value) => value.toLowerCase())

// An agent as every member sees it (reference/agents-and-chats.md): a
// teammate apart from channels, with the channels it is in that the caller
// can see.
export const agentSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  creature: z.string(),
  // Null: its creature's own colour.
  color: z.string().nullable(),
  role: z.string().nullable(),
  brief: z.string().nullable(),
  model: z.string().nullable(),
  // Its tool profile; null: the workspace default (decision 53).
  agentProfileId: z.string().uuid().nullable(),
  createdById: z.string().uuid().nullable(),
  createdAt: z.string(),
  channelIds: z.array(z.string().uuid()),
})

export const listAgentsResponseSchema = z.object({
  agents: z.array(agentSchema),
})

// Workspace settings' Agents tab: what each agent runs on and what wakes it,
// in one request.
export const agentOverviewSchema = z.object({
  agentId: z.string().uuid(),
  // Active Loops it runs, in chats this person can see or in no chat.
  activeLoops: z.number().int(),
  // Enabled connector listeners, in chats this person can see.
  listeners: z.number().int(),
  // What the code sessions it starts on its own run on ("pi": none set).
  sessionHarness: z.enum(["pi", "claude_code", "codex"]),
})

export const listAgentOverviewResponseSchema = z.object({
  agents: z.array(agentOverviewSchema),
})

const agentFieldsSchema = z.object({
  name: z.string().trim().min(1).max(100),
  creature: creatureSchema,
  // Null goes back to the creature's own colour.
  color: faceColorSchema.nullable(),
  // What it looks after, in a few words. Empty or null removes it.
  role: z.string().max(40).nullable(),
  // Standing instructions (reference/always-on-agents.md §7). Empty or null
  // removes it.
  brief: z.string().max(4_000).nullable(),
  // Null goes back to the default model.
  model: z.string().nullable(),
})

export const createAgentRequestSchema = agentFieldsSchema.partial().strict()

export const updateAgentRequestSchema = agentFieldsSchema
  .extend({
    // What it may use, wherever it works. Null: the workspace default.
    agentProfileId: z.string().uuid().nullable(),
  })
  .partial()
  .strict()
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    { message: "At least one agent field must be provided" }
  )

export const deleteAgentResponseSchema = z.object({
  success: z.literal(true),
})

export const agentFactSchema = z.object({
  id: z.string().uuid(),
  text: z.string(),
  source: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // The person who last edited it in settings; null when the agent did.
  editedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  // Set once the agent dropped it to make room: out of its prompt, still
  // found when it searches its memory.
  archivedAt: z.string().nullable(),
})

export const listAgentFactsResponseSchema = z.object({
  facts: z.array(agentFactSchema),
})

export const updateAgentFactRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(300).optional(),
    // false puts an archived fact back in front of the agent.
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.text !== undefined || value.archived !== undefined, {
    message: "Nothing to change",
  })

export const agentJournalEntrySchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string(),
  text: z.string(),
  // Where it happened, as far as this person can see that place.
  channel: z
    .object({ id: z.string().uuid(), name: z.string().nullable() })
    .nullable(),
  session: z
    .object({ id: z.string().uuid(), title: z.string().nullable() })
    .nullable(),
  // The person the turn was for; null for work nobody asked for.
  user: z.object({ id: z.string(), name: z.string() }).nullable(),
})

export const listAgentJournalResponseSchema = z.object({
  entries: z.array(agentJournalEntrySchema),
})

export const deleteAgentFactResponseSchema = z.object({
  success: z.literal(true),
})
