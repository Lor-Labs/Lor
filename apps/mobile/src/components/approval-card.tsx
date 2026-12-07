import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon"
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon"
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon"
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon"
import LockKeyIcon from "@hugeicons/core-free-icons/LockKeyIcon"
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import {
  APPROVAL_BLOCK_FOLD_LINES,
  type ApprovalValueNode,
  approvalArgumentsJson,
  approvalBlockFolds,
  approvalNameLane,
  approvalValueNodes,
} from "@repo/utils/approval-values"
import * as Clipboard from "expo-clipboard"
import { useThemeColor } from "heroui-native/hooks"
import { useToast } from "heroui-native/toast"
import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import {
  answerSummary,
  PlanApprovalCard,
  QuestionApprovalCard,
  type ResolveExtra,
} from "@/components/claude-code-approval"
import { rememberClaudeCodeMode } from "@/components/claude-code-mode-picker"
import { Button } from "@/components/ui/button"
import { triggerHaptic } from "@/components/ui/haptics"
import { useWorkspace } from "@/context/workspace-context"
import {
  type ApprovalResolverSpec,
  resolverLabel,
  useCanResolveApproval,
  useMessageApprovals,
  useResolveChannelApproval,
} from "@/hooks/use-approvals"
import { useWorkspaceMembers } from "@/hooks/use-workspace-members"
import type { ChannelApproval } from "@/lib/api-types"
import { authClient } from "@/lib/auth-client"

export type ApprovalCardData = {
  id: string
  description: string
  toolName: string | null
  // A shell call's command, from an API that predates `input`.
  command?: string | null
  // Where the gated tool comes from: "Lor database", "Session sandbox".
  source?: string | null
  // The call's arguments as the model sent them, for any tool.
  input?: ChannelApproval["input"]
  // Why the sandbox flagged the call: "runs a command whose name is computed".
  reason?: string | null
  resolver: ApprovalResolverSpec | null
  resolverUserName: string | null
  // A Claude Code prompt: only the turn's sender decides it.
  onlyUserId?: string | null
  // A Claude Code plan waiting for approval: its Markdown.
  plan?: string | null
  // A Claude Code question: its questions, and once answered, the answers.
  questions?: ChannelApproval["questions"]
  answers?: ChannelApproval["answers"]
  status: "pending" | "approved" | "rejected" | "expired"
  resolvedBy: string | null
}

const RESOLVED_LABEL = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
} as const

type ApprovalViewMode = "details" | "json"

// 12px mono advances about this much per character: the name column's width.
const NAME_CHAR_WIDTH = 7.4

function approvalArguments(
  approval: ApprovalCardData
): Record<string, unknown> | null {
  if (approval.input) return approval.input.arguments
  return approval.command ? { command: approval.command } : null
}

