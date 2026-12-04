import { authClient } from "@repo/auth/client"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"
import { AllSessionsView } from "@/components/session/all-sessions-view"

type SessionsSearchParams = {
  // Whose: the person's own (the default) or everyone's.
  scope?: "all"
  // Open (the default), archived, or both.
  status?: "archived" | "all"
}

// All sessions (LOR-205): the workspace's sessions in one list.
export const Route = createFileRoute("/_authenticated/$workspaceSlug/sessions")(
  {
    component: SessionsRoute,
    validateSearch: (
      search: Record<string, unknown>
    ): SessionsSearchParams => ({
      scope: search.scope === "all" ? "all" : undefined,
      status:
        search.status === "archived" || search.status === "all"
          ? search.status
          : undefined,
    }),
  }
)

function SessionsRoute() {
  const { workspaceSlug } = Route.useParams()
  const search = Route.useSearch()
  const navigate = useNavigate()
  // The pills and the list follow the click at once; the URL catches up
  // (a navigation is a transition), and back or forward sets them again.
  const [filter, setFilter] = useState({
    scope: search.scope ?? ("mine" as const),
    status: search.status ?? ("open" as const),
  })
  // Our own navigations in flight: their URLs must not undo a later click.
  const navigating = useRef(0)
  useEffect(() => {
    if (navigating.current > 0) return
    setFilter({
      scope: search.scope ?? "mine",
      status: search.status ?? "open",
    })
  }, [search.scope, search.status])
  const { data: workspaces } = useQuery({
    queryKey: ["workspaces"],
    queryFn: async () => {
      const res = await authClient.organization.list()
      return res.data
    },
  })
  const workspaceId = workspaces?.find((w) => w.slug === workspaceSlug)?.id

  return (
    <AllSessionsView
      key={workspaceSlug}
      workspaceSlug={workspaceSlug}
      workspaceId={workspaceId}
      scope={filter.scope}
      status={filter.status}
      onFilter={(next) => {
        setFilter(next)
        navigating.current += 1
        void navigate({
          to: "/$workspaceSlug/sessions",
          params: { workspaceSlug },
          search: {
            scope: next.scope === "all" ? "all" : undefined,
            status: next.status === "open" ? undefined : next.status,
          },
          replace: true,
        }).finally(() => {
          navigating.current -= 1
        })
      }}
    />
  )
}
