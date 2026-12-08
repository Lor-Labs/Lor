import { RepeatIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { BetterStackLogo } from "@repo/ui/components/logos/betterstack"
import { FeatureSection } from "@/app/components/home/blocks"
import { BOLT, ENG_BOT, VESPER } from "@/app/components/home/cast"
import { LiveFace } from "@/app/components/home/live-face"
import { StripeMark } from "@/app/components/home/marks"
import { AgentPill, Bubble, Initials } from "@/app/components/home/parts"
import { PaintedStage } from "@/app/components/home/stage"

const MONO = "font-mono"
const DANA = { initials: "DR", color: "#2E7D5B" }
const FLOATING =
  "shadow-[0_24px_60px_rgba(4,6,24,0.6),0_0_0_1px_rgba(255,255,255,0.09)]"

export function AlwaysOn() {
  return (
    <FeatureSection
      id="always-on"
      title="Always on. Wakes on alerts, schedules, and mentions."
      body="Nobody has to be at their desk. The alert at two in the morning gets looked into, the pipeline review is ready before Monday's meeting, and a mention gets picked up right away."
      stage={
        <PaintedStage
          width={756}
          height={520}
          min={0.54}
          className="rounded-[20px]"
          painting={{
            width: 1839,
            height: 1035,
            left: -616,
            top: 0,
            wash: "linear-gradient(180deg, rgba(7,9,30,0.34) 0%, rgba(7,9,30,0.52) 100%)",
          }}
        >
          <div
            className={`absolute top-[60px] left-[60px] flex w-[440px] flex-col gap-2 rounded-[14px] bg-[#15161F] px-[18px] pt-4 pb-5 ${FLOATING}`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BetterStackLogo className="size-3.5 text-white" />
                <span className="font-semibold text-[#ECEDF3] text-[12.5px] leading-4">
                  Better Stack
                </span>
                <span className="flex h-5 items-center gap-1.5 rounded-full bg-[#FF5454]/16 px-2 font-semibold text-[#FF7A7A] text-[11px]">
                  <span className="size-1.5 rounded-full bg-[#FF5C5C]" />
                  Incident started
                </span>
              </div>
              <span className={`${MONO} text-[#8A8CA0] text-[11.5px]`}>
                02:14
              </span>
            </div>
            <p className="font-semibold text-[16px] text-white leading-[22px] tracking-[-0.01em]">
              checkout-api: 5xx rate above 2%
            </p>
            <AgentPill
              agent={ENG_BOT}
              greet
              className="absolute right-4 -bottom-3.5"
            >
              Woke Eng bot
            </AgentPill>
          </div>
          <div
            className={`absolute top-[200px] left-[150px] flex w-[440px] flex-col gap-2 rounded-[14px] bg-[#141312] px-[18px] pt-4 pb-5 ${FLOATING}`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HugeiconsIcon
                  icon={RepeatIcon}
                  size={15}
                  strokeWidth={2}
                  className="text-[#B9A2FF]"
                />
                <span className="font-semibold text-[#ECEBE9] text-[12.5px] leading-4">
                  Loop
                </span>
                <span className={`${MONO} text-[#8F8B85] text-[11.5px]`}>
                  every Monday
                </span>
              </div>
              <span className={`${MONO} text-[#8F8B85] text-[11.5px]`}>
                08:00
              </span>
            </div>
            <p className="font-semibold text-[#F2F0EC] text-[16px] leading-[22px] tracking-[-0.01em]">
              Pipeline review for the sales meeting
            </p>
            <AgentPill
              agent={VESPER}
              greet
              className="absolute right-4 -bottom-3.5"
            >
              Woke Vesper
            </AgentPill>
          </div>
          <div
            className={`absolute top-[340px] left-[240px] flex w-[440px] gap-3 rounded-[14px] bg-[#141312] pt-4 pr-[18px] pb-5 pl-4 ${FLOATING}`}
          >
            <Initials {...DANA} />
            <div className="flex flex-1 flex-col gap-1">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-[#F2F0EC] text-[13.5px] leading-[18px]">
                    Dana Reyes
                  </span>
                  <span className="text-[#8F8B85] text-[12px]">in support</span>
                </div>
                <span className={`${MONO} text-[#8F8B85] text-[11.5px]`}>
                  09:12
                </span>
              </div>
              <p className="text-[#E4E1DB] text-[15px] leading-[22px]">
                <span className="font-medium text-[#FFB489]">@Bolt</span> can
                you draft a reply to Northwind?
              </p>
            </div>
            <AgentPill
              agent={BOLT}
              greet
              className="absolute right-4 -bottom-3.5"
            >
              Woke Bolt
            </AgentPill>
          </div>
        </PaintedStage>
      }
    />
  )
}

export function Memory() {
  return (
    <FeatureSection
      stageFirst
      title={
        <>
          Tell them once.
          <br />
          They remember.
        </>
      }
      body="What your team tells an agent, and what it works out for itself, stays with it across every chat and session, and after people move on."
      stage={
        <PaintedStage
          width={756}
          height={500}
          min={0.54}
          className="rounded-[20px]"
          painting={{
            width: 1672,
            height: 941,
            left: 0,
            top: -80,
            wash: "linear-gradient(180deg, rgba(9,10,28,0.2) 0%, rgba(9,10,28,0.4) 100%)",
          }}
        >
          <div className="absolute top-[52px] left-10 flex w-[520px] flex-col gap-3.5 rounded-[14px] bg-[#121110] px-5 pt-[18px] pb-5 shadow-[0_20px_50px_rgba(4,6,24,0.5),0_0_0_1px_rgba(255,255,255,0.07)]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#8F8B85] text-[12.5px]">
                sales
              </span>
              <span className={`${MONO} text-[#6E6A64] text-[11.5px]`}>
                14 October
              </span>
            </div>
            <div className="flex items-end gap-2.5">
              <Initials {...DANA} size={30} className="opacity-80" />
              <div className="flex flex-1 flex-col gap-[5px]">
                <span className="pl-1 text-[#6E6A64] text-[12px]">
                  Dana Reyes
                </span>
                <div className="rounded-2xl border border-[#8E5BFF]/45 bg-[#191817] px-3.5 py-2.5 text-[#C9C5BE] text-[14px] leading-[21px] shadow-[0_0_0_4px_rgba(142,91,255,0.1)]">
                  Northwind wants SAML before they sign. I told them it ships in
                  Q1 and offered 20% off the first year.
                </div>
              </div>
            </div>
          </div>
          <div className="absolute top-[192px] left-[156px] flex w-[560px] flex-col gap-3.5 rounded-[14px] bg-[#151413] px-5 pt-[18px] pb-5 shadow-[0_28px_70px_rgba(4,6,24,0.65),0_0_0_1px_rgba(255,255,255,0.09)]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#E4E1DB] text-[12.5px]">
                sales
              </span>
              <span className={`${MONO} text-[#8F8B85] text-[11.5px]`}>
                today, eight weeks later
              </span>
            </div>
            <div className="flex items-end gap-2.5">
              <Initials initials="SL" color="#B8791A" size={30} />
              <div className="flex flex-1 flex-col items-start gap-[5px]">
                <span className="pl-1 text-[#8F8B85] text-[12px]">Sam Li</span>
                <Bubble className="bg-[#1F1E1C]">
                  What did we promise Northwind?
                </Bubble>
              </div>
            </div>
            <div className="flex items-end gap-2.5">
              <LiveFace agent={VESPER} size={36} className="mb-8" />
              <div className="flex flex-1 flex-col items-start gap-[5px]">
                <span className="pl-1 text-[#8F8B85] text-[12px]">Vesper</span>
                <Bubble className="bg-[#1F1E1C]">
                  Dana told them on 14 October that SAML ships in Q1, and
                  offered 20% off the first year. Their next call is Thursday.
                </Bubble>
                <div className="flex pt-[3px]">
                  <span className="flex h-[26px] items-center gap-[7px] rounded-full border border-[#8E5BFF]/30 bg-[#8E5BFF]/12 px-2.5">
                    <span className="size-1.5 rounded-full bg-[#8E5BFF]" />
                    <span className="text-[#D9CCFF] text-[12px]">
                      From memory
                    </span>
                    <span className={`${MONO} text-[#A892E8] text-[11px]`}>
                      Dana in sales, 14 Oct
                    </span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </PaintedStage>
      }
    />
  )
}

export function Control() {
  return (
    <FeatureSection
      id="control"
      title="You stay in control."
      body="An agent has the access you give it and nothing more. Put an approval on any action, and choose who can say yes."
      stage={
        <PaintedStage
          width={756}
          height={500}
          min={0.54}
          className="rounded-[20px]"
          painting={{
            width: 1672,
            height: 941,
            left: -916,
            top: -330,
            wash: "linear-gradient(180deg, rgba(9,10,28,0.22) 0%, rgba(9,10,28,0.42) 100%)",
          }}
        >
          <div className="absolute top-9 left-10 flex w-[520px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_20px_50px_rgba(4,6,24,0.5),0_0_0_1px_rgba(13,17,23,0.1)]">
            <div className="flex h-10 shrink-0 items-center gap-[9px] border-[#E3E8EE] border-b bg-[#F6F8FA] px-4">
              <StripeMark className="size-3.5 text-[#635BFF]" />
              <span className="text-[#697386] text-[12.5px]">
                Kestrel <span className="text-[#A3ACB9]">/</span>{" "}
                <span className="font-semibold text-[#1A1F36]">Payments</span>
              </span>
            </div>
            <div className="flex flex-col gap-2 px-4 pt-3.5 pb-[18px]">
              <span className="font-medium text-[#697386] text-[12px]">
                kai@northwind.co
              </span>
              <Charge />
              <Charge picked />
            </div>
          </div>
          <div className="absolute top-[176px] left-[216px] w-[500px] rounded-2xl shadow-[0_28px_70px_rgba(4,6,24,0.65)]">
            <div className="flex flex-col gap-2.5 rounded-2xl border border-[#2A2826] bg-[#151413] p-7">
              <span className="pl-10 text-[#8F8B85] text-[12px]">Bolt</span>
              <div className="flex items-end gap-2.5">
                <LiveFace agent={BOLT} act="needs" size={36} className="mb-1" />
                <div className="flex flex-1 flex-col gap-2">
                  <Bubble className="self-start">
                    kai was charged twice for the Team plan on 3 December. I'd
                    like to refund the second charge.
                  </Bubble>
                  <div className="flex flex-col gap-3.5 rounded-2xl border border-[#302E2B] bg-[#171615] p-4">
                    <div className="flex items-center gap-2 text-[13px]">
                      <span className="size-[7px] rounded-full bg-[#FFB020]" />
                      <span className="text-[#FFCB6B]">Needs approval</span>
                      <span className="text-[#8F8B85]">
                        Refund a payment in Stripe
                      </span>
                    </div>
                    <dl className={`${MONO} flex flex-col gap-1.5 text-[12px]`}>
                      <div className="flex gap-3">
                        <dt className="w-16 shrink-0 text-[#8F8B85]">
                          customer
                        </dt>
                        <dd className="text-[#E4E1DB]">kai@northwind.co</dd>
                      </div>
                      <div className="flex gap-3">
                        <dt className="w-16 shrink-0 text-[#8F8B85]">amount</dt>
                        <dd className="text-[#E4E1DB]">
                          $295.00, charged 3 Dec
                        </dd>
                      </div>
                    </dl>
                    <div className="flex items-center gap-2 text-[13px]">
                      <span className="flex h-8 items-center rounded-full bg-[#F2F0EC] px-4 font-semibold text-[#0B0A09]">
                        Approve
                      </span>
                      <span className="flex h-8 items-center rounded-full border border-[#3A3835] px-4 font-medium text-[#F2F0EC]">
                        Deny
                      </span>
                      <span className="pl-1.5 text-[#8F8B85]">
                        Dana or Maya
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </PaintedStage>
      }
    />
  )
}

function Charge({ picked = false }: { picked?: boolean }) {
  return (
    <div
      className={`flex items-center justify-between rounded-[10px] border px-3.5 py-3 ${picked ? "border-[#BDB8FF] bg-[#F7F6FF]" : "border-[#E3E8EE]"}`}
    >
      <div className="flex items-center gap-2.5">
        <span className="font-semibold text-[#1A1F36] text-[14.5px] leading-5">
          $295.00
        </span>
        <span className="flex h-5 items-center gap-1 rounded-[5px] bg-[#D7F7C2] px-[7px] font-medium text-[#006908] text-[11.5px]">
          Succeeded
          <HugeiconsIcon icon={Tick02Icon} size={11} strokeWidth={2.5} />
        </span>
        <span className="text-[#697386] text-[13px]">Team plan, 5 seats</span>
      </div>
      <span className={`${MONO} text-[#8792A2] text-[11px]`}>3 Dec, 10:02</span>
    </div>
  )
}