// One approval gate under a Lor message. For a tool call: the tool's name
// and where it comes from, every value the model is about to send, then who
// decides; once decided, one line that opens to the same details. Nothing
// here knows the tool (@repo/utils/approval-values lays the values out).
// Buttons show only for people the resolver spec allows — the server
// re-checks on resolve regardless. Mirrors web's ApprovalGateView.
export function ApprovalGateCard({
  channelId,
  approval,
  onResolved,
}: {
  channelId: string
  approval: ApprovalCardData
  onResolved?: () => void
}) {
  const resolve = useResolveChannelApproval(channelId)
  const canResolve = useCanResolveApproval(
    approval.resolver,
    approval.onlyUserId
  )
  const { workspace } = useWorkspace()
  const { members } = useWorkspaceMembers(workspace?.slug ?? "")
  const { data: auth } = authClient.useSession()
  const warning = useThemeColor("warning")
  const [view, setView] = useState<ApprovalViewMode>("details")

  const onResolve = (
    resolution: "approve" | "reject",
    extra: ResolveExtra = {}
  ) => {
    resolve.mutate(
      {
        approvalId: approval.id,
        resolution,
        ...(extra.planMode ? { claudeCodeMode: extra.planMode } : {}),
        ...(extra.answers ? { answers: extra.answers } : {}),
      },
      {
        // The next message goes on in the mode the plan was approved with,
        // instead of planning again.
        onSuccess: () => {
          if (extra.planMode) rememberClaudeCodeMode(extra.planMode)
        },
        onSettled: () => onResolved?.(),
      }
    )
  }
  const statusLine = canResolve
    ? "Needs your approval"
    : resolverLabel(approval.resolver, approval.resolverUserName)

  if (approval.status === "pending" && approval.plan) {
    return (
      <PlanApprovalCard
        canResolve={canResolve}
        description={approval.description}
        onResolve={onResolve}
        pending={resolve.isPending}
        plan={approval.plan}
        statusLine={statusLine}
      />
    )
  }
  if (approval.status === "pending" && approval.questions) {
    return (
      <QuestionApprovalCard
        canResolve={canResolve}
        description={approval.description}
        onResolve={onResolve}
        pending={resolve.isPending}
        questions={approval.questions}
        statusLine={statusLine}
      />
    )
  }

  if (approval.status !== "pending") {
    const resolvedByName =
      approval.resolvedBy === auth?.user.id
        ? "you"
        : (members.find((member) => member.userId === approval.resolvedBy)
            ?.name ?? null)
    return (
      <ResolvedApprovalCard
        approval={approval}
        resolvedByName={resolvedByName}
      />
    )
  }

  const hasArguments = approvalArguments(approval) !== null
  return (
    <View className="rounded-lor-md border border-border bg-surface">
      <View className="flex-row items-center gap-three p-three">
        <View className="size-7 items-center justify-center rounded-lor-sm bg-warning-soft">
          <HugeiconsIcon
            color={warning}
            icon={LockKeyIcon}
            size={14}
            strokeWidth={2}
          />
        </View>
        <ApprovalName approval={approval} />
        {hasArguments ? <ViewToggle onView={setView} view={view} /> : null}
      </View>
      <ApprovalDetails
        approval={approval}
        className="border-t border-border p-three"
        view={view}
      />
      <View className="gap-three border-t border-border p-three">
        <View className="flex-row items-center gap-two">
          <View
            className={`size-1.5 rounded-full ${
              canResolve ? "bg-warning" : "bg-muted"
            }`}
          />
          <Text className="flex-1 text-sm leading-5 text-muted">
            {statusLine}
          </Text>
        </View>
        {canResolve ? (
          <View className="flex-row gap-two">
            <Button
              className="flex-1"
              isDisabled={resolve.isPending}
              onPress={() => onResolve("reject")}
              variant="secondary"
            >
              Reject
            </Button>
            <Button
              className="flex-1"
              isDisabled={resolve.isPending}
              onPress={() => onResolve("approve")}
            >
              Approve
            </Button>
          </View>
        ) : null}
      </View>
    </View>
  )
}

// A tool call: its own name, then where it comes from. Lor's own request
// (request_approval) has no call to show, so its line stands in.
function ApprovalName({ approval }: { approval: ApprovalCardData }) {
  if (!approval.toolName || approvalArguments(approval) === null) {
    return (
      <Text className="min-w-0 flex-1 text-sm font-medium leading-5 text-foreground">
        {approval.description}
      </Text>
    )
  }
  return (
    <View className="min-w-0 flex-1">
      <Text className="font-mono text-sm font-medium leading-5 text-foreground">
        {approval.toolName}
      </Text>
      {approval.source ? (
        <Text className="text-[13px] leading-[18px] text-muted">
          {approval.source}
        </Text>
      ) : null}
    </View>
  )
}

// One pill that flips between the laid-out values and the exact JSON.
function ViewToggle({
  view,
  onView,
}: {
  view: ApprovalViewMode
  onView: (view: ApprovalViewMode) => void
}) {
  const next = view === "details" ? "json" : "details"
  return (
    <Pressable
      accessibilityLabel={next === "json" ? "Show JSON" : "Show details"}
      accessibilityRole="button"
      className="h-7 items-center justify-center rounded-lor-sm bg-surface-secondary px-two active:bg-surface-tertiary"
      hitSlop={6}
      onPress={() => onView(next)}
    >
      <Text className="text-[13px] font-medium text-muted">
        {next === "json" ? "JSON" : "Details"}
      </Text>
    </Pressable>
  )
}

