import { z } from "zod"
import { blankToUndefined, sharedServerFields } from "./server-fields.js"

/** Adds a protocol to a URL if missing. Defaults to http:// for localhost/loopback, https:// otherwise. */
const addProtocol = (url: string) => {
  const trimmed = url.trim()
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://"))
    return trimmed
  const isLocal =
    trimmed.startsWith("localhost") || trimmed.startsWith("127.0.0.1")
  return isLocal ? `http://${trimmed}` : `https://${trimmed}`
}

/** 100 MB default — keep in sync with client.ts */
const DEFAULT_MAX_FILE_UPLOAD_SIZE = 100 * 1024 * 1024
const DEFAULT_REALTIME_CORS_ORIGIN =
  "http://localhost:3000,http://localhost:3001,tauri://localhost"

const defaultedString = (fallback: string) =>
  z.preprocess(blankToUndefined, z.string().min(1).default(fallback))

const serverSchema = z.object({
  ...sharedServerFields,
  // Throwaway database for the Lor eval harness (`pnpm --filter @repo/lor
  // eval`). When unset, the eval is skipped. Read by the eval bootstrap before
  // @repo/db loads, so it can point the shared client here instead of prod.
  EVAL_DB_URL: z.string().url().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  REALTIME_PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  REALTIME_CORS_ORIGIN: z.string().default(DEFAULT_REALTIME_CORS_ORIGIN),
  BETTER_AUTH_SECRET: z.string().min(1),
  // Optional server-only destination for account signup and waitlist notifications.
  SIGNUP_WEBHOOK_URL: z.preprocess(
    blankToUndefined,
    z
      .url({ protocol: /^https$/ })
      .or(
        z.url({
          protocol: /^http$/,
          hostname: /^(?:localhost|.*\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/,
        })
      )
      .optional()
  ),
  AI_GATEWAY_BASE_URL: z.preprocess(
    blankToUndefined,
    z.string().url().optional()
  ),
  // Main agent model (LOR-104), picked on the long-task eval
  // (`pnpm --filter @repo/lor eval:long`). GLM 5.3 Flash stays on small tasks:
  // it truncates citation ids and degenerates in long multi-tool runs.
  LOR_MODEL: defaultedString("deepseek/deepseek-v4.1-flash"),
  LOR_MODEL_FALLBACKS: defaultedString("moonshotai/kimi-k3"),
  // Gateway provider order for the main model and its fallbacks; a provider
  // that doesn't serve a model is skipped. DeepInfra serves DeepSeek with
  // ~97% cache hits. Kimi K3 streams stalled on DeepInfra, so Moonshot first.
  LOR_MODEL_PROVIDER_ORDER: defaultedString("moonshotai,deepinfra"),
  LOR_SMALL_MODEL: defaultedString("zai/glm-5.3-flash"),
  LOR_SMALL_MODEL_FALLBACKS: defaultedString("moonshotai/kimi-k3"),
  // Smallest real context window across LOR_MODEL and its fallbacks — the
  // one that actually binds, since the gateway may route to any of them
  // mid-run. Verified 2026-10-14 (gateway endpoints): mimo-v2.6-pro routes
  // list 1,048,576 to 1,050,000, kimi-k3 routes 1,000,000 to 1,048,576. Pi
  // gets every model's window capped at this, so it compacts in time for
  // all of them (pi-harness-runbook.md §4.4).
  LOR_CONTEXT_WINDOW: z.coerce.number().int().positive().default(1_000_000),
  // Agent-run limits (pi-harness-runbook.md §4.5): spend is the real limit,
  // the wall clock a backstop for a stuck run, and the per-call output cap
  // protects the context. Wall clock and credits are snapshotted onto each
  // agent_run row at creation, so a change never alters an in-flight run.
  AGENT_RUN_MAX_TOOL_OUTPUT_BYTES_PER_CALL: z.coerce
    .number()
    .int()
    .positive()
    .default(262_144),
  AGENT_RUN_MAX_WALL_MS: z.coerce.number().int().positive().default(7_200_000),
  AGENT_RUN_MAX_PROVIDER_RETRIES: z.coerce.number().int().min(0).default(3),
  AGENT_RUN_MAX_CREDITS: z.coerce.number().int().positive().default(2_000),
  // USD cost → credit conversion factor applied at debit time.
  CREDIT_CONVERSION_RATE: z.coerce.number().positive().default(1),
  // Bounds one file share_file copies from a session sandbox into artifacts.
  LOR_WORKBENCH_MAX_FILE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(104_857_600),
  // Blaxel sandbox provider, the primary one. The BL_* names are fixed —
  // @blaxel/core reads them from process.env directly.
  BL_API_KEY: z.string().min(1).optional(),
  BL_WORKSPACE: z.string().min(1).optional(),
  // Blaxel account that owns BL_WORKSPACE (GET /v0/accounts). Enables
  // sandbox-time metering from the Billing API; unset, nothing is metered.
  BL_ACCOUNT_ID: z.string().uuid().optional(),
  // Where session sandboxes are created. It must offer ephemeral volumes and
  // the egress proxy (us-pdx-1 checked 2026-10-23).
  BL_REGION: defaultedString("us-pdx-1"),
  // Custom domain registered in Blaxel for preview URLs (e.g.
  // preview.lor.chat), so a private preview's cookie is same-site with the
  // web app. Unset: Blaxel's own preview domain. A bare hostname, no scheme.
  LOR_PREVIEW_DOMAIN: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(
        /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i,
        "must be a bare hostname like preview.lor.chat"
      )
      .optional()
  ),
  // Boat (boat.dev), the fallback provider: a new session sandbox goes there
  // when Blaxel refuses for capacity. Unset: Blaxel only. Its sandboxes start
  // from the saved snapshot LOR_BOAT_TEMPLATE (packages/lor/sandbox-image/boat).
  BOAT_API_KEY: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  LOR_BOAT_TEMPLATE: defaultedString("lor-workbench"),
  // "boat": new sandboxes go to Boat first (QA, or a Blaxel outage);
  // existing ones stay where they are.
  LOR_SANDBOX_PRIMARY: z.enum(["blaxel", "boat"]).default("blaxel"),
  // Fly Sprites 2 for code sessions (reference/sprites-code-sessions.md).
  // "sprites": new code sessions are forks of the current workbench, the one
  // build-workbench.ts labels `lor-current` on Fly; existing sandboxes stay
  // where they are. Chat sessions stay on Blaxel. LOR_SPRITES_WORKBENCH
  // (`<sprite>:<checkpoint>`) pins one instead.
  SPRITES_TOKEN: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  LOR_SPRITES_WORKBENCH: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9_.-]*:[A-Za-z0-9][A-Za-z0-9_.:-]*$/, {
        message: "must be <sprite>:<checkpoint>, like lor-workbench-1:ready",
      })
      .optional()
  ),
  LOR_CODE_SANDBOX_PROVIDER: z.enum(["blaxel", "sprites"]).default("blaxel"),
  // Lor's preview relay (apps/preview-relay): a Sprite's previews, terminal
  // and session browser are served at `<label>.<its host>`, so it needs a
  // wildcard domain, like https://preview.lor.chat (http://localhost:4180
  // locally). Unset: Sprites sessions have no previews.
  LOR_PREVIEW_RELAY_URL: z.preprocess(
    blankToUndefined,
    z
      .string()
      .url()
      .refine(
        (value) => {
          const url = new URL(value)
          return /^https?:$/.test(url.protocol) && url.hostname.length > 0
        },
        { message: "must be an http(s) URL with a host" }
      )
      .optional()
  ),
  // Orgo (orgo.ai): agents' computers before the move to Blaxel
  // (reference/agent-computer.md). Only used to delete an older computer's
  // Orgo machine once it is rebuilt on Blaxel.
  ORGO_API_KEY: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  LOR_ORGO_WORKSPACE: defaultedString("lor-agent-computers"),
  // An agent's own computer: a Blaxel sandbox from this image
  // (packages/lor/computer-image, pushed with `bl push`). Unset: agents have
  // none.
  LOR_AGENT_COMPUTER_IMAGE: z.preprocess(
    blankToUndefined,
    z.string().min(1).optional()
  ),
  // Blaxel gives 2 vCPUs at 4 GB (Jacob, 2026-12-09: start small).
  LOR_AGENT_COMPUTER_MEMORY_GB: z.coerce
    .number()
    .int()
    .refine((gb) => [2, 4, 8, 16, 32].includes(gb), "must be 2, 4, 8, 16 or 32")
    .default(4),
  // The computer's Blaxel volume, its /root (files, browser logins). 8 GB is
  // the most Blaxel allowed one volume on our tier (2026-12-09).
  LOR_AGENT_COMPUTER_DISK_GB: z.coerce.number().int().min(1).default(8),
  // A computer unused this long has its sandbox deleted by Blaxel, memory
  // and all; its volume stays, and the next use boots a new sandbox on it.
  LOR_AGENT_COMPUTER_ASLEEP_TTL: z
    .string()
    .regex(/^\d+[mhd]$/, "must be a duration like 90m, 24h or 3d")
    .default("3d"),
  // A computer stops this long after its last use. Above the longest single
  // command (5 minutes), so a running command never counts as idle.
  LOR_AGENT_COMPUTER_IDLE_MINUTES: z.coerce.number().int().min(6).default(15),
  // A private bucket for the nightly backups of agents' computers, reached
  // with the S3_* credentials. They hold browser logins, so never the public
  // attachments bucket (S3_BUCKET_NAME). Unset: no backups, and a lost
  // computer comes back empty.
  LOR_COMPUTER_BACKUP_BUCKET: z.preprocess(
    blankToUndefined,
    z.string().min(1).optional()
  ),
  // Custom sandbox image (pushed via `bl push` from packages/lor/sandbox-image).
  LOR_WORKBENCH_IMAGE: defaultedString("sandbox/workbench:latest"),
  LOR_WORKBENCH_MEMORY_MB: z.coerce.number().int().positive().default(4096),
  // Session sandboxes (one per Lor session or call). Blaxel caps the account's
  // total ephemeral volume size (40 GB on Tier 1), and idle sandboxes keep
  // theirs, so the disk is small and sandboxes are deleted after this long
  // idle. Blaxel expiration policies accept hours, days, or weeks only.
  LOR_SESSION_DISK_MB: z.coerce.number().int().positive().default(2048),
  // Code sessions install and type check real repos: Blaxel gives 4 CPU
  // cores at 8 GB (2 at 4 GB, measured 2026-10-27), and node_modules plus the
  // package caches need more than 2 GB of disk.
  LOR_CODE_SANDBOX_MEMORY_MB: z.coerce.number().int().positive().default(8192),
  LOR_CODE_SANDBOX_DISK_MB: z.coerce.number().int().positive().default(8192),
  LOR_SESSION_SANDBOX_TTL: z
    .string()
    .regex(/^\d+[hdw]$/, "must be a duration like 24h, 7d, or 2w")
    .default("7d"),
  // A code session's Sprite unused this long is deleted (decided
  // 2026-12-10); its work comes back from its checkpoints on the next turn.
  LOR_CODE_SANDBOX_TTL: z
    .string()
    .regex(/^\d+[hd]$/, "must be a duration like 48h or 2d")
    .default("2d"),
  LOR_EMBED_MODEL: defaultedString("alibaba/qwen3-embedding-4b"),
  LOR_EMBED_DIMENSIONS: z.coerce.number().int().positive().default(2560),
  // Reranks retrieval candidates; on by default, "false" turns it off.
  LOR_RERANK_MODEL: defaultedString("voyage/rerank-2.5"),
  LOR_RERANK_ENABLED: z.preprocess(
    (v) => v !== "false" && v !== "0",
    z.boolean()
  ),
  // Results scoring below this are dropped. rerank-2.5 scored real answers
  // 0.52+ and unrelated ones 0.40 or less (Step 5 live QA,
  // reference/attachment-search.md).
  LOR_RERANK_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.45),
  // Oldest phone app version (app.json "version") the server still works
  // with; older apps show "Update Lor". Raise it only after the new build is
  // in TestFlight. Unset = no app is blocked.
  MOBILE_MIN_VERSION: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .optional()
  ),
  // Exa, backing Lor's search_web/fetch_web tools. Optional: the tools are
  // omitted when unset.
  EXA_API_KEY: z.string().min(1).optional(),
  GITHUB_WEBHOOK_SECRET: z.string().min(1).optional(),
  // GitHub App identity for installation-authed REST (fetch_source). Optional:
  // fetch_source falls back to the stored summary when unset.
  GITHUB_APP_ID: z.string().min(1).optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().min(1).optional(),
  // The GitHub App's public slug (github.com/apps/<slug>), for the install link.
  GITHUB_APP_SLUG: z.string().min(1).optional(),
  // The GitHub App's OAuth client, for people connecting their own GitHub
  // account (commit and push as themselves). Optional: the connect button
  // hides when unset.
  GITHUB_APP_CLIENT_ID: z.string().min(1).optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().min(1).optional(),
  // Pierre Code Storage, the private Git host for code session checkpoints:
  // the organization name (<org>.code.storage) and an ES256 private key in
  // PKCS8 PEM form that signs short-lived tokens. The key never enters a
  // sandbox. Optional: without them sessions keep no checkpoints.
  CODE_STORAGE_ORG: z.string().min(1).optional(),
  CODE_STORAGE_PRIVATE_KEY: z.string().min(1).optional(),
  LINEAR_CLIENT_ID: z.string().min(1).optional(),
  LINEAR_CLIENT_SECRET: z.string().min(1).optional(),
  LINEAR_WEBHOOK_SECRET: z.string().min(1).optional(),
  ATTIO_CLIENT_ID: z.string().min(1).optional(),
  ATTIO_CLIENT_SECRET: z.string().min(1).optional(),
  NOTION_CLIENT_ID: z.string().min(1).optional(),
  NOTION_CLIENT_SECRET: z.string().min(1).optional(),
  // Login with Railway (a confidential web OAuth app), reference/railway-connector.md.
  RAILWAY_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  RAILWAY_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
  // Lor's Discord bot (reference/always-on-agents.md §10). Optional: without
  // them a channel's chat stays in Lor. The bot needs the Message Content
  // intent; button clicks arrive over its gateway connection.
  DISCORD_BOT_TOKEN: z.preprocess(
    blankToUndefined,
    z.string().min(1).optional()
  ),
  DISCORD_APPLICATION_ID: z.preprocess(
    blankToUndefined,
    z.string().min(1).optional()
  ),
  NEXT_PUBLIC_SELF_HOSTED: z
    .preprocess((v) => v === "true" || v === "1", z.boolean())
    .default(false),
  // Autumn billing. Optional: when unset, billing is disabled and all usage
  // is free (dev/self-hosted mode).
  AUTUMN_SECRET_KEY: z.string().min(1).optional(),
  AUTUMN_WEBHOOK_SECRET: z.string().min(1).optional(),
  MAX_FILE_UPLOAD_SIZE: z.coerce.number().default(DEFAULT_MAX_FILE_UPLOAD_SIZE),
  NEXT_PUBLIC_API_URL: z.string().min(1).transform(addProtocol),
  // Public origin of the web app — the base for OAuth redirect URIs (e.g.
  // Linear's callback). Must match the callback URL registered with the
  // provider. Defaults to the dev web server.
  APP_BASE_URL: z
    .string()
    .min(1)
    .default("http://localhost:3000")
    .transform(addProtocol)
    // Drop trailing slashes so callback builders (e.g. `${APP_BASE_URL}/…`)
    // don't produce a double slash in the redirect URI.
    .transform((url) => url.replace(/\/+$/, "")),
  S3_ENDPOINT: z.string().url(),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET_NAME: z.string().min(1),
  S3_REGION: z.string().default("auto"),
  S3_PUBLIC_URL: z.string().url(),
  RESEND_API_KEY: z.string().min(1),
  EMAIL_FROM: z.string().default("Lor <noreply@team.lor.chat>"),
  TRUSTED_ORIGINS: z.string().default(""),
  COOKIE_DOMAIN: z.string().default(""),
})

