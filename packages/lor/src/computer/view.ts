import { and, db, eq, inArray, isNull, schema } from "@repo/db"
import { resolveChannelAccess } from "@repo/db/queries/channel-access"
import type { ComputerScreen } from "@repo/db/schema"
import sharp from "sharp"
import { logger } from "../logger"
import { COMPUTER_CONTROL_IDLE_MS, wakeAgentComputer } from "./agent-computer"
import { machineScreenshot, machineViewTarget } from "./machine"
import { BOOT_DISPLAY } from "./setup"

// A person's live view of an agent's computer and who has control of it
// (reference/agent-computer.md, "The live view"). The realtime server relays
// the screen (./rfb.ts); this is what it asks the database and Blaxel.

export type ComputerPerson = { userId: string; name: string }

export type ChatComputer = {
  agentId: string
  computerId: string
  // "waking": being started, or stopped, right now.
  state: "awake" | "asleep" | "waking"
}

// The computers of the agents in a chat. An agent that never used one has
// none.
export async function chatComputers(
  channelId: string
): Promise<ChatComputer[]> {
  const rows = await db
    .select({
      agentId: schema.channelAgent.agentId,
      computerId: schema.computer.id,
      status: schema.computer.status,
    })
    .from(schema.channelAgent)
    .innerJoin(
      schema.computer,
      eq(schema.computer.agentId, schema.channelAgent.agentId)
    )
    .where(eq(schema.channelAgent.channelId, channelId))
  return rows.map((row) => ({
    agentId: row.agentId,
    computerId: row.computerId,
    state:
      row.status === "running"
        ? "awake"
        : row.status === "stopped"
          ? "asleep"
          : "waking",
  }))
}

export async function agentInChat(
  agentId: string,
  channelId: string
): Promise<boolean> {
  const [row] = await db
    .select({ agentId: schema.channelAgent.agentId })
    .from(schema.channelAgent)
    .where(
      and(
        eq(schema.channelAgent.agentId, agentId),
        eq(schema.channelAgent.channelId, channelId)
      )
    )
    .limit(1)
  return Boolean(row)
}

export type ComputerViewTarget = {
  computerId: string
  // The screen shown: "default" is Chrome's.
  screenId: string
  // For RfbRelay. Never sent to a browser.
  url: string
  password: string
  reconnect: () => Promise<string>
}

export const BROWSER_SCREEN_ID = "default"

// Opening the view wakes a sleeping computer (Jacob, 2026-12-05): the same
// start, charge and beta check as a use by the agent. Null: the agent has no
// computer.
export async function openComputerView(
  agentId: string,
  // One of the computer's screens; anything else shows Chrome's.
  screenId?: string
): Promise<ComputerViewTarget | null> {
  const woken = await wakeAgentComputer(agentId)
  if (!woken) return null
  // A new sandbox frees every screen: one nothing is on any more shows
  // Chrome's.
  const screen = woken.screens.find(
    (item) => item.id === screenId && item.chatKey
  )
  const target = await machineViewTarget(woken.machineId, screen?.id)
  return {
    computerId: woken.computerId,
    screenId: screen?.id ?? BROWSER_SCREEN_ID,
    url: target.url,
    password: target.password,
    // The preview's token runs out and Blaxel closes long connections: the
    // relay asks again to reconnect.
    reconnect: () =>
      machineViewTarget(woken.machineId, screen?.id).then((again) => again.url),
  }
}

export type ComputerScreenChoice = { id: string; label: string }

// The screens a person can look at: Chrome's, and one per chat with desktop
// apps open, named after the chat when the person can see that chat.
export async function computerScreenChoices(
  screens: Pick<ComputerScreen, "id" | "chatKey">[],
  userId: string
): Promise<ComputerScreenChoice[]> {
  const choices: ComputerScreenChoice[] = [
    { id: BROWSER_SCREEN_ID, label: "Browser" },
  ]
  for (const screen of screens) {
    if (screen.id === BROWSER_SCREEN_ID || !screen.chatKey) continue
    // Not a chat (the agent's own work), or one this person is not in.
    const access = await resolveChannelAccess(userId, screen.chatKey)
    choices.push({
      id: screen.id,
      label: access.ok ? (access.access.channel.name ?? "Apps") : "Other work",
    })
  }
  return choices
}

export type ComputerControl = {
  // Null: the agent drives.
  controller: ComputerPerson | null
  running: boolean
  screens: Pick<ComputerScreen, "id" | "chatKey">[]
}

