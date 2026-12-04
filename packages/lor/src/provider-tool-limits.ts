import type { LanguageModelV4Middleware } from "@ai-sdk/provider"

// Gemini rejects a whole turn (HTTP 400 "ref loops are only supported if they
// include optional or nullable property values, or a potentially-zero-length
// array items") when any tool's JSON Schema has a recursive $ref cycle made
// only of required properties and minItems >= 1 arrays. MCP and custom tool
// schemas (e.g. FilterAnd/FilterOr/FilterNot query filters) do this.
// @ai-sdk/google passes inputSchema through verbatim as parametersJsonSchema,
// so we relax each cycle just enough: the recursive edge's innermost required
// property becomes optional, or its array/map loses minItems/minProperties.

type Schema = Record<string, unknown>
// Relaxing sets the bound to `to`: the lowest value that still keeps earlier
// tuple slots required, or 0 (drop it).
type Relaxable =
  | { kind: "required"; owner: Schema; key: string }
  | {
      kind: "min"
      owner: Schema
      field: "minItems" | "minProperties"
      to: number
    }
type RefSite = {
  holder: Schema
  // The anyOf/oneOf/allOf array holding `holder`, when it is a direct branch.
  list: unknown[] | null
  target: string
  relax: Relaxable | null
  guarded: boolean
}

const ROOT = "#"
const SCHEMA_LISTS = ["anyOf", "oneOf", "allOf"] as const
const SCHEMA_SINGLES = [
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
] as const

const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value)

function isNullable(schema: Schema): boolean {
  if (schema.nullable === true) return true
  // A sibling type that excludes null wins over a null anyOf branch.
  if (typeof schema.type === "string") return schema.type === "null"
  if (Array.isArray(schema.type)) return schema.type.includes("null")
  return SCHEMA_LISTS.some(
    (key) =>
      Array.isArray(schema[key]) &&
      (schema[key] as unknown[]).some((s) => isSchema(s) && isNullable(s))
  )
}

// RFC 6901 fragment: percent-decode first, then unescape ~1 and ~0.
function pointerTokens(ref: string): string[] | null {
  if (!ref.startsWith(ROOT)) return null
  let fragment: string
  try {
    fragment = decodeURIComponent(ref.slice(1))
  } catch {
    return null
  }
  if (fragment === "" || fragment === "/") return []
  if (!fragment.startsWith("/")) return null
  return fragment
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"))
}

const pointerKey = (tokens: string[]) =>
  tokens.length === 0
    ? ROOT
    : `${ROOT}/${tokens.map((t) => t.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`

// The exact subschema a local $ref points at, keyed by its normalized pointer.
function resolveRef(
  root: Schema,
  ref: string
): { key: string; schema: Schema } | null {
  const tokens = pointerTokens(ref)
  if (!tokens) return null
  let current: unknown = root
  for (const token of tokens) {
    if (Array.isArray(current)) current = current[Number(token)]
    else if (isSchema(current)) current = current[token]
    else return null
  }
  return isSchema(current) ? { key: pointerKey(tokens), schema: current } : null
}

