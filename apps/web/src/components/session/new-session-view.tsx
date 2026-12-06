import { Cancel01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { authClient } from "@repo/auth/client"
import { Button } from "@repo/ui/components/button"
import { Kbd } from "@repo/ui/components/kbd"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { type ReactNode, useCallback, useMemo, useState } from "react"
import { useDropzone } from "react-dropzone"
import { MessageInput } from "@/components/chat/composer/message-input"
import { DropZoneOverlay } from "@/components/chat/drop-zone-overlay"
import { HeaderNavControls } from "@/components/desktop-titlebar"
import {
  ClaudeCodeModePicker,
  useClaudeCodeMode,
} from "@/components/session/claude-code-mode-picker"
import {
  CodeTargetPicker,
  useCodeTarget,
} from "@/components/session/code-target-picker"
import { EnvironmentPicker } from "@/components/session/environment-picker"
import {
  HARNESS_LABELS,
  type SessionHarness,
  useAvailableHarnesses,
  useSessionHarness,
} from "@/components/session/harness-picker"
import { EffortPicker, ModelPicker } from "@/components/session/model-picker"
import { SessionStartedNote } from "@/components/session/session-started-note"
import {
  ToolProfilePicker,
  useSessionToolProfile,
} from "@/components/session/tool-profile-picker"
import { ChatgptConnectDialog } from "@/components/settings/chatgpt-connect-dialog"
import { ClaudeConnectDialog } from "@/components/settings/claude-connect-dialog"
import { useSocket } from "@/context/socket-context"
import {
  agentModelsQueryOptions,
  useModelChoice,
} from "@/hooks/use-agent-models"
import { agentSessionQueryOptions } from "@/hooks/use-agent-session"
import { useCodeEnvironment } from "@/hooks/use-environments"
import { useFileUpload } from "@/hooks/use-file-upload"
import { useMentionCandidates } from "@/hooks/use-mention-candidates"
import { useMessageSending } from "@/hooks/use-message-sending"
import { usePersonalAccounts } from "@/hooks/use-personal-accounts"
import { useSessionStart } from "@/hooks/use-session-start"
import { useSessionsHome } from "@/hooks/use-sessions-home"
import { useStableCallback } from "@/hooks/use-stable-callback"
import {
  openTextChannels,
  workspaceChannelsQueryOptions,
} from "@/lib/workspace-channels-query"

type SessionChannel = { id: string; name: string | null; noChat: boolean }

// An empty code session, laid out like an agent home screen: a headline, a
// strip on the prompt for the repo, the tool profile and the environment, and
// only how-to-run controls inside the prompt. A session belongs to no chat
// (reference/agents-and-chats.md, decision 56): it starts in the workspace's
// sessions home. Continuing a session stays where that one is, since its
// context comes from there.
export function NewSessionView({
  workspaceSlug,
  channelId: sourceChannelId,
  continueFromSessionId,
  startHarness,
  draft,
}: {
  workspaceSlug: string
  // With `continueFromSessionId`: the channel of the session to continue.
  channelId?: string
  continueFromSessionId?: string
  startHarness?: SessionHarness
  draft?: string
}) {
  const home = useSessionsHome(workspaceSlug)
  const {
    data: channels,
    isError: channelsFailed,
    refetch: refetchChannels,
  } = useQuery(workspaceChannelsQueryOptions(workspaceSlug))
  const homeId = home.data?.channelId
  const continuedId = continueFromSessionId ? sourceChannelId : undefined
  const channel: SessionChannel | undefined = !homeId
    ? undefined
    : continuedId && continuedId !== homeId
      ? channels
        ? {
            id: continuedId,
            name:
              openTextChannels(channels).find(
                (option) => option.id === continuedId
              )?.name ?? null,
            noChat: false,
          }
        : undefined
      : { id: homeId, name: null, noChat: true }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <HeaderNavControls className="-ml-2" withDivider />
        <span className="font-semibold">New session</span>
      </div>
      {channel ? (
        <NewSessionComposer
          workspaceSlug={workspaceSlug}
          channel={channel}
          continueFromSessionId={continueFromSessionId}
          startHarness={startHarness}
          draft={draft}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center pb-24">
          {home.isError || (continuedId && channelsFailed) ? (
            <div className="flex flex-col items-center gap-2 px-4 text-center text-sm text-muted-foreground">
              Couldn't load.
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  if (home.isError) void home.refetch()
                  if (channelsFailed) void refetchChannels()
                }}
              >
                Try again
              </Button>
            </div>
          ) : (
            <p className="px-4 text-center text-sm text-muted-foreground">
              Loading…
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function NewSessionComposer({
  workspaceSlug,
  channel,
  continueFromSessionId,
  startHarness,
  draft,
}: {
  workspaceSlug: string
  channel: SessionChannel
  continueFromSessionId?: string
  startHarness?: SessionHarness
  draft?: string
}) {
  const navigate = useNavigate()
  const socket = useSocket()
  const queryClient = useQueryClient()
  const { data: authSession } = authClient.useSession()
  const fileUpload = useFileUpload(channel.id)
  const mentionCandidates = useMentionCandidates(workspaceSlug, channel.id, {
    broadcasts: false,
    agent: false,
  })
  const [composerDraft, setComposerDraft] = useState<
    { id: string; text: string } | undefined
  >(() => (draft ? { id: crypto.randomUUID(), text: draft } : undefined))
  const { data: source } = useQuery({
    ...agentSessionQueryOptions(continueFromSessionId ?? ""),
    enabled: Boolean(continueFromSessionId),
  })
  const sourceTitle = source?.session.title ?? "a session"
  const clearStartContext = () =>
    void navigate({
      to: "/$workspaceSlug/session/new",
      params: { workspaceSlug },
      replace: true,
    })

  const code = useCodeTarget({
    workspaceSlug,
    channelId: channel.id,
    enabled: true,
  })
  const environment = useCodeEnvironment(workspaceSlug, code.repo)
  const toolProfile = useSessionToolProfile(workspaceSlug)
  // Claude Code and Codex run on the starter's own Claude subscription or
  // ChatGPT plan, so without one the start waits for a connect
  // (code-sessions-runbook.md chunks 7 and 8f), unless the picked model is
  // one a workspace AI provider pays for (LOR-190).
  const [harness, setHarness] = useSessionHarness(startHarness)
  const harnesses = useAvailableHarnesses()
  const claudeCode = harness === "claude_code"
  const claudeMode = useClaudeCodeMode()
  const modelChoice = useModelChoice(harness)
  const { isPending: modelsPending } = useQuery(
    agentModelsQueryOptions(harness, workspaceSlug)
  )
  const { data: accounts } = usePersonalAccounts()
  const noClaude = claudeCode && accounts?.claude.account === null
  const noChatgpt = harness === "codex" && accounts?.chatgpt.account === null
  // Unknown while the accounts or the models load.
  const needsOwnPlan = !modelsPending && !modelChoice.option?.keyProvider
  const needsClaude = noClaude && needsOwnPlan
  const [connectingClaude, setConnectingClaude] = useState(false)
  const needsChatgpt = noChatgpt && needsOwnPlan
  const [connectingChatgpt, setConnectingChatgpt] = useState(false)
  // With no plan and the models still loading, whether the picked model is
  // a workspace AI provider's is not known yet: nothing sends, and the
  // connect notice waits for the answer.
  // The accounts still loading block the send too, unless the loaded model
  // is one a workspace AI provider pays for.
  const keyPays = !modelsPending && Boolean(modelChoice.option?.keyProvider)
  const accountsPending =
    (claudeCode || harness === "codex") && accounts === undefined && !keyPays
  const payerUnknown =
    ((noClaude || noChatgpt) && modelsPending) || accountsPending
  const sessionStart = useSessionStart({ workspaceSlug, channel })
  const { handleSend } = useMessageSending({
    socket,
    queryClient,
    channelId: channel.id,
    currentUser: authSession?.user,
    sessionStart: sessionStart.handlers,
  })

  // Files dropped anywhere on the page attach to the first message, as in a
  // channel or session.
  const onDrop = useCallback(
    (files: File[]) => {
      if (files.length > 0) void fileUpload.addFiles(files)
    },
    [fileUpload.addFiles]
  )
  const { getRootProps, isDragActive } = useDropzone({
    onDrop,
    noClick: true,
    noKeyboard: true,
  })

  // Stable props for the memoized composer, so the page's re-renders (repo
  // and environment queries) reach it only when they change its input.
  const onComposerSend = useStableCallback(
    (content: string, options?: Parameters<typeof handleSend>[1]) =>
      handleSend(content, {
        mentions: [],
        ...options,
        startSession: true,
        ...(code.target
          ? {
              code: {
                ...code.target,
                ...(environment.selected
                  ? { environmentId: environment.selected.id }
                  : {}),
              },
              harness,
            }
          : {}),
        ...(toolProfile.agentProfileId
          ? { agentProfileId: toolProfile.agentProfileId }
          : {}),
        ...modelChoice.turn,
        ...(claudeCode ? { claudeCodeMode: claudeMode.mode } : {}),
        ...(continueFromSessionId
          ? {
              continueFrom: {
                id: continueFromSessionId,
                title: sourceTitle,
              },
            }
          : {}),
      })
  )
  const onComposerDraftConsumed = useCallback(
    () => setComposerDraft(undefined),
    []
  )
  const composerContext = useMemo(
    () => ({ type: "channel" as const, name: channel.name ?? "session" }),
    [channel.name]
  )
  const composerNotice = useMemo(
    () => (
      <SessionStartedNote
        session={sessionStart.started}
        workspaceSlug={workspaceSlug}
      />
    ),
    [sessionStart.started, workspaceSlug]
  )
  const composerLeadingTools = useMemo(
    () =>
      claudeCode ? (
        <ClaudeCodeModePicker
          value={claudeMode.mode}
          onChange={claudeMode.setMode}
        />
      ) : undefined,
    [claudeCode, claudeMode.mode, claudeMode.setMode]
  )
  // Where its code is, along the prompt card's top edge; the tools row under
  // the prompt keeps only how it runs.
  const composerHeader = useMemo(
    () => (
      <div className="flex min-h-10 min-w-0 items-center gap-1 border-border/70 border-b px-2 py-1.5 text-xs">
        <CodeTargetPicker
          workspaceSlug={workspaceSlug}
          channelId={channel.id}
          code={code}
        />
        {/* One group on the right: each pushing itself right left the
            first of them stranded mid-strip. */}
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1">
          <ToolProfilePicker profile={toolProfile} />
          {code.repo && (
            <EnvironmentPicker
              workspaceSlug={workspaceSlug}
              repo={code.repo}
              environment={environment}
            />
          )}
        </div>
      </div>
    ),
    [workspaceSlug, channel.id, code, toolProfile, environment]
  )
  const onHarness = useStableCallback(setHarness)
  const composerTools = useMemo(
    () => (
      <>
        <ModelPicker
          choice={modelChoice}
          harnesses={harnesses}
          onHarness={onHarness}
        />
        <EffortPicker choice={modelChoice} />
      </>
    ),
    [modelChoice, harnesses, onHarness]
  )

  return (
    <div
      {...getRootProps()}
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto pb-24"
    >
      <DropZoneOverlay isDragActive={isDragActive} />
      <div className="w-full max-w-3xl">
        <h1 className="mb-8 px-4 text-center font-semibold text-[28px] leading-tight tracking-tight text-balance">
          What should we work on?
        </h1>
        {continueFromSessionId && (
          <StartContextChip
            label="Continuing"
            removeLabel="Start without the earlier session"
            onRemove={clearStartContext}
          >
            <span className="min-w-0 truncate font-medium">{sourceTitle}</span>
          </StartContextChip>
        )}
        {needsClaude && (
          <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg border border-border/70 bg-foreground/[0.02] px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 text-muted-foreground">
              Claude Code runs on your own Claude subscription.
            </span>
            <Button size="xs" onClick={() => setConnectingClaude(true)}>
              Connect
            </Button>
          </div>
        )}
        <ClaudeConnectDialog
          open={connectingClaude}
          onOpenChange={setConnectingClaude}
        />
        {needsChatgpt && (
          <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg border border-border/70 bg-foreground/[0.02] px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 text-muted-foreground">
              Codex runs on your own ChatGPT plan.
            </span>
            <Button size="xs" onClick={() => setConnectingChatgpt(true)}>
              Connect
            </Button>
          </div>
        )}
        <ChatgptConnectDialog
          open={connectingChatgpt}
          onOpenChange={setConnectingChatgpt}
        />
        <MessageInput
          key={workspaceSlug}
          draftKey={`new-session:${workspaceSlug}`}
          composerDraft={composerDraft}
          onComposerDraftConsumed={onComposerDraftConsumed}
          context={composerContext}
          channelId={channel.id}
          destination="new"
          notice={composerNotice}
          header={composerHeader}
          leadingTools={composerLeadingTools}
          placeholder={`Ask ${HARNESS_LABELS[harness]} for changes, or attach screenshots`}
          sendBlocked={
            !code.target ||
            needsClaude ||
            needsChatgpt ||
            payerUnknown ||
            toolProfile.loading ||
            toolProfile.failed
          }
          tools={composerTools}
          onShiftTab={claudeCode ? claudeMode.cycle : undefined}
          onSend={onComposerSend}
          currentUserId={authSession?.user.id}
          mentionCandidates={mentionCandidates}
          pendingAttachments={fileUpload.attachments}
          addFiles={fileUpload.addFiles}
          removeAttachment={fileUpload.removeAttachment}
          clearAttachments={fileUpload.clearAttachments}
          getUploadedAttachments={fileUpload.getUploadedAttachments}
          isUploading={fileUpload.isUploading}
        />
        <div className="flex items-center justify-center gap-4 pt-1 text-muted-foreground text-xs">
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd>
            to start
          </span>
          {claudeCode && (
            <span className="flex items-center gap-1.5">
              <Kbd>⇧ Tab</Kbd>
              to change mode
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

// What the session starts with, above the prompt: the session being
// continued.
function StartContextChip({
  label,
  removeLabel,
  onRemove,
  children,
}: {
  label: string
  removeLabel: string
  onRemove: () => void
  children: ReactNode
}) {
  return (
    <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg border border-border/70 bg-foreground/[0.02] px-3 py-2 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      {children}
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className="ml-auto flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <HugeiconsIcon
          icon={Cancel01Icon}
          className="size-3.5"
          strokeWidth={2}
        />
      </button>
    </div>
  )
}
