import { createFileRoute, notFound } from "@tanstack/react-router"
import { DockPrototype } from "@/components/prototype/dock/dock-prototype"

// Dev only: the dock on a chat's composer, played by hand (who is working
// or typing, the finish and failure moments, an ask).
export const Route = createFileRoute("/prototype_/dock")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  component: DockPrototype,
})