// Collects every $ref under one node with the innermost spot that could make
// it zero-length/optional, or `guarded` when the path already is.
function collectRefs(root: Schema, node: Schema, isRoot: boolean) {
  const sites: RefSite[] = []
  const targets = new Map<string, Schema>()
  const walk = (
    schema: unknown,
    relax: Relaxable | null,
    guarded: boolean,
    list: unknown[] | null = null
  ): void => {
    if (!isSchema(schema)) return
    if (typeof schema.$ref === "string") {
      const target = resolveRef(root, schema.$ref)
      if (target) {
        targets.set(target.key, target.schema)
        sites.push({
          holder: schema,
          list,
          target: target.key,
          relax: guarded ? null : relax,
          guarded,
        })
      }
    }
    const nullable = isNullable(schema)
    if (isSchema(schema.properties)) {
      const required = Array.isArray(schema.required) ? schema.required : []
      for (const [key, value] of Object.entries(schema.properties)) {
        const optional =
          !required.includes(key) || (isSchema(value) && isNullable(value))
        walk(
          value,
          optional ? null : { kind: "required", owner: schema, key },
          guarded || optional
        )
      }
    }
    // Tuple slot i is required only while minItems > i; relaxing it lowers
    // minItems to i, keeping earlier slots required.
    const minItems = typeof schema.minItems === "number" ? schema.minItems : 0
    const slot = (item: unknown, position: number) =>
      walk(
        item,
        minItems > position
          ? { kind: "min", owner: schema, field: "minItems", to: position }
          : null,
        guarded || nullable || minItems <= position
      )
    const tuple = Array.isArray(schema.prefixItems)
      ? schema.prefixItems
      : Array.isArray(schema.items)
        ? schema.items
        : []
    tuple.forEach(slot)
    if (isSchema(schema.items)) slot(schema.items, tuple.length)
    if (Array.isArray(schema.items) && !Array.isArray(schema.prefixItems))
      slot(schema.additionalItems, tuple.length)
    const minProps =
      typeof schema.minProperties === "number" ? schema.minProperties : 0
    const mapRelax: Relaxable | null =
      minProps > 0
        ? { kind: "min", owner: schema, field: "minProperties", to: 0 }
        : null
    const mapGuard = guarded || nullable || minProps === 0
    walk(schema.additionalProperties, mapRelax, mapGuard)
    for (const key of ["patternProperties", "dependentSchemas"] as const)
      if (isSchema(schema[key]))
        for (const value of Object.values(schema[key] as Schema))
          walk(value, mapRelax, mapGuard)
    for (const key of SCHEMA_LISTS) {
      const branches = schema[key]
      if (Array.isArray(branches))
        for (const value of branches) walk(value, relax, guarded, branches)
    }
    for (const key of SCHEMA_SINGLES) walk(schema[key], relax, guarded)
    if (!isRoot || schema !== node) {
      for (const key of ["$defs", "definitions"] as const)
        if (isSchema(schema[key]))
          for (const value of Object.values(schema[key] as Schema))
            walk(value, relax, guarded)
    }
  }
  walk(node, null, false)
  return { sites, targets }
}

// Tarjan's strongly connected components over node → target edges.
function cyclicNodes(edges: Map<string, Set<string>>): Map<string, number> {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const component = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  let counter = 0
  let components = 0
  const visit = (node: string) => {
    index.set(node, counter)
    low.set(node, counter)
    counter++
    stack.push(node)
    onStack.add(node)
    for (const next of edges.get(node) ?? []) {
      if (!index.has(next)) {
        visit(next)
        low.set(node, Math.min(low.get(node) ?? 0, low.get(next) ?? 0))
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) ?? 0, index.get(next) ?? 0))
      }
    }
    if (low.get(node) === index.get(node)) {
      const members: string[] = []
      let member: string | undefined
      do {
        member = stack.pop()
        if (member === undefined) break
        onStack.delete(member)
        members.push(member)
      } while (member !== node)
      const selfLoop = edges.get(node)?.has(node) ?? false
      if (members.length > 1 || selfLoop)
        for (const m of members) component.set(m, components)
      components++
    }
  }
  for (const node of edges.keys()) if (!index.has(node)) visit(node)
  return component
}

// Nodes are the root, each top-level definition and every exact $ref target.
// Only unguarded edges count: a loop with any optional, nullable or possibly
// empty step already passes Gemini.
function graph(root: Schema) {
  const sites = new Map<string, RefSite[]>()
  const edges = new Map<string, Set<string>>()
  const pending: [string, Schema][] = [[ROOT, root]]
  for (const key of ["$defs", "definitions"] as const)
    if (isSchema(root[key]))
      for (const [name, value] of Object.entries(root[key] as Schema))
        if (isSchema(value)) pending.push([pointerKey([key, name]), value])
  const seen = new Set(pending.map(([key]) => key))
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [key, node] = next
    const found = collectRefs(root, node, key === ROOT)
    sites.set(key, found.sites)
    edges.set(
      key,
      new Set(found.sites.filter((s) => !s.guarded).map((s) => s.target))
    )
    for (const [target, schema] of found.targets)
      if (!seen.has(target)) {
        seen.add(target)
        pending.push([target, schema])
      }
  }
  return { sites, edges }
}

function hasRef(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRef)
  if (!isSchema(value)) return false
  return typeof value.$ref === "string" || Object.values(value).some(hasRef)
}

