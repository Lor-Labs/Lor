import { Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { PrimaryLink } from "@/app/components/get-started"
import { BOLT, ENG_BOT, RUNE, VESPER } from "@/app/components/home/cast"
import { LiveFace } from "@/app/components/home/live-face"
import { Reveal } from "@/app/components/reveal"
import { BOX_HOURS_INCLUDED, BOX_USD_PER_HOUR, PLAN } from "@/app/lib/pricing"

const CREDITS = PLAN.credits.toLocaleString("en-US")
const CARD =
  "rounded-2xl border border-[#211F1D] bg-[#0E0D0C] p-6 sm:p-8 lg:p-10"

const INCLUDED = [
  "Unlimited agents, each with its own memory and tools",
  "Every integration, and any MCP server",
  "Approvals on any action an agent takes",
  `${CREDITS} credits of usage every month`,
]

const RATES = [
  {
    name: "Computer time",
    price: `$${BOX_USD_PER_HOUR} an hour`,
    detail: "An agent's computer or a coding sandbox. Free while it sleeps.",
  },
  {
    name: "AI through Lor",
    price: `Provider price + ${PLAN.aiMarginPercent}%`,
    detail: "Any model, with nothing to set up.",
  },
  {
    name: "AI on your own keys",
    price: `${PLAN.ownKeyFeePercent}% fee`,
    detail: "Anthropic, OpenAI, Azure OpenAI, Google Vertex AI or AWS Bedrock.",
  },
  {
    name: "Claude Code and Codex on your own plan",
    price: "No AI charge",
    detail:
      "Coding runs on a person's Claude or ChatGPT subscription. Computer time still applies.",
  },
]

export function Pricing() {
  return (
    <section
      id="pricing"
      aria-labelledby="pricing-heading"
      className="scroll-mt-8 px-5 pt-28 sm:px-8 md:pt-40"
    >
      <div className="mx-auto max-w-[1240px]">
        <Reveal className="flex max-w-[620px] flex-col gap-4">
          <p className="text-[#8F8B85] text-[14px] leading-[18px]">Pricing</p>
          <h2
            id="pricing-heading"
            className="text-balance font-medium text-[#F2F0EC] text-[clamp(2.25rem,3.4vw,3rem)] leading-[1.08] tracking-[-0.04em]"
          >
            One price for the whole team.
          </h2>
          <p className="text-pretty text-[#A19D96] text-[17px] leading-7">
            No seats. Bring everyone, add as many agents as the work needs, and
            pay for what they use.
          </p>
        </Reveal>
        <Reveal
          delay={80}
          className="mt-10 grid gap-6 md:mt-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
        >
          <div className={`flex flex-col justify-between gap-10 ${CARD}`}>
            <div className="flex flex-col gap-7">
              <div className="flex items-center justify-between gap-4">
                <h3 className="text-[#A19D96] text-[15px] leading-5">
                  Workspace
                </h3>
                <div className="flex gap-1.5">
                  {[RUNE, VESPER, BOLT, ENG_BOT].map((agent) => (
                    <LiveFace key={agent.name} agent={agent} size={28} />
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-3">
                <p className="flex items-baseline gap-2.5">
                  <span className="font-medium text-[#F8F6F2] text-[clamp(3.75rem,6vw,4.75rem)] leading-none tracking-[-0.055em]">
                    ${PLAN.priceUsd}
                  </span>
                  <span className="text-[#A19D96] text-[16px]">a month</span>
                </p>
                <p className="text-[#F2F0EC] text-[17px] leading-7">
                  Up to {PLAN.people} people. Unlimited agents.
                </p>
              </div>
              <ul className="flex flex-col gap-3">
                {INCLUDED.map((item) => (
                  <li
                    key={item}
                    className="flex items-start gap-3 text-[#C9C5BE] text-[15px] leading-[22px]"
                  >
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      size={16}
                      strokeWidth={2}
                      className="mt-[3px] shrink-0 text-agent"
                    />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-col gap-4">
              <PrimaryLink className="self-start" />
              <p className="text-[#8F8B85] text-[13px] leading-5">
                More than {PLAN.people} people? A plan for larger teams is
                coming.
              </p>
            </div>
          </div>
          <div className={`flex flex-col gap-7 ${CARD}`}>
            <div className="flex flex-col gap-3">
              <h3 className="flex h-7 items-center text-[#A19D96] text-[15px] leading-5">
                Usage
              </h3>
              <p className="max-w-[50ch] text-pretty text-[#F2F0EC] text-[17px] leading-7">
                {CREDITS} credits are included every month, about{" "}
                {BOX_HOURS_INCLUDED} hours of computer time. Past that you pay
                for what your agents use.
              </p>
            </div>
            <dl className="border-[#211F1D] border-t">
              {RATES.map(({ name, price, detail }) => (
                <div
                  key={name}
                  className="flex flex-col gap-1.5 border-[#211F1D] border-b py-4 sm:flex-row sm:items-baseline sm:justify-between sm:gap-8"
                >
                  <div className="flex flex-col gap-1">
                    <dt className="font-medium text-[#F2F0EC] text-[16px] leading-[22px]">
                      {name}
                    </dt>
                    <dd className="max-w-[46ch] text-pretty text-[#A19D96] text-[14px] leading-[21px]">
                      {detail}
                    </dd>
                  </div>
                  <dd className="shrink-0 font-mono text-[#F2F0EC] text-[14px] leading-[22px] sm:text-right">
                    {price}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-[#8F8B85] text-[13px] leading-5">
              A credit is one cent. Add credits any time from $
              {PLAN.topUpMinUsd}, and the ones you buy never expire.
            </p>
          </div>
        </Reveal>
      </div>
    </section>
  )
}
