import { setTimeout as sleep } from "node:timers/promises"
import {
  and,
  asc,
  db,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  schema,
  sql,
} from "@repo/db"
import {
  assertBetaSandbox,
  BetaAccessError,
  hostedBetaEnabled,
} from "@repo/db/queries/beta-access"
import type { Computer, ComputerScreen } from "@repo/db/schema"
import { env } from "@repo/env/server"
import { resolveAgentCapabilities } from "../capabilities"
import { logger } from "../logger"
import {
  BackupNotFetchedError,
  backupComputer,
  type ComputerRestore,
  computerBackupsConfigured,
  deleteComputerBackups,
  latestComputerBackup,
  moveComputerBackups,
  restoreComputerBackup,
} from "./backup"
import {
  computerMachinesConfigured,
  createMachine,
  deleteMachine,
  haltMachineWork,
  isMachineGone,
  MACHINE_COMMAND_MAX_SEC,
  machineNameOf,
  machineState,
  runOnMachine,
  vncPasswordOf,
} from "./machine"
import {
  deleteOrgoComputer,
  orgoConfigured,
  runOrgoCommand,
  stopOrgoComputer,
  wakeOrgoComputer,
} from "./orgo"
import {
  BOOT_DISPLAY,
  CHROME_COMMAND,
  CHROME_READY_COMMAND,
  COMPUTER_SETUP_COMMAND,
  COMPUTER_SETUP_VERSION,
  COMPUTER_UP_COMMAND,
  closeTabGroupCommand,
  computerWallpaperCommand,
  cuaCallCommand,
  newTabCommand,
  notReinstalledOf,
  REINSTALL_PACKAGES_COMMAND,
  SAVE_PACKAGES_COMMAND,
  tabMarker,
} from "./setup"
import { closeComputerUsage, openComputerUsage } from "./usage"

// An agent's own computer (reference/agent-computer.md, LOR-175): one
// Blaxel sandbox per agent (./machine.ts), kept in the `computer` table. A
// tool call or a person opening it wakes it, never a turn. Idle for
// LOR_AGENT_COMPUTER_IDLE_MINUTES after its last use it goes to sleep: Lor
// stops charging, and Blaxel keeps it on standby with its memory, so open
// apps are still there and the next use is instant. Unused for days, its
// sandbox is deleted and the next use boots a new one on its volume (/root).
// Its running time is charged to the team's credits like a sandbox's
// (./usage.ts). The agent's chats use it at once: each has a tab group of its
// own in the one Chrome, which has the boot screen to itself, and a screen of
// its own for desktop apps.

export function agentComputerAvailable(): boolean {
  return computerMachinesConfigured()
}

// What the agent is told when a call can't reach a computer.
export class AgentComputerUnavailableError extends Error {
  constructor() {
    super("No computer provider is configured (LOR_AGENT_COMPUTER_IMAGE)")
    this.name = "AgentComputerUnavailableError"
  }
}

// Every screen is taken by another of the agent's conversations.
export class AgentComputerBusyError extends Error {
  constructor() {
    super("Every screen of the computer is in use")
    this.name = "AgentComputerBusyError"
  }
}

// A person took control of the screen from the live view (./view.ts) less
// than this ago: the agent's own clicks and typing would fight theirs.
export const COMPUTER_CONTROL_IDLE_MS = 3 * 60_000

export class AgentComputerHeldError extends Error {
  constructor(name: string) {
    super(
      `${name} has control of your computer's screen right now (signing in, or working by hand), so you can't click or type on it. Don't retry in a loop: say in the chat that you are waiting, and carry on once they tell you or hand it back. Shell commands with use_computer still work.`
    )
    this.name = "AgentComputerHeldError"
  }
}

async function assertNotHeld(computer: Computer): Promise<void> {
  const { controllerId, controlAt } = computer
  if (!controllerId || !controlAt) return
  if (controlAt.getTime() < Date.now() - COMPUTER_CONTROL_IDLE_MS) return
  const [person] = await db
    .select({ name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, controllerId))
    .limit(1)
  throw new AgentComputerHeldError(person?.name ?? "A person")
}

export type AgentComputerOwner = { agentId: string; workspaceId: string }

// "first": just created, nothing on it. "restarted": a new sandbox on its
// volume after days unused, so files and logins are there, packages were
// installed again (but those listed; null when that could not be confirmed)
// and open apps are not. null: it was
// running or asleep with its memory, so everything is as it was. "lost": its
// machine was gone and nothing could be put back, so it is empty again. A
// ComputerRestore: its machine was gone and this new one has that backup.
export type ComputerStart =
  | "first"
  | { restarted: { notReinstalled: string[] | null } }
  | "lost"
  | { rebuilt: ComputerRestore }
  | null

// Chrome's alone: a chat's desktop apps there would sit under Chrome's
// window and under whatever tab another chat has in front (seen 2026-12-05).
const BOOT_SCREEN: ComputerScreen = {
  id: "default",
  display: BOOT_DISPLAY,
  chatKey: null,
  usedAt: null,
}
// The boot screen included: three chats can have desktop apps open at once.
const MAX_SCREENS = 4
// A chat's screen's X display: from here up.
const FIRST_CHAT_DISPLAY = 100

// What a screen and a tab group belong to: the chat, so every request made
// there shares them (each top-level message to the agent is a conversation
// of its own). Outside a chat (the agent's own work, a session) it is the
// conversation. A conversation never changes chat, so the answer is kept.
const chatKeys = new Map<string, string>()

async function chatKeyOf(conversationId: string): Promise<string> {
  const known = chatKeys.get(conversationId)
  if (known) return known
  const [row] = await db
    .select({
      channelId: schema.agentConversation.channelId,
      kind: schema.channel.kind,
    })
    .from(schema.agentConversation)
    .leftJoin(
      schema.channel,
      eq(schema.channel.id, schema.agentConversation.channelId)
    )
    .where(eq(schema.agentConversation.id, conversationId))
    .limit(1)
  const key =
    row?.channelId && row.kind !== "sessions" ? row.channelId : conversationId
  if (chatKeys.size > 5_000) chatKeys.clear()
  chatKeys.set(conversationId, key)
  return key
}

const idleMs = () => env.LOR_AGENT_COMPUTER_IDLE_MINUTES * 60_000

const LOCK_WAIT_MS = 6 * 60_000
const LOCK_RETRY_MS = 750

