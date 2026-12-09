import { GetStarted } from "@/app/components/get-started"
import { PLAN } from "@/app/lib/pricing"

export function ClosingCTA() {
  return (
    <section className="border-t border-foreground/10 px-5 py-16 sm:px-8 md:py-20">
      <div className="mx-auto grid max-w-[1240px] items-center gap-8 lg:grid-cols-[1fr_1.2fr] lg:gap-24">
        <div>
          <h2 className="text-3xl font-medium tracking-[-0.03em] md:text-4xl">
            Bring your team along.
          </h2>
          <p className="mt-4 text-base leading-relaxed text-muted-foreground">
            One price for up to {PLAN.people} people and as many agents as you
            need.
          </p>
        </div>
        <GetStarted />
      </div>
    </section>
  )
}
