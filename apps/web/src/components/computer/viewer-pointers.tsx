import type { ComputerViewerPointer } from "@repo/realtime-types"
import { type RefObject, useEffect, useRef, useState } from "react"
import type { AppSocket } from "@/lib/socket"

// Named pointers on an agent's computer (Jacob, 2026-12-09): where each other
// viewer's pointer is over the same screen, with their name, as the session
// Preview shows. Positions travel as fractions of the screen. The one real
// cursor on the computer is the person in control's, or still while the
// agent works.

const COLORS = [
  "#7c5cff",
  "#e5484d",
  "#12a594",
  "#f76b15",
  "#3e63dd",
  "#d6409f",
]
// A pointer that stops moving fades, then goes.
const REST_MS = 4_000
const GONE_MS = 20_000
const SEND_EVERY_MS = 33

function colorOf(userId: string): string {
  let sum = 0
  for (const char of userId) sum = (sum * 31 + char.charCodeAt(0)) >>> 0
  return COLORS[sum % COLORS.length] ?? COLORS[0] ?? "#7c5cff"
}

type Pointer = { name: string; x: number; y: number; at: number }

export function ViewerPointers({
  socket,
  screenRef,
  active,
}: {
  socket: AppSocket | null
  // The element the screen fills: positions are fractions of it.
  screenRef: RefObject<HTMLDivElement | null>
  // The view is live: before that there is nothing to point at.
  active: boolean
}) {
  const [pointers, setPointers] = useState<Map<string, Pointer>>(new Map())
  const [now, setNow] = useState(() => Date.now())
  const sentAt = useRef(0)

  useEffect(() => {
    if (!socket) return
    const onPointer = (pointer: ComputerViewerPointer) => {
      setPointers((current) => {
        const next = new Map(current)
        if ("gone" in pointer) next.delete(pointer.userId)
        else {
          next.set(pointer.userId, {
            name: pointer.name,
            x: pointer.x,
            y: pointer.y,
            at: Date.now(),
          })
        }
        return next
      })
    }
    socket.on("computer:view:pointer", onPointer)
    return () => {
      socket.off("computer:view:pointer", onPointer)
    }
  }, [socket])

  // Another screen or a closed view: whoever was here is not any more.
  useEffect(() => {
    if (!active) setPointers(new Map())
  }, [active])

  // Fades and drops pointers that stopped moving.
  useEffect(() => {
    if (pointers.size === 0) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [pointers.size])

  // This viewer's own pointer, sent while it is over the screen. Listened on
  // in the capture phase: noVNC keeps the canvas's events to itself.
  useEffect(() => {
    const target = screenRef.current
    if (!socket || !target || !active) return
    const onMove = (event: PointerEvent) => {
      const at = Date.now()
      if (at - sentAt.current < SEND_EVERY_MS) return
      const box = target.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) return
      const x = (event.clientX - box.left) / box.width
      const y = (event.clientY - box.top) / box.height
      if (x < 0 || x > 1 || y < 0 || y > 1) return
      sentAt.current = at
      socket.emit("computer:view:pointer", { x, y })
    }
    const onLeave = () => {
      socket.emit("computer:view:pointer", { gone: true })
    }
    target.addEventListener("pointermove", onMove, { capture: true })
    target.addEventListener("pointerleave", onLeave)
    return () => {
      target.removeEventListener("pointermove", onMove, { capture: true })
      target.removeEventListener("pointerleave", onLeave)
      onLeave()
    }
  }, [socket, screenRef, active])

  if (!active) return null
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {[...pointers.entries()].map(([userId, pointer]) => {
        const idle = now - pointer.at
        if (idle > GONE_MS) return null
        const color = colorOf(userId)
        return (
          <div
            key={userId}
            className="absolute top-0 left-0 transition-[transform,opacity] duration-100 ease-linear motion-reduce:transition-opacity"
            style={{
              transform: `translate3d(${pointer.x * 100}cqw, ${pointer.y * 100}cqh, 0)`,
              opacity: idle > REST_MS ? 0.45 : 1,
            }}
          >
            <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden="true">
              <path
                d="M2 1.5v15.2l4.2-3.7 2.7 6 2.4-1.1-2.7-5.9h5.7z"
                fill={color}
                stroke="#fff"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            <span
              className="absolute top-4 left-3 whitespace-nowrap rounded-full px-2 py-0.5 font-medium text-[11px] text-white leading-4 shadow-sm"
              style={{ background: color }}
            >
              {pointer.name}
            </span>
          </div>
        )
      })}
    </div>
  )
}
