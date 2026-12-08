import type { ReactNode } from "react"
import { Reveal } from "@/app/components/reveal"

// A wide section: heading and copy beside a painted stage.
export function FeatureSection({
  id,
  title,
  body,
  stage,
  stageFirst = false,
}: {
  id?: string
  title: ReactNode
  body: ReactNode
  stage: ReactNode
  stageFirst?: boolean
}) {
  return (
    <section id={id} className="scroll-mt-8 px-5 pt-24 sm:px-8 md:pt-32">
      <div
        className={`mx-auto flex max-w-[1240px] flex-col gap-10 lg:items-center lg:justify-between lg:gap-[72px] ${stageFirst ? "lg:flex-row-reverse" : "lg:flex-row"}`}
      >
        <Reveal className="flex flex-col gap-5 lg:w-[412px] lg:shrink-0">
          <h2 className="text-balance font-medium text-[#F2F0EC] text-[clamp(2.125rem,3.4vw,2.75rem)] leading-[1.09] tracking-[-0.04em]">
            {title}
          </h2>
          <p className="max-w-[52ch] text-pretty text-[#A19D96] text-[17px] leading-7">
            {body}
          </p>
        </Reveal>
        <Reveal delay={80} className="min-w-0 lg:max-w-[756px] lg:flex-1">
          {stage}
        </Reveal>
      </div>
    </section>
  )
}

// One of a row of two cards: a picture on top, heading and copy under it.
export function Card({
  id,
  title,
  body,
  children,
  delay = 0,
}: {
  id?: string
  title: string
  body: string
  children: ReactNode
  delay?: number
}) {
  return (
    <Reveal delay={delay} className="flex min-w-0 xl:flex-1">
      <article
        id={id}
        className="flex w-full scroll-mt-8 flex-col justify-between gap-9 rounded-2xl border border-[#211F1D] bg-[#0E0D0C] p-5 sm:p-8"
      >
        <div className="min-w-0">{children}</div>
        <div className="flex flex-col gap-2.5">
          <h3 className="text-balance font-medium text-[#F2F0EC] text-[clamp(1.5rem,2.2vw,1.75rem)] leading-[1.18] tracking-[-0.03em]">
            {title}
          </h3>
          <p className="max-w-[56ch] text-pretty text-[#A19D96] text-[15px] leading-6">
            {body}
          </p>
        </div>
      </article>
    </Reveal>
  )
}

export function CardRow({
  id,
  children,
}: {
  id?: string
  children: ReactNode
}) {
  return (
    <section id={id} className="scroll-mt-8 px-5 pt-24 sm:px-8 md:pt-32">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-6 xl:flex-row">
        {children}
      </div>
    </section>
  )
}
