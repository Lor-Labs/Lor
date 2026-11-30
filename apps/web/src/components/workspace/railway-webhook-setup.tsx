import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@repo/ui/components/button"
import { Input } from "@repo/ui/components/input"
import { Skeleton } from "@repo/ui/components/skeleton"
import { Spinner } from "@repo/ui/components/spinner"
import { Switch } from "@repo/ui/components/switch"
import { toast } from "@repo/ui/components/toast"
import { formatDateTime } from "@repo/utils/date"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import {
  SettingsGroup,
  SettingsSection,
} from "@/components/workspace/settings-group"
import { apiClient } from "@/lib/api-client"

// Which Railway projects send crash, failure and resource alert events to Lor.
// Lor registers a project webhook (notification rule) per project; when this
// server isn't reachable from Railway, the manual setup is shown instead.
// reference/railway-connector.md.

const projectsKey = (workspaceSlug: string, connectionId: string) => [
  "integrations",
  workspaceSlug,
  "railway-projects",
  connectionId,
]

async function errorMessage(res: Response, fallback: string) {
  const body = (await res.json().catch(() => null)) as {
    message?: string
  } | null
  return body?.message ?? fallback
}

export function RailwayWebhookSetup({
  workspaceSlug,
  connectionId,
}: {
  workspaceSlug: string
  connectionId: string
}) {
  const queryClient = useQueryClient()
  // Projects with a change in flight: one mutation's state only describes its
  // latest call, so several projects changing at once are tracked here.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const setProjectPending = (projectId: string, busy: boolean) =>
    setPending((prev) => {
      const next = new Set(prev)
      if (busy) next.add(projectId)
      else next.delete(projectId)
      return next
    })
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: projectsKey(workspaceSlug, connectionId),
    refetchInterval: (query) => {
      const current = query.state.data
      return current &&
        !current.webhook.receivedAt &&
        current.projects.some(
          (project) => project.webhook && !project.webhook.removing
        )
        ? 5_000
        : false
    },
    queryFn: async () => {
      const res = await apiClient.v1.workspaces[
        ":workspaceSlug"
      ].integrations.railway.projects.$get({
        param: { workspaceSlug },
        query: { connectionId },
      })
      if (!res.ok) throw new Error("Couldn't load Railway projects")
      return res.json()
    },
  })

  const toggle = useMutation({
    mutationFn: async (input: {
      projectId: string
      enabled: boolean
      includePreview: boolean
      manual?: boolean
    }) => {
      const res = await apiClient.v1.workspaces[
        ":workspaceSlug"
      ].integrations.railway.projects[":projectId"].webhook.$put({
        param: { workspaceSlug, projectId: input.projectId },
        json: {
          connectionId,
          enabled: input.enabled,
          includePreview: input.includePreview,
          manual: input.manual ?? false,
        },
      })
      if (!res.ok) {
        throw new Error(await errorMessage(res, "Couldn't save the change"))
      }
      return res.json()
    },
    onMutate: (input) => setProjectPending(input.projectId, true),
    onSuccess: (result) => {
      if ("warning" in result && result.warning) toast.warning(result.warning)
    },
    onSettled: async (_result, _error, input) => {
      await queryClient.invalidateQueries({
        queryKey: projectsKey(workspaceSlug, connectionId),
      })
      setProjectPending(input.projectId, false)
    },
    onError: (error) => toast.error(error.message),
  })

  const webhook = data?.webhook
  const enabledCount =
    data?.projects.filter((p) => p.webhook && !p.webhook.removing).length ?? 0
  const status = webhook?.receivedAt
    ? `Last event ${formatDateTime(webhook.receivedAt)}`
    : enabledCount > 0
      ? "Waiting for the first event"
      : data?.projects.length
        ? "No projects enabled"
        : "No projects yet"

  return (
    <SettingsSection
      title="Project events"
      action={
        webhook && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {webhook.receivedAt && (
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-success"
              />
            )}
            {status}
          </span>
        )
      }
      description="Pick the projects that tell Lor when a deployment crashes, runs out of memory, fails, or a CPU, memory or volume alert fires. Lor adds a webhook to each one in Railway and removes it when you turn it off."
    >
      {isPending ? (
        <SettingsGroup>
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              className="flex items-center gap-3 py-3"
              aria-hidden="true"
            >
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="h-5 w-8 rounded-full" />
            </div>
          ))}
        </SettingsGroup>
      ) : isError || !data ? (
        <div className="flex items-center gap-3 py-3 text-sm text-muted-foreground">
          Couldn't load your Railway projects.
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          {data.error && (
            <p className="text-sm text-destructive">{data.error}</p>
          )}
          {!data.webhook.autoRegister && (
            <p className="text-sm text-muted-foreground">
              Railway can only reach a public HTTPS address, and this server's
              API URL isn't one, so Lor can't add webhooks here. Turn a project
              on, then set its webhook up by hand below, or use a tunnel.
            </p>
          )}
          {data.truncated && (
            <p className="text-sm text-muted-foreground">
              Some projects may be missing: Railway listed more than Lor reads
              at once, or one of its project lists didn't load.
            </p>
          )}
          {data.projects.length > 0 ? (
            <SettingsGroup>
              {data.projects.map((project) => {
                const busy = pending.has(project.id)
                return (
                  <div
                    key={project.id}
                    className="flex items-center gap-3 py-3 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{project.name}</div>
                      {(project.workspaceName || project.webhook) && (
                        <div className="truncate text-xs text-muted-foreground">
                          {[
                            project.workspaceName,
                            project.webhook?.removing
                              ? "Removing the webhook…"
                              : project.webhook?.manual
                                ? "Webhook set up by hand"
                                : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                    </div>
                    {project.webhook && !project.webhook.removing && (
                      <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        PR environments
                        <Switch
                          aria-label={`Send events from ${project.name}'s PR environments`}
                          checked={project.webhook.includePreview}
                          disabled={busy}
                          onCheckedChange={(includePreview) =>
                            toggle.mutate({
                              projectId: project.id,
                              enabled: true,
                              includePreview,
                            })
                          }
                        />
                      </span>
                    )}
                    {busy && <Spinner className="size-3.5" />}
                    <Switch
                      aria-label={`Send events from ${project.name}`}
                      checked={
                        project.webhook !== null && !project.webhook.removing
                      }
                      disabled={busy}
                      onCheckedChange={(enabled) =>
                        toggle.mutate({
                          projectId: project.id,
                          enabled,
                          includePreview: false,
                        })
                      }
                    />
                  </div>
                )
              })}
            </SettingsGroup>
          ) : (
            !data.error && (
              <p className="text-sm text-muted-foreground">
                Railway shared no projects with Lor. Reconnect and pick projects
                or workspaces on Railway's consent screen.
              </p>
            )
          )}
          <ManualSetup
            workspaceSlug={workspaceSlug}
            url={data.webhook.url}
            headerName={data.webhook.headerName}
            open={!data.webhook.autoRegister}
            // Without auto-registration the switch above already tracks a
            // project for a hand-made webhook; with it, projects whose own
            // webhook Railway refused are marked here.
            untracked={
              data.webhook.autoRegister
                ? data.projects.filter((p) => p.webhook === null)
                : []
            }
            pending={pending}
            onMark={(projectId) =>
              toggle.mutate({
                projectId,
                enabled: true,
                includePreview: false,
                manual: true,
              })
            }
          />
        </div>
      )}
    </SettingsSection>
  )
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("Couldn't copy")
    }
  }
  return (
    <div className="flex items-center gap-2">
      <Input
        aria-label={label}
        readOnly
        size="sm"
        value={value}
        className="min-w-0 flex-1 font-mono text-xs sm:text-xs"
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={copy}
      >
        <HugeiconsIcon
          icon={copied ? Tick02Icon : Copy01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
        Copy
      </Button>
    </div>
  )
}

