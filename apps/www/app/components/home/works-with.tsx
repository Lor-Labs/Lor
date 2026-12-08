import { AttioLogo } from "@repo/ui/components/logos/attio"
import { BetterStackLogo } from "@repo/ui/components/logos/betterstack"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { PosthogLogo } from "@repo/ui/components/logos/posthog"
import {
  DiscordMark,
  LinearMark,
  NotionMark,
  SlackMark,
} from "@/app/components/home/marks"

const TOOLS = [
  { name: "GitHub", mark: <GitHubLogo className="size-4" /> },
  { name: "Linear", mark: <LinearMark className="size-4" /> },
  { name: "Attio", mark: <AttioLogo className="h-[15px] w-[18px]" /> },
  { name: "Better Stack", mark: <BetterStackLogo className="size-4" /> },
  { name: "PostHog", mark: <PosthogLogo className="size-4" /> },
  { name: "Notion", mark: <NotionMark className="size-4" /> },
  { name: "Slack", mark: <SlackMark className="size-[15px]" /> },
  { name: "Discord", mark: <DiscordMark className="size-[17px]" /> },
]

export function WorksWith() {
  return (
    <section aria-label="Integrations" className="px-5 pt-9 sm:px-8">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-5 border-[#1B1A18] border-b px-1 pb-[30px] xl:flex-row xl:items-center xl:justify-between">
        <p className="text-[#8F8B85] text-[14px] leading-[18px]">
          Works with the tools your team already runs on
        </p>
        <ul className="flex flex-wrap items-center gap-x-[22px] gap-y-3">
          {TOOLS.map(({ name, mark }) => (
            <li
              key={name}
              className="flex items-center gap-2 font-medium text-[#C9C5BE] text-[14px] leading-[18px]"
            >
              {mark}
              {name}
            </li>
          ))}
          <li className="font-mono text-[#8F8B85] text-[12.5px] leading-[18px]">
            + any MCP server
          </li>
        </ul>
      </div>
    </section>
  )
}
