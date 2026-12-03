import {
  POSTHOG_LOGO_PATH,
  POSTHOG_LOGO_VIEW_BOX,
} from "@repo/ui/lib/posthog-logo"

export function PosthogLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-label="PostHog"
      className={className}
      fill="currentColor"
      role="img"
      viewBox={POSTHOG_LOGO_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={POSTHOG_LOGO_PATH} />
    </svg>
  )
}
