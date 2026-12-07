import { createFileRoute, notFound } from "@tanstack/react-router"
import { AlivePrototype } from "@/components/prototype/faces/alive-prototype"

// Dev only: livelier agent faces to try before they are built (acts, eye
// shapes, soft parts that swing, one place that performs).
export const Route = createFileRoute("/prototype_/alive")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  component: AlivePrototype,
})