// Starting, stopping and screen claims for one computer happen one at a time.
// The transaction only holds the lock (and one connection, for as long as a
// start takes): row writes go through `db` and commit at once, so a failed
// start never forgets a machine Blaxel already made. Whoever waits asks again
// in a transaction of its own each time and holds no connection meanwhile:
// waiting ones would otherwise use up the pool the holder's writes need.
async function withComputerLock<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    const held = await db.transaction(async (tx) => {
      const locked = await tx.execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${`computer:${key}`}, 0)) as locked`
      )
      return locked[0]?.locked ? { value: await fn() } : null
    })
    if (held) return held.value
    if (Date.now() > deadline) {
      throw new Error("The computer is busy starting or stopping; try again")
    }
    await sleep(LOCK_RETRY_MS)
  }
}

async function computerOf(agentId: string): Promise<Computer | null> {
  const [row] = await db
    .select()
    .from(schema.computer)
    .where(eq(schema.computer.agentId, agentId))
    .limit(1)
  return row ?? null
}

async function insertRow(
  owner: AgentComputerOwner,
  executor: Pick<typeof db, "insert"> = db
): Promise<Computer> {
  const [row] = await executor
    .insert(schema.computer)
    .values({
      agentId: owner.agentId,
      workspaceId: owner.workspaceId,
      provider: "blaxel",
      memoryGb: env.LOR_AGENT_COMPUTER_MEMORY_GB,
      screens: [BOOT_SCREEN],
    })
    .returning()
  if (!row) throw new Error("The computer's row was not saved")
  return row
}

// Named after the row, so asking Blaxel again returns the same machine.
const machineName = (row: Computer) => machineNameOf(row.id)

async function update(
  id: string,
  values: Partial<typeof schema.computer.$inferInsert>,
  executor: Pick<typeof db, "update"> = db
): Promise<Computer> {
  const [row] = await executor
    .update(schema.computer)
    .set(values)
    .where(eq(schema.computer.id, id))
    .returning()
  if (!row) throw new Error("The computer's row is gone")
  return row
}

const ANSWER_WAIT_MS = 3 * 60_000

// A new sandbox is usable once a command answers; one just made can read as
// missing for a moment.
async function untilAnswers(
  machineId: string,
  abortSignal?: AbortSignal
): Promise<void> {
  const deadline = Date.now() + ANSWER_WAIT_MS
  for (;;) {
    try {
      const result = await runOnMachine(machineId, {
        command: "true",
        timeoutSec: 10,
        ...(abortSignal ? { abortSignal } : {}),
      })
      if (result.exitCode === 0) return
    } catch (err) {
      if (!isMachineGone(err) || Date.now() > deadline) throw err
    }
    if (Date.now() > deadline) {
      throw new Error("The computer did not answer after its start")
    }
    await sleep(2_000, undefined, { signal: abortSignal })
  }
}

async function runOrThrow(
  machineId: string,
  command: string,
  what: string,
  abortSignal?: AbortSignal
): Promise<void> {
  const result = await runOnMachine(machineId, {
    command,
    timeoutSec: MACHINE_COMMAND_MAX_SEC,
    ...(abortSignal ? { abortSignal } : {}),
  })
  if (result.exitCode !== 0) {
    throw new Error(`${what} failed: ${result.output.slice(-600)}`)
  }
}

// The screens, their VNC and one Cua driver per screen; a no-op when all of
// it is up.
async function computerUp(
  machineId: string,
  what: string,
  abortSignal?: AbortSignal
): Promise<void> {
  const result = await runOnMachine(machineId, {
    command: COMPUTER_UP_COMMAND,
    timeoutSec: 120,
    env: { LOR_VNC_PASSWORD: vncPasswordOf(machineId) },
    ...(abortSignal ? { abortSignal } : {}),
  })
  if (result.exitCode !== 0) {
    throw new Error(`${what} failed: ${result.output.slice(-600)}`)
  }
}

// Lor's setup on a machine that answers (./setup.ts), the desktop, then its
// wallpaper.
async function setUpComputer(
  machineId: string,
  computerId: string,
  abortSignal?: AbortSignal
): Promise<void> {
  await runOrThrow(
    machineId,
    COMPUTER_SETUP_COMMAND,
    "Setting up the computer",
    abortSignal
  )
  // The desktop first: the wallpaper is set through Xfce.
  await computerUp(machineId, "Starting the computer's drivers", abortSignal)
  // Not worth failing a start over.
  const wallpaper = computerWallpaperCommand()
  if (!wallpaper) return
  await runOnMachine(machineId, { command: wallpaper, timeoutSec: 60 }).catch(
    (err: unknown) =>
      logger.warn({ err, computerId }, "Agent computer: wallpaper")
  )
}

type Opened = { computer: Computer; machineId: string; started: ComputerStart }

// Hosted beta: a computer runs only for an active workspace with credits
// left, like a sandbox (guardSandbox). Checked on every use, so an allowed
// answer is reused briefly. Throws BetaAccessError, whose message is for
// people.
const ALLOWED_TTL_MS = 15_000
const allowedUntil = new Map<string, number>()

async function guardComputer(workspaceId: string): Promise<void> {
  if (!hostedBetaEnabled()) return
  if ((allowedUntil.get(workspaceId) ?? 0) > Date.now()) return
  await assertBetaSandbox(workspaceId)
  allowedUntil.set(workspaceId, Date.now() + ALLOWED_TTL_MS)
}

// One statement, so two conversations noting their use at the same moment
// both stay.
const browserUsedNow = (chatKey: string) =>
  sql<
    Record<string, string>
  >`${schema.computer.browserUsedAt} || jsonb_build_object(${chatKey}::text, ${new Date().toISOString()}::text)`

// A computer still on Orgo, before it moves to Blaxel: backed up from its
// live machine, so nothing written since its last nightly backup is lost,
// then stopped (its disk kept). Returns the machine, to be deleted only once
// that backup is restored; null when Orgo has none left. A failed backup
// throws with everything left as it was, and the next use tries again;
// without ORGO_API_KEY a computer moves from its newest nightly backup.
async function backUpFromOrgo(
  row: Computer,
  orgoId: string,
  abortSignal?: AbortSignal
): Promise<string | null> {
  if (!computerBackupsConfigured()) {
    // Nothing can carry its files over: kept for them, and stopped.
    await stopOrgoComputer(orgoId)
    return orgoId
  }
  if (!(await wakeOrgoComputer(orgoId, abortSignal))) return null
  await backupComputer(
    row.id,
    orgoId,
    (input) => runOrgoCommand(orgoId, input),
    abortSignal
  )
  await stopOrgoComputer(orgoId).catch((err: unknown) =>
    logger.warn(
      { err, computerId: row.id },
      "Agent computer: stopping its Orgo machine failed"
    )
  )
  return orgoId
}

// The agent's computer, running: created on the agent's first use, woken
// when it was asleep. `verify`: a call just found the machine missing
// although its row says running (deleted after days unused, or lost), so
// Blaxel is asked.
async function openAgentComputer(
  owner: AgentComputerOwner,
  options: {
    verify?: boolean
    // The chat (chatKeyOf), when the call uses the browser.
    browser?: string
    // A command just failed on a machine that was gone: that use was noted
    // before it ran and is not charged.
    afterFailedUse?: boolean
    abortSignal?: AbortSignal
  } = {}
): Promise<Opened> {
  if (!agentComputerAvailable()) throw new AgentComputerUnavailableError()
  await guardComputer(owner.workspaceId)
  const { abortSignal, browser } = options
  if (!options.verify) {
    const [row] = await db
      .update(schema.computer)
      .set({
        // Read before this statement's own write: the use before this one.
        usedBeforeAt: sql`${schema.computer.lastUsedAt}`,
        lastUsedAt: new Date(),
        ...(browser ? { browserUsedAt: browserUsedNow(browser) } : {}),
      })
      .where(
        and(
          eq(schema.computer.agentId, owner.agentId),
          eq(schema.computer.status, "running"),
          eq(schema.computer.setupVersion, COMPUTER_SETUP_VERSION),
          eq(schema.computer.provider, "blaxel")
        )
      )
      .returning()
    if (row?.providerComputerId) {
      return {
        computer: row,
        machineId: row.providerComputerId,
        started: null,
      }
    }
  }
  return withComputerLock(owner.agentId, async () => {
    let row = (await computerOf(owner.agentId)) ?? (await insertRow(owner))
    // Where its billed time ends if its machine went away: its last use, or
    // the one before when the last was the attempt that just failed.
    const usedUntil = (from: Computer) =>
      options.afterFailedUse
        ? (from.usedBeforeAt ?? from.lastUsedAt)
        : from.lastUsedAt
    let started: ComputerStart = null
    let lost = false
    // Moving off Orgo: its machine, saved on the new row and deleted only
    // once its files are back (a retry of a failed start still does it).
    let orgoMachineId: string | null = null
    // A new sandbox on the volume it kept: packages to install again.
    let reboot = false
    let machineId = row.providerComputerId
    if (machineId) {
      // A computer from before the move to Blaxel (2026-12-09) counts as
      // gone: it is rebuilt here from a backup taken from its live Orgo
      // machine (else its newest), logins included, and that machine is
      // deleted once the backup is back.
      const fromOrgo = row.provider !== "blaxel"
      // A lost race is already running; anything else asks Blaxel.
      const actual = fromOrgo
        ? "gone"
        : row.status === "running" &&
            row.setupVersion === COMPUTER_SETUP_VERSION &&
            !options.verify
          ? "sandbox"
          : await machineState(machineId)
      if (actual === "gone") {
        logger.warn(
          { agentId: owner.agentId, computerId: row.id, fromOrgo },
          "Agent computer: its machine is gone, making a new one"
        )
        if (fromOrgo && orgoConfigured()) {
          orgoMachineId = await backUpFromOrgo(row, machineId, abortSignal)
        }
        const lostId = row.id
        const usedAt = usedUntil(row)
        // One made ahead that nobody used yet held nothing to lose.
        const everUsed = row.startedAt !== null
        const backup = computerBackupsConfigured()
          ? await latestComputerBackup(lostId)
          : null
        // Together: a failure leaves the old row with its backups, and the
        // new row is never without the backup it is to be rebuilt from.
        // Kept on the row: a start that fails from here on still restores.
        row = await db.transaction(async (tx) => {
          await closeComputerUsage(lostId, usedAt, tx)
          await tx.delete(schema.computer).where(eq(schema.computer.id, lostId))
          const made = await insertRow(owner, tx)
          await moveComputerBackups(lostId, made.id, tx)
          return backup || orgoMachineId
            ? update(
                made.id,
                {
                  ...(backup ? { restoreBackupId: backup.id } : {}),
                  ...(orgoMachineId ? { orgoMachineId } : {}),
                },
                tx
              )
            : made
        })
        if (!backup) lost = everUsed
        if (orgoMachineId && !backup) {
          logger.error(
            { computerId: row.id, orgoMachineId },
            "Agent computer: no backup to move off Orgo with; its Orgo machine is kept, stopped"
          )
        }
        machineId = null
      } else if (actual === "volume") {
        // Deleted by Blaxel after days unused: a new sandbox on the same
        // volume, with Lor's setup and the screens to make again.
        await closeComputerUsage(row.id, usedUntil(row))
        // Its chats' screens come back with it (listed on the volume).
        row = await update(row.id, {
          status: "starting",
          lastUsedAt: new Date(),
          setupVersion: 0,
        })
        await createMachine({ name: machineId, memoryGb: row.memoryGb })
        started = { restarted: { notReinstalled: [] } }
        reboot = true
      }
    }
    if (!machineId) {
      machineId = machineName(row)
      await createMachine({ name: machineId, memoryGb: row.memoryGb })
      row = await update(row.id, {
        provider: "blaxel",
        providerComputerId: machineId,
      })
      started = "first"
    }
    // Made ahead of its first use (provisionComputer), or new, and never
    // used since: still new to the agent. Used before with no setup: a new
    // sandbox on its volume whose start failed partway.
    if (row.startedAt === null) {
      started = lost ? "lost" : "first"
    } else if (row.setupVersion === 0 && !reboot) {
      started = { restarted: { notReinstalled: [] } }
      reboot = true
    }
    // A sandbox made just now can read as missing for a moment; one that was
    // there answers computerUp below.
    if (started || reboot) await untilAnswers(machineId, abortSignal)
    if (row.restoreBackupId) {
      // Before the setup, which then has the last word on Lor's own files.
      // A backup that can't be put back leaves an empty computer the agent
      // is told about, not one that fails on every use.
      const restored = await restoreComputerBackup(
        machineId,
        row.restoreBackupId,
        abortSignal
      ).catch((err: unknown) => {
        // Not fetched, nothing written: the next use tries again.
        if (abortSignal?.aborted || err instanceof BackupNotFetchedError) {
          throw err
        }
        logger.error(
          { err, agentId: owner.agentId, computerId: row.id },
          "Agent computer: restoring its backup failed"
        )
        return null
      })
      row = await update(row.id, { restoreBackupId: null })
      started = restored ? { rebuilt: restored } : "lost"
      // Its Orgo machine, once its files are here. Otherwise it stays on the
      // row, stopped, for the files to be recovered by hand.
      const orgoId = row.orgoMachineId
      if (orgoId && restored && orgoConfigured()) {
        await deleteOrgoComputer(orgoId).then(
          async () => {
            row = await update(row.id, { orgoMachineId: null })
          },
          (err: unknown) =>
            logger.warn(
              { err, computerId: row.id, orgoMachineId: orgoId },
              "Agent computer: deleting its Orgo machine failed; it stays on the row"
            )
        )
      } else if (orgoId) {
        logger.error(
          { computerId: row.id, orgoMachineId: orgoId },
          "Agent computer: its files did not move off Orgo; its Orgo machine is kept, stopped"
        )
      }
    }
    if (reboot) {
      // Not worth failing a start over: the agent installs what is missing,
      // told which packages these are.
      const reinstalled = await runOnMachine(machineId, {
        command: REINSTALL_PACKAGES_COMMAND,
        timeoutSec: MACHINE_COMMAND_MAX_SEC,
        ...(abortSignal ? { abortSignal } : {}),
      }).catch((err: unknown) => {
        logger.warn(
          { err, computerId: row.id },
          "Agent computer: installing its packages again failed"
        )
        return null
      })
      // Confirmed only by a finished run whose output was read.
      const confirmed =
        reinstalled && reinstalled.exitCode === 0 && !reinstalled.outputLost
      if (reinstalled && !confirmed) {
        logger.warn(
          { computerId: row.id, output: reinstalled.output.slice(-300) },
          "Agent computer: installing its packages again failed"
        )
      }
      if (started && typeof started === "object" && "restarted" in started) {
        started = {
          restarted: {
            notReinstalled: confirmed
              ? notReinstalledOf(reinstalled.stdout)
              : null,
          },
        }
      }
    }
    if (row.setupVersion !== COMPUTER_SETUP_VERSION) {
      await setUpComputer(machineId, row.id, abortSignal)
    }
    // A no-op when all of it is up, as it is after standby.
    await computerUp(machineId, "Starting the computer's drivers", abortSignal)
    const now = new Date()
    const before = row
    // Together: a computer marked running always has its stretch open, so
    // its time is charged and the blocked sweep finds it. Charged from
    // here: usable. A start that failed before this costs the team nothing.
    row = await db.transaction(async (tx) => {
      const running = await update(
        before.id,
        {
          status: "running",
          setupVersion: COMPUTER_SETUP_VERSION,
          lastUsedAt: now,
          usedBeforeAt: null,
          ...(started
            ? {
                startedAt: now,
                stoppedAt: null,
                // A new sandbox has no apps open, so no chat holds a screen
                // or a tab.
                screens: before.screens.map((screen) => ({
                  id: screen.id,
                  display: screen.display,
                  chatKey: null,
                  usedAt: null,
                })),
                browserUsedAt: {},
                controllerId: null,
                controlAt: null,
              }
            : { stoppedAt: null }),
        },
        tx
      )
      await openComputerUsage(running, owner.workspaceId, tx)
      return running
    })
    if (browser) {
      await db
        .update(schema.computer)
        .set({ browserUsedAt: browserUsedNow(browser) })
        .where(eq(schema.computer.id, row.id))
    }
    if (started || before.status !== "running") {
      logger.info(
        { agentId: owner.agentId, computerId: row.id, started },
        "Agent computer: started"
      )
    }
    return { computer: row, machineId, started }
  })
}

// For a person's live view (./view.ts): the agent's computer, started when it
// was asleep, as a use by the agent would. Null: the agent has none, and a
// person looking does not make one. One whose machine was never made (it was
// being made ahead and that failed) is shown in the chat, so opening it
// makes the machine.
export async function wakeAgentComputer(agentId: string): Promise<{
  computerId: string
  machineId: string
  screens: ComputerScreen[]
} | null> {
  const row = await computerOf(agentId)
  if (!row?.workspaceId) return null
  // Asked of Blaxel: a machine deleted while the row says running would show
  // a view that never connects.
  const opened = await openAgentComputer(
    { agentId, workspaceId: row.workspaceId },
    { verify: true }
  )
  return {
    computerId: opened.computer.id,
    machineId: opened.machineId,
    screens: opened.computer.screens,
  }
}

// Runs `fn` on the running computer, once more on a fresh look when the
// machine turned out to be gone (deleted after days unused, or lost).
async function onComputer<T>(
  owner: AgentComputerOwner,
  abortSignal: AbortSignal | undefined,
  fn: (opened: Opened) => Promise<T>,
  // The chat (chatKeyOf), when the call uses the browser.
  browser?: string
): Promise<T> {
  const use = {
    ...(abortSignal ? { abortSignal } : {}),
    ...(browser ? { browser } : {}),
  }
  const first = await openAgentComputer(owner, use)
  try {
    return await fn(first)
  } catch (err) {
    if (!isMachineGone(err) || abortSignal?.aborted) throw err
    const again = await openAgentComputer(owner, {
      verify: true,
      afterFailedUse: true,
      ...use,
    })
    return fn({ ...again, started: again.started ?? first.started })
  }
}

// The screen a chat's desktop apps are on: the one it already has, else a
// free one, a new one, or one another chat left idle. Never the boot screen,
// which is Chrome's (see callComputerDriver).
async function claimScreen(
  opened: Opened,
  owner: AgentComputerOwner,
  chatKey: string
): Promise<{ screen: ComputerScreen; inherited: boolean }> {
  // Its own screen, used a moment ago: no lock and no write for each click.
  const held = opened.computer.screens.find((s) => s.chatKey === chatKey)
  if (held?.usedAt && Date.parse(held.usedAt) > Date.now() - 60_000) {
    return { screen: held, inherited: false }
  }
  return withComputerLock(owner.agentId, async () => {
    const row = (await computerOf(owner.agentId)) ?? opened.computer
    const usedAt = new Date().toISOString()
    const save = async (screens: ComputerScreen[]) => {
      await update(row.id, { screens })
    }
    const claim = async (target: ComputerScreen) => {
      const screen = { ...target, chatKey, usedAt }
      await save(row.screens.map((s) => (s.id === target.id ? screen : s)))
      return screen
    }
    const mine = row.screens.find((s) => s.chatKey === chatKey)
    if (mine) return { screen: await claim(mine), inherited: false }
    const forApps = row.screens.filter((s) => s.id !== BOOT_SCREEN.id)
    const free = forApps.find((s) => !s.chatKey)
    if (free) return { screen: await claim(free), inherited: false }
    if (row.screens.length < MAX_SCREENS) {
      const display =
        Math.max(FIRST_CHAT_DISPLAY - 1, ...row.screens.map((s) => s.display)) +
        1
      await runOrThrow(
        opened.machineId,
        `/usr/local/bin/lor-screen ${display}`,
        "Adding a screen"
      )
      // Its driver, before the screen is saved as the chat's: one that fails
      // is not handed out, and a retry gets the same display number (none
      // above it is saved) and lor-screen reuses it.
      await computerUp(opened.machineId, "Starting the new screen's driver")
      const screen = { id: `screen-${display}`, display, chatKey, usedAt }
      await save([...row.screens, screen])
      return { screen, inherited: false }
    }
    const idleBefore = new Date(Date.now() - idleMs()).toISOString()
    const idle = forApps
      .filter((s) => (s.usedAt ?? "") < idleBefore)
      .sort((a, b) => (a.usedAt ?? "").localeCompare(b.usedAt ?? ""))[0]
    if (!idle) throw new AgentComputerBusyError()
    return { screen: await claim(idle), inherited: true }
  })
}

// The screen a chat holds now, noted as in use so another chat does not take
// it for idle. One statement: the screen returned is the one that was noted.
async function ownScreen(
  computerId: string,
  chatKey: string
): Promise<ComputerScreen | null> {
  const usedAt = new Date().toISOString()
  const [row] = await db
    .update(schema.computer)
    .set({
      screens: sql`(select coalesce(jsonb_agg(case when s->>'chatKey' = ${chatKey} then s || jsonb_build_object('usedAt', ${usedAt}::text) else s end), '[]'::jsonb) from jsonb_array_elements(${schema.computer.screens}) s)`,
    })
    .where(eq(schema.computer.id, computerId))
    .returning({ screens: schema.computer.screens })
  return row?.screens.find((screen) => screen.chatKey === chatKey) ?? null
}

// The end of a long output is what says how a command went.
const OUTPUT_MAX_CHARS = 30_000

function clip(text: string): string {
  return text.length <= OUTPUT_MAX_CHARS
    ? text
    : `[the first ${text.length - OUTPUT_MAX_CHARS} characters are cut]\n${text.slice(-OUTPUT_MAX_CHARS)}`
}

export const AGENT_COMPUTER_DEFAULT_TIMEOUT_SEC = 120
export const AGENT_COMPUTER_MAX_TIMEOUT_SEC = MACHINE_COMMAND_MAX_SEC

export type ComputerCommandResult = {
  exitCode: number
  output: string
  timedOut: boolean
  started: ComputerStart
}

// One shell command, as root in /root, for use_computer.
export async function runOnAgentComputer(
  owner: AgentComputerOwner,
  input: {
    command: string
    timeoutSec: number
    conversationId: string
    abortSignal?: AbortSignal
  }
): Promise<ComputerCommandResult> {
  const chatKey = await chatKeyOf(input.conversationId)
  return onComputer(owner, input.abortSignal, async (opened) => {
    // On the chat's own screen when it has one, so a program it starts from
    // the shell shows up where its other apps are.
    // Read now and noted as in use in one statement: the row the call opened
    // with may be a minute old, and its screen another chat's since. A chat
    // with no screen gets none from the shell.
    const screen = await ownScreen(opened.computer.id, chatKey)
    const result = await runOnMachine(opened.machineId, {
      command: `cd /root\n${input.command}`,
      timeoutSec: input.timeoutSec,
      display: screen?.display ?? BOOT_DISPLAY,
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    })
    return {
      exitCode: result.exitCode,
      output: clip(result.output),
      // A killed command reads as -1 and nothing else.
      timedOut: result.exitCode === -1,
      started: opened.started,
    }
  })
}

// Management tools of the driver an agent has no use for.
const DRIVER_TOOLS_REFUSED = new Set([
  "check_for_update",
  "set_config",
  "install_extension",
  "install_ffmpeg",
  "start_recording",
  "stop_recording",
  "replay_trajectory",
  "end_session",
])
const DRIVER_TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/
const DRIVER_CALL_TIMEOUT_SEC = 120

// Chrome is one window on the boot screen whichever conversation uses it, so
// its tools go to that screen's driver.
const isBrowserTool = (tool: string) =>
  tool.startsWith("browser_") || tool === "get_browser_state" || tool === "page"

// A second launch of Chrome opens a second window, which the driver's
// browser tools can't attach to, and one on a chat's own screen would be
// out of the other chats' reach: tabs come from open_tab.
const launchesChrome = (tool: string, args: Record<string, unknown>) =>
  tool === "launch_app" && /chrom(e|ium)/i.test(JSON.stringify(args))

// newTabCommand's exit code.
const CHROME_NOT_RUNNING = 7

export type ComputerDriverResult = {
  // The driver's answer without its images, or its text when it gave none.
  result: unknown
  images: { bytes: Buffer; mediaType: string }[]
  started: ComputerStart
  // The conversation's screen was another conversation's until it went idle.
  inheritedScreen: boolean
}

const IMAGE_KEY = /(_b64|base64|image|screenshot)$/i

// Screenshots come inline as base64, megabytes of it: they are taken out of
// the answer the model reads as text.
function takeImages(value: unknown, images: ComputerDriverResult["images"]) {
  if (typeof value !== "object" || value === null) return value
  if (Array.isArray(value)) {
    return value.map((item): unknown => takeImages(item, images))
  }
  const record = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    if (
      typeof item === "string" &&
      item.length > 1_000 &&
      IMAGE_KEY.test(key)
    ) {
      const mediaType = record.screenshot_mime_type
      images.push({
        bytes: Buffer.from(item, "base64"),
        mediaType: typeof mediaType === "string" ? mediaType : "image/png",
      })
      out[key] = "(shown as an image)"
    } else out[key] = takeImages(item, images)
  }
  return out
}

const sessionOf = (conversationId: string) => `c-${conversationId.slice(0, 8)}`

// One call to the driver of one screen. Its answer is JSON; plain text is a
// failure to reach it.
async function driverCall(
  machineId: string,
  call: {
    display: number
    tool: string
    args: Record<string, unknown>
    conversationId: string
    abortSignal?: AbortSignal
  }
): Promise<{ json: unknown } | { text: string }> {
  const command = cuaCallCommand(call.display, call.tool, {
    ...call.args,
    // The driver session is the conversation: its snapshots, element refs
    // and browser tab ids are its own.
    session: sessionOf(call.conversationId),
  })
  const run = () =>
    runOnMachine(machineId, {
      command,
      timeoutSec: DRIVER_CALL_TIMEOUT_SEC,
      ...(call.abortSignal ? { abortSignal: call.abortSignal } : {}),
    })
  let answer = await run()
  if (answer.exitCode !== 0 && /daemon is not running/i.test(answer.output)) {
    // A driver that died since the start.
    await computerUp(
      machineId,
      "Starting the computer's drivers",
      call.abortSignal
    )
    answer = await run()
  }
  try {
    return { json: JSON.parse(answer.stdout) }
  } catch {
    return { text: clip(answer.output.trim()) }
  }
}

// One Cua driver call (cua-driver's tools, as its MCP server gives them).
// `on`: "browser" for the shared Chrome's screen, "desktop" for the chat's
// own.
export async function callComputerDriver(
  owner: AgentComputerOwner,
  input: {
    tool: string
    args: Record<string, unknown>
    on: "browser" | "desktop" | undefined
    conversationId: string
    abortSignal?: AbortSignal
  }
): Promise<ComputerDriverResult> {
  if (
    !DRIVER_TOOL_NAME.test(input.tool) ||
    DRIVER_TOOLS_REFUSED.has(input.tool)
  ) {
    throw new Error(`"${input.tool}" is not a tool you can call here`)
  }
  if (launchesChrome(input.tool, input.args)) {
    throw new Error(
      'Chrome is opened with tool "open_tab" and args {"url": "https://…"}, not launch_app: your conversations share its one window'
    )
  }
  const on = input.on ?? (isBrowserTool(input.tool) ? "browser" : "desktop")
  const chatKey = await chatKeyOf(input.conversationId)
  const use = async (opened: Opened) => {
    await assertNotHeld(opened.computer)
    const claimed =
      on === "desktop" ? await claimScreen(opened, owner, chatKey) : null
    const answer = await driverCall(opened.machineId, {
      display: claimed?.screen.display ?? BOOT_DISPLAY,
      tool: input.tool,
      // The driver adds a picture to every window read; the text tree is
      // what an agent reads first, and a picture costs it far more.
      args:
        input.tool === "get_window_state"
          ? { include_screenshot: false, ...input.args }
          : input.args,
      conversationId: input.conversationId,
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    })
    const images: ComputerDriverResult["images"] = []
    return {
      result: "json" in answer ? takeImages(answer.json, images) : answer.text,
      images,
      started: opened.started,
      inheritedScreen: claimed?.inherited ?? false,
    }
  }
  return onComputer(
    owner,
    input.abortSignal,
    use,
    on === "browser" ? chatKey : undefined
  )
}

type BrowserBinding = {
  status?: string
  target_id?: string
  tabs?: { tab_id: string; title?: string; url?: string }[]
  next_call?: { tool?: string; arguments?: Record<string, unknown> }
}

export type ComputerBrowserTab = {
  targetId: string
  tabId: string
  pid: number
  windowId: number
  tabs: { tabId: string; title: string; url: string; yours: boolean }[]
  started: ComputerStart
}

const TAB_WAIT_MS = 30_000
const TAB_GROUP_TITLE_MAX = 16

// What a conversation's tab group is called: its chat, or the agent's name
// for its own work and anything outside a chat. Kept short: the title takes
// room from the tabs, and the colour already tells two conversations apart.
async function tabGroupTitle(conversationId: string): Promise<string> {
  const [row] = await db
    .select({
      chat: schema.channel.name,
      kind: schema.channel.kind,
      agent: schema.agent.name,
    })
    .from(schema.agentConversation)
    .innerJoin(
      schema.agent,
      eq(schema.agent.id, schema.agentConversation.agentId)
    )
    .leftJoin(
      schema.channel,
      eq(schema.channel.id, schema.agentConversation.channelId)
    )
    .where(eq(schema.agentConversation.id, conversationId))
    .limit(1)
  // The hidden sessions home has no name a person would know.
  const chat = row?.kind === "sessions" ? null : row?.chat
  const title = chat || row?.agent || "Agent"
  return title.length > TAB_GROUP_TITLE_MAX
    ? `${title.slice(0, TAB_GROUP_TITLE_MAX - 1)}…`
    : title
}

// A new tab at `url` in the one Chrome (started when it is not running), in
// the conversation's tab group, with the driver's browser tools attached for
// this conversation: the five or six driver calls every conversation would
// otherwise spend first.
export async function openComputerBrowserTab(
  owner: AgentComputerOwner,
  input: { url: string; conversationId: string; abortSignal?: AbortSignal }
): Promise<ComputerBrowserTab> {
  const title = await tabGroupTitle(input.conversationId)
  const chatKey = await chatKeyOf(input.conversationId)
  const open = async (opened: Opened): Promise<ComputerBrowserTab> => {
    await assertNotHeld(opened.computer)
    const signal = input.abortSignal ? { abortSignal: input.abortSignal } : {}
    const call = async (tool: string, args: Record<string, unknown>) => {
      const answer = await driverCall(opened.machineId, {
        display: BOOT_DISPLAY,
        tool,
        args,
        conversationId: input.conversationId,
        ...signal,
      })
      if ("text" in answer) throw new Error(answer.text.slice(0, 400))
      return answer.json
    }
    const marker = tabMarker(chatKey, title)
    // Chrome's window with the new tab, attached for this conversation. A
    // window is only approved again (browser_prepare) when none is attached:
    // approving cancels the tab handles the conversation already holds.
    const find = async () => {
      const listed = (await call("list_windows", {})) as {
        windows?: { app_name?: string; pid: number; window_id: number }[]
      }
      const windows = (listed.windows ?? []).filter((w) =>
        /chrome/i.test(w.app_name ?? "")
      )
      const bind = async (window: { pid: number; window_id: number }) =>
        (await call("get_browser_state", {
          pid: window.pid,
          window_id: window.window_id,
        })) as BrowserBinding
      let bindings = await Promise.all(windows.map(bind))
      const [main] = windows
      if (main && bindings.every((b) => b.status !== "ok")) {
        const suggested = bindings.find(
          (b) => b.next_call?.tool === "browser_prepare"
        )?.next_call?.arguments
        await call(
          "browser_prepare",
          suggested ?? {
            pid: main.pid,
            window_id: main.window_id,
            strategy: { kind: "existing_profile" },
          }
        )
        bindings = await Promise.all(windows.map(bind))
      }
      for (const [index, bound] of bindings.entries()) {
        const window = windows[index]
        const tab = bound.tabs?.find((t) => t.url === marker)
        if (window && bound.status === "ok" && bound.target_id && tab) {
          return { window, bound, targetId: bound.target_id, tab }
        }
      }
      return null
    }
    // One at a time: two conversations starting Chrome at the same moment
    // would open two windows.
    const found = await withComputerLock(owner.agentId, async () => {
      const opening = await runOnMachine(opened.machineId, {
        command: newTabCommand(marker),
        timeoutSec: 30,
        ...signal,
      })
      if (opening.exitCode === CHROME_NOT_RUNNING) {
        await call("launch_app", {
          launch_path: CHROME_COMMAND,
          additional_arguments: [marker],
        })
        await runOnMachine(opened.machineId, {
          command: CHROME_READY_COMMAND,
          timeoutSec: 30,
          ...signal,
        })
      } else if (opening.exitCode !== 0) {
        throw new Error(
          `Chrome did not open a tab: ${opening.output.slice(-300)}`
        )
      }
      const deadline = Date.now() + TAB_WAIT_MS
      for (;;) {
        const tab = await find()
        if (tab) return tab
        if (Date.now() > deadline) {
          throw new Error("Chrome did not open the tab in time")
        }
        await sleep(1_000, undefined, { signal: input.abortSignal })
      }
    })
    const navigated = (await call("browser_navigate", {
      target_id: found.targetId,
      tab_id: found.tab.tab_id,
      url: input.url,
    })) as { status?: string }
    if (navigated.status !== "ok") {
      throw new Error(
        `The tab could not go to the page: ${JSON.stringify(navigated).slice(0, 300)}`
      )
    }
    return {
      targetId: found.targetId,
      tabId: found.tab.tab_id,
      pid: found.window.pid,
      windowId: found.window.window_id,
      tabs: (found.bound.tabs ?? []).map((tab) =>
        tab.tab_id === found.tab.tab_id
          ? { tabId: tab.tab_id, title: "", url: input.url, yours: true }
          : {
              tabId: tab.tab_id,
              title: tab.title ?? "",
              url: tab.url ?? "",
              yours: false,
            }
      ),
      started: opened.started,
    }
  }
  return onComputer(owner, input.abortSignal, open, chatKey)
}

// The driver's own catalog and per-tool help, as plain text.
export async function describeComputerDriver(
  owner: AgentComputerOwner,
  tool: string | undefined,
  abortSignal?: AbortSignal
): Promise<{ text: string; started: ComputerStart }> {
  if (tool !== undefined && !DRIVER_TOOL_NAME.test(tool)) {
    throw new Error(`"${tool}" is not a tool name`)
  }
  return onComputer(owner, abortSignal, async (opened) => {
    const result = await runOnMachine(opened.machineId, {
      command: tool ? `cua-driver describe ${tool}` : "cua-driver list-tools",
      timeoutSec: 30,
      ...(abortSignal ? { abortSignal } : {}),
    })
    return { text: clip(result.output.trim()), started: opened.started }
  })
}

// Puts a computer to sleep: its charge stops, and Blaxel keeps it on standby
// with its memory. "idle": only when unused past the limit. "blocked": its
// team may no longer run one (stopBlockedComputers).
async function stopComputer(
  id: string,
  key: string,
  why: "idle" | "blocked"
): Promise<void> {
  await db.transaction(async (tx) => {
    // A use holds the lock while it starts the machine: skip, not wait.
    const locked = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${`computer:${key}`}, 0)) as locked`
    )
    if (!locked[0]?.locked) return
    // Claimed in one statement: a use that came in since the sweep's read
    // keeps its computer, and one that comes in now waits on the lock. A
    // crash from here on leaves the row "stopping" for the next sweep.
    const [row] = await db
      .update(schema.computer)
      .set({ status: "stopping" })
      .where(
        and(
          eq(schema.computer.id, id),
          ne(schema.computer.status, "stopped"),
          why === "idle"
            ? lt(schema.computer.lastUsedAt, new Date(Date.now() - idleMs()))
            : undefined
        )
      )
      .returning()
    if (!row) return
    if (row.providerComputerId && row.provider === "blaxel") {
      // For a new sandbox on its volume, should Blaxel delete this one.
      const saved = await runOnMachine(row.providerComputerId, {
        command: SAVE_PACKAGES_COMMAND,
        timeoutSec: 30,
      }).catch((err: unknown) => {
        logger.warn(
          { err, computerId: id },
          "Agent computer: saving its package list failed"
        )
        return null
      })
      if (saved && saved.exitCode !== 0) {
        logger.warn(
          { computerId: id, output: saved.output.slice(-300) },
          "Agent computer: saving its package list failed"
        )
      }
      // Idle, it goes on standby by itself. Blocked, a command still running
      // would keep it active: ended first, and a failure leaves the row
      // "stopping" for the next sweep.
      if (why === "blocked") await haltMachineWork(row.providerComputerId)
    } else if (row.providerComputerId && orgoConfigured()) {
      // Still on Orgo from before the move: stopped there, so it stops
      // costing until its next use rebuilds it on Blaxel.
      await stopOrgoComputer(row.providerComputerId)
    }
    const stoppedAt = new Date()
    // Together: a failure leaves the row "stopping" for the next sweep.
    await db.transaction(async (done) => {
      await update(id, { status: "stopped", stoppedAt }, done)
      await closeComputerUsage(id, stoppedAt, done)
    })
    logger.info({ computerId: id, why }, "Agent computer: asleep")
  })
}

