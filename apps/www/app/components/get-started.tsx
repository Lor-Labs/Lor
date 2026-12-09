import { ArrowRight02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import Link from "next/link"
import { WaitlistForm } from "@/app/components/waitlist-form"
import {
  BUTTON_ARROW,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
} from "@/app/lib/buttons"
import { CTA, SIGNUP_OPEN, WAITLIST_NOTE } from "@/app/lib/signup"

// The site's main button: sign up when self-signup is open, else the waitlist.
export function PrimaryLink({
  href = CTA.href,
  children = CTA.label,
  className = "",
}: {
  href?: string
  children?: string
  className?: string
}) {
  return (
    <Link href={href} className={`h-11 ${PRIMARY_BUTTON} ${className}`}>
      {children}
      <HugeiconsIcon
        icon={ArrowRight02Icon}
        size={15}
        strokeWidth={2}
        className={BUTTON_ARROW}
      />
    </Link>
  )
}

// Call to action under the hero and at the end of a page. It never states
// the price: that is in the pricing section, a scroll or a click away.
export function GetStarted({
  align = "start",
}: {
  align?: "start" | "center"
}) {
  const centered = align === "center"
  if (!SIGNUP_OPEN) {
    return (
      <div className={centered ? "flex w-full flex-col items-center" : ""}>
        <WaitlistForm align={align} />
        <p
          className={`-mt-1 text-[#8F8B85] text-[13px] leading-4 ${centered ? "" : "px-5"}`}
        >
          {WAITLIST_NOTE}
        </p>
      </div>
    )
  }
  return (
    <div
      className={`flex flex-wrap items-center gap-2.5 ${centered ? "justify-center" : ""}`}
    >
      <PrimaryLink />
      <Link href="/#pricing" className={`h-11 ${SECONDARY_BUTTON}`}>
        See pricing
      </Link>
    </div>
  )
}
