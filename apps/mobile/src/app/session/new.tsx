import GitBranchIcon from "@hugeicons/core-free-icons/GitBranchIcon"
import GithubIcon from "@hugeicons/core-free-icons/GithubIcon"
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon"
import Wrench01Icon from "@hugeicons/core-free-icons/Wrench01Icon"
import { isValidNewBranchName } from "@repo/utils/github"
import { useQuery } from "@tanstack/react-query"
import { router, useLocalSearchParams } from "expo-router"
import { SymbolView } from "expo-symbols"
import { useThemeColor } from "heroui-native/hooks"
import { Spinner } from "heroui-native/spinner"
import { useEffect, useState } from "react"
import { ScrollView, Text, View } from "react-native"
import { ChatKeyboardLayout } from "@/components/chat-keyboard-layout"
import {
  ClaudeCodeModePicker,
  useClaudeCodeMode,
} from "@/components/claude-code-mode-picker"
import { ConnectOnWebNotice } from "@/components/connect-on-web-notice"
import { LorHuddle } from "@/components/lor-huddle"
import { MessageComposer } from "@/components/message-composer"
import { ModelPicker } from "@/components/model-picker"
import { PickerSheet } from "@/components/picker-sheet"
import { TargetChip } from "@/components/target-chip"
import { IconButton } from "@/components/ui/icon-button"
import { Screen } from "@/components/ui/screen"
import { StatePanel } from "@/components/ui/state-panel"
import { useSocketConnected } from "@/context/socket-context"
import { useWorkspace } from "@/context/workspace-context"
import { useModelChoice } from "@/hooks/use-agent-models"
import {
  branchesQueryOptions,
  codeTargetNote,
  useCodeTarget,
  useHarnessOptions,
  useSessionHarness,
} from "@/hooks/use-code-target"
import { useCodeEnvironment } from "@/hooks/use-environments"
import { usePersonalAccounts } from "@/hooks/use-personal-accounts"
import { useSendNewSession } from "@/hooks/use-session-start"
import {
  useSessionsHome,
  useSessionToolProfile,
} from "@/hooks/use-sessions-home"
import { useWorkspaceMentionCandidates } from "@/hooks/use-workspace-mention-candidates"
import { authClient } from "@/lib/auth-client"

type SessionChannel = { id: string; name: string | null; noChat: boolean }

// The environment sheet's value for "no environment".
const NO_ENVIRONMENT = "none"
// The branch sheet's "New Lor branch" row; the NUL keeps it from matching a
// real branch.
const AUTO_BRANCH_ITEM = "\u0000auto-branch"
// An empty code session: a prompt with its repo, tool profile and how it
// runs. A session belongs to no chat (reference/agents-and-chats.md,
// decision 56): it starts in the workspace's sessions home. Mirrors web's
// new-session-view.tsx.
export default function NewSessionScreen() {
  const params = useLocalSearchParams<{ draft?: string }>()
  const { workspace } = useWorkspace()
  const foreground = useThemeColor("foreground")
  const home = useSessionsHome(workspace?.slug ?? "")
  const channel: SessionChannel | undefined = home.data
    ? { id: home.data.channelId, name: null, noChat: true }
    : undefined

  return (
    <Screen className="bg-background" edges={["top", "bottom"]}>
      <View className="min-h-[60px] flex-row items-center gap-two border-b border-separator px-three">
        <IconButton
          accessibilityLabel="Back"
          onPress={() =>
            router.canGoBack() ? router.back() : router.replace("/")
          }
          variant="ghost"
        >
          <SymbolView
            name={{
              ios: "chevron.left",
              android: "arrow_back",
              web: "arrow_back",
            }}
            size={21}
            tintColor={foreground}
          />
        </IconButton>
        <Text className="min-w-0 flex-1 text-[17px] font-bold tracking-[-0.2px] text-foreground">
          New session
        </Text>
      </View>
      {channel ? (
        <NewSessionComposer
          channel={channel}
          draft={params.draft}
          // The tool profile pick is per workspace.
          key={workspace?.slug}
        />
      ) : home.isError ? (
        <StatePanel
          className="flex-1"
          detail="Go back and open New session again."
          title="Couldn't load"
        />
      ) : (
        <View className="flex-1 items-center justify-center">
          <Spinner accessibilityLabel="Loading" />
        </View>
      )}
    </Screen>
  )
}

