import { BetaAccessError } from "@repo/db/queries/beta-access"
import { RfbRelay } from "@repo/lor/computer-rfb"
import {
  agentInChat,
  type ComputerPerson,
  type ComputerScreenChoice,
  chatComputers,
  computerControls,
  computerPreview,
  computerScreenChoices,
  openComputerView,
  releaseComputerControl,
  takeComputerControl,
  touchComputerControl,
} from "@repo/lor/computer-view"
import {
  type ClientToServerEvents,
  type ComputerViewerPointer,
  type ComputerViewState,
  computerControlPayloadSchema,
  computerListPayloadSchema,
  computerPointerPayloadSchema,
  computerViewPayloadSchema,
  type InterServerEvents,
  type ServerToClientEvents,
} from "@repo/realtime-types"
import type { Socket } from "socket.io"
import { toErrorMessage } from "@/lib/errors"
import { logger } from "@/lib/logger"
import { assertUserCanAccessChannel } from "@/services/channel-access"

// A person's live view of an agent's computer (reference/agent-computer.md,
// "The live view"): anyone in a chat with the agent may watch and take
// control. The screen's VNC bytes travel over this socket; the relay signs
// in to the computer here, so its password never reaches a browser.

type ViewSocket<Data extends { user: { id: string; name: string } }> = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  Data
>

type View = {
  socketId: string
  computerId: string
  // The chat it was opened from, and when this person's place in it was
  // last checked: taken out of the chat, they lose the view.
  channelId: string
  accessAt: number
  person: ComputerPerson
  // The screen shown, and the ones this person may pick from.
  screenId: string
  screens: ComputerScreenChoice[]
  relay: RfbRelay
  emitState: (state: ComputerViewState) => void
  emitPointer: (pointer: ComputerViewerPointer) => void
  // When this viewer's pointer was last passed on, and whether it is shown.
  pointerAt: number
  pointing: boolean
  end: (reason: "asleep" | "idle" | "lost") => void
  // When this person's input last pushed their control forward.
  touchedAt: number
}

const viewBySocket = new Map<string, View>()
const viewsByComputer = new Map<string, Set<View>>()
// Who drives each computer with a view open here; null: the agent.
const controllers = new Map<string, ComputerPerson | null>()
// Raised by every take and hand-back here, so a refresh that read the
// database before one does not write its older answer over it.
const controlChanges = new Map<string, number>()
const controlChanged = (computerId: string) =>
  controlChanges.set(computerId, (controlChanges.get(computerId) ?? 0) + 1)
// Each computer's screens and whose they are, as last read: a change means
// the viewers' choices have to be named again.
const screensRead = new Map<string, string>()

// The controller's input moves their control and the computer's idle stop
// forward at most this often.
const TOUCH_EVERY_MS = 20_000
// Control taken on another server, lapsed control and a computer that
// stopped are picked up this often.
const REFRESH_EVERY_MS = 3_000
// One message from a browser's VNC client (a pasted clipboard at most).
const DATA_MAX_BYTES = 1024 * 1024
// A closed view hands control back unless the person opens the computer
// again within this (another of its screens, a reconnect).
const RELEASE_AFTER_MS = 5_000
// A viewer's place in the chat is checked again this often.
const ACCESS_EVERY_MS = 30_000
// A viewer's pointer is passed on at most this often (about 30 a second).
const POINTER_EVERY_MS = 33

// Named pointers (Jacob, 2026-12-09): each viewer's pointer goes to the
// others looking at the same screen of the same computer.
function sendPointer(from: View, pointer: ComputerViewerPointer) {
  for (const other of viewsByComputer.get(from.computerId) ?? []) {
    if (other === from || other.screenId !== from.screenId) continue
    if (other.person.userId === from.person.userId) continue
    other.emitPointer(pointer)
  }
}

function stateOf(view: View): ComputerViewState {
  const seen = new Set<string>()
  const viewers: ComputerPerson[] = []
  for (const other of viewsByComputer.get(view.computerId) ?? []) {
    if (seen.has(other.person.userId)) continue
    seen.add(other.person.userId)
    viewers.push(other.person)
  }
  return {
    computerId: view.computerId,
    screen: view.screenId,
    screens: view.screens,
    controller: controllers.get(view.computerId) ?? null,
    viewers,
  }
}

function broadcast(computerId: string) {
  for (const view of viewsByComputer.get(computerId) ?? []) {
    view.emitState(stateOf(view))
  }
}

const watching = (computerId: string, userId: string) =>
  [...(viewsByComputer.get(computerId) ?? [])].some(
    (view) => view.person.userId === userId
  )