// Who drives each computer now. Control a person left idle past the limit
// has lapsed and is cleared here.
export async function computerControls(
  computerIds: string[]
): Promise<Map<string, ComputerControl>> {
  const controls = new Map<string, ComputerControl>()
  if (computerIds.length === 0) return controls
  const rows = await db
    .select({
      id: schema.computer.id,
      status: schema.computer.status,
      controllerId: schema.computer.controllerId,
      controlAt: schema.computer.controlAt,
      screens: schema.computer.screens,
      name: schema.user.name,
    })
    .from(schema.computer)
    .leftJoin(schema.user, eq(schema.user.id, schema.computer.controllerId))
    .where(inArray(schema.computer.id, computerIds))
  const lapsedBefore = Date.now() - COMPUTER_CONTROL_IDLE_MS
  for (const row of rows) {
    const held =
      row.controllerId !== null &&
      row.controlAt !== null &&
      row.controlAt.getTime() >= lapsedBefore
    // Only the control that was read as lapsed: taken again meanwhile, it
    // has a new time and stays.
    let retaken = false
    if (row.controllerId !== null && !held) {
      const lapsed = await db
        .update(schema.computer)
        .set({ controllerId: null, controlAt: null })
        .where(
          and(
            eq(schema.computer.id, row.id),
            eq(schema.computer.controllerId, row.controllerId),
            row.controlAt
              ? eq(schema.computer.controlAt, row.controlAt)
              : isNull(schema.computer.controlAt)
          )
        )
        .returning({ id: schema.computer.id })
      retaken = lapsed.length === 0
    }
    const current = retaken ? await controllerOf(row.id) : null
    controls.set(row.id, {
      controller: retaken
        ? current
        : held && row.controllerId
          ? { userId: row.controllerId, name: row.name ?? "Someone" }
          : null,
      running: row.status === "running",
      screens: row.screens.map(({ id, chatKey }) => ({
        id,
        chatKey: chatKey ?? null,
      })),
    })
  }
  return controls
}

async function controllerOf(
  computerId: string
): Promise<ComputerPerson | null> {
  const [row] = await db
    .select({ userId: schema.computer.controllerId, name: schema.user.name })
    .from(schema.computer)
    .leftJoin(schema.user, eq(schema.user.id, schema.computer.controllerId))
    .where(eq(schema.computer.id, computerId))
    .limit(1)
  return row?.userId
    ? { userId: row.userId, name: row.name ?? "Someone" }
    : null
}

// Takes control, from the agent or from a teammate (Jacob, 2026-12-05:
// taking over is immediate). Counts as a use, so the idle stop waits.
export async function takeComputerControl(
  computerId: string,
  userId: string
): Promise<void> {
  const now = new Date()
  await db
    .update(schema.computer)
    .set({ controllerId: userId, controlAt: now, lastUsedAt: now })
    .where(eq(schema.computer.id, computerId))
}

// Only when that person still has it: a teammate may have taken over.
export async function releaseComputerControl(
  computerId: string,
  userId: string
): Promise<void> {
  await db
    .update(schema.computer)
    .set({ controllerId: null, controlAt: null })
    .where(
      and(
        eq(schema.computer.id, computerId),
        eq(schema.computer.controllerId, userId)
      )
    )
}

// The person in control clicked or typed: their control and the computer's
// idle stop count from now. False: they no longer have control.
export async function touchComputerControl(
  computerId: string,
  userId: string
): Promise<boolean> {
  const now = new Date()
  const rows = await db
    .update(schema.computer)
    .set({ controlAt: now, lastUsedAt: now })
    .where(
      and(
        eq(schema.computer.id, computerId),
        eq(schema.computer.controllerId, userId),
        eq(schema.computer.status, "running")
      )
    )
    .returning({ id: schema.computer.id })
  return rows.length > 0
}

// The small picture of a running computer's screen beside its agent in a
// chat. One screenshot serves every viewer for this long.
const PREVIEW_FRESH_MS = 15_000
const PREVIEW_WIDTH = 272
const previews = new Map<
  string,
  { at: number; image: Promise<Buffer | null> }
>()

export function computerPreview(computerId: string): Promise<Buffer | null> {
  const cached = previews.get(computerId)
  if (cached && cached.at > Date.now() - PREVIEW_FRESH_MS) return cached.image
  const image = (async () => {
    const [row] = await db
      .select({
        machineId: schema.computer.providerComputerId,
        status: schema.computer.status,
        provider: schema.computer.provider,
      })
      .from(schema.computer)
      .where(eq(schema.computer.id, computerId))
      .limit(1)
    if (!row?.machineId || row.status !== "running") return null
    if (row.provider !== "blaxel") return null
    const shot = await machineScreenshot(row.machineId, BOOT_DISPLAY)
    return sharp(shot)
      .resize({ width: PREVIEW_WIDTH })
      .jpeg({ quality: 72 })
      .toBuffer()
  })().catch((err: unknown) => {
    logger.warn({ err, computerId }, "Agent computer: preview failed")
    return null
  })
  previews.set(computerId, { at: Date.now(), image })
  if (previews.size > 500) {
    for (const [id, entry] of previews) {
      if (entry.at < Date.now() - PREVIEW_FRESH_MS) previews.delete(id)
    }
  }
  return image
}
