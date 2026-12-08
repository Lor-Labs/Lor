import { RUNE } from "@/app/components/home/cast"
import { LiveFace } from "@/app/components/home/live-face"
import { Reveal } from "@/app/components/reveal"
import { WaitlistForm } from "@/app/components/waitlist-form"

const POINTS = [
  {
    title: "Tools per agent",
    body: "Each agent gets only the tools its job needs. Support does not get the repo.",
  },
  {
    title: "Sandboxed by default",
    body: "Sessions and agent computers run on isolated cloud machines, not on your laptop or your servers.",
  },
  {
    title: "Your models, your keys",
    body: "Pick a model per agent. Use Lor credits or your own Anthropic, OpenAI, Azure, Vertex or Bedrock key.",
  },
  {
    title: "Open source",
    body: "Every line is on GitHub under AGPL-3.0. Read how your agents work before you trust them.",
  },
]

export function Points() {
  return (
    <section aria-label="Trust" className="px-5 pt-24 sm:px-8 md:pt-32">
      <Reveal>
        <ul className="mx-auto grid max-w-[1240px] gap-8 sm:grid-cols-2 lg:grid-cols-4 lg:gap-10">
          {POINTS.map(({ title, body }) => (
            <li key={title} className="flex flex-col gap-1.5">
              <h3 className="font-medium text-[#F2F0EC] text-[16px] leading-5">
                {title}
              </h3>
              <p className="text-pretty text-[#A19D96] text-[15px] leading-6">
                {body}
              </p>
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  )
}

export function Closing() {
  return (
    <section className="px-5 pt-32 pb-28 sm:px-8 md:pt-[200px] md:pb-[150px]">
      <Reveal className="mx-auto flex max-w-[1240px] flex-col items-center gap-9 text-center">
        <LiveFace agent={RUNE} size={92} quiet={false} />
        <div className="flex flex-col items-center gap-[22px]">
          <h2 className="text-balance font-medium text-[#F8F6F2] text-[clamp(3rem,6.7vw,6rem)] leading-[0.98] tracking-[-0.055em]">
            Put an agent on it.
          </h2>
          <p className="max-w-[600px] text-pretty text-[#A19D96] text-[clamp(1.125rem,1.6vw,1.375rem)] leading-[1.5] tracking-[-0.01em]">
            The 2am alert, the Monday pipeline review, the question in Slack.
            Start with one job and add the rest.
          </p>
        </div>
        <div className="flex w-full flex-col items-center">
          <WaitlistForm align="center" />
          <p className="-mt-1 text-[#8F8B85] text-[13px] leading-4">
            Private beta. Teams are invited in order.
          </p>
        </div>
      </Reveal>
    </section>
  )
}