export function geminiSafeSchema<T>(input: T): T {
  if (!isSchema(input) || !hasRef(input)) return input
  const root = structuredClone(input) as Schema
  const { sites, edges } = graph(root)
  const cyclic = cyclicNodes(edges)
  if (cyclic.size === 0) return input

  // Relax every edge of a required-only loop at its innermost required
  // property or non-empty array. Edges with neither are combinator-only
  // (anyOf → $ref).
  const bare = new Map<string, Set<string>>()
  const bareSites: [string, RefSite][] = []
  for (const [node, list] of sites) {
    const component = cyclic.get(node)
    if (component === undefined) continue
    for (const site of list) {
      if (site.guarded || cyclic.get(site.target) !== component) continue
      const relax = site.relax
      if (!relax) {
        if (!bare.has(node)) bare.set(node, new Set())
        bare.get(node)?.add(site.target)
        bareSites.push([node, site])
      } else if (relax.kind === "required") {
        const required = relax.owner.required
        if (Array.isArray(required))
          relax.owner.required = required.filter((k) => k !== relax.key)
      } else {
        const current = relax.owner[relax.field]
        const to = Math.min(
          relax.to,
          typeof current === "number" ? current : relax.to
        )
        if (to > 0) relax.owner[relax.field] = to
        else delete relax.owner[relax.field]
      }
    }
  }
  // A loop of only combinator edges (A: anyOf[$ref B], B: allOf[$ref A])
  // describes no finite value. Drop the looping branch, keeping the finite
  // ones; a lone branch loses its $ref.
  const bareCyclic = cyclicNodes(bare)
  for (const [node, site] of bareSites) {
    const component = bareCyclic.get(node)
    if (component === undefined || bareCyclic.get(site.target) !== component)
      continue
    const at = site.list?.indexOf(site.holder) ?? -1
    if (site.list && at >= 0 && site.list.length > 1) site.list.splice(at, 1)
    else delete site.holder.$ref
  }
  return root as T
}

const servesGemini = (provider: string, modelId: string) =>
  provider.startsWith("google") || /^(google|vertex)\//.test(modelId)

const safeSchemas = new WeakMap<object, unknown>()
function cachedSafeSchema<T extends object>(schema: T): T {
  const hit = safeSchemas.get(schema)
  if (hit) return hit as T
  const safe = geminiSafeSchema(schema)
  safeSchemas.set(schema, safe)
  return safe
}

// Anthropic compiles strict tools into one grammar and rejects requests past
// limits it does not fully document ("Too many strict tools", "too many
// optional parameters", "The compiled grammar is too large"). OpenAI and Azure
// OpenAI strict mode rejects any schema with an optional property ("'required'
// is required to be supplied and to be an array including every key in
// properties"), which most of our tools and MCP/custom tool schemas have. So
// neither gets a strict field: @ai-sdk/anthropic forwards any set value, and
// @ai-sdk/openai Responses sends `strict: tool.strict ?? false`. The AI SDK
// still validates tool input against its schema.
const servesAnthropic = (provider: string, modelId: string) =>
  provider.includes("anthropic") || /anthropic|claude/i.test(modelId)
const servesOpenAI = (provider: string, modelId: string) =>
  provider.startsWith("openai") ||
  provider.startsWith("azure") ||
  /^(openai|azure)\//.test(modelId)
const rejectsStrict = (provider: string, modelId: string) =>
  servesAnthropic(provider, modelId) || servesOpenAI(provider, modelId)

type CallOptions = Parameters<
  NonNullable<LanguageModelV4Middleware["transformParams"]>
>[0]["params"]
type CallTool = NonNullable<CallOptions["tools"]>[number]

function withoutStrict(tools: CallTool[]): CallTool[] {
  return tools.map((tool) => {
    if (tool.type !== "function" || tool.strict === undefined) return tool
    const { strict: _strict, ...rest } = tool
    return rest
  })
}

// Gateway fallback models (providerOptions.gateway.models) can serve the
// same request, so each must accept the tools too.
function gatewayFallbacks(params: CallOptions): string[] {
  const models = params.providerOptions?.gateway?.models
  return Array.isArray(models)
    ? models.filter((m): m is string => typeof m === "string")
    : []
}

// Per-provider tool fixes: Gemini's $ref loop rule (Vertex BYOK and Gateway
// google/* models) and no strict tools for Anthropic or OpenAI/Azure.
export const providerToolLimitsMiddleware: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  async transformParams({ params, model }) {
    let tools = params.tools
    if (!tools?.length) return params
    const served = [model.modelId, ...gatewayFallbacks(params)]
    if (served.some((id) => servesGemini(model.provider, id)))
      tools = tools.map((tool) =>
        tool.type === "function"
          ? { ...tool, inputSchema: cachedSafeSchema(tool.inputSchema) }
          : tool
      )
    if (served.some((id) => rejectsStrict(model.provider, id)))
      tools = withoutStrict(tools)
    return tools === params.tools ? params : { ...params, tools }
  },
}
