import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "@repo/realtime-types"
import { io, type Socket } from "socket.io-client"
import { APP_SCHEME } from "./app-variant"
import { env } from "./env"

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>

export const REALTIME_URL = env.EXPO_PUBLIC_REALTIME_URL

let socket: AppSocket | null = null

export function getSocket(): AppSocket {
  if (!socket) {
    socket = io(REALTIME_URL, {
      autoConnect: false,
      transports: ["websocket"],
      // RN's WebSocket derives Origin from the connection URL (LAN IP in dev),
      // which the realtime server's CORS check rejects — send the app scheme,
      // which is always allowlisted (same pattern as desktop's tauri origin).
      extraHeaders: { origin: `${APP_SCHEME}://` },
    })
  }
  return socket
}

// Resolves once the socket is up, or rejects after `timeoutMs`. For work
// that should ride out the reconnect on a return from the background
// instead of failing on a socket that is a moment from ready.
export function whenSocketConnected(socket: AppSocket, timeoutMs: number) {
  if (socket.connected) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const onConnect = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      socket.off("connect", onConnect)
      reject(new Error("You're offline. Reconnect and try again."))
    }, timeoutMs)
    socket.once("connect", onConnect)
  })
}
