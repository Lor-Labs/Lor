import type { ApprovalCardData } from "@/components/chat/approval-card"
import type { ChannelProposal, ProposalOperation } from "@/lib/api-types"

// Sample data for the /design page. Ids only need to be unique here.
const ENG_CHANNEL = "c0000000-0000-4000-8000-00000000e001"
const DEPLOY_LOOP = "c0000000-0000-4000-8000-00000000f001"
const GITHUB_CONNECTION = "c0000000-0000-4000-8000-00000000a001"

export const SAMPLE_CHANNEL_NAMES = new Map([[ENG_CHANNEL, "eng"]])

function op(
  position: number,
  spec: ProposalOperation["spec"],
  extra: Partial<Pick<ProposalOperation, "result" | "error">> = {}
): ProposalOperation {
  return {
    id: `op-${position}`,
    position,
    kind: spec.op,
    spec,
    result: null,
    error: null,
    ...extra,
  }
}

function proposal(
  id: string,
  fields: Partial<ChannelProposal> & Pick<ChannelProposal, "operations">
): ChannelProposal {
  return {
    id,
    channelId: ENG_CHANNEL,
    cardMessageId: `card-${id}`,
    authorType: "agent",
    authorUserId: null,
    rationale:
      "The team asked for a dedicated place for support requests. This creates it with a topic so people know what goes there; nothing changes until someone approves.",
    evidence: [],
    status: "pending",
    resolvedByUserId: null,
    resolvedAt: null,
    appliedAt: null,
    resolutionNote: null,
    createdAt: "2026-10-09T15:04:00.000Z",
    requiredPermissions: {},
    ...fields,
  }
}

const supportChannel = op(0, {
  op: "create_channel",
  name: "support",
  topic: "Customer and internal support requests",
})

export type ProposalSample = {
  label: string
  lorSays: string
  proposal: ChannelProposal
  canResolve: boolean
  resolverName?: string
}

