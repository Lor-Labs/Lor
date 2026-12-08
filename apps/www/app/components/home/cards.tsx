import { Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { AttioLogo } from "@repo/ui/components/logos/attio"
import { BetterStackLogo } from "@repo/ui/components/logos/betterstack"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { PosthogLogo } from "@repo/ui/components/logos/posthog"
import { SlackLogo } from "@repo/ui/components/logos/slack"
import type { ActId } from "@repo/utils/face-motion"
import Image from "next/image"
import type { ReactNode } from "react"
import { Card, CardRow } from "@/app/components/home/blocks"
import {
  type Agent,
  BOLT,
  ENG_BOT,
  RUNE,
  stillSrc,
  VESPER,
} from "@/app/components/home/cast"
import { AppTag, DiscordBotAvatar } from "@/app/components/home/hero"
import { LiveFace } from "@/app/components/home/live-face"
import {
  ClaudeMark,
  DiscordMark,
  LinearMark,
  NotionMark,
  SlackMark,
} from "@/app/components/home/marks"
import {
  AgentPill,
  CheckCircleIcon,
  Initials,
  PullRequestIcon,
} from "@/app/components/home/parts"
import { Stage } from "@/app/components/home/stage"

const MONO = "font-mono"
const TOOL = "size-3.5"

export function TeammatesAndCoding() {
  return (
    <CardRow id="agents">
      <Card
        title="Teammates with a role, tools, and an inbox."
        body="Set up a few agents, one per job. Each has its own brief, its own tools and its own queue of what is waiting for it."
      >
        <ul className="grid gap-3 sm:grid-cols-2">
          <Teammate
            agent={RUNE}
            kind="dev"
            inbox="1 in inbox"
            job="Fixes bugs on a branch and opens the pull request."
            tools={[
              <GitHubLogo key="github" className={TOOL} />,
              <LinearMark key="linear" className={TOOL} />,
              <ClaudeMark key="claude" className={`${TOOL} text-[#D97757]`} />,
            ]}
          />
          <Teammate
            agent={VESPER}
            kind="sales"
            inbox="2 in inbox"
            job="Works inbound leads and keeps the CRM current."
            tools={[
              <AttioLogo key="attio" className="h-[13px] w-4" />,
              <NotionMark key="notion" className={TOOL} />,
              <PosthogLogo key="posthog" className={TOOL} />,
            ]}
          />
          <Teammate
            agent={ENG_BOT}
            kind="on-call"
            inbox="3 in inbox"
            job="Watches the alerts and sorts new errors overnight."
            tools={[
              <BetterStackLogo key="betterstack" className={TOOL} />,
              <GitHubLogo key="github" className={TOOL} />,
              <PosthogLogo key="posthog" className={TOOL} />,
            ]}
          />
          <Teammate
            agent={BOLT}
            kind="support"
            act="needs"
            job="Answers customers in Slack and Discord."
            tools={[
              <SlackMark key="slack" className="size-[13px]" />,
              <DiscordMark key="discord" className="size-[15px]" />,
              <NotionMark key="notion" className={TOOL} />,
            ]}
          />
        </ul>
      </Card>
      <Card
        id="coding"
        delay={80}
        title="Agents that run coding agents."
        body="When the job is code, an agent starts Claude Code or Codex on a branch in its own dev box, checks the result and opens the pull request."
      >
        <Stage width={542} height={306} min={0.5}>
          <CodingTerminals />
        </Stage>
      </Card>
    </CardRow>
  )
}

function Teammate({
  agent,
  kind,
  job,
  tools,
  inbox,
  act = "idle",
}: {
  agent: Agent
  kind: string
  job: string
  tools: ReactNode[]
  inbox?: string
  act?: ActId
}) {
  return (
    <li className="flex flex-col gap-3 rounded-[14px] border border-[#211F1D] bg-[#131211] p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div
            className="flex size-[46px] items-center justify-center rounded-xl"
            style={{ backgroundColor: `${agent.color}29` }}
          >
            <LiveFace agent={agent} act={act} size={38} />
          </div>
          <div className="flex flex-col">
            <span className="font-semibold text-[#F2F0EC] text-[15.5px] leading-5 tracking-[-0.01em]">
              {agent.name}
            </span>
            <span
              className={`${MONO} text-[#8F8B85] text-[11px] leading-[15px]`}
            >
              {kind}
            </span>
          </div>
        </div>
        {inbox ? (
          <span className="flex h-[22px] items-center whitespace-nowrap rounded-full border border-[#2A2826] bg-[#1C1B19] px-2 text-[#C9C5BE] text-[11px]">
            {inbox}
          </span>
        ) : (
          <span className="flex h-[22px] items-center whitespace-nowrap rounded-full border border-[#FFB020]/32 bg-[#FFB020]/12 px-2 text-[#FFCB6B] text-[11px]">
            Needs you
          </span>
        )}
      </div>
      <p className="text-[#A19D96] text-[12.5px] leading-[18px]">{job}</p>
      <div className="flex items-center gap-[11px] text-[#C9C5BE]">{tools}</div>
    </li>
  )
}

function TerminalLine({
  children,
  className = "",
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={`${MONO} whitespace-pre px-3.5 text-[11.5px] leading-[19px] ${className}`}
    >
      {children}
    </div>
  )
}

function CodingTerminals() {
  return (
    <div className="relative h-[306px] w-[542px]">
      <div className="absolute top-0 left-[86px] flex h-[200px] w-[456px] flex-col overflow-hidden rounded-[10px] bg-[#101012] shadow-[0_0_0_1px_rgba(255,255,255,0.07)]">
        <div className="flex h-[30px] items-center gap-1.5 bg-[#17171A] px-3">
          <span className="size-[9px] rounded-full bg-[#3A3A3F]" />
          <span className="size-[9px] rounded-full bg-[#3A3A3F]" />
          <span className="size-[9px] rounded-full bg-[#3A3A3F]" />
          <span className={`${MONO} pl-2 text-[#77747F] text-[11px]`}>
            codex · lor/discount-model
          </span>
        </div>
      </div>
      <div className="absolute top-9 left-0 flex w-[500px] flex-col overflow-hidden rounded-[10px] bg-[#0C0C0E] shadow-[0_22px_50px_rgba(0,0,0,0.6),0_0_0_1px_rgba(255,255,255,0.1)]">
        <div className="flex h-[30px] items-center gap-1.5 bg-[#1B1B1F] px-3">
          <span className="size-[9px] rounded-full bg-[#FF5F57]" />
          <span className="size-[9px] rounded-full bg-[#FEBC2E]" />
          <span className="size-[9px] rounded-full bg-[#28C840]" />
          <span className={`${MONO} pl-2 text-[#A8A8B0] text-[11px]`}>
            claude · lor/checkout-null-discount
          </span>
        </div>
        <div className="flex flex-col pt-3 pb-3.5">
          <TerminalLine className="text-[#E8E6E1]">
            <ClaudeMark className="inline size-[11px] align-[-1px] text-[#D97757]" />{" "}
            Claude Code{"  "}
            <span className="text-[#77747F]">kestrel/api</span>
          </TerminalLine>
          <TerminalLine className="text-[#C9C5BE]">
            <span className="text-[#77747F]">&gt;</span> Guard against a missing
            discount amount
          </TerminalLine>
          <TerminalLine className="pt-1.5 text-[#E8E6E1]">
            <span className="text-[#3DBE7A]">●</span> Update(checkout/total.ts)
          </TerminalLine>
          <TerminalLine className="bg-[#F85149]/15 text-[#FFA198]">
            {"  42 -  const off = discount.amount * rate"}
          </TerminalLine>
          <TerminalLine className="bg-[#3FB950]/15 text-[#7EE2A0]">
            {"  42 +  const off = (discount.amount ?? 0) * rate"}
          </TerminalLine>
          <TerminalLine className="pt-1.5 text-[#E8E6E1]">
            <span className="text-[#3DBE7A]">●</span> Bash(pnpm check-types)
          </TerminalLine>
          <TerminalLine className="text-[#77747F]">
            {"  └  No errors"}
          </TerminalLine>
        </div>
      </div>
      <AgentPill agent={RUNE} className="absolute top-5 left-[352px] h-[30px]">
        Started by Rune
      </AgentPill>
      <div className="absolute top-[204px] left-[150px] flex w-[392px] flex-col gap-[9px] rounded-xl bg-white px-4 py-3.5 shadow-[0_22px_50px_rgba(0,0,0,0.6),0_0_0_1px_rgba(13,17,23,0.1)]">
        <div className="flex items-start gap-[9px]">
          <PullRequestIcon className="mt-0.5 size-4 shrink-0 text-[#1A7F37]" />
          <p className="font-semibold text-[#1F2328] text-[14px] leading-[19px] tracking-[-0.01em]">
            Guard against a missing discount amount{" "}
            <span className="font-normal text-[#59636E]">#481</span>
          </p>
        </div>
        <div className="flex items-center gap-2.5 pl-[25px] text-[12px]">
          <span className="flex items-center gap-[5px] text-[#59636E]">
            <CheckCircleIcon className="size-[13px] text-[#1A7F37]" />
            Checks passed
          </span>
          <span
            className={`${MONO} font-semibold text-[#1A7F37] text-[11.5px]`}
          >
            +18
          </span>
          <span
            className={`${MONO} font-semibold text-[#CF222E] text-[11.5px]`}
          >
            −3
          </span>
          <span className="text-[#59636E]">Ready for review</span>
        </div>
      </div>
    </div>
  )
}

export function ComputerAndChats() {
  return (
    <CardRow>
      <Card
        title="A real computer, for the work with no API."
        body="Each agent has a Linux desktop with Chrome and a terminal. Watch it live, or take control to sign it in. It sleeps when idle and keeps its files and logins."
      >
        <Stage width={542} height={318} min={0.5}>
          <AgentComputer />
        </Stage>
      </Card>
      <Card
        delay={80}
        title="Already in Slack or Discord? So are they."
        body="Add an agent to a Slack or Discord channel. It is the same agent there, with the same memory and tools, and it knows what the others are doing."
      >
        <Stage width={542} height={344} min={0.5}>
          <ChatApps />
        </Stage>
      </Card>
    </CardRow>
  )
}

function Invoice({
  month,
  amount,
  picked = false,
}: {
  month: string
  amount: string
  picked?: boolean
}) {
  return (
    <div
      className={`flex items-center justify-between rounded-[7px] border text-[#17181A] text-[10.5px] leading-[14px] ${picked ? "border-[#C7D2FE] bg-[#EEF2FF] py-1.5 pr-2 pl-2.5 font-medium" : "border-[#E6E7EA] px-2.5 py-[7px]"}`}
    >
      {month}
      <span className="flex items-center gap-3 font-normal">
        {amount}
        {picked ? (
          <span className="flex h-5 items-center rounded-md bg-[#17181A] px-[9px] font-medium text-[10px] text-white">
            Download
          </span>
        ) : (
          <span className="px-[9px] font-medium text-[#4F46E5] text-[10px]">
            Download
          </span>
        )}
      </span>
    </div>
  )
}

function AgentComputer() {
  return (
    <div className="flex w-[542px] flex-col items-center">
      <div className="relative h-[268px] w-[476px] overflow-hidden rounded-[11px] bg-[#0B1026] shadow-[0_0_0_4px_#222120]">
        <Image
          src="/computer-wallpaper.jpg"
          alt=""
          fill
          sizes="476px"
          className="object-cover"
        />
        <div className="absolute top-5 left-[92px] flex h-[216px] w-[360px] flex-col overflow-hidden rounded-lg bg-white shadow-[0_18px_44px_rgba(6,10,30,0.5)]">
          <div className="flex h-[26px] items-center gap-[5px] bg-[#1E1F22] px-2.5">
            <span className="size-2 rounded-full bg-[#FF5F57]" />
            <span className="size-2 rounded-full bg-[#FEBC2E]" />
            <span className="size-2 rounded-full bg-[#28C840]" />
            <span className="flex h-4 items-center rounded-[5px] bg-[#B9A2FF] px-1.5 font-semibold text-[#1E1F22] text-[9.5px]">
              support
            </span>
            <span className="pl-1 text-[#E8EAED] text-[10px]">
              Invoices · Northwind
            </span>
          </div>
          <div className="flex flex-col gap-2 px-4 py-3.5">
            <div className="flex items-baseline justify-between">
              <span className="font-semibold text-[#17181A] text-[14px]">
                Invoices
              </span>
              <span className="text-[#6B7280] text-[10px]">
                Kestrel billing admin
              </span>
            </div>
            <Invoice month="November 2026" amount="$1,240.00" picked />
            <Invoice month="October 2026" amount="$1,240.00" />
            <Invoice month="September 2026" amount="$1,180.00" />
          </div>
        </div>
        <div
          className={`${MONO} absolute top-[150px] left-4 flex w-[226px] flex-col gap-[3px] rounded-lg bg-[#0E0E10] px-[11px] py-2.5 text-[9.5px] leading-[14px] shadow-[0_14px_36px_rgba(0,0,0,0.6),0_0_0_1px_rgba(255,255,255,0.1)]`}
        >
          <span className="text-[#E4E4E8]">
            <HugeiconsIcon
              icon={Tick02Icon}
              size={10}
              strokeWidth={2.5}
              className="inline align-[-1px] text-[#7FD1B9]"
            />{" "}
            invoice-2026-11.pdf
          </span>
          <span className="text-[#A8A8B0]">184 KB, saved to ~/invoices</span>
          <span className="text-[#A8A8B0]">Attached to the reply</span>
          <span className="text-[#E4E4E8]">Sent to mira@northwind.co</span>
        </div>
      </div>
      <div className="flex items-start justify-center pt-1">
        <TabCorner side="left" />
        <div className="flex h-[42px] items-center gap-3 rounded-b-[17px] bg-[#222120] pr-2 pb-[3px] pl-3.5">
          <span className="font-medium text-[#ECEBE9] text-[12.5px]">
            Bolt is driving
          </span>
          <span className="flex h-[27px] items-center rounded-[14px] bg-[#ECEBE9] px-3 font-semibold text-[#0A0909] text-[12.5px]">
            Take control
          </span>
        </div>
        <TabCorner side="right" />
      </div>
    </div>
  )
}

// The inward curve where the tab under the screen meets its frame.
function TabCorner({ side }: { side: "left" | "right" }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" className="size-3.5 shrink-0">
      <path
        d={
          side === "left"
            ? "M0 0 H18 V18 A18 18 0 0 0 0 0 Z"
            : "M18 0 H0 V18 A18 18 0 0 1 18 0 Z"
        }
        fill="#222120"
      />
    </svg>
  )
}