// What the call sends (laid out, or as its exact JSON) and why the sandbox
// flagged it.
function ApprovalDetails({
  approval,
  view,
  className = "",
}: {
  approval: ApprovalCardData
  view: ApprovalViewMode
  className?: string
}) {
  const warning = useThemeColor("warning")
  const args = approvalArguments(approval)
  if (!args && !approval.reason) return null
  const nodes = args ? approvalValueNodes(args) : []
  return (
    <View className={`gap-three ${className}`}>
      {args ? (
        view === "json" ? (
          <ArgumentsJson args={args} />
        ) : nodes.length > 0 ? (
          <ArgumentValues nodes={nodes} />
        ) : (
          <Text className="text-[13px] leading-5 text-muted">
            Sent with no values.
          </Text>
        )
      ) : null}
      {approval.reason ? (
        <View className="flex-row items-start gap-two">
          <View className="pt-[3px]">
            <HugeiconsIcon
              color={warning}
              icon={Alert02Icon}
              size={14}
              strokeWidth={2}
            />
          </View>
          <Text className="flex-1 text-[13px] leading-5 text-warning">
            Flagged because it {approval.reason}
          </Text>
        </View>
      ) : null}
      {approval.input?.truncated ? (
        <Text className="text-xs leading-[18px] text-muted">
          Very long values are cut short here.
        </Text>
      ) : null}
    </View>
  )
}

function ArgumentValues({
  nodes,
  nested = false,
}: {
  nodes: ApprovalValueNode[]
  nested?: boolean
}) {
  const lane = { width: approvalNameLane(nodes) * NAME_CHAR_WIDTH }
  const nameClass = "font-mono text-xs leading-5 text-muted"
  return (
    <View
      className={`gap-two ${nested ? "border-l border-border pl-three" : ""}`}
    >
      {nodes.map((node) =>
        node.kind === "scalar" ? (
          <View className="flex-row gap-three" key={node.name}>
            <Text className={nameClass} style={lane}>
              {node.name}
            </Text>
            <Text
              className={`flex-1 font-mono text-[13px] leading-5 ${
                node.tone === "empty" ? "text-muted" : "text-foreground"
              }`}
              selectable
            >
              {node.text}
            </Text>
          </View>
        ) : node.kind === "block" ? (
          <View className="gap-one" key={node.name}>
            <Text className={nameClass}>{node.name}</Text>
            <ValueBlock block={node} />
          </View>
        ) : (
          <View className="gap-one" key={node.name}>
            <View className="flex-row gap-three">
              <Text className={nameClass} style={lane}>
                {node.name}
              </Text>
              {node.summary ? (
                <Text className="text-xs leading-5 text-muted">
                  {node.summary}
                </Text>
              ) : null}
            </View>
            <ArgumentValues nested nodes={node.children} />
          </View>
        )
      )}
    </View>
  )
}

// Long text exactly as sent. A tall one folds and says how long it is.
function ValueBlock({
  block,
}: {
  block: Extract<ApprovalValueNode, { kind: "block" }>
}) {
  const [open, setOpen] = useState(false)
  const muted = useThemeColor("muted")
  const folds = approvalBlockFolds(block)
  const text = (
    <Text
      className="px-three py-two font-mono text-[13px] leading-[21px] text-foreground"
      numberOfLines={folds && !open ? APPROVAL_BLOCK_FOLD_LINES : undefined}
      selectable
    >
      {block.text}
    </Text>
  )
  return (
    <View className="overflow-hidden rounded-lor-sm border border-border bg-background">
      {folds && open ? (
        <ScrollView nestedScrollEnabled style={{ maxHeight: 480 }}>
          {text}
        </ScrollView>
      ) : (
        text
      )}
      {folds ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          className="flex-row items-center justify-between border-t border-border px-three py-two active:bg-surface-secondary"
          onPress={() => setOpen((value) => !value)}
        >
          <Text className="text-[13px] font-medium text-muted">
            {open
              ? "Show less"
              : block.lines > APPROVAL_BLOCK_FOLD_LINES
                ? `Show all ${block.lines} lines`
                : "Show all"}
          </Text>
          <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
            <HugeiconsIcon color={muted} icon={ArrowDown01Icon} size={14} />
          </View>
        </Pressable>
      ) : null}
    </View>
  )
}