let stoppingBlocked = false

// Computers not asleep and their teams: the blocked sweep's own list, read
// from the table, so it never waits on Blaxel's billing.
export async function awakeComputers(): Promise<
  { id: string; workspaceId: string }[]
> {
  const rows = await db
    .select({
      id: schema.computer.id,
      workspaceId: schema.computer.workspaceId,
    })
    .from(schema.computer)
    .where(ne(schema.computer.status, "stopped"))
  return rows.flatMap((row) =>
    row.workspaceId ? [{ id: row.id, workspaceId: row.workspaceId }] : []
  )
}

// Computers still running in beta workspaces that are out of credits,
// expired or halted, from the usage sweep: put to sleep with Lor's running
// commands ended. A use meanwhile is refused by guardComputer.
export async function stopBlockedComputers(
  computerIds: string[]
): Promise<void> {
  if (computerIds.length === 0) return
  const rows = await db
    .select({
      id: schema.computer.id,
      agentId: schema.computer.agentId,
      workspaceId: schema.computer.workspaceId,
    })
    .from(schema.computer)
    .where(
      and(
        inArray(schema.computer.id, computerIds),
        ne(schema.computer.status, "stopped")
      )
    )
  for (const row of rows) {
    if (row.workspaceId) allowedUntil.delete(row.workspaceId)
  }
  // In the background, one after another, like the idle sweep: the caller's
  // queue has other work.
  if (stoppingBlocked) return
  stoppingBlocked = true
  void (async () => {
    for (const row of rows) {
      await stopComputer(row.id, row.agentId ?? row.id, "blocked").catch(
        (err: unknown) =>
          logger.error(
            { err, computerId: row.id },
            "Agent computer: stopping a blocked one failed; the next sweep retries"
          )
      )
    }
  })().finally(() => {
    stoppingBlocked = false
  })
}

