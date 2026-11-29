import { Tick02Icon, Wrench01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@repo/ui/components/menu"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { apiClient } from "@/lib/api-client"

const profileKey = (workspaceSlug: string) =>
  `lor:new-session-profile:${workspaceSlug}`

function useAgentProfiles(workspaceSlug: string) {
  return useQuery({
    queryKey: ["agent-profiles", workspaceSlug],
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[":workspaceSlug"][
        "agent-profiles"
      ].$get({ param: { workspaceSlug } })
      if (!res.ok) throw new Error("Failed to load profiles")
      return res.json()
    },
  })
}

// The tool profile a new session's coding agent works with
// (reference/agents-and-chats.md, decision 56): one of the workspace's agent
// profiles, the default unless the person picks another. The pick is kept per
// workspace on this device.
export function useSessionToolProfile(workspaceSlug: string) {
  const { data, isPending, isError, refetch } = useAgentProfiles(workspaceSlug)
  const [picked, setPicked] = useState(() => {
    try {
      return localStorage.getItem(profileKey(workspaceSlug))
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
  // Picking the default saves no id, so the pick follows the workspace
  // default if it changes.
  const select = (profileId: string) => {
    const isDefault = profiles.some(
      (profile) => profile.id === profileId && profile.isDefault
    )
    setPicked(isDefault ? null : profileId)
    try {
      if (isDefault) localStorage.removeItem(profileKey(workspaceSlug))
      else localStorage.setItem(profileKey(workspaceSlug), profileId)
    } catch {}
  }
  return {
    profiles,
    selected,
    select,
    // A start waits for the list: until then a saved pick can't apply.
    loading: isPending,
    failed: isError && !data,
    retry: () => void refetch(),
    // What the session start sends: nothing for the default, so the session
    // follows the workspace default if that changes.
    agentProfileId: selected && !selected.isDefault ? selected.id : undefined,
  }
}

export type SessionToolProfile = ReturnType<typeof useSessionToolProfile>

// On the New session view's repo row, before the environment.
export function ToolProfilePicker({
  profile,
}: {
  profile: SessionToolProfile
}) {
  const { profiles, selected, select } = profile
  if (profile.failed) {
    return (
      <button
        type="button"
        onClick={profile.retry}
        className="ml-auto inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
      >
        <HugeiconsIcon
          icon={Wrench01Icon}
          className="size-3.5 shrink-0"
          strokeWidth={2}
        />
        Tools didn't load · Retry
      </button>
    )
  }
  if (!selected) return null
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        title={`Tools: ${selected.name}`}
        className="ml-auto inline-flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground data-popup-open:bg-foreground/[0.04] data-popup-open:text-foreground"
      >
        <HugeiconsIcon
          icon={Wrench01Icon}
          className="size-3.5 shrink-0"
          strokeWidth={2}
        />
        <span className="max-w-40 truncate">{selected.name}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Tools</DropdownMenuLabel>
          {profiles.map((item) => (
            <DropdownMenuItem key={item.id} onClick={() => select(item.id)}>
              <span className="min-w-0 truncate">{item.name}</span>
              {/* The workspace default is named "Default" unless renamed. */}
              {item.isDefault && item.name.toLowerCase() !== "default" && (
                <span className="text-muted-foreground text-xs">Default</span>
              )}
              {item.id === selected.id && (
                // Wrapped: the menu item's own svg margins would override
                // ml-auto.
                <span className="ml-auto flex">
                  <HugeiconsIcon icon={Tick02Icon} className="size-4" />
                </span>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// In a session's heading: the profile picked for it. Sessions on the
// workspace default show nothing.
export function SessionToolProfileLabel({
  workspaceSlug,
  profileId,
}: {
  workspaceSlug: string
  profileId: string
}) {
  const { data } = useAgentProfiles(workspaceSlug)
  const name = data?.profiles.find((profile) => profile.id === profileId)?.name
  if (!name) return null
  return (
    <>
      <span aria-hidden="true">·</span>
      <span className="inline-flex items-center gap-1" title="Tool profile">
        <HugeiconsIcon
          icon={Wrench01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
        {name}
      </span>
    </>
  )
}
