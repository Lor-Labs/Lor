import pino from "pino"
import pretty from "pino-pretty"
import { getAllContext } from "./context.js"
import { postgresErrorFields, replaceQueryMessage } from "./db-error.js"
import { reportLog } from "./error-reporting.js"

const NODE_ENV = process.env.NODE_ENV ?? "development"
const isProd = NODE_ENV === "production"
const APP_VERSION =
  process.env.APP_VERSION || process.env.RAILWAY_GIT_COMMIT_SHA || "dev"
const LOG_LEVEL = process.env.LOG_LEVEL ?? (isProd ? "info" : "debug")

// Drizzle query errors: drop the bound `params` (huge, customer data) and add
// the Postgres error from `cause` (code, hint, constraint…) as `db`.
function serializeError(err: Error) {
  const out = pino.stdSerializers.err(err)
  // Not error-like: returned as is, never mutate it.
  if (out === (err as unknown) || typeof err.message !== "string") return out
  if ("params" in out) {
    delete out.params
    out.message = replaceQueryMessage(out.message, err.message)
    if (typeof out.stack === "string") {
      out.stack = replaceQueryMessage(out.stack, err.message)
    }
  }
  const db = postgresErrorFields(err)
  if (db) {
    delete out.detail
    out.db = db
  }
  return out
}

/**
 * Creates a named Pino logger.
 *
 * - Production: structured JSON to stdout. `level`/`time`/`service`/`env`/
 *   `version` are shaped to match what Datadog and Better Stack expect
 *   out-of-the-box, so a platform log drain (Railway/Fly/Vercel/etc.) is
 *   the only thing needed to ship logs. Error reporting is separate and
 *   enabled by BETTERSTACK_ERRORS_DSN; channel alerts for every logged error
 *   by ERROR_ALERT_WEBHOOK_URL (reference/error-reporting.md).
 * - Development: pino-pretty stream with cleaner-than-default formatting
 *   (ISO-ish time, named prefix, hidden pid/hostname noise).
 *
 * Every log line picks up any `LogContext` currently active in
 * `AsyncLocalStorage` via Pino's `mixin` — so `requestId`, `userId`,
 * `trace_id`, etc. get attached automatically once a middleware has
 * pushed them into scope.
 */
export function createLogger(name: string): pino.Logger {
  const options: pino.LoggerOptions = {
    name,
    level: LOG_LEVEL,
    // Both Datadog and Better Stack prefer the string label (`"info"`) over
    // Pino's numeric default (`30`); their pipelines parse the field directly.
    formatters: {
      level: (label) => ({ level: label }),
    },
    // ISO 8601 timestamps — both vendors auto-detect this format.
    timestamp: pino.stdTimeFunctions.isoTime,
    // Serialize Error objects logged under `err`/`error` into
    // `{ type, message, stack }`. Without this, pino emits `{}` for an error
    // *property* and the dev pretty stream's `errorLikeObjectKeys` has nothing
    // to render. Datadog/Better Stack both index this shape.
    serializers: {
      err: serializeError,
      error: serializeError,
    },
    // Canonical attributes for both Datadog and Better Stack. Attaching them
    // on every line means the drain side doesn't need any remapping config.
    base: {
      service: name,
      env: NODE_ENV,
      version: APP_VERSION,
    },
    mixin: getAllContext,
    hooks: {
      logMethod(args, method, level) {
        method.apply(this, args)
        reportLog(args, level, this.bindings())
      },
    },
    redact: {
      paths: [
        "req.headers.cookie",
        "req.headers.authorization",
        "res.headers['set-cookie']",
        "user.email",
        "*.user.email",
        "password",
        "*.password",
        "token",
        "*.token",
        "apiKey",
        "*.apiKey",
      ],
      remove: true,
    },
  }

  if (isProd) return pino(options)

  // Dev: pretty-print as an in-process stream (simpler than worker transport;
  // good enough for terminal scanning). The `ignore` list hides routing
  // fields that are either redundant with the message text (`method`/`path`
  // are in `GET /foo 200`-style request lines) or platform noise
  // (`pid`/`hostname`/`service`/`env`/`version`). They remain in the log
  // record, so production JSON still carries them for Datadog/Better Stack.
  const stream = pretty({
    colorize: true,
    translateTime: "HH:MM:ss.l",
    ignore: [
      "pid",
      "hostname",
      "service",
      "env",
      "version",
      "requestId",
      "reqId",
      "method",
      "path",
    ].join(","),
    singleLine: false,
    errorLikeObjectKeys: ["err", "error"],
  })
  return pino(options, stream)
}

export type Logger = pino.Logger
export {
  enterContext,
  getAllContext,
  type LogContext,
  setContext,
  withContext,
} from "./context.js"
export {
  flushErrorReports,
  initErrorReporting,
  redactLogPath,
} from "./error-reporting.js"
export { captureServerEvent } from "./posthog-events.js"
export {
  initPostHogLogCapture,
  type PostHogLogCapture,
} from "./posthog-logs.js"