// A project webhook made in Railway's project settings, for when Lor can't
// register one (local server, or the account lacks the role to).
function ManualSetup({
  workspaceSlug,
  url,
  headerName,
  open: initiallyOpen,
  untracked,
  pending,
  onMark,
}: {
  workspaceSlug: string
  url: string
  headerName: string
  open: boolean
  untracked: { id: string; name: string }[]
  pending: ReadonlySet<string>
  onMark: (projectId: string) => void
}) {
  const [open, setOpen] = useState(initiallyOpen)
  const reveal = useMutation({
    mutationFn: async () => {
      const res = await apiClient.v1.workspaces[
        ":workspaceSlug"
      ].integrations.railway["webhook-secret"].$get({
        param: { workspaceSlug },
      })
      if (!res.ok) {
        throw new Error(await errorMessage(res, "Couldn't load the secret"))
      }
      return res.json()
    },
    onError: (error) => toast.error(error.message),
  })

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground hover:underline"
      >
        Set a webhook up by hand instead
      </button>
    )
  }
  return (
    <div className="space-y-3 rounded-xl bg-muted px-4 py-3 text-sm dark:bg-muted/60">
      <p>
        In Railway, open the project's <strong>Settings → Webhooks</strong>, add
        this URL, and choose the Deployment crashed, Out of memory, Deployment
        failed, Monitor and Volume alert events:
      </p>
      <CopyField label="Lor's webhook URL" value={url} />
      <p>
        Add a custom header named{" "}
        <code className="font-mono">{headerName}</code> with this value, so Lor
        knows the request came from Railway:
      </p>
      {reveal.data ? (
        <CopyField label={headerName} value={reveal.data.secret} />
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={reveal.isPending}
          onClick={() => reveal.mutate()}
        >
          {reveal.isPending && <Spinner className="size-3.5" />}
          Show the header value
        </Button>
      )}
      {untracked.length > 0 && (
        <div className="space-y-2">
          <p>Then tell Lor which project it's for, so its events are heard:</p>
          <div className="flex flex-wrap gap-2">
            {untracked.map((project) => (
              <Button
                key={project.id}
                type="button"
                variant="outline"
                size="sm"
                disabled={pending.has(project.id)}
                onClick={() => onMark(project.id)}
              >
                {pending.has(project.id) && <Spinner className="size-3.5" />}
                {project.name}
              </Button>
            ))}
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Press <strong>Test Webhook</strong> in Railway; the status above changes
        when Lor receives it. Lor only removes webhooks it made: if you turn
        such a project off later, delete its webhook in Railway's Settings →
        Webhooks yourself.
      </p>
    </div>
  )
}
