import type { FaceRef } from "@repo/utils/faces"

export interface MentionCandidate {
  id: string
  label: string
  search?: string
  name?: string
  image?: string | null
  // The channel agent: drawn as its creature instead of an avatar.
  creature?: FaceRef
}