// The call exactly as it is sent, to read or copy.
function ArgumentsJson({ args }: { args: Record<string, unknown> }) {
  const { toast } = useToast()
  const muted = useThemeColor("muted")
  const json = approvalArgumentsJson(args)
  const copy = () => {
    // Resolves false on web when the browser refuses the write.
    void Clipboard.setStringAsync(json)
      .catch(() => false)
      .then((copied) => {
        if (!copied) {
          toast.show({
            variant: "danger",
            label: "Couldn't copy. Select the text instead.",
          })
          return
        }
        triggerHaptic("soft")
        toast.show({ variant: "success", label: "Copied" })
      })
  }
  return (
    <View className="overflow-hidden rounded-lor-sm border border-border bg-background">
      <ScrollView nestedScrollEnabled style={{ maxHeight: 480 }}>
        <Text
          className="px-three py-two font-mono text-xs leading-5 text-foreground"
          selectable
        >
          {json}
        </Text>
      </ScrollView>
      <Pressable
        accessibilityLabel="Copy JSON"
        accessibilityRole="button"
        className="flex-row items-center justify-end gap-one border-t border-border px-three py-two active:bg-surface-secondary"
        onPress={copy}
      >
        <HugeiconsIcon color={muted} icon={Copy01Icon} size={14} />
        <Text className="text-[13px] font-medium text-muted">Copy</Text>
      </Pressable>
    </View>
  )
}

// A decided gate folds to one line and stays as the session's record; it
// opens to the same details, so what was approved or rejected stays readable.
function ResolvedApprovalCard({
  approval,
  resolvedByName,
}: {
  approval: ApprovalCardData
  resolvedByName: string | null
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<ApprovalViewMode>("details")
  const [success, muted] = useThemeColor(["success", "muted"])
  const approved = approval.status === "approved"
  const answered =
    approval.questions && approval.answers
      ? answerSummary(approval.questions, approval.answers)
      : null
  const hasArguments = approvalArguments(approval) !== null
  const hasDetails = hasArguments || !!approval.reason
  const isCall = hasArguments && !!approval.toolName
  return (
    <View className="rounded-lor-md border border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: hasDetails ? open : undefined }}
        className="flex-row items-center gap-three px-three py-two"
        disabled={!hasDetails}
        onPress={() => setOpen((value) => !value)}
      >
        <HugeiconsIcon
          color={approved ? success : muted}
          icon={approved ? Tick02Icon : Cancel01Icon}
          size={15}
          strokeWidth={2.5}
        />
        <View className="min-w-0 flex-1">
          <Text
            className={`text-[13px] leading-5 text-foreground ${
              isCall ? "font-mono" : ""
            }`}
            numberOfLines={isCall ? 1 : 2}
          >
            {isCall ? approval.toolName : approval.description}
          </Text>
          <Text className="text-xs text-muted" numberOfLines={2}>
            {approval.questions
              ? approved
                ? "Answered"
                : "Skipped"
              : RESOLVED_LABEL[approval.status]}
            {resolvedByName ? ` by ${resolvedByName}` : ""}
            {answered ? ` · ${answered}` : ""}
          </Text>
        </View>
        {hasDetails ? (
          <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
            <HugeiconsIcon color={muted} icon={ArrowDown01Icon} size={16} />
          </View>
        ) : null}
      </Pressable>
      {open && hasDetails ? (
        <View className="gap-three border-t border-border p-three">
          {hasArguments ? (
            <View className="flex-row items-center justify-between gap-two">
              <Text className="flex-1 text-[13px] text-muted">
                {approval.source ?? ""}
              </Text>
              <ViewToggle onView={setView} view={view} />
            </View>
          ) : null}
          <ApprovalDetails approval={approval} view={view} />
        </View>
      ) : null}
    </View>
  )
}

// The gate cards under a paused run's own message, one per gated call.
// Renders nothing unless this message's run paused on approvals. In a
// session they stay after the decision as its record (`threadRootId` lists
// resolved ones too); in chat they show only while pending.
export function MessageApprovalCard({
  channelId,
  messageId,
  threadRootId,
}: {
  channelId: string
  messageId: string
  threadRootId: string | null
}) {
  const approvals = useMessageApprovals(channelId, messageId, threadRootId)
  if (approvals.length === 0) return null
  return (
    <View className="gap-two pt-two">
      {approvals.map((approval) => (
        <ApprovalGateCard
          approval={approval}
          channelId={channelId}
          key={approval.id}
        />
      ))}
    </View>
  )
}
