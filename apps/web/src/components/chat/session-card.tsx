import { SourceCodeIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { AgentSessionStartedPayload } from "@repo/db/schema"
import { cn } from "@repo/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { Link, useParams } from "@tanstack/react-router"
import { BUBBLE_CARD } from "@/components/chat/message-bubble"
import { HARNESS_LABELS } from "@/components/session/harness-picker"
import { agentSessionQueryOptions } from "@/hooks/use-agent-session"
import { useChannelSessions } from "@/hooks/use-channel-sessions"
import type { Message } from "@/lib/api-types"

// The session an agent's "started a code session" line is about. In a
// chat's bubbles that line is the session's card, in the agent's group.
export function startedSession(
  message: Pick<Message, "type" | "eventType" | "eventPayload">
) {
  return message.type === "event" &&
    message.eventType === "agent_session_started" &&
    message.eventPayload
    ? (message.eventPayload as AgentSessionStartedPayload)
    : null
}

// The card an agent hangs in the chat when it starts a code session (its
// agent_session_started line, in the bubble layout): what it is, where it
// runs and whether it is still at work. Once the session's turn ends the
// same card is the result. No picture: a session with something to show
// shares its preview (SessionPreviewCard). The whole card opens the session.
export function SessionCard({
  channelId,
  sessionId,
  title,
  repoFullName,
}: {
  channelId: string
  sessionId: string
  // As it was when the session started: until the session itself loads.
  title: string
  repoFullName: string | null
}) {
  const { workspaceSlug } = useParams({ strict: false })
  // Everyone's sessions in the chat, with whether each has a run going.
  const sessions = useChannelSessions(channelId, false)
  const running =
    sessions.data?.find((item) => item.id === sessionId)?.running ?? false
  const { data, isError } = useQuery({
    ...agentSessionQueryOptions(sessionId),
    retry: false,
  })
  const session = data?.session
  return (
    <SessionCardView
      state={
        session?.archivedAt
          ? "ended"
          : running
            ? "working"
            : sessions.data && session
              ? "done"
              : "unknown"
      }
      title={session?.title || title}
      repo={session?.repoFullName ?? repoFullName}
      harness={session ? HARNESS_LABELS[session.harness] : null}
      pullRequest={session?.openPullRequestNumber ?? null}
      open={
        workspaceSlug && !isError
          ? {
              to: "/$workspaceSlug/session/$sessionId",
              params: { workspaceSlug, sessionId },
            }
          : null
      }
    />
  )
}

export function SessionCardView({
  state,
  title,
  repo,
  harness,
  pullRequest,
  open,
}: {
  // "done": its turn ended. "unknown": not loaded, or not this person's.
  state: "working" | "done" | "ended" | "unknown"
  title: string
  repo: string | null
  // The coding agent, in words ("Claude Code").
  harness: string | null
  // Its open pull request's number.
  pullRequest: number | null
  open: {
    to: "/$workspaceSlug/session/$sessionId"
    params: { workspaceSlug: string; sessionId: string }
  } | null
}) {
  const done = state === "done"
  const where = [
    done && pullRequest ? `PR #${pullRequest}` : null,
    state === "ended" ? "Ended" : null,
    repo,
    done && pullRequest ? null : harness,
  ]
    .filter(Boolean)
    .join(" · ")
  const body = (
    <>
      <span
        className={cn(
          "flex size-[38px] shrink-0 items-center justify-center rounded-[10px]",
          done
            ? "bg-emerald-500/15 text-emerald-500"
            : state === "ended"
              ? "bg-foreground/[0.06] text-muted-foreground"
              : "bg-agent/15 text-agent"
        )}
      >
        <HugeiconsIcon
          icon={done ? Tick02Icon : SourceCodeIcon}
          className="size-[18px]"
          strokeWidth={2}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-[15px] text-foreground leading-[21px]">
          {title}
        </span>
        <span className="block truncate text-[13px] text-muted-foreground leading-[19px]">
          {state === "working" && (
            <span className="font-medium text-agent">
              <span
                aria-hidden
                className="mr-1.5 mb-px inline-block size-1.5 rounded-full bg-agent motion-safe:animate-pulse"
              />
              Working
              {where ? <span className="text-muted-foreground"> · </span> : ""}
            </span>
          )}
          {where}
        </span>
      </span>
    </>
  )
  const surface = cn(
    BUBBLE_CARD,
    "flex w-full max-w-[400px] items-center gap-3 py-3 pr-4 pl-3 text-left"
  )
  if (!open) return <div className={surface}>{body}</div>
  return (
    <Link
      {...open}
      className={cn(
        surface,
        "cursor-pointer outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_4%)] focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.99]"
      )}
    >
      {body}
    </Link>
  )
}
