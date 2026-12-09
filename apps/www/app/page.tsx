import { FAQ } from "@/app/components/faq"
import {
  ComputerAndChats,
  TeammatesAndCoding,
} from "@/app/components/home/cards"
import { Closing, Points } from "@/app/components/home/closing"
import { AlwaysOn, Control, Memory } from "@/app/components/home/features"
import { Hero } from "@/app/components/home/hero"
import { Pricing } from "@/app/components/home/pricing"
import { WorksWith } from "@/app/components/home/works-with"
import { SiteFooter } from "@/app/components/site-footer"

export default function Home() {
  return (
    <div className="flex min-h-[100dvh] flex-col bg-[#0B0A09]">
      <main id="main-content">
        <Hero />
        <WorksWith />
        <AlwaysOn />
        <TeammatesAndCoding />
        <Memory />
        <ComputerAndChats />
        <Control />
        <Points />
        <Pricing />
        <FAQ />
        <Closing />
      </main>
      <SiteFooter />
    </div>
  )
}
