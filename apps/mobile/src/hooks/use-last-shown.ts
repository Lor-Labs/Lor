import { useState } from "react"

// What a sheet showed, kept while it slides shut. Content gated on the value
// that also closes the sheet vanished the moment it was dismissed, so the
// sheet emptied (or collapsed) on its way down.
export function useLastShown<T>(value: T | null | undefined): T | null {
  const [shown, setShown] = useState<T | null>(value ?? null)
  if (value != null && value !== shown) setShown(value)
  return value ?? shown
}