export const PROPOSAL_SAMPLES: ProposalSample[] = [
  {
    label: "Needs your approval, one change",
    lorSays:
      "I've filed a proposal to create #support. Approve it and I'll confirm here.",
    proposal: proposal("p1", { operations: [supportChannel] }),
    canResolve: true,
  },
  {
    label: "Several changes, a secret to fill in, sources behind Why",
    lorSays:
      "Here's the docs search tool with an approval gate, plus a webhook for deploy notices.",
    proposal: proposal("p2", {
      rationale:
        "You want Lor to answer questions from the product docs. The docs API needs a key, so the tool asks for it at approval. Admins approve each search because results can include unreleased pages.",
      evidence: [
        {
          kind: "url",
          ref: "https://developers.notion.com/reference/post-search",
        },
        { kind: "url", ref: "https://docs.github.com/en/webhooks" },
      ],
      operations: [
        op(0, {
          op: "create_custom_tool",
          name: "search_docs",
          description: "Search the product docs and return matching pages",
          argsSchema: { type: "object" },
          method: "POST",
          urlTemplate: "https://api.docs.lor.chat/v1/search",
          headers: {},
          bodyTemplate: null,
          requiredSecrets: ["DOCS_API_KEY"],
        }),
        op(1, {
          op: "set_approval_policy",
          target: { kind: "created", opPosition: 0 },
          resolverKind: "role",
          resolverRole: "admin",
        }),
        op(2, {
          op: "create_webhook",
          channel: { kind: "existing", id: ENG_CHANNEL },
          name: "deploys",
        }),
      ],
    }),
    canResolve: true,
  },
  {
    label: "Pending, but you can't approve it",
    lorSays: "I've proposed #support. An admin needs to approve it.",
    proposal: proposal("p3", { operations: [supportChannel] }),
    canResolve: false,
  },
  {
    label: "Applying",
    lorSays: "Approved, applying now.",
    proposal: proposal("p4", {
      status: "approved",
      operations: [
        op(0, {
          op: "create_loop",
          channel: { kind: "existing", id: ENG_CHANNEL },
          name: "Morning digest",
          instructions:
            "Summarize yesterday's merged PRs and open incidents for the team.",
          schedule: "0 9 * * 1-5",
          timezone: null,
          endCondition: null,
          endAfter: null,
        }),
      ],
    }),
    canResolve: true,
  },
  {
    label: "Applied, with results to copy and a setup step",
    lorSays: "Done. The webhook URL is on the card; Linear needs one sign-in.",
    proposal: proposal("p5", {
      status: "applied",
      resolvedByUserId: "u-maya",
      operations: [
        op(0, supportChannel.spec, { result: { resourceId: ENG_CHANNEL } }),
        op(
          1,
          {
            op: "create_webhook",
            channel: { kind: "created", opPosition: 0 },
            name: "intake-form",
          },
          {
            result: {
              url: "https://api.lor.chat/v1/hooks/wh_8f3k2m9q1x7c4b6n",
            },
          }
        ),
        op(
          2,
          {
            op: "create_mcp_server",
            name: "Linear",
            description: "",
            url: "https://mcp.linear.app/sse",
            authMode: "oauth",
          },
          {
            result: {
              setupNote:
                "Sign in to Linear in Settings, Integrations to finish setup.",
            },
          }
        ),
      ],
    }),
    canResolve: true,
    resolverName: "Maya Okafor",
  },
  {
    label: "Rejected with a note",
    lorSays: "Got it, I'll revise.",
    proposal: proposal("p6", {
      status: "rejected",
      resolvedByUserId: "u-dev",
      resolutionNote: "Let's call it #help and keep it to the support team.",
      operations: [supportChannel],
    }),
    canResolve: true,
    resolverName: "Dev Patel",
  },
  {
    label: "Couldn't apply",
    lorSays: "That didn't go through.",
    proposal: proposal("p7", {
      status: "failed",
      resolutionNote: "Stopped at the first change. Nothing was applied.",
      operations: [
        op(0, supportChannel.spec, {
          error: "A channel named #support already exists.",
        }),
      ],
    }),
    canResolve: true,
  },
  {
    label: "Rewrites the workspace instructions",
    lorSays: "Proposed an update to LOR.md with the new release rules.",
    proposal: proposal("p8", {
      operations: [
        op(0, {
          op: "update_instructions",
          content:
            "# How we work\n\n- Releases go out Tuesdays and Thursdays.\n- Hotfixes need a second reviewer.\n- Post release notes in #eng after each deploy.",
        }),
      ],
    }),
    canResolve: true,
  },
  {
    label: "Every other kind of change",
    lorSays: "A few configuration changes for #eng.",
    proposal: proposal("p9", {
      operations: [
        op(0, {
          op: "update_loop",
          loopId: DEPLOY_LOOP,
          schedule: "0 8 * * 1-5",
          name: "Deploy watch",
        }),
        op(1, {
          op: "set_trigger",
          connectionId: GITHUB_CONNECTION,
          event: "pull_request.merged",
          channel: { kind: "existing", id: ENG_CHANNEL },
          post: true,
          actInstructions: null,
        }),
        op(2, {
          op: "create_agent_profile",
          name: "Release captain",
          toolAccess: {
            connectors: {
              github: { mode: "workspace" },
              linear: { mode: "workspace" },
            },
            mcpServers: {},
            builtins: { artifacts: { mode: "off" } },
          },
          customTools: [],
        }),
        op(3, {
          op: "assign_agent_profile",
          agentId: "00000000-0000-4000-8000-0000000000a1",
          profile: { kind: "created", opPosition: 2 },
        }),
      ],
    }),
    canResolve: true,
  },
]

export type ApprovalSample = {
  label: string
  lorSays: string
  approval: ApprovalCardData
  canResolve: boolean
  resolvedByName?: string
}

const SQL_WRITE = {
  arguments: {
    sql: "UPDATE agent_session SET archived_at = NULL, archived_by_id = NULL WHERE id = '2f834571-06e4-469b-ab90-caddbb74f3af';",
  },
  truncated: false,
}

const SEND_EMAIL = {
  arguments: {
    to: "beta-list@lor.chat",
    subject: "Lor 0.9: agents in every chat",
    body: "Hi all,\n\nAgents now live in every chat, and each one keeps its own memory. The full notes are on the changelog.",
    send_at: "2026-12-07T09:00:00Z",
  },
  truncated: false,
}

const PROBE_SCRIPT = [
  "cd apps/api && cat > probe.test.ts <<'EOF'",
  'import assert from "node:assert/strict"',
  'import test from "node:test"',
  'import { db } from "#models/db.js"',
  "",
  'test("list sort keeps due dates", async () => {',
  "  const rows = await db.select().from(tasks)",
  "  assert.ok(rows.length > 0)",
  ...Array.from(
    { length: 30 },
    (_, index) =>
      `  assert.ok(rows[${index}].dueAt <= rows[${index + 1}].dueAt)`
  ),
  "})",
  "EOF",
  "node --test probe.test.ts",
].join("\n")