async function deleteOrphan(row: Computer): Promise<void> {
  // A delete that fails keeps the row for the next sweep.
  if (row.provider === "blaxel") {
    // Named after the row, so also a create that never saved the name.
    await deleteMachine(row.providerComputerId ?? machineName(row))
  } else if (row.providerComputerId && orgoConfigured()) {
    await deleteOrgoComputer(row.providerComputerId)
  }
  // The Orgo machine it moved off and kept: its logins go with the agent.
  if (row.orgoMachineId && orgoConfigured()) {
    await deleteOrgoComputer(row.orgoMachineId)
  }
  await deleteComputerBackups(row.id)
  await db.delete(schema.computer).where(eq(schema.computer.id, row.id))
  await closeComputerUsage(row.id, new Date())
  logger.info({ computerId: row.id }, "Agent computer: deleted with its agent")
}

// Closes the tab groups of chats where nothing has used the browser for
// the idle limit, on computers other conversations keep running.
async function closeIdleTabGroups(): Promise<void> {
  const rows = await db
    .select({
      id: schema.computer.id,
      machineId: schema.computer.providerComputerId,
      browserUsedAt: schema.computer.browserUsedAt,
    })
    .from(schema.computer)
    .where(
      and(
        eq(schema.computer.status, "running"),
        eq(schema.computer.provider, "blaxel"),
        sql`${schema.computer.browserUsedAt} <> '{}'::jsonb`
      )
    )
  const idleBefore = new Date(Date.now() - idleMs()).toISOString()
  for (const row of rows) {
    for (const [chatKey, usedAt] of Object.entries(row.browserUsedAt)) {
      if (usedAt >= idleBefore || !row.machineId) continue
      // Forgotten first, and only when it has not used the browser since: a
      // conversation that just came back keeps its tabs.
      const [forgotten] = await db
        .update(schema.computer)
        .set({
          browserUsedAt: sql`${schema.computer.browserUsedAt} - ${chatKey}::text`,
        })
        .where(
          and(
            eq(schema.computer.id, row.id),
            eq(schema.computer.status, "running"),
            sql`${schema.computer.browserUsedAt} ->> ${chatKey}::text = ${usedAt}`
          )
        )
        .returning({ id: schema.computer.id })
      if (!forgotten) continue
      await runOnMachine(row.machineId, {
        command: closeTabGroupCommand(chatKey),
        timeoutSec: 30,
      }).catch((err: unknown) =>
        logger.warn(
          { err, computerId: row.id },
          "Agent computer: closing a tab group failed"
        )
      )
    }
  }
}

