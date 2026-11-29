import { Input } from "@repo/ui/components/input"
import { Label } from "@repo/ui/components/label"
import { Textarea } from "@repo/ui/components/textarea"
import { cn } from "@repo/ui/lib/utils"
import {
  AGENT_NAME_MAX,
  type CreatureId,
  colorCarried,
  creaturesOffered,
} from "@repo/utils/bestiary"
import { FACE_COLORS, FACES, faceRef } from "@repo/utils/faces"
import { AgentCreature } from "@/components/agent/agent-creature"
import {
  SettingsCard,
  SettingsSection,
} from "@/components/workspace/settings-group"
import { agentCreatureId, type WorkspaceAgent } from "@/hooks/use-agents"
import type { AgentChanges } from "@/lib/agent-api"

// An agent's profile (reference/agents-and-chats.md): its name, role, face
// and brief. They are the agent's own, so a change shows in every channel
// it is in.

export type AgentDraft = {
  name: string
  creature: CreatureId
  // The colour it wears; null is the creature's own.
  color: string | null
  role: string
  brief: string
}

export function agentDraftOf(agent: WorkspaceAgent): AgentDraft {
  return {
    name: agent.name,
    creature: agentCreatureId(agent),
    color: agent.color ?? null,
    role: agent.role ?? "",
    brief: agent.brief ?? "",
  }
}

// Only what the draft changes, so a stale draft never overwrites a field
// someone else saved meanwhile. Null when nothing changed.
export function agentChanges(
  draft: AgentDraft,
  agent: WorkspaceAgent
): AgentChanges | null {
  const name = draft.name.trim()
  const changes: AgentChanges = {
    ...(name && name !== agent.name ? { name } : {}),
    ...(draft.creature !== agent.creature ? { creature: draft.creature } : {}),
    ...(draft.color !== (agent.color ?? null) ? { color: draft.color } : {}),
    ...(draft.role.trim() !== (agent.role ?? "")
      ? { role: draft.role.trim() || null }
      : {}),
    ...(draft.brief.trim() !== (agent.brief ?? "")
      ? { brief: draft.brief.trim() || null }
      : {}),
  }
  return Object.keys(changes).length > 0 ? changes : null
}

export function AgentProfileFields({
  draft,
  onChange,
  disabled = false,
  briefDisabled = disabled,
  saved,
  idPrefix,
}: {
  draft: AgentDraft
  onChange: (draft: AgentDraft) => void
  disabled?: boolean
  // The brief takes channel:update; a name and a face, also their maker.
  briefDisabled?: boolean
  // The face the agent has saved: listed even when it is no longer offered.
  saved?: CreatureId
  idPrefix: string
}) {
  const shownName = draft.name.trim() || "it"
  const faces = creaturesOffered(saved)
  // A creature comes in its own colour; the palette recolours it. Its own
  // colour leads the row when the palette doesn't hold it (the owl's brown).
  const own = FACES[draft.creature].color
  const colors = FACE_COLORS.some((item) => item.color === own)
    ? FACE_COLORS
    : [{ label: "Its own", color: own }, ...FACE_COLORS]
  const worn = draft.color ?? own
  return (
    <>
      <SettingsCard className="grid gap-4 space-y-0 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-name`}>Name</Label>
          <Input
            id={`${idPrefix}-name`}
            value={draft.name}
            disabled={disabled}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
            maxLength={AGENT_NAME_MAX}
            className="bg-background"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-role`}>Role</Label>
          <Input
            id={`${idPrefix}-role`}
            value={draft.role}
            disabled={disabled}
            onChange={(e) => onChange({ ...draft, role: e.target.value })}
            maxLength={40}
            placeholder="Eng, Support, GTM"
            className="bg-background"
          />
        </div>
      </SettingsCard>

      <SettingsSection title="Face">
        <fieldset
          disabled={disabled}
          className={cn(
            "grid gap-1 rounded-xl bg-muted p-2 dark:bg-muted/60",
            faces.length > 4 ? "grid-cols-5" : "grid-cols-4"
          )}
        >
          <legend className="sr-only">Face</legend>
          {faces.map((creature) => {
            const picked = draft.creature === creature.id
            // Colour is picked apart from the face, so it follows a change.
            const color = colorCarried(draft.creature, draft.color, creature.id)
            return (
              <button
                key={creature.id}
                type="button"
                aria-label={creature.label}
                aria-pressed={picked}
                onClick={() => {
                  if (!picked) {
                    onChange({ ...draft, creature: creature.id, color })
                  }
                }}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-1 rounded-lg px-1 pt-2.5 pb-1.5 text-[11px] outline-none transition-[background-color,color,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.96] disabled:cursor-default disabled:active:scale-100",
                  picked
                    ? "bg-background text-foreground shadow-xs dark:bg-foreground/10"
                    : "text-muted-foreground enabled:hover:bg-background/60 enabled:hover:text-foreground dark:enabled:hover:bg-foreground/5"
                )}
              >
                <AgentCreature
                  creature={faceRef(creature.id, picked ? draft.color : color)}
                  size={40}
                  still
                />
                <span className="truncate">{creature.label}</span>
              </button>
            )
          })}
        </fieldset>
        <fieldset
          disabled={disabled}
          className="flex flex-wrap items-center gap-2 px-4 pt-1"
        >
          <legend className="sr-only">Colour</legend>
          {colors.map((item) => {
            const picked = worn === item.color
            return (
              <button
                key={item.color}
                type="button"
                aria-label={item.label}
                title={item.label}
                aria-pressed={picked}
                onClick={() =>
                  onChange({
                    ...draft,
                    color: item.color === own ? null : item.color,
                  })
                }
                style={{ backgroundColor: item.color }}
                className={cn(
                  "size-6 cursor-pointer rounded-full outline-none ring-offset-2 ring-offset-background transition-[box-shadow,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.92] disabled:cursor-default disabled:active:scale-100",
                  // A pale swatch needs an edge on a light page.
                  "shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)] dark:shadow-none",
                  picked && "ring-2 ring-foreground/70"
                )}
              />
            )
          })}
        </fieldset>
      </SettingsSection>

      <SettingsSection
        title="Brief"
        caption={`Everyone in the workspace can read ${shownName}'s brief. Instructions for one chat go in that chat's settings.`}
      >
        <Textarea
          id={`${idPrefix}-brief`}
          aria-label="Brief"
          value={draft.brief}
          disabled={briefDisabled}
          onChange={(e) => onChange({ ...draft, brief: e.target.value })}
          maxLength={4000}
          rows={5}
          placeholder={`What ${shownName} should know and do, wherever it is. “Watch deploys and tell us in two lines when one fails. Zoe owns the pipeline.”`}
        />
      </SettingsSection>
    </>
  )
}
