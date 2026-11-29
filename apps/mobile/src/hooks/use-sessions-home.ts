import { useQuery } from "@tanstack/react-query"
import * as SecureStore from "expo-secure-store"
import { useState } from "react"
import { api } from "@/lib/api"

// The workspace's hidden home for sessions that belong to no chat
// (reference/agents-and-chats.md, decision 55); New session starts its
// sessions there. Mirrors web's use-sessions-home.ts.
export function useSessionsHome(workspaceSlug: string) {
  return useQuery({
    queryKey: ["sessions-home", workspaceSlug],
    queryFn: async () => {
      const res = await api.v1.workspaces[":workspaceSlug"][
        "sessions-home"
      ].$get({ param: { workspaceSlug } })
      if (!res.ok) throw new Error("Failed to load the sessions home")
      return res.json()
    },
    enabled: Boolean(workspaceSlug),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

// SecureStore keys allow letters, digits, ".", "-" and "_" only.
const profileKey = (workspaceSlug: string) =>
  `lor.new-session-profile.${workspaceSlug.replace(/[^\w.-]/g, "_")}`

// The tool profile a new session's coding agent works with (decision 55):
// the workspace default unless the person picks another, kept per workspace
// on the device. Mirrors web's useSessionToolProfile.
export function useSessionToolProfile(workspaceSlug: string) {
  const { data } = useQuery({
    queryKey: ["agent-profiles", workspaceSlug],
    queryFn: async () => {
      const res = await api.v1.workspaces[":workspaceSlug"][
        "agent-profiles"
      ].$get({ param: { workspaceSlug } })
      if (!res.ok) throw new Error("Failed to load profiles")
      return res.json()
    },
    enabled: Boolean(workspaceSlug),
  })
  const [picked, setPicked] = useState<string | null>(() => {
    try {
      return SecureStore.getItem(profileKey(workspaceSlug))
    } catch {
      return null
    }
  })
  const profiles = data?.profiles ?? []
  // A saved pick that was deleted since falls back to the default.
  const selected =
    profiles.find((profile) => profile.id === picked) ??
    profiles.find((profile) => profile.isDefault) ??
    null
  const select = (profileId: string) => {
    setPicked(profileId)
    try {
      SecureStore.setItem(profileKey(workspaceSlug), profileId)
    } catch {}
  }
  return {
    profiles,
    selected,
    select,
    // Nothing for the default, so the session follows the workspace default.
    agentProfileId: selected && !selected.isDefault ? selected.id : undefined,
  }
}