const SQL_APPROVAL = {
  description: "Use execute_sql_lor_write",
  planId: null,
  target: "mcp_tool:d0e0e497-99e9-4cce-94d8-aa552d9c3cf8:execute_sql_lor_write",
  source: "Lor database",
  input: SQL_WRITE,
  toolName: "execute_sql_lor_write",
  resolverUserName: null,
}

const EMAIL_APPROVAL = {
  description: "Use send_email",
  planId: null,
  target: "custom_tool:00000000-0000-4000-8000-0000000000e1",
  source: "API tool",
  input: SEND_EMAIL,
  toolName: "send_email",
  resolverUserName: null,
}

export const APPROVAL_SAMPLES: ApprovalSample[] = [
  {
    label: "One long value",
    lorSays:
      "Found it. The cleanup loop archived it on Friday. Clearing two fields on its row brings it back.",
    approval: {
      ...SQL_APPROVAL,
      id: "a6",
      resolver: { kind: "any_member" },
      status: "pending",
      resolvedBy: null,
    },
    canResolve: true,
  },
  {
    label: "Several values, one of them long",
    lorSays: "The release notes are ready to go out.",
    approval: {
      ...EMAIL_APPROVAL,
      id: "a1",
      resolver: { kind: "any_member" },
      status: "pending",
      resolvedBy: null,
    },
    canResolve: true,
  },
  {
    label: "Lists and groups",
    lorSays: "I'll put the planning session on everyone's calendar.",
    approval: {
      id: "a7",
      description: "Use create_event",
      planId: null,
      target: "mcp_tool:00000000-0000-4000-8000-0000000000c1:create_event",
      source: "Google Calendar",
      input: {
        arguments: {
          title: "Q1 planning",
          start: "2026-12-09T15:00:00-08:00",
          minutes: 45,
          attendees: ["maya@acme.com", "dev@acme.com", "sam@lor.chat"],
          reminder: { method: "email", before: 30 },
          notify: true,
          location: "",
        },
        truncated: false,
      },
      toolName: "create_event",
      resolver: { kind: "any_member" },
      resolverUserName: null,
      status: "pending",
      resolvedBy: null,
    },
    canResolve: true,
  },
  {
    label: "A lot of text, and a call the sandbox flagged",
    lorSays: "I'll check the sort order with a quick probe.",
    approval: {
      id: "a5",
      description: "Run a command: cd apps/api && …",
      command: PROBE_SCRIPT,
      source: "Session sandbox",
      input: {
        arguments: { command: PROBE_SCRIPT, timeout: 120 },
        truncated: false,
      },
      reason: "runs a command whose name is computed",
      planId: null,
      target: null,
      toolName: "bash",
      resolver: { kind: "any_member" },
      resolverUserName: null,
      status: "pending",
      resolvedBy: null,
    },
    canResolve: true,
  },
  {
    label: "Someone else approves",
    lorSays: "Waiting for approval before I continue.",
    approval: {
      ...SQL_APPROVAL,
      id: "a2",
      resolver: { kind: "role", role: "admin" },
      status: "pending",
      resolvedBy: null,
    },
    canResolve: false,
  },
  {
    label: "Lor asks on its own (no tool call to show)",
    lorSays: "Waiting for approval before I continue.",
    approval: {
      id: "a8",
      description:
        "Sending the release notes to the 42 people on the beta list",
      planId: null,
      target: null,
      toolName: "request_approval",
      resolver: { kind: "any_member" },
      resolverUserName: null,
      status: "pending",
      resolvedBy: null,
    },
    canResolve: true,
  },
  {
    label: "Approved",
    lorSays: "Waiting for approval before I continue.",
    approval: {
      ...SQL_APPROVAL,
      id: "a3",
      resolver: { kind: "any_member" },
      status: "approved",
      resolvedBy: "u1",
    },
    canResolve: true,
    resolvedByName: "Maren Okafor",
  },
  {
    label: "Rejected",
    lorSays: "Waiting for approval before I continue.",
    approval: {
      ...EMAIL_APPROVAL,
      id: "a4",
      resolver: { kind: "role", role: "admin" },
      status: "rejected",
      resolvedBy: "u2",
    },
    canResolve: false,
    resolvedByName: "you",
  },
]