function releaseSoon(computerId: string, person: ComputerPerson) {
  setTimeout(() => {
    if (watching(computerId, person.userId)) return
    releaseComputerControl(computerId, person.userId)
      .then(() => {
        if (controllers.get(computerId)?.userId !== person.userId) return
        controllers.set(computerId, null)
        controlChanged(computerId)
        broadcast(computerId)
      })
      .catch((err: unknown) =>
        logger.warn({ err, computerId }, "Computer view: release failed")
      )
  }, RELEASE_AFTER_MS)
}

let refreshing: NodeJS.Timeout | null = null

async function refresh() {
  const ids = [...viewsByComputer.keys()]
  if (ids.length === 0) {
    if (refreshing) clearInterval(refreshing)
    refreshing = null
    return
  }
  const changes = new Map(ids.map((id) => [id, controlChanges.get(id) ?? 0]))
  const controls = await computerControls(ids)
  const now = Date.now()
  for (const view of [...viewBySocket.values()]) {
    if (view.accessAt > now - ACCESS_EVERY_MS) continue
    view.accessAt = now
    await assertUserCanAccessChannel(view.person.userId, view.channelId).catch(
      () => view.end("lost")
    )
  }
  for (const id of ids) {
    const control = controls.get(id)
    if (!control?.running) {
      for (const view of [...(viewsByComputer.get(id) ?? [])]) {
        view.end("asleep")
      }
      continue
    }
    const before = controllers.get(id) ?? null
    const screens = JSON.stringify(control.screens)
    const rescreened = screensRead.get(id) !== screens
    if (rescreened) {
      screensRead.set(id, screens)
      for (const view of viewsByComputer.get(id) ?? []) {
        view.screens = await computerScreenChoices(
          control.screens,
          view.person.userId
        )
      }
    }
    // A take or hand-back since the read is newer than what was read.
    const stale = (controlChanges.get(id) ?? 0) !== changes.get(id)
    if (!stale && before?.userId !== control.controller?.userId) {
      controllers.set(id, control.controller)
      broadcast(id)
    } else if (rescreened) broadcast(id)
  }
}

function watch() {
  refreshing ??= setInterval(() => {
    refresh().catch((err: unknown) =>
      logger.warn({ err }, "Computer view: refresh failed")
    )
  }, REFRESH_EVERY_MS)
}

function closeView(socketId: string) {
  const view = viewBySocket.get(socketId)
  if (!view) return
  viewBySocket.delete(socketId)
  view.relay.close()
  if (view.pointing) {
    sendPointer(view, { userId: view.person.userId, gone: true })
  }
  const views = viewsByComputer.get(view.computerId)
  views?.delete(view)
  const { computerId, person } = view
  if (controllers.get(computerId)?.userId === person.userId) {
    releaseSoon(computerId, person)
  }
  if (views && views.size === 0) {
    viewsByComputer.delete(computerId)
    controllers.delete(computerId)
    // The count of takes stays: a refresh that read before a view opened
    // again and took control must still see that it is stale.
    screensRead.delete(computerId)
  } else broadcast(computerId)
}

export function registerComputerView<
  Data extends { user: { id: string; name: string } },
