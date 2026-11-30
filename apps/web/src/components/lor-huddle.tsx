import { cn } from "@repo/ui/lib/utils"

// The huddle of three from the logo (brand/huddle.svg), for decoration that
// stands for Lor the product: Lor credits, a button's brand icon. Wherever
// the app shows one agent talking or being talked to (an avatar, the "To
// Lor" pill, onboarding's chats), it stays the single guy, lor-mark.svg
// (Jacob, 11-30).
export function LorHuddle({ className }: { className?: string }) {
  return (
    <img
      src="/lor-huddle.svg"
      alt=""
      className={cn("shrink-0 object-contain", className)}
    />
  )
}
