// Agents on a face that is no longer offered become Lor's little guy
// (reference/agents-and-chats.md, decision 55; LOR-179). The picker offers
// four faces; an agent that wore another (the owl, the fox, the slime) is
// moved, in its old creature's colour unless it already wears one, so a
// green dragon becomes a green little guy. Names stay.
//
// scripts/push.mjs runs this after `pnpm db:push`, which adds `agent.color`.
// It changes nothing once every agent wears an offered face, so it is safe
// to run again. Take it out of push.mjs once every environment has pushed.
//
//   pnpm --filter @repo/db exec tsx src/scripts/agent-faces.ts
import { creaturesOffered } from "@repo/utils/bestiary"
import { FACE_COLORS } from "@repo/utils/faces"
import { and, eq, isNull, notInArray } from "drizzle-orm"
import { closeDb, db } from "../index"
import { agent } from "../schemas/agents"

const offeredColor = (label: string) =>
  FACE_COLORS.find((item) => item.label === label)?.color ?? null

// The offered colour nearest each dropped creature's own. A creature not
// listed (an id from before the bestiary settled) takes the little guy's.
const COLOR_OF: Record<string, string | null> = {
  dragon: offeredColor("Green"),
  alien: offeredColor("Green"),
  owl: offeredColor("Amber"),
  skeleton: offeredColor("Pale"),
  slime: offeredColor("Pink"),
  fox: offeredColor("Orange"),
  myconid: offeredColor("Red"),
}

const offered = creaturesOffered().map((creature) => creature.id)
const rows = await db
  .select({ id: agent.id, creature: agent.creature, color: agent.color })
  .from(agent)
  .where(notInArray(agent.creature, offered))
for (const row of rows) {
  await db
    .update(agent)
    .set({
      creature: "lor",
      color: row.color ?? COLOR_OF[row.creature] ?? null,
    })
    // Only as read: an identity saved meanwhile is left alone.
    .where(
      and(
        eq(agent.id, row.id),
        eq(agent.creature, row.creature),
        row.color === null ? isNull(agent.color) : eq(agent.color, row.color)
      )
    )
}
console.log(`Agent faces: ${rows.length} moved to the little guy.`)
await closeDb()
