import { z } from "zod"

// A person's live view of an agent's computer, over the realtime socket
// (reference/agent-computer.md, "The live view"): the screen's VNC bytes go
// both ways as binary, relayed by the server, which holds the password.

export const computerListPayloadSchema = z.object({
  channelId: z.string().uuid(),
})
export const computerViewPayloadSchema = z.object({
  channelId: z.string().uuid(),
  agentId: z.string().uuid(),
  // Which of the computer's screens; left out, the browser's.
  screen: z.string().min(1).max(64).optional(),
})
export const computerControlPayloadSchema = z.object({ take: z.boolean() })
// A viewer's pointer over the screen, as fractions of it, so it lands in the
// same place in every viewer's own size. `gone`: it left the screen.
export const computerPointerPayloadSchema = z.union([
  z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  z.object({ gone: z.literal(true) }),
])

export type ComputerListPayload = z.infer<typeof computerListPayloadSchema>
export type ComputerViewPayload = z.infer<typeof computerViewPayloadSchema>
export type ComputerControlPayload = z.infer<
  typeof computerControlPayloadSchema
>
export type ComputerPointerPayload = z.infer<
  typeof computerPointerPayloadSchema
>
// Another viewer's pointer on the same screen.
export type ComputerViewerPointer =
  | { userId: string; name: string; x: number; y: number }
  | { userId: string; gone: true }

export type ChatComputerPayload = {
  agentId: string
  computerId: string
  state: "awake" | "asleep" | "waking"
}

export type ComputerPersonPayload = { userId: string; name: string }

export type ComputerScreenPayload = { id: string; label: string }

export type ComputerViewState = {
  computerId: string
  // The screen shown, and the ones there are: the browser's first, then one
  // per chat with desktop apps open.
  screen: string
  screens: ComputerScreenPayload[]
  // Null: the agent drives.
  controller: ComputerPersonPayload | null
  // Everyone with the view open, the person asking included.
  viewers: ComputerPersonPayload[]
}

// "asleep": the computer turned off. "idle": the view sat unused too long.
export type ComputerViewEnd = "asleep" | "idle" | "lost"

type Failed = { ok: false; error: string }

export type ComputerListAck = (
  result: { ok: true; computers: ChatComputerPayload[] } | Failed
) => void
export type ComputerPreviewAck = (
  // A JPEG, or null when the computer is not running.
  result: { ok: true; image: ArrayBuffer | Uint8Array | null } | Failed
) => void
export type ComputerViewOpenAck = (
  result: { ok: true; state: ComputerViewState } | Failed
) => void
export type ComputerControlAck = (result: { ok: true } | Failed) => void

export interface ComputerClientEvents {
  "computer:list": (payload: ComputerListPayload, ack: ComputerListAck) => void
  "computer:preview": (
    payload: ComputerViewPayload,
    ack: ComputerPreviewAck
  ) => void
  // Wakes a sleeping computer, so the answer can take a minute.
  "computer:view:open": (
    payload: ComputerViewPayload,
    ack: ComputerViewOpenAck
  ) => void
  "computer:view:data": (data: ArrayBuffer | Uint8Array) => void
  "computer:view:close": () => void
  "computer:control": (
    payload: ComputerControlPayload,
    ack?: ComputerControlAck
  ) => void
  "computer:view:pointer": (payload: ComputerPointerPayload) => void
}

export interface ComputerServerEvents {
  "computer:view:data": (data: ArrayBuffer | Uint8Array) => void
  "computer:view:state": (state: ComputerViewState) => void
  "computer:view:ended": (payload: { reason: ComputerViewEnd }) => void
  "computer:view:pointer": (pointer: ComputerViewerPointer) => void
}
