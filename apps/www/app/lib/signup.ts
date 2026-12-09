import { features } from "@repo/utils/features"
import { SIGNUP_URL } from "@/app/lib/urls"

// The site follows the server's signup gate (packages/utils features.ts):
// while self-signup is off, every call to action is the waitlist.
export const SIGNUP_OPEN = features.selfSignups

export const CTA = SIGNUP_OPEN
  ? { label: "Get started", href: SIGNUP_URL }
  : { label: "Join the waitlist", href: "/#early-access" }

export const WAITLIST_NOTE = "Private beta. Teams are invited in order."

// Appended to the meta descriptions, and the share image's small line.
export const META_SUFFIX = SIGNUP_OPEN
  ? ""
  : " Join the waitlist for the private beta."
export const SHARE_LINE = SIGNUP_OPEN
  ? "Start at lor.chat."
  : "Private beta. Join the waitlist at lor.chat."

// Markdown, for answers on the compare and guide pages.
export const HOW_TO_TRY = SIGNUP_OPEN
  ? `[Sign up](${SIGNUP_URL}), connect a tool and give your first agent a job.`
  : "Lor is in private beta. [Join the waitlist](/#early-access) and we'll email you when your team's invite is ready."
