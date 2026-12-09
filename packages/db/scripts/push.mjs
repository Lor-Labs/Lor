import { spawn } from "node:child_process"

// `pnpm db:push [--url <url>]` — optionally override the target database (e.g. to
// push the schema to a throwaway eval DB) without touching your .env DATABASE_URL.
// The url is applied to the spawned processes' env only, so drizzle.config.ts
// (dialect/schema/out) is otherwise unchanged. Any other flags (--force, etc.)
// pass straight through to `drizzle-kit push`. The scripts in BEFORE_PUSH run
// first: drizzle-kit can't create extensions, and a push that drops columns
// must not run before their data is moved.
const argv = process.argv.slice(2)
const passthrough = []
let url

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === "--url" || arg === "-u") {
    const next = argv[i + 1]
    if (!next || next.startsWith("-")) {
      console.error(`${arg} requires a value`)
      process.exit(1)
    }
    url = next
    i += 1
  } else if (arg.startsWith("--url=")) {
    url = arg.slice("--url=".length)
  } else if (arg.startsWith("-u=")) {
    url = arg.slice("-u=".length)
  } else {
    passthrough.push(arg)
  }
}

const env = { ...process.env }
if (url) env.DATABASE_URL = url

// Help runs no data script.
const wantsHelp = passthrough.some((arg) => arg === "--help" || arg === "-h")

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      env,
      shell: process.platform === "win32",
    })
    child.on("exit", (code) => resolve(code ?? 1))
  })
}

// Before the push, in order: extensions, then data moves the push would
// otherwise destroy (agents-from-channels.ts copies each channel's agent
// settings onto `agent` rows before their columns are dropped), then a
// column drop the push would otherwise ask a question about, then the bot
// users the push's foreign key from `agent.id` needs, then each Loop's agent
// (loop-agents.ts adds and fills `loop.agent_id` once), then the column a
// hidden chat was kept in (chat-hide-removed.ts), then each code session's
// open pull request (session-open-pull-requests.ts adds and fills it once),
// then the starting agent of each open session as its subscriber
// (agent-session-subscriptions.ts, once), then the `channel` conversation
// kind its index needs committed first (agent-conversation-channel-kind.ts).
const BEFORE_PUSH = [
  "src/scripts/ensure-extensions.ts",
  "src/scripts/agents-from-channels.ts",
  "src/scripts/agent-facts-unscoped.ts",
  "src/scripts/agent-conversations.ts",
  "src/scripts/agent-bot-users.ts",
  "src/scripts/chat-member-table.ts",
  "src/scripts/loop-agents.ts",
  "src/scripts/chat-hide-removed.ts",
  "src/scripts/session-open-pull-requests.ts",
  "src/scripts/agent-session-subscriptions.ts",
  "src/scripts/agent-conversation-channel-kind.ts",
]

// After the push, which creates their tables and columns: one-time fills.
// Linked Discord chats become places before chats nobody is in are filled,
// and agents on a face no longer offered become the little guy
// (agent-faces.ts needs `agent.color`).
const AFTER_PUSH = [
  "src/scripts/discord-places.ts",
  "src/scripts/agent-faces.ts",
]

// The chat members fill runs only on the push that brings chat lists
// (asked before the push, which adds channel_member.pinned_at): later, a
// chat nobody is in is one everyone left, and must stay empty.
const CHAT_MEMBERS = "src/scripts/chat-members.ts"
const CHAT_MEMBERS_NOT_NEEDED = 10

let code = 0
if (wantsHelp) {
  code = await run("drizzle-kit", ["push", ...passthrough])
} else {
  let fillChats = false
  const check = await run("tsx", [CHAT_MEMBERS, "--needed"])
  if (check === 0) fillChats = true
  else if (check !== CHAT_MEMBERS_NOT_NEEDED) code = check
  for (const script of BEFORE_PUSH) {
    if (code !== 0) break
    code = await run("tsx", [script])
  }
  if (code === 0) code = await run("drizzle-kit", ["push", ...passthrough])
  for (const script of fillChats ? [...AFTER_PUSH, CHAT_MEMBERS] : AFTER_PUSH) {
    if (code !== 0) break
    code = await run("tsx", [script])
  }
}
process.exitCode = code
