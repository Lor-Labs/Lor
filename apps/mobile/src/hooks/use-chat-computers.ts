import type { ChatComputerPayload } from "@repo/realtime-types"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { AppState } from "react-native"
import { useSocket } from "@/context/socket-context"
import { bytesToBase64 } from "@/lib/rfb-input"

const ANSWER_TIMEOUT_MS = 15_000

export const chatComputersKey = (channelId: string) =>
  ["chat-computers", channelId] as const

// The computers of a chat's agents (LOR-175): which agents have one and
// whether it is awake. Asked over the socket, like the view itself. As web's
// use-chat-computers; asking wakes nothing.
export function useChatComputers(channelId: string, enabled = true) {
  const socket = useSocket()
  return useQuery({
    queryKey: chatComputersKey(channelId),
    enabled: enabled && Boolean(socket && channelId),
    refetchInterval: 15_000,
    queryFn: () =>
      new Promise<ChatComputerPayload[]>((resolve, reject) => {
        // Asked while offline, Socket.IO would keep it and send it later.
        if (!socket?.connected) return reject(new Error("Not connected"))
        const timer = setTimeout(
          () => reject(new Error("No answer")),
          ANSWER_TIMEOUT_MS
        )
        socket.emit("computer:list", { channelId }, (result) => {
          clearTimeout(timer)
          if (result.ok) resolve(result.computers)
          else reject(new Error(result.error))
        })
      }),
  })
}

const PREVIEW_EVERY_MS = 15_000

// A small, recent picture of an awake computer's screen, as an image URI.
// Null while it is asleep or the picture has not come yet.
export function useComputerPreview(
  channelId: string,
  agentId: string,
  awake: boolean
): string | null {
  const socket = useSocket()
  const [uri, setUri] = useState<string | null>(null)
  useEffect(() => {
    if (!socket || !awake) {
      setUri(null)
      return
    }
    let stopped = false
    const ask = () => {
      if (AppState.currentState !== "active" || !socket.connected) return
      socket.emit("computer:preview", { channelId, agentId }, (result) => {
        if (stopped || !result.ok || !result.image) return
        const bytes =
          result.image instanceof Uint8Array
            ? result.image
            : new Uint8Array(result.image)
        setUri(`data:image/jpeg;base64,${bytesToBase64(bytes)}`)
      })
    }
    ask()
    const timer = setInterval(ask, PREVIEW_EVERY_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [socket, channelId, agentId, awake])
  return uri
}
