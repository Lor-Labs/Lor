import type { ChatComputerPayload } from "@repo/realtime-types"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { useSocket } from "@/context/socket-context"

const ANSWER_TIMEOUT_MS = 15_000

export const chatComputersKey = (channelId: string) =>
  ["chat-computers", channelId] as const

// The computers of a chat's agents (LOR-175): which agents have one and
// whether it is awake. Asked over the socket, like the view itself.
export function useChatComputers(channelId: string, enabled = true) {
  const socket = useSocket()
  return useQuery({
    queryKey: chatComputersKey(channelId),
    enabled: enabled && Boolean(socket && channelId),
    refetchInterval: 15_000,
    queryFn: () =>
      new Promise<ChatComputerPayload[]>((resolve, reject) => {
        if (!socket) return reject(new Error("Not connected"))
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

// A small, recent picture of an awake computer's screen, as an object URL.
// Null while it is asleep or the picture has not come yet.
export function useComputerPreview(
  channelId: string,
  agentId: string,
  awake: boolean
): string | null {
  const socket = useSocket()
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!socket || !awake) {
      setUrl(null)
      return
    }
    let current: string | null = null
    let stopped = false
    const ask = () => {
      if (document.hidden) return
      socket.emit("computer:preview", { channelId, agentId }, (result) => {
        if (stopped || !result.ok || !result.image) return
        const next = URL.createObjectURL(
          new Blob([result.image as BlobPart], { type: "image/jpeg" })
        )
        if (current) URL.revokeObjectURL(current)
        current = next
        setUrl(next)
      })
    }
    ask()
    const timer = setInterval(ask, PREVIEW_EVERY_MS)
    return () => {
      stopped = true
      clearInterval(timer)
      if (current) URL.revokeObjectURL(current)
      // With it: the tile must not go on showing a URL that no longer works.
      setUrl(null)
    }
  }, [socket, channelId, agentId, awake])
  return url
}