const refinedServerSchema = serverSchema.superRefine((val, ctx) => {
  if (val.LOR_CODE_SANDBOX_PROVIDER === "sprites" && !val.SPRITES_TOKEN) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "SPRITES_TOKEN is required when LOR_CODE_SANDBOX_PROVIDER=sprites",
      path: ["SPRITES_TOKEN"],
    })
  }
  if (Boolean(val.BL_API_KEY) !== Boolean(val.BL_WORKSPACE)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "BL_API_KEY and BL_WORKSPACE must be set together",
      path: [val.BL_API_KEY ? "BL_WORKSPACE" : "BL_API_KEY"],
    })
  }
  if (Boolean(val.LINEAR_CLIENT_ID) !== Boolean(val.LINEAR_CLIENT_SECRET)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET must be set together",
      path: [
        val.LINEAR_CLIENT_ID ? "LINEAR_CLIENT_SECRET" : "LINEAR_CLIENT_ID",
      ],
    })
  }
  if (val.LINEAR_CLIENT_ID && !val.INTEGRATION_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "INTEGRATION_ENCRYPTION_KEY is required when Linear (a token-persisting connector) is configured",
      path: ["INTEGRATION_ENCRYPTION_KEY"],
    })
  }
  if (Boolean(val.ATTIO_CLIENT_ID) !== Boolean(val.ATTIO_CLIENT_SECRET)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "ATTIO_CLIENT_ID and ATTIO_CLIENT_SECRET must be set together",
      path: [val.ATTIO_CLIENT_ID ? "ATTIO_CLIENT_SECRET" : "ATTIO_CLIENT_ID"],
    })
  }
  if (val.ATTIO_CLIENT_ID && !val.INTEGRATION_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "INTEGRATION_ENCRYPTION_KEY is required when Attio (a token-persisting connector) is configured",
      path: ["INTEGRATION_ENCRYPTION_KEY"],
    })
  }
  if (Boolean(val.NOTION_CLIENT_ID) !== Boolean(val.NOTION_CLIENT_SECRET)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "NOTION_CLIENT_ID and NOTION_CLIENT_SECRET must be set together",
      path: [
        val.NOTION_CLIENT_ID ? "NOTION_CLIENT_SECRET" : "NOTION_CLIENT_ID",
      ],
    })
  }
  if (val.NOTION_CLIENT_ID && !val.INTEGRATION_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "INTEGRATION_ENCRYPTION_KEY is required when Notion (a token-persisting connector) is configured",
      path: ["INTEGRATION_ENCRYPTION_KEY"],
    })
  }
  if (
    Boolean(val.RAILWAY_OAUTH_CLIENT_ID) !==
    Boolean(val.RAILWAY_OAUTH_CLIENT_SECRET)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "RAILWAY_OAUTH_CLIENT_ID and RAILWAY_OAUTH_CLIENT_SECRET must be set together",
      path: [
        val.RAILWAY_OAUTH_CLIENT_ID
          ? "RAILWAY_OAUTH_CLIENT_SECRET"
          : "RAILWAY_OAUTH_CLIENT_ID",
      ],
    })
  }
  if (val.RAILWAY_OAUTH_CLIENT_ID && !val.INTEGRATION_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "INTEGRATION_ENCRYPTION_KEY is required when Railway (a token-persisting connector) is configured",
      path: ["INTEGRATION_ENCRYPTION_KEY"],
    })
  }
  if (!val.GITHUB_APP_CLIENT_ID !== !val.GITHUB_APP_CLIENT_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET must be set together",
      path: [
        val.GITHUB_APP_CLIENT_ID
          ? "GITHUB_APP_CLIENT_SECRET"
          : "GITHUB_APP_CLIENT_ID",
      ],
    })
  }
  if (!val.CODE_STORAGE_ORG !== !val.CODE_STORAGE_PRIVATE_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "CODE_STORAGE_ORG and CODE_STORAGE_PRIVATE_KEY must be set together",
      path: [
        val.CODE_STORAGE_ORG ? "CODE_STORAGE_PRIVATE_KEY" : "CODE_STORAGE_ORG",
      ],
    })
  }
  if (val.GITHUB_APP_CLIENT_ID && !val.INTEGRATION_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "INTEGRATION_ENCRYPTION_KEY is required when GitHub accounts (token-persisting) are configured",
      path: ["INTEGRATION_ENCRYPTION_KEY"],
    })
  }
  // Webhooks carry the billing notifications users never trigger themselves
  // (auto top-up receipts/failures, portal-side subscription changes) —
  // production must not ship billing without them. Dev can (no tunnel needed).
  if (
    val.NODE_ENV === "production" &&
    val.AUTUMN_SECRET_KEY &&
    !val.AUTUMN_WEBHOOK_SECRET
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "AUTUMN_WEBHOOK_SECRET is required in production when Autumn billing is enabled",
      path: ["AUTUMN_WEBHOOK_SECRET"],
    })
  }
})

export const env = refinedServerSchema.parse(process.env)
