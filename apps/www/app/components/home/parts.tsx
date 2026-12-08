import type { ReactNode } from "react"
import type { Agent } from "@/app/components/home/cast"
import { LiveFace } from "@/app/components/home/live-face"

// GitHub's own octicons, so its windows look like GitHub.
export function PullRequestIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="currentColor"
      className={className}
    >
      <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
    </svg>
  )
}

export function CheckCircleIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="currentColor"
      className={className}
    >
      <path d="M8 16A8 8 0 1 1 8 0a8 8 0 0 1 0 16Zm3.78-9.72a.751.751 0 0 0-.018-1.042.751.751 0 0 0-1.042-.018L6.75 9.19 5.28 7.72a.751.751 0 0 0-1.042.018.751.751 0 0 0-.018 1.042l2 2a.75.75 0 0 0 1.06 0Z" />
    </svg>
  )
}

// The dark tag that says which agent a thing woke or started.
export function AgentPill({
  agent,
  children,
  greet = false,
  className = "",
}: {
  agent: Agent
  children: ReactNode
  greet?: boolean
  className?: string
}) {
  return (
    <div
      className={`flex h-7 items-center gap-[7px] rounded-full bg-[#222120] pr-3 pl-[7px] shadow-[0_8px_18px_rgba(0,0,0,0.45),0_0_0_1px_rgba(255,255,255,0.07)] ${className}`}
    >
      <LiveFace agent={agent} size={22} greet={greet ? "wakes" : null} />
      <span className="font-medium text-[#ECEBE9] text-[12.5px] leading-4">
        {children}
      </span>
    </div>
  )
}

// A person's avatar: initials on their colour.
export function Initials({
  initials,
  color,
  size = 32,
  square = false,
  className = "",
}: {
  initials: string
  color: string
  size?: number
  square?: boolean
  className?: string
}) {
  return (
    <div
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center font-semibold text-white ${square ? "rounded-[7px]" : "rounded-full"} ${className}`}
      style={{
        width: size,
        height: size,
        backgroundColor: color,
        fontSize: size >= 36 ? 13 : 11.5,
      }}
    >
      {initials}
    </div>
  )
}

// A message bubble in Lor's chat.
export function Bubble({
  children,
  tone = "agent",
  className = "",
}: {
  children: ReactNode
  tone?: "agent" | "person"
  className?: string
}) {
  return (
    <div
      className={`rounded-2xl px-3.5 py-2.5 text-[#F2F0EC] text-[14px] leading-[21px] ${tone === "person" ? "bg-[#2A2826]" : "bg-[#1C1B19]"} ${className}`}
    >
      {children}
    </div>
  )
}
