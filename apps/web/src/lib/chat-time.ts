const DAY_MS = 86_400_000

const TIME = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "long" })
const DATE = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
})

// When a chat or session was last active, as a chat list says it: the time
// today, then Yesterday, the weekday within a week, else the date.
export function chatTime(iso: string) {
  const at = new Date(iso)
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const days = Math.ceil((midnight.getTime() - at.getTime()) / DAY_MS)
  if (days <= 0) return TIME.format(at)
  if (days === 1) return "Yesterday"
  if (days < 7) return WEEKDAY.format(at)
  return DATE.format(at)
}
