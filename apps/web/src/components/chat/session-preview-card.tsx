import { ComputerIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@repo/ui/components/button"
import { useQuery } from "@tanstack/react-query"
import { Link, useParams } from "@tanstack/react-router"
import { agentSessionQueryOptions } from "@/hooks/use-agent-session"
import type { Message } from "@/lib/api-types"
import { sessionFromUrl } from "@/lib/repo-file-reference"

type Embed = Message["embeds"][number]

// A code session's live preview an agent shared in a chat (share_preview,
// LOR-201): what it shows, and View preview, which opens the session on its
// Preview tab. "Preview", never "browser": it may be a simulator later.
export function SessionPreviewCard({ embed }: { embed: Embed }) {
  const preview = embed.preview
  const params = useParams({ strict: false })
  const { data, isError } = useQuery({
    ...agentSessionQueryOptions(preview?.sessionId ?? ""),
    enabled: Boolean(preview),
    retry: false,
  })
  if (!preview) return null
  const session = data?.session
  const workspaceSlug =
    params.workspaceSlug ??
    (embed.url ? sessionFromUrl(embed.url)?.workspaceSlug : undefined)
  const title = session?.title || embed.title || "Code session"
  const branch = session?.newBranch ?? session?.baseBranch ?? preview.branch
  const repo = session?.repoFullName ?? preview.repoFullName
  const where = [repo, branch].filter(Boolean).join(" · ")
  // Archiving deletes the session's sandbox, and its preview with it.
  const ended = Boolean(session?.archivedAt)

  return (
    <div className="mt-1 flex w-full max-w-lg items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/40">
        <HugeiconsIcon
          icon={ComputerIcon}
          className="size-4 text-muted-foreground"
          strokeWidth={2}
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
          {!ended && !isError && (
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-emerald-500"
            />
          )}
          <span className="shrink-0">
            {ended ? "Preview ended" : "Live preview"}
          </span>
          {preview.page && !ended && (
            <span className="truncate font-mono text-[11px]">
              {preview.page}
            </span>
          )}
        </p>
        <p className="truncate font-medium text-sm">{title}</p>
        {where && (
          <p className="truncate text-muted-foreground text-xs">{where}</p>
        )}
      </div>
      {isError ? (
        <span className="shrink-0 text-muted-foreground text-xs">
          Not available to you
        </span>
      ) : workspaceSlug ? (
        <Button
          size="sm"
          variant={ended ? "outline" : "default"}
          className="shrink-0"
          render={
            <Link
              to="/$workspaceSlug/session/$sessionId"
              params={{ workspaceSlug, sessionId: preview.sessionId }}
              search={ended ? {} : { side: "preview" }}
            />
          }
        >
          {ended ? "Open session" : "View preview"}
        </Button>
      ) : null}
    </div>
  )
}
