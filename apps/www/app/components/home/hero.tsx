import {
  ArrowUp02Icon,
  PlusSignIcon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { GitHubLogo } from "@repo/ui/components/logos/github"
import { BOLT, RUNE, stillSrc } from "@/app/components/home/cast"
import { LiveFace } from "@/app/components/home/live-face"
import { DiscordMark } from "@/app/components/home/marks"
import {
  Bubble,
  CheckCircleIcon,
  PullRequestIcon,
} from "@/app/components/home/parts"
import { PaintedStage } from "@/app/components/home/stage"
import { WaitlistForm } from "@/app/components/waitlist-form"

const MONO = "font-mono"

export function Hero() {
  return (
    <section className="relative px-5 pt-[124px] sm:px-8 md:pt-[140px]">
      <div className="mx-auto max-w-[1240px]">
        <div className="flex flex-col gap-8 xl:flex-row xl:items-end xl:justify-between xl:gap-10">
          <h1 className="text-balance font-medium text-[#F2F0EC] text-[clamp(3rem,6.7vw,6rem)] leading-[1.02] tracking-[-0.055em] xl:shrink-0">
            AI teammates
            <span className="block text-[#F2F0EC]/45">
              for your whole team.
            </span>
          </h1>
          <div
            id="early-access"
            className="flex w-full max-w-[440px] scroll-mt-24 flex-col gap-5 xl:max-w-[392px] xl:pb-2"
          >
            <p className="text-pretty text-[#B4B0A9] text-[16px] leading-[26px]">
              Always-on agents that answer customers, keep your CRM current,
              watch your alerts, ship fixes on a branch, and remember
              everything. With your team in control.
            </p>
            <div>
              <WaitlistForm />
              <p className="-mt-1 px-5 text-[#8F8B85] text-[13px] leading-4">
                Private beta. Teams are invited in order.
              </p>
            </div>
          </div>
        </div>
        <div className="-mx-5 mt-10 sm:mx-0 md:mt-14">
          <PaintedStage
            width={1240}
            height={700}
            min={0.6}
            className="sm:rounded-[24px]"
            painting={{
              // Cropped right of the travellers on the cliff.
              width: 1900,
              height: 1069,
              left: -660,
              top: -110,
              priority: true,
              wash: "linear-gradient(180deg, rgba(9,10,28,0.1) 0%, rgba(9,10,28,0) 45%, rgba(9,10,28,0.22) 100%)",
            }}
          >
            <DiscordHelp />
            <SupportChat />
            <PullRequestWindow />
          </PaintedStage>
        </div>
      </div>
    </section>
  )
}

function DiscordHelp() {
  return (
    <div className="absolute top-[104px] left-[44px] flex w-[316px] flex-col gap-3.5 rounded-xl bg-[#313338] pt-[15px] pr-[60px] pb-[18px] pl-4 shadow-[0_24px_60px_rgba(5,7,28,0.55),0_0_0_1px_rgba(255,255,255,0.08)]">
      <div className="flex items-center gap-2">
        <DiscordMark className="size-[17px] text-[#B5BAC1]" />
        <span className="font-semibold text-[#F2F3F5] text-[13px] leading-4">
          # help
        </span>
        <span className="text-[#949BA4] text-[12px] leading-4">Kestrel</span>
      </div>
      <DiscordMessage
        avatar={
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#5865F2] font-semibold text-[13px] text-white">
            k
          </div>
        }
        name="kai"
        time="10:21"
      >
        is checkout down? my promo code throws an error
      </DiscordMessage>
      <DiscordMessage
        avatar={<DiscordBotAvatar src={stillSrc(BOLT, -1)} />}
        name="Bolt"
        bot
        time="10:22"
      >
        I can reproduce it. The team is on it now.
      </DiscordMessage>
    </div>
  )
}

function DiscordMessage({
  avatar,
  name,
  bot = false,
  time,
  children,
}: {
  avatar: React.ReactNode
  name: string
  bot?: boolean
  time: string
  children: React.ReactNode
}) {
  return (
    <div className="flex gap-2.5">
      {avatar}
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-[7px]">
          <span className="font-semibold text-[#F2F3F5] text-[13.5px] leading-[18px]">
            {name}
          </span>
          {bot ? <AppTag /> : null}
          <span className="text-[#949BA4] text-[11px] leading-[14px]">
            {time}
          </span>
        </div>
        <p className="text-[#DBDEE1] text-[13.5px] leading-[19px]">
          {children}
        </p>
      </div>
    </div>
  )
}

export function DiscordBotAvatar({ src }: { src: string }) {
  return (
    <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#1E1F22]">
      {/* biome-ignore lint/performance/noImgElement: an inline SVG data URI */}
      <img src={src} alt="" width={26} height={26} />
    </div>
  )
}

export function AppTag() {
  return (
    <span className="flex h-[15px] items-center rounded bg-[#5865F2] px-[5px] font-semibold text-[9.5px] text-white leading-3">
      APP
    </span>
  )
}

function EventChip({
  children,
  time,
}: {
  children: React.ReactNode
  time: string
}) {
  return (
    <div className="flex h-7 items-center gap-[7px] self-center rounded-full border border-[#232120] pr-3 pl-2">
      {children}
      <span className={`${MONO} text-[#6E6A64] text-[11px] leading-[14px]`}>
        {time}
      </span>
    </div>
  )
}

function SupportChat() {
  return (
    <div className="absolute top-[60px] left-[316px] flex h-[580px] w-[640px] flex-col overflow-hidden rounded-[14px] bg-[#0F0E0D] shadow-[0_36px_90px_rgba(5,7,28,0.6),0_0_0_1px_rgba(255,255,255,0.09)]">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-[#1B1A18] border-b px-[22px]">
        <div className="flex items-center">
          <LiveFace agent={BOLT} size={26} />
          <LiveFace agent={RUNE} size={26} />
        </div>
        <span className="font-semibold text-[#F2F0EC] text-[14px] leading-[18px]">
          support
        </span>
        <span className="text-[#8F8B85] text-[13px] leading-4">
          Bolt, Rune and 4 people
        </span>
      </div>
      <div className="flex flex-1 flex-col justify-end gap-[13px] px-[22px] pt-[18px] pb-3">
        <div className="flex h-[30px] shrink-0 items-center gap-2.5 self-center rounded-full border border-[#2A2826] px-3">
          <span className="size-[7px] rounded-full bg-[#5865F2]" />
          <span
            className={`${MONO} text-[#CFCBC4] text-[11.5px] leading-[14px]`}
          >
            Discord
          </span>
          <span className="text-[#A19D96] text-[12.5px] leading-4">
            kai in #help: is checkout down?
          </span>
          <span className={`${MONO} text-[#6E6A64] text-[11px] leading-[14px]`}>
            10:21
          </span>
        </div>
        <AgentMessage agent={BOLT}>
          <Bubble className="w-[440px]">
            A customer can't check out with the code SPRING20. I reproduced it
            on staging. The steps are on{" "}
            <span className="text-[#B9A2FF]">ENG-412</span>.
          </Bubble>
        </AgentMessage>
        <EventChip time="10:24">
          <LiveFace agent={BOLT} size={20} />
          <span className="text-[#A19D96] text-[12.5px] leading-4">
            Bolt messaged
          </span>
          <LiveFace agent={RUNE} size={20} />
          <span className="text-[#A19D96] text-[12.5px] leading-4">Rune</span>
        </EventChip>
        <AgentMessage agent={RUNE}>
          <div className="flex w-[500px] flex-col gap-[7px]">
            <Bubble>
              Found it.{" "}
              <span className={`${MONO} text-[#CFCBC4] text-[12.5px]`}>
                total.ts
              </span>{" "}
              assumes every discount has an amount. The fix is on a branch, with
              a pull request.
            </Bubble>
            <div className="flex items-center gap-3 rounded-2xl border border-[#2A2826] bg-[#171615] px-3.5 py-3">
              <div className="flex size-8 items-center justify-center rounded-[9px] bg-[#8E5BFF]/16 text-[#B9A2FF]">
                <HugeiconsIcon
                  icon={SourceCodeIcon}
                  size={16}
                  strokeWidth={2}
                />
              </div>
              <div className="flex flex-1 flex-col gap-[3px]">
                <span className="font-medium text-[#F2F0EC] text-[14px] leading-[18px]">
                  Guard against a missing discount amount
                </span>
                <span
                  className={`${MONO} text-[#8F8B85] text-[11.5px] leading-[14px]`}
                >
                  kestrel/api · lor/checkout-null-discount
                </span>
              </div>
              <div className="flex flex-col items-end gap-[3px]">
                <span className="text-[#A19D96] text-[12.5px] leading-4">
                  Worked for 12m
                </span>
                <span className="flex items-center gap-1.5 text-[#E4E1DB] text-[12.5px] leading-4">
                  <span className="size-[7px] rounded-full bg-[#3DBE7A]" />
                  PR #481
                </span>
              </div>
            </div>
          </div>
        </AgentMessage>
        <div className="flex justify-end">
          <Bubble tone="person">Reviewing #481 now. Thanks, both.</Bubble>
        </div>
        <EventChip time="11:02">
          <LiveFace agent={BOLT} size={20} />
          <span className="text-[#A19D96] text-[12.5px] leading-4">
            Bolt told kai in Discord it is fixed
          </span>
        </EventChip>
      </div>
      <div className="px-[18px] pb-4">
        <div className="flex h-[46px] items-center gap-2.5 rounded-[15px] border border-[#2A2826] bg-[#141312] px-2">
          <span className="flex size-[30px] items-center justify-center rounded-full border border-[#2F2D2A] text-[#8F8B85]">
            <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={2} />
          </span>
          <span className="flex-1 text-[#6E6A64] text-[14px] leading-[18px]">
            Message support
          </span>
          <span className="flex size-[30px] items-center justify-center rounded-full bg-[#1F1E1C] text-[#8F8B85]">
            <HugeiconsIcon icon={ArrowUp02Icon} size={14} strokeWidth={2} />
          </span>
        </div>
      </div>
    </div>
  )
}

function AgentMessage({
  agent,
  children,
}: {
  agent: typeof BOLT
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-[5px]">
      <span className="pl-10 text-[#8F8B85] text-[12px] leading-4">
        {agent.name}
      </span>
      <div className="flex items-end gap-2.5">
        <LiveFace agent={agent} size={36} />
        {children}
      </div>
    </div>
  )
}

function PullRequestWindow() {
  return (
    <div className="absolute top-[104px] left-[892px] flex w-[312px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_30px_70px_rgba(5,7,28,0.55),0_0_0_1px_rgba(13,17,23,0.1)]">
      <div className="flex h-[38px] shrink-0 items-center gap-2 border-[#D8DEE4] border-b bg-[#F6F8FA] px-3.5">
        <GitHubLogo className="size-4 text-[#1F2328]" />
        <span className="text-[#59636E] text-[12.5px] leading-4">
          kestrel <span className="text-[#8C959F]">/</span>{" "}
          <span className="font-semibold text-[#1F2328]">api</span>
        </span>
      </div>
      <div className="flex flex-col gap-3 p-3.5">
        <p className="font-semibold text-[#1F2328] text-[15.5px] leading-[21px] tracking-[-0.01em]">
          Guard against a missing discount amount{" "}
          <span className="font-normal text-[#59636E]">#481</span>
        </p>
        <div className="flex items-center gap-2">
          <span className="flex h-[26px] items-center gap-[5px] rounded-full bg-[#1F883D] px-2.5 font-semibold text-[12px] text-white">
            <PullRequestIcon className="size-[13px]" />
            Open
          </span>
          <span className="text-[#59636E] text-[12px]">2 commits into</span>
          <span
            className={`${MONO} flex h-5 items-center rounded-md bg-[#DDF4FF] px-1.5 text-[#0969DA] text-[11px]`}
          >
            main
          </span>
        </div>
        <div className="flex flex-col rounded-lg border border-[#D8DEE4]">
          <div className="flex items-center gap-2.5 border-[#D8DEE4] border-b px-3 py-2.5">
            <CheckCircleIcon className="size-[18px] text-[#1A7F37]" />
            <div className="flex flex-col gap-px">
              <span className="font-semibold text-[#1F2328] text-[12.5px] leading-[17px]">
                All checks have passed
              </span>
              <span className="text-[#59636E] text-[11.5px] leading-[15px]">
                3 successful checks
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2.5 px-3 py-2.5">
            <span className="flex size-[18px] items-center justify-center">
              <span className="size-[9px] rounded-full bg-[#BF8700]" />
            </span>
            <span className="text-[#1F2328] text-[12.5px] leading-[17px]">
              Review requested from{" "}
              <span className="font-semibold">Maya Kim</span>
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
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
          <span className="flex gap-0.5">
            {["a", "b", "c", "d"].map((key) => (
              <span key={key} className="size-2 rounded-[1.5px] bg-[#1F883D]" />
            ))}
            <span className="size-2 rounded-[1.5px] bg-[#CF222E]" />
          </span>
          <span className={`${MONO} text-[#59636E] text-[11px]`}>
            checkout/total.ts
          </span>
        </div>
      </div>
    </div>
  )
}