let sweeping = false

// The worker's minute sweep: puts computers idle past the limit to sleep,
// closes the tabs of conversations idle that long on the others, and deletes
// the machine of a deleted agent with the logins on it. One after another in
// the background: the caller's queue is not held up, and one connection at a
// time holds a lock.
export async function sweepAgentComputers(): Promise<void> {
  if (!agentComputerAvailable() || sweeping) return
  const [idle, orphans] = await Promise.all([
    db
      .select({
        id: schema.computer.id,
        agentId: schema.computer.agentId,
      })
      .from(schema.computer)
      .where(
        and(
          // Also a start or a stop that failed halfway.
          ne(schema.computer.status, "stopped"),
          lt(schema.computer.lastUsedAt, new Date(Date.now() - idleMs()))
        )
      )
      .orderBy(asc(schema.computer.lastUsedAt)),
    db.select().from(schema.computer).where(isNull(schema.computer.agentId)),
  ])
  sweeping = true
  void (async () => {
    for (const row of orphans) {
      await deleteOrphan(row).catch((err: unknown) =>
        logger.error(
          { err, computerId: row.id },
          "Agent computer: delete failed"
        )
      )
    }
    for (const row of idle) {
      await stopComputer(row.id, row.agentId ?? row.id, "idle").catch(
        (err: unknown) =>
          logger.error(
            { err, computerId: row.id },
            "Agent computer: stop failed"
          )
      )
    }
    await closeIdleTabGroups().catch((err: unknown) =>
      logger.error({ err }, "Agent computer: closing tab groups failed")
    )
  })().finally(() => {
    sweeping = false
  })
}

