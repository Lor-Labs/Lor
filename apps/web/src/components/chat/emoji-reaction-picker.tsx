import { PlusSignIcon, SmilePlusIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@repo/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@repo/ui/components/popover"
import {
  type TooltipPrimitive,
  TooltipTrigger,
} from "@repo/ui/components/tooltip"
import EmojiPicker, { type EmojiClickData, Theme } from "emoji-picker-react"
import { useTheme } from "next-themes"
import { useState } from "react"

const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🎉", "👀"]

interface EmojiReactionPickerProps {
  tooltipHandle: TooltipPrimitive.Handle<string>
  onSelect?: (emoji: string) => void
  onOpenChange?: (open: boolean) => void
  // Replaces the floating bar's trigger styling (Lor's reply row).
  triggerClassName?: string
}

export function EmojiReactionPicker({
  tooltipHandle,
  onSelect,
  onOpenChange,
  triggerClassName,
}: EmojiReactionPickerProps) {
  const [open, setOpen] = useState(false)
  const [showFullPicker, setShowFullPicker] = useState(false)
  const { resolvedTheme } = useTheme()

  const handleSelect = (emoji: string) => {
    onSelect?.(emoji)
    setOpen(false)
    // Closing here skips the popover's own onOpenChange: without this the
    // message's action bar stays pinned open after a reaction is picked.
    onOpenChange?.(false)
    setShowFullPicker(false)
  }

  const handleEmojiClick = (emojiData: EmojiClickData) => {
    handleSelect(emojiData.emoji)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen)
        onOpenChange?.(nextOpen)
        if (!nextOpen) {
          setShowFullPicker(false)
        }
      }}
    >
      <TooltipTrigger
        handle={tooltipHandle}
        payload="Add reaction"
        disabled={open}
        render={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className={
                  triggerClassName ??
                  "size-7 pointer-fine:after:absolute pointer-fine:after:left-full pointer-fine:after:h-full pointer-fine:after:w-0.5"
                }
                aria-label="Add reaction"
              />
            }
          />
        }
      >
        <HugeiconsIcon icon={SmilePlusIcon} size={16} />
      </TooltipTrigger>

      <PopoverContent
        side="top"
        align="center"
        className={showFullPicker ? "w-auto border-none" : "w-auto"}
        viewportClassName={showFullPicker ? "p-0" : "p-1.5"}
        finalFocus={false}
      >
        {showFullPicker ? (
          <EmojiPicker
            onEmojiClick={handleEmojiClick}
            theme={resolvedTheme === "dark" ? Theme.DARK : Theme.LIGHT}
            width={340}
            height={390}
            searchPlaceholder="Search emoji..."
            skinTonesDisabled
            lazyLoadEmojis
            previewConfig={{ showPreview: false }}
          />
        ) : (
          <div className="flex items-center gap-0.5">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="flex size-8 items-center justify-center rounded-md text-lg transition-colors hover:bg-muted"
                onClick={() => handleSelect(emoji)}
                aria-label={`React with ${emoji}`}
              >
                {emoji}
              </button>
            ))}
            <button
              type="button"
              className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => setShowFullPicker(true)}
              aria-label="Open full emoji picker"
            >
              <HugeiconsIcon
                icon={PlusSignIcon}
                className="size-4"
                strokeWidth={2}
              />
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
