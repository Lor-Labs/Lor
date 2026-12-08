import { Loading03Icon, Moon02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { ChatComputerPayload } from "@repo/realtime-types"
import { cn } from "@repo/ui/lib/utils"
import { useComputerPreview } from "@/hooks/use-chat-computers"

// An agent's computer at the right of its row in a chat's panel (LOR-175): a
// small recent picture of the screen while it is awake, dimmed with a moon
// while it is asleep. A click opens the computer; looking wakes nothing.
export function ComputerTile({
  channelId,
  agentName,
  computer,
  onOpen,
}: {
  channelId: string
  agentName: string
  computer: ChatComputerPayload
  onOpen: (origin: { x: number; y: number }) => void
}) {
  const awake = computer.state === "awake"
  const preview = useComputerPreview(channelId, computer.agentId, awake)
  return (
    <button
      type="button"
      aria-label={`${agentName}'s computer, ${awake ? "awake" : computer.state === "asleep" ? "asleep" : "starting"}`}
      title={`${agentName}'s computer`}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect()
        onOpen({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
      }}
      className="relative z-10 flex h-[38px] w-[60px] shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-center bg-cover outline-none ring-1 ring-foreground/15 transition-[transform,box-shadow] duration-150 ease-out hover:ring-foreground/35 focus-visible:ring-2 focus-visible:ring-ring/60 active:scale-[0.96]"
      style={{ backgroundImage: "url(/computer-wallpaper-small.jpg)" }}
    >
      {preview && (
        <img
          src={preview}
          alt=""
          draggable={false}
          className="absolute inset-0 size-full object-cover"
        />
      )}
      {!awake && (
        <span className="absolute inset-0 flex items-center justify-center bg-background/75 text-muted-foreground">
          <HugeiconsIcon
            icon={computer.state === "asleep" ? Moon02Icon : Loading03Icon}
            className={cn(
              "size-3.5",
              computer.state === "waking" && "animate-spin"
            )}
            strokeWidth={2}
          />
        </span>
      )}
    </button>
  )
}
