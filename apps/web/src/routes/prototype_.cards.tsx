import { createFileRoute, notFound } from "@tanstack/react-router"
import { CardsPrototype } from "@/components/prototype/cards/cards-prototype"

// Dev only: the cards an agent hangs under a bubble (a session, a shared
// preview, an ask on its computer or for GitHub), in each state.
export const Route = createFileRoute("/prototype_/cards")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  component: CardsPrototype,
})
