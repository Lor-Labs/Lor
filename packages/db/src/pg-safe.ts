// Postgres rejects NUL bytes in text (22021) and jsonb (22P05), and lone
// UTF-16 surrogates in jsonb (22P05: JSON.stringify escapes them as \udXXX).
// Binary tool output (strings/grep on an executable) and slices that split a
// surrogate pair produce both. Each becomes U+FFFD, one code unit, so stored
// character offsets (tool `at`) stay valid.
const PG_UNSAFE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is what this replaces
  /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export function pgSafeText(value: string): string {
  return value.replace(PG_UNSAFE, "\uFFFD")
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

// Deep copy of strings, arrays and plain objects (jsonb payloads) with every
// string made safe for Postgres.
export function pgSafe<T>(value: T): T {
  if (typeof value === "string") return pgSafeText(value) as T
  if (!value || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map((item) => pgSafe(item)) as T
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [pgSafeText(key), pgSafe(item)])
  ) as T
}
