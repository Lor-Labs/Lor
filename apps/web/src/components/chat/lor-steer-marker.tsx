import { CornerDownRightIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

// Where a reply read a message sent into it mid-turn (Send now, LOR-137):
// who wrote it and what it said, as the line the next stretch answers. The
// label is "<name>: <text>".
export function LorSteerMarker({ label }: { label: string }) {
  const split = label.indexOf(": ")
  const author = split > 0 ? label.slice(0, split) : null
  const text = split > 0 ? label.slice(split + 2) : label
  return (
    <div className="my-3 flex min-w-0 items-start gap-2 border-border/70 border-t pt-3 text-sm">
      <HugeiconsIcon
        icon={CornerDownRightIcon}
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        strokeWidth={2}
      />
      <p className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">
        {author && (
          <span className="font-medium text-foreground/80">{author} </span>
        )}
        {text}
      </p>
    </div>
  )
}
