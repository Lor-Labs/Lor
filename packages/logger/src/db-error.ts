// Drizzle wraps driver errors as `Failed query: <sql>\nparams: <values>` with
// the Postgres error (SQLSTATE code, detail, hint…) on `cause`. The bound
// values can be huge and hold customer data, so logs and error reports drop
// them and surface the Postgres fields instead.

const POSTGRES_FIELDS = {
  code: "code",
  severity: "severity",
  message: "message",
  detail: "detail",
  hint: "hint",
  constraint: "constraint_name",
  column: "column_name",
  table: "table_name",
  schema: "schema_name",
  routine: "routine",
} as const
const MAX_FIELD_CHARS = 500

export function withoutQueryParams(message: string): string {
  const index = message.indexOf("\nparams:")
  return index === -1 ? message : message.slice(0, index)
}

// Stacks and cause-joined messages repeat the error's message, params included.
export function replaceQueryMessage(text: string, message: string): string {
  const clean = withoutQueryParams(message)
  return clean === message ? text : text.replace(message, () => clean)
}

// The Postgres server error on the cause chain (postgres.js PostgresError).
export function postgresErrorFields(
  error: unknown
): Record<string, string> | undefined {
  let current = error
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") return undefined
    const record = current as Record<string, unknown>
    if (
      typeof record.code === "string" &&
      typeof record.severity === "string"
    ) {
      return Object.fromEntries(
        Object.entries(POSTGRES_FIELDS).flatMap(([key, field]) => {
          const value = record[field]
          return typeof value === "string" && value
            ? [[key, value.slice(0, MAX_FIELD_CHARS)]]
            : []
        })
      )
    }
    current = record.cause
  }
  return undefined
}
