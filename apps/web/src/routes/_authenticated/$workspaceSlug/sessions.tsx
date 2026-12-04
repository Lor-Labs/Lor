import { authClient } from "@repo/auth/client"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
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
  const { scope, status } = Route.useSearch()
  const navigate = useNavigate()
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
      scope={scope ?? "mine"}
      status={status ?? "open"}
      onFilter={(next) =>
        void navigate({
          to: "/$workspaceSlug/sessions",
          params: { workspaceSlug },
          search: {
            scope: next.scope === "all" ? "all" : undefined,
            status: next.status === "open" ? undefined : next.status,
          },
          replace: true,
        })
      }
    />
  )
}