// How many computers are backed up at once: each holds a connection for its
// lock while its archive is made and uploaded.
const BACKUPS_AT_ONCE = 3

// One computer's nightly backup. One asleep wakes for it from standby and
// goes back by itself, with no usage opened: the team is not charged for it.
// The lock is held throughout, so the idle sweep leaves it alone.
async function backupOne(id: string, key: string): Promise<void> {
  await withComputerLock(key, async () => {
    const [row] = await db
      .select()
      .from(schema.computer)
      .where(eq(schema.computer.id, id))
      .limit(1)
    const machineId = row?.providerComputerId
    if (!row || !machineId || row.restoreBackupId) return
    // From before the move to Blaxel, rebuilt from its backup on next use.
    if (row.provider !== "blaxel") return
    // "starting" or "stopping": a start or stop cut short, the sweep's to
    // finish.
    if (row.status !== "running" && row.status !== "stopped") return
    // Its sandbox deleted after days unused: nothing new since, and the
    // volume holds its files.
    if (
      row.status === "stopped" &&
      (await machineState(machineId)) !== "sandbox"
    ) {
      return
    }
    await backupComputer(id, machineId)
  })
}

let backingUp = false
// A computer is backed up again only this long after its last backup.
const BACKUP_AGAIN_AFTER_MS = 20 * 60 * 60_000