function ChatApps() {
  return (
    <div className="relative h-[344px] w-[542px]">
      <div className="absolute top-0 left-0 flex w-[484px] flex-col gap-4 rounded-xl bg-[#313338] p-[18px]">
        <span className={`${MONO} text-[#949BA4] text-[11.5px]`}># help</span>
        <div className="flex gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#3BA55D] font-semibold text-[13px] text-white">
            m
          </div>
          <div className="flex flex-col gap-[3px]">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#F2F3F5] text-[14px] leading-[18px]">
                mira
              </span>
              <span className="text-[#949BA4] text-[11.5px]">
                Today at 14:07
              </span>
            </div>
            <p className="text-[#DBDEE1] text-[14px] leading-[21px]">
              can I add a seat in the middle of a billing cycle?
            </p>
          </div>
        </div>
        <div className="flex gap-3">
          <DiscordBotAvatar src={stillSrc(BOLT, -1)} />
          <div className="flex flex-col gap-[3px]">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#F2F3F5] text-[14px] leading-[18px]">
                Bolt
              </span>
              <AppTag />
              <span className="text-[#949BA4] text-[11.5px]">
                Today at 14:07
              </span>
            </div>
            <p className="text-[#DBDEE1] text-[14px] leading-[21px]">
              Yes. Settings, Billing, Seats. You only pay for the days left in
              the cycle.
            </p>
          </div>
        </div>
      </div>
      <div className="absolute top-[170px] left-[58px] flex w-[484px] flex-col gap-3 rounded-xl bg-white px-[18px] py-4 shadow-[0_22px_50px_rgba(0,0,0,0.55),0_0_0_1px_rgba(13,17,23,0.1)]">
        <div className="flex items-center gap-2">
          <SlackLogo className="size-3.5" />
          <span className="font-bold text-[#1D1C1D] text-[13.5px]">
            # sales
          </span>
        </div>
        <div className="flex gap-2.5">
          <Initials initials="DR" color="#2E7D5B" size={36} square />
          <div className="flex flex-col">
            <div className="flex items-baseline gap-2">
              <span className="font-bold text-[#1D1C1D] text-[14.5px] leading-[18px]">
                Dana Reyes
              </span>
              <span className="text-[#616061] text-[11.5px]">2:14 PM</span>
            </div>
            <p className="text-[#1D1C1D] text-[14.5px] leading-[21px]">
              <span className="text-[#1264A3]">@Vesper</span> who signed up from
              Northwind?
            </p>
          </div>
        </div>
        <div className="flex gap-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-[7px] bg-[#E3F5F2]">
            {/* biome-ignore lint/performance/noImgElement: an inline SVG data URI */}
            <img src={stillSrc(VESPER, -3)} alt="" width={26} height={26} />
          </div>
          <div className="flex flex-col">
            <div className="flex items-center gap-[7px]">
              <span className="font-bold text-[#1D1C1D] text-[14.5px] leading-[18px]">
                Vesper
              </span>
              <span className="flex h-[15px] items-center rounded-[3px] bg-[#E8E8E8] px-1 font-bold text-[#616061] text-[9.5px]">
                APP
              </span>
              <span className="text-[#616061] text-[11.5px]">2:14 PM</span>
            </div>
            <p className="text-[#1D1C1D] text-[14.5px] leading-[21px]">
              Priya Shah, Head of Ops. 40 seats on the trial, and active every
              day this week.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
