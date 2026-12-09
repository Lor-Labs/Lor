import Link from "next/link"
import { Suspense } from "react"
import { GitHubStarLink, GitHubStars } from "@/app/components/github-stars"
import { LorHuddle } from "@/app/components/lor-mark"
import { CTA } from "@/app/lib/signup"
import { LOGIN_URL } from "@/app/lib/urls"

const NAV = [
  { href: "/#agents", label: "Agents" },
  { href: "/#always-on", label: "Always on" },
  { href: "/#coding", label: "Coding" },
  { href: "/#control", label: "Control" },
  { href: "/#pricing", label: "Pricing" },
]

const NAV_LINK =
  "min-h-11 items-center text-[#B5B1AA] text-sm transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-agent focus-visible:outline-offset-4"

export function SiteHeader() {
  return (
    <header className="absolute inset-x-0 top-0 z-50 px-5 sm:px-8">
      <a
        href="#main-content"
        className="sr-only rounded bg-foreground p-3 text-background focus:not-sr-only focus:absolute focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <div className="mx-auto flex h-[72px] max-w-[1240px] items-center justify-between gap-4">
        <Link
          href="/"
          aria-label="Lor home"
          className="flex min-h-11 items-center gap-2.5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-agent"
        >
          <LorHuddle className="w-[34px]" />
          <span className="hidden font-semibold text-[20px] tracking-[-0.03em] sm:inline">
            Lor
          </span>
        </Link>
        <nav
          aria-label="Main navigation"
          className="flex items-center gap-2 sm:gap-4 lg:gap-7"
        >
          {NAV.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className={`hidden lg:inline-flex ${NAV_LINK}`}
            >
              {label}
            </Link>
          ))}
          <Suspense fallback={<GitHubStarLink />}>
            <GitHubStars />
          </Suspense>
          <a href={LOGIN_URL} className={`hidden sm:inline-flex ${NAV_LINK}`}>
            Sign in
          </a>
          <Link
            href={CTA.href}
            className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full bg-foreground px-4 text-[13px] font-medium text-background transition-colors hover:bg-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-agent sm:px-5"
          >
            {CTA.label}
          </Link>
        </nav>
      </div>
    </header>
  )
}