// The worker's nightly run: backs up every computer used since its last
// backup. In the background, like the sweep: it can take hours.
export async function backupAgentComputers(): Promise<void> {
  if (!agentComputerAvailable() || !computerBackupsConfigured()) return
  if (backingUp) return
  const due = await db
    .select({ id: schema.computer.id, agentId: schema.computer.agentId })
    .from(schema.computer)
    .where(
      and(
        isNotNull(schema.computer.agentId),
        isNotNull(schema.computer.providerComputerId),
        eq(schema.computer.provider, "blaxel"),
        gt(schema.computer.setupVersion, 0),
        // Made ahead and never used: nothing on it yet.
        isNotNull(schema.computer.startedAt),
        or(
          isNull(schema.computer.backedUpAt),
          and(
            gt(schema.computer.lastUsedAt, schema.computer.backedUpAt),
            // Once a night each: the later runs of a night only take what
            // an earlier one left (a worker restarted mid-run).
            lt(
              schema.computer.backedUpAt,
              new Date(Date.now() - BACKUP_AGAIN_AFTER_MS)
            )
          )
        )
      )
    )
    .orderBy(asc(schema.computer.lastUsedAt))
  backingUp = true
  let failed = 0
  const next = async (): Promise<void> => {
    for (let row = due.shift(); row; row = due.shift()) {
      const { id, agentId } = row
      await backupOne(id, agentId ?? id).catch((err: unknown) => {
        failed += 1
        // A machine that is gone is rebuilt on its next use.
        logger.error(
          { err, computerId: id },
          "Agent computer: backup failed; tomorrow's run tries again"
        )
      })
    }
  }
  const count = due.length
  void Promise.all(Array.from({ length: BACKUPS_AT_ONCE }, next)).finally(
    () => {
      backingUp = false
      logger.info({ computers: count, failed }, "Agent computer: backups done")
    }
  )
}

