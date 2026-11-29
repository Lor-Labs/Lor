import {
  RAILWAY_LOGO_PATH,
  RAILWAY_LOGO_VIEW_BOX,
} from "@repo/ui/lib/railway-logo"

export function RailwayLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-label="Railway"
      className={className}
      fill="currentColor"
      role="img"
      viewBox={RAILWAY_LOGO_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={RAILWAY_LOGO_PATH} />
    </svg>
  )
}