function NewSessionComposer({
  channel,
  draft,
}: {
  channel: SessionChannel
  draft?: string
}) {
  const _muted = useThemeColor("muted")
  const isConnected = useSocketConnected()
  const { workspace } = useWorkspace()
  const { data: auth } = authClient.useSession()
  const [sheet, setSheet] = useState<
    "tools" | "repo" | "branch" | "base" | "environment" | null
  >(null)
  const [isSending, setIsSending] = useState(false)
  const workspaceSlug = workspace?.slug ?? ""
  const code = useCodeTarget({
    workspaceSlug,
    channelId: channel.id,
    enabled: true,
  })
  // Which environment's env files the session writes, per repo.
  const environment = useCodeEnvironment(workspaceSlug, code.repo, true)
  const toolProfile = useSessionToolProfile(workspaceSlug)
  // Claude Code and Codex run on the starter's own Claude subscription or
  // ChatGPT plan (connecting them is on web for now), unless the picked
  // model is one a workspace AI provider pays for (LOR-190).
  const [harness, setHarness] = useSessionHarness()
  const harnessOptions = useHarnessOptions()
  const claudeCode = harness === "claude_code"
  const modelChoice = useModelChoice(harness, { workspaceSlug })
  const codex = harness === "codex"
  const { data: accounts } = usePersonalAccounts(claudeCode || codex)
  const noClaude = claudeCode && accounts?.claude.account === null
  const noChatgpt = codex && accounts?.chatgpt.account === null
  const catalogLoaded = modelChoice.catalog !== undefined
  const catalogFailed = modelChoice.catalogFailed
  // Unknown while the accounts or the models load. A failed catalog shows
  // its retry instead of the connect notice; a send with no model is still
  // valid, and the server checks who pays.
  const needsOwnPlan = catalogLoaded && !modelChoice.option?.keyProvider
  const needsClaude = noClaude && needsOwnPlan
  const needsChatgpt = noChatgpt && needsOwnPlan
  // Nothing sends until the accounts are known, or, with no plan, until the
  // models say whether a workspace AI provider pays.
  const payerUnknown =
    ((claudeCode || codex) && accounts === undefined) ||
    ((noClaude || noChatgpt) && !catalogLoaded && !catalogFailed)
  const claudeCodeMode = useClaudeCodeMode()
  const [branchQuery, setBranchQuery] = useState("")
  const [debouncedBranchQuery, setDebouncedBranchQuery] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedBranchQuery(branchQuery), 200)
    return () => clearTimeout(timer)
  }, [branchQuery])
  // Typing filters the branches already loaded at once; GitHub's name search
  // runs behind it and adds the ones past the first page.
  const branchSheetOpen = sheet === "branch" || sheet === "base"
  const listedBranches = useQuery({
    ...branchesQueryOptions(workspaceSlug, channel.id, code.repo, ""),
    enabled: branchSheetOpen && Boolean(code.repo),
  })
  const branchSearch = debouncedBranchQuery.trim()
  const searchedBranches = useQuery({
    ...branchesQueryOptions(workspaceSlug, channel.id, code.repo, branchSearch),
    enabled: branchSheetOpen && Boolean(code.repo) && branchSearch !== "",
    placeholderData: (previous) => previous,
  })
  const branchOptions = [
    ...new Set([
      ...(listedBranches.data?.branches ?? []),
      ...(searchedBranches.data?.branches ?? []),
      ...(code.branch ? [code.branch] : []),
    ]),
  ].map((branch) => ({
    value: branch,
    label: branch,
    badge: branch === code.defaultBranch ? "default" : null,
  }))
  const searchingBranches =
    searchedBranches.isFetching ||
    branchQuery.trim() !== debouncedBranchQuery.trim()
  const send = useSendNewSession(channel)
  const mentions = useWorkspaceMentionCandidates({
    workspaceSlug: workspace?.slug ?? "",
    currentUserId: auth?.user.id,
    broadcasts: false,
  })
  const accessory = (
    <View className="mb-two gap-two">
      {needsClaude ? (
        <ConnectOnWebNotice workspaceSlug={workspaceSlug}>
          Claude Code runs on your own Claude subscription. Connect it on the
          web, or pick another agent.
        </ConnectOnWebNotice>
      ) : needsChatgpt ? (
        <ConnectOnWebNotice workspaceSlug={workspaceSlug}>
          Codex runs on your own ChatGPT plan. Connect it on the web, or pick
          another agent.
        </ConnectOnWebNotice>
      ) : null}
      {/* Where the session works: its repo and branch. */}
      <View className="flex-row flex-wrap items-center gap-two">
        {code.status === "ready" && code.repo ? (
          <>
            <TargetChip
              hint="Chooses the repository the session works in"
              icon={GithubIcon}
              label={code.repo}
              onPress={() => setSheet("repo")}
            />
            {code.branch ? (
              <>
                <TargetChip
                  hint="Chooses the branch the session works on, or makes a new one"
                  icon={GitBranchIcon}
                  label={
                    code.newBranch ??
                    (code.autoBranch ? "New Lor branch" : code.branch)
                  }
                  onPress={() => setSheet("branch")}
                />
                {/* A new branch's base, in sight: the session's diff and
                    pull request count from it. */}
                {code.newBranch || code.autoBranch ? (
                  <>
                    <Text className="text-[13px] text-muted">from</Text>
                    <TargetChip
                      hint="Chooses the branch the new one is made from"
                      icon={GitBranchIcon}
                      label={code.branch}
                      onPress={() => setSheet("base")}
                    />
                  </>
                ) : null}
              </>
            ) : (
              <Spinner size="sm" />
            )}
          </>
        ) : (
          <Text className="min-w-0 shrink text-[13px] text-muted">
            {codeTargetNote(code.status)}
          </Text>
        )}
      </View>
      {/* What it runs with: the model (and its agent, picked in the same
          sheet), Claude Code's mode, then the repo's environment. */}
      <ScrollView
        contentContainerClassName="items-center gap-two"
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
      >
        <ModelPicker
          choice={modelChoice}
          harnesses={harnessOptions}
          onHarness={setHarness}
        />
        {catalogFailed ? (
          <TargetChip
            hint="Loads the models again"
            label="Models didn't load · Retry"
            onPress={modelChoice.retryCatalog}
          />
        ) : null}
        {claudeCode ? <ClaudeCodeModePicker /> : null}
        {toolProfile.failed ? (
          <TargetChip
            hint="Loads the workspace's tool profiles again"
            icon={Wrench01Icon}
            label="Tools didn't load · Retry"
            onPress={toolProfile.retry}
          />
        ) : toolProfile.selected ? (
          <TargetChip
            hint="Chooses the tool profile the session works with"
            icon={Wrench01Icon}
            label={toolProfile.selected.name}
            onPress={() => setSheet("tools")}
          />
        ) : null}
        {/* Only for a repo that has environments; they are made on the
            web. */}
        {code.status === "ready" && environment.loading ? (
          <Spinner accessibilityLabel="Loading environments" size="sm" />
        ) : code.status === "ready" && environment.failed ? (
          // Without the list the remembered environment can't apply: the
          // session would start without one unless this is retried.
          <TargetChip
            hint="Loads the repo's environments again"
            icon={Settings02Icon}
            label="Environments didn't load · Retry"
            onPress={environment.retry}
          />
        ) : code.status === "ready" && environment.environments.length > 0 ? (
          <TargetChip
            hint="Chooses the environment whose env files the session uses"
            icon={Settings02Icon}
            label={environment.selected?.name ?? "No environment"}
            onPress={() => setSheet("environment")}
          />
        ) : null}
      </ScrollView>
    </View>
  )

  return (
    <>
      <ChatKeyboardLayout
        renderComposer={({ inputNativeID, onCustomInputViewChange }) => (
          <MessageComposer
            accessibilityLabel="Ask Lor"
            channelId={channel.id}
            channelName="session"
            initialDraft={draft ?? ""}
            inputNativeID={inputNativeID}
            isConnected={isConnected}
            isMentionCandidatesLoading={mentions.isLoading}
            isSending={isSending}
            mentionCandidates={mentions.candidates}
            mentionCandidatesError={mentions.error}
            onCustomInputViewChange={onCustomInputViewChange}
            onSend={async (content, attachments) => {
              setIsSending(true)
              try {
                await send(
                  content,
                  attachments,
                  code.target
                    ? {
                        ...code.target,
                        harness,
                        ...(environment.selected
                          ? { environmentId: environment.selected.id }
                          : {}),
                      }
                    : undefined,
                  {
                    ...modelChoice.turn,
                    ...(claudeCode ? { claudeCodeMode } : {}),
                  },
                  toolProfile.agentProfileId
                )
              } finally {
                setIsSending(false)
              }
            }}
            placeholder="Ask Lor to work on the code…"
            sendBlocked={
              // A failed environment list must not start the session without
              // the remembered environment's env files: retry first.
              !code.target ||
              environment.loading ||
              (environment.failed && !environment.selected) ||
              needsClaude ||
              needsChatgpt ||
              payerUnknown ||
              toolProfile.loading ||
              toolProfile.failed
            }
            topAccessory={accessory}
          />
        )}
        renderMessageList={() => (
          <View className="flex-1 justify-end px-four pb-two">
            <View
              accessibilityElementsHidden
              className="flex-1 items-center justify-center opacity-[0.06]"
              importantForAccessibility="no-hide-descendants"
            >
              <LorHuddle size={160} />
            </View>
          </View>
        )}
      />
      <PickerSheet
        isOpen={sheet === "tools"}
        onOpenChange={(open) => setSheet(open ? "tools" : null)}
        onPick={(profileId) => {
          toolProfile.select(profileId)
          setSheet(null)
        }}
        options={toolProfile.profiles.map((profile) => ({
          value: profile.id,
          label: profile.name,
          badge:
            profile.isDefault && profile.name.toLowerCase() !== "default"
              ? "default"
              : null,
        }))}
        selected={toolProfile.selected?.id ?? null}
        title="Tools"
      />
      <PickerSheet
        emptyText="No repositories found"
        isOpen={sheet === "repo"}
        onOpenChange={(open) => setSheet(open ? "repo" : null)}
        onPick={(repo) => {
          code.pickRepo(repo)
          setSheet(null)
        }}
        options={code.repos.map((repo) => ({ value: repo, label: repo }))}
        search={{ placeholder: "Find a repository" }}
        selected={code.repo}
        title="Repository"
      />
      <PickerSheet
        create={{
          label: (name) =>
            isValidNewBranchName(name) ? `Create ${name}` : null,
          onCreate: (name) => {
            code.createBranch(name)
            setSheet(null)
          },
        }}
        emptyText={
          searchingBranches ? "Searching GitHub…" : "No branches found"
        }
        isOpen={sheet === "branch"}
        loading={searchingBranches && branchQuery.trim() !== ""}
        onOpenChange={(open) => setSheet(open ? "branch" : null)}
        onPick={(branch) => {
          if (branch === AUTO_BRANCH_ITEM) code.pickAutoBranch()
          else code.pickBranch(branch)
          setSheet(null)
        }}
        options={[
          {
            value: AUTO_BRANCH_ITEM,
            label: "New Lor branch",
            detail: "Named after a far-off place, like lor/riverwood-3f9a2c",
          },
          ...branchOptions,
        ]}
        search={{ placeholder: "Find a branch", onQueryChange: setBranchQuery }}
        selected={
          code.newBranch
            ? null
            : code.autoBranch
              ? AUTO_BRANCH_ITEM
              : code.branch
        }
        title="Branch"
      />
      <PickerSheet
        emptyText={
          searchingBranches ? "Searching GitHub…" : "No branches found"
        }
        isOpen={sheet === "base"}
        loading={searchingBranches && branchQuery.trim() !== ""}
        onOpenChange={(open) => setSheet(open ? "base" : null)}
        onPick={(branch) => {
          code.pickBase(branch)
          setSheet(null)
        }}
        options={branchOptions}
        search={{ placeholder: "Find a branch", onQueryChange: setBranchQuery }}
        selected={code.branch}
        title="New branch from"
      />
      <PickerSheet
        isOpen={sheet === "environment"}
        onOpenChange={(open) => setSheet(open ? "environment" : null)}
        onPick={(value) => {
          environment.select(value === NO_ENVIRONMENT ? null : value)
          setSheet(null)
        }}
        options={[
          {
            value: NO_ENVIRONMENT,
            label: "None",
            detail: "The session starts without env files.",
          },
          ...environment.environments.map((env) => ({
            value: env.id,
            label: env.name,
            detail: env.sandboxMemoryMb
              ? `${env.sandboxMemoryMb / 1024} GB sandbox`
              : undefined,
          })),
        ]}
        selected={environment.selected?.id ?? NO_ENVIRONMENT}
        title="Environment"
      />
    </>
  )
}