// A new agent's computer is made ahead of its first use (Jacob, 2026-12-08),
// so the people who made the agent see it in the chat and can open it:
// created, set up and left asleep. No usage is opened, so the team pays
// nothing until someone uses it.
async function provisionComputer(owner: AgentComputerOwner): Promise<void> {
  await guardComputer(owner.workspaceId)
  await db.transaction(async (tx) => {
    // Held already: another worker heard of the agent too, or its first use
    // is making the computer. Theirs, so skip, not wait.
    const locked = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtextextended(${`computer:${owner.agentId}`}, 0)) as locked`
    )
    if (!locked[0]?.locked) return
    // A use got there first, or this was done already. One an earlier try
    // left unfinished (its machine not made, or not set up) is finished
    // here under its own machine name.
    const existing = await computerOf(owner.agentId)
    if (
      existing &&
      (existing.startedAt !== null ||
        existing.provider !== "blaxel" ||
        existing.restoreBackupId !== null ||
        (existing.providerComputerId !== null &&
          existing.setupVersion === COMPUTER_SETUP_VERSION))
    ) {
      return
    }
    let row = existing ?? (await insertRow(owner))
    const machineId = row.providerComputerId ?? machineName(row)
    // Asking again with the same name returns what was made.
    await createMachine({ name: machineId, memoryGb: row.memoryGb })
    if (row.providerComputerId !== machineId) {
      row = await update(row.id, { providerComputerId: machineId })
    }
    let setupVersion = 0
    try {
      await untilAnswers(machineId)
      await setUpComputer(machineId, row.id)
      setupVersion = COMPUTER_SETUP_VERSION
    } finally {
      // Asleep whatever came of it: its first use finishes a setup that
      // failed. `startedAt` stays empty: it has not run for the agent yet.
      await update(row.id, {
        status: "stopped",
        stoppedAt: new Date(),
        setupVersion,
      })
    }
    logger.info(
      { agentId: owner.agentId, computerId: row.id },
      "Agent computer: made ahead of its first use"
    )
  })
}

// The worker's agent-computer job, queued when an agent is created. An agent
// that gets none here (its profile has no computer, its team may not run
// one, every attempt failed) gets its computer on first use, as before.
export async function provisionAgentComputer(agentId: string): Promise<void> {
  if (!agentComputerAvailable()) return
  const [agent] = await db
    .select({ workspaceId: schema.agent.workspaceId })
    .from(schema.agent)
    .where(eq(schema.agent.id, agentId))
    .limit(1)
  if (!agent) return
  const owner = { agentId, workspaceId: agent.workspaceId }
  const grants = await resolveAgentCapabilities(agentId, owner.workspaceId)
  // Its tool profile turned the Computer group off.
  if (
    !grants.builtinTools.some(
      (tool) => tool === "use_computer" || tool === "computer_action"
    )
  ) {
    return
  }
  try {
    await provisionComputer(owner)
  } catch (err) {
    // Its team may not run one now.
    if (err instanceof BetaAccessError) return
    throw err
  }
}
