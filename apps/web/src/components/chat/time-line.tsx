import {
  formatDateDivider,
  formatTime,
  formatTimeLineDay,
} from "@repo/utils/date"

// A chat's time line: the day and the minute, said once at a new day or
// after a quiet stretch. Bubbles carry no time of their own; theirs shows
// beside them on hover.
export function TimeLine({ date }: { date: Date | string }) {
  return (
    <div
      // The sticky day pill reads the day off the lines scrolled past.
      data-date-divider={formatDateDivider(date)}
      className="flex select-none justify-center gap-1.5 pt-5 text-[12px] text-muted-foreground leading-4"
    >
      <span className="font-medium text-foreground/70">
        {formatTimeLineDay(date)}
      </span>
      <span className="tabular-nums">{formatTime(date)}</span>
    </div>
  )
}