>(socket: ViewSocket<Data>) {
  const person: ComputerPerson = {
    userId: socket.data.user.id,
    name: socket.data.user.name,
  }

  // Raised by every open and close: an open still waking its computer when
  // a newer one (or a close) arrives gives way to it.
  let asked = 0

  socket.on("computer:list", async (payload, ack) => {
    try {
      const { channelId } = computerListPayloadSchema.parse(payload)
      await assertUserCanAccessChannel(person.userId, channelId)
      ack({ ok: true, computers: await chatComputers(channelId) })
    } catch (error) {
      ack({ ok: false, error: toErrorMessage(error) })
    }
  })

  socket.on("computer:preview", async (payload, ack) => {
    try {
      const { channelId, agentId } = computerViewPayloadSchema.parse(payload)
      await assertUserCanAccessChannel(person.userId, channelId)
      const computer = (await chatComputers(channelId)).find(
        (entry) => entry.agentId === agentId
      )
      ack({
        ok: true,
        image:
          computer?.state === "awake"
            ? await computerPreview(computer.computerId)
            : null,
      })
    } catch (error) {
      ack({ ok: false, error: toErrorMessage(error) })
    }
  })

  socket.on("computer:view:open", async (payload, ack) => {
    // Before anything is awaited, so the order is the order of arrival.
    asked += 1
    const mine = asked
    try {
      const { channelId, agentId, screen } =
        computerViewPayloadSchema.parse(payload)
      await assertUserCanAccessChannel(person.userId, channelId)
      if (!(await agentInChat(agentId, channelId))) {
        throw new Error("Computer not found")
      }
      // A newer open may have a view up already: it is not this one's to close.
      if (mine !== asked) {
        ack({ ok: false, error: "Another view was opened" })
        return
      }
      closeView(socket.id)
      const target = await openComputerView(agentId, screen)
      if (!target) throw new Error("Computer not found")
      // The wake can take a minute: the person may have left meanwhile, or
      // asked for another computer.
      if (!socket.connected || mine !== asked) {
        ack({ ok: false, error: "Another view was opened" })
        return
      }
      const { computerId } = target
      const control = (await computerControls([computerId])).get(computerId)
      const screens = await computerScreenChoices(
        control?.screens ?? [],
        person.userId
      )
      if (!controllers.has(computerId)) {
        controllers.set(computerId, control?.controller ?? null)
        screensRead.set(computerId, JSON.stringify(control?.screens ?? []))
      }
      if (!socket.connected || mine !== asked) {
        ack({ ok: false, error: "Another view was opened" })
        return
      }
      const view: View = {
        socketId: socket.id,
        computerId,
        channelId,
        accessAt: Date.now(),
        person,
        screenId: target.screenId,
        screens,
        touchedAt: 0,
        emitState: (state) => socket.emit("computer:view:state", state),
        emitPointer: (pointer) => socket.emit("computer:view:pointer", pointer),
        pointerAt: 0,
        pointing: false,
        end: (reason) => {
          if (viewBySocket.get(socket.id) !== view) return
          socket.emit("computer:view:ended", { reason })
          closeView(socket.id)
        },
        relay: new RfbRelay({
          url: target.url,
          password: target.password,
          reconnect: target.reconnect,
          toClient: (bytes) => socket.emit("computer:view:data", bytes),
          mayInput: () => controllers.get(computerId)?.userId === person.userId,
          onInput: () => {
            if (view.touchedAt > Date.now() - TOUCH_EVERY_MS) return
            view.touchedAt = Date.now()
            touchComputerControl(computerId, person.userId).catch(
              (err: unknown) =>
                logger.warn({ err, computerId }, "Computer view: touch failed")
            )
          },
          onEnd: (reason) => view.end(reason),
        }),
      }
      viewBySocket.set(socket.id, view)
      const views = viewsByComputer.get(computerId) ?? new Set<View>()
      views.add(view)
      viewsByComputer.set(computerId, views)
      watch()
      ack({ ok: true, state: stateOf(view) })
      broadcast(computerId)
    } catch (error) {
      if (!(error instanceof BetaAccessError)) {
        logger.warn({ err: error }, "Computer view: open failed")
      }
      ack({
        ok: false,
        // BetaAccessError's message is written for people.
        error:
          error instanceof BetaAccessError
            ? error.message
            : toErrorMessage(error),
      })
    }
  })

  socket.on("computer:view:data", (data) => {
    const view = viewBySocket.get(socket.id)
    if (!view || !(data instanceof Uint8Array)) return
    if (data.byteLength > DATA_MAX_BYTES) return view.end("lost")
    view.relay.fromClient(data)
  })

  socket.on("computer:view:pointer", (payload) => {
    const view = viewBySocket.get(socket.id)
    const parsed = computerPointerPayloadSchema.safeParse(payload)
    if (!view || !parsed.success) return
    const { userId, name } = view.person
    if ("gone" in parsed.data) {
      if (!view.pointing) return
      view.pointing = false
      sendPointer(view, { userId, gone: true })
      return
    }
    const now = Date.now()
    if (now - view.pointerAt < POINTER_EVERY_MS) return
    view.pointerAt = now
    view.pointing = true
    sendPointer(view, { userId, name, x: parsed.data.x, y: parsed.data.y })
  })

  socket.on("computer:view:close", () => {
    asked += 1
    closeView(socket.id)
  })

  socket.on("computer:control", async (payload, ack) => {
    const view = viewBySocket.get(socket.id)
    try {
      const { take } = computerControlPayloadSchema.parse(payload)
      if (!view) throw new Error("The computer's view is not open")
      const { computerId } = view
      if (take) {
        // Still in the chat: control is not for someone taken out of it.
        await assertUserCanAccessChannel(person.userId, view.channelId)
        view.accessAt = Date.now()
        await takeComputerControl(computerId, person.userId)
        // The view closed while it was being taken: nobody is left to hand
        // it back, unless they opened the computer again.
        if (viewBySocket.get(socket.id) !== view) {
          releaseSoon(computerId, person)
          ack?.({ ok: true })
          return
        }
        view.touchedAt = Date.now()
        controllers.set(computerId, person)
        controlChanged(computerId)
      } else if (controllers.get(computerId)?.userId === person.userId) {
        await releaseComputerControl(computerId, person.userId)
        controllers.set(computerId, null)
        controlChanged(computerId)
      }
      ack?.({ ok: true })
      broadcast(computerId)
    } catch (error) {
      // Who really has it, before the refusal: the asker showed themselves
      // in control already.
      if (view && viewBySocket.get(socket.id) === view) {
        view.emitState(stateOf(view))
      }
      ack?.({ ok: false, error: toErrorMessage(error) })
    }
  })

  socket.on("disconnect", () => {
    closeView(socket.id)
  })
}
