import * as SecureStore from "expo-secure-store"
import { Uniwind } from "uniwind"

const THEME_PREFERENCE_KEY = "lor.theme-preference"

export type ThemePreference = "light" | "dark" | "system"

function isThemePreference(value: string | null): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system"
}

// Read without waiting, so the first frame already has it.
export function readThemePreference(): ThemePreference {
  try {
    const stored = SecureStore.getItem(THEME_PREFERENCE_KEY)
    return isThemePreference(stored) ? stored : "system"
  } catch {
    return "system"
  }
}

export function applyThemePreference(preference: ThemePreference) {
  Uniwind.setTheme(preference)
}

export async function saveThemePreference(preference: ThemePreference) {
  applyThemePreference(preference)
  try {
    await SecureStore.setItemAsync(THEME_PREFERENCE_KEY, preference)
  } catch {
    // Preference still applies for this session; persistence is best-effort.
  }
}

// Called before the first render: applied after it, a light or dark theme
// picked against the device's flipped the whole app a moment into launch.
export function restoreThemePreference() {
  const preference = readThemePreference()
  if (preference === "system") return
  try {
    applyThemePreference(preference)
  } catch {
    // The device's appearance applies.
  }
}
