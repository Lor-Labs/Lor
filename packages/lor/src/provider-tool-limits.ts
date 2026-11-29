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
type Relaxable =
  | { kind: "required"; owner: Schema; key: string }
  | { kind: "min"; owner: Schema; field: "minItems" | "minProperties" }
type RefSite = {
  holder: Schema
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
  if (schema.type === "null") return true
  if (Array.isArray(schema.type) && schema.type.includes("null")) return true
  return SCHEMA_LISTS.some(
    (key) =>
      Array.isArray(schema[key]) &&
      (schema[key] as unknown[]).some((s) => isSchema(s) && s.type === "null")
  )
}

// "#", "#/$defs/A", "#/definitions/A/properties/x" → the node the ref enters.
function refNode(ref: string, defsKeys: Set<string>): string | null {
  if (ref === ROOT || ref === `${ROOT}/`) return ROOT
  const match = /^#\/(\$defs|definitions)\/([^/]+)/.exec(ref)
  if (match) {
    const name = decodeURIComponent(
      (match[2] ?? "").replace(/~1/g, "/").replace(/~0/g, "~")
    )
    const key = `${match[1]}/${name}`
    return defsKeys.has(key) ? key : null
  }
  return ref.startsWith(`${ROOT}/`) ? ROOT : null
}

// Collects every $ref under one node with the innermost spot that could make
// it zero-length/optional, or `guarded` when the path already is.
function collectRefs(
  node: Schema,
  isRoot: boolean,
  defsKeys: Set<string>,
  sites: RefSite[]
) {
  const walk = (
    schema: unknown,
    relax: Relaxable | null,
    guarded: boolean
  ): void => {
    if (!isSchema(schema)) return
    if (typeof schema.$ref === "string") {
      const target = refNode(schema.$ref, defsKeys)
      if (target)
        sites.push({
          holder: schema,
          target,
          relax: guarded ? null : relax,
          guarded,
        })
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
    const minItems = typeof schema.minItems === "number" ? schema.minItems : 0
    const itemRelax: Relaxable | null =
      minItems > 0 ? { kind: "min", owner: schema, field: "minItems" } : null
    const items = [
      ...(Array.isArray(schema.items) ? schema.items : [schema.items]),
      ...(Array.isArray(schema.prefixItems) ? schema.prefixItems : []),
      schema.additionalItems,
    ]
    for (const item of items)
      walk(item, itemRelax, guarded || nullable || minItems === 0)
    const minProps =
      typeof schema.minProperties === "number" ? schema.minProperties : 0
    const mapRelax: Relaxable | null =
      minProps > 0
        ? { kind: "min", owner: schema, field: "minProperties" }
        : null
    const mapGuard = guarded || nullable || minProps === 0
    walk(schema.additionalProperties, mapRelax, mapGuard)
    for (const key of ["patternProperties", "dependentSchemas"] as const)
      if (isSchema(schema[key]))
        for (const value of Object.values(schema[key] as Schema))
          walk(value, mapRelax, mapGuard)
    for (const key of SCHEMA_LISTS)
      if (Array.isArray(schema[key]))
        for (const value of schema[key] as unknown[])
          walk(value, relax, guarded)
    for (const key of SCHEMA_SINGLES) walk(schema[key], relax, guarded)
    if (!isRoot || schema !== node) {
      for (const key of ["$defs", "definitions"] as const)
        if (isSchema(schema[key]))
          for (const value of Object.values(schema[key] as Schema))
            walk(value, relax, guarded)
    }
  }
  walk(node, null, false)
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

function graph(
  root: Schema,
  defsKeys: Set<string>
): { sites: Map<string, RefSite[]>; edges: Map<string, Set<string>> } {
  const sites = new Map<string, RefSite[]>()
  const edges = new Map<string, Set<string>>()
  const nodes: [string, Schema][] = [[ROOT, root]]
  for (const key of ["$defs", "definitions"] as const)
    if (isSchema(root[key]))
      for (const [name, value] of Object.entries(root[key] as Schema))
        if (isSchema(value)) nodes.push([`${key}/${name}`, value])
  for (const [name, node] of nodes) {
    const found: RefSite[] = []
    collectRefs(node, name === ROOT, defsKeys, found)
    sites.set(name, found)
    edges.set(name, new Set(found.map((site) => site.target)))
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
  const defsKeys = new Set<string>()
  for (const key of ["$defs", "definitions"] as const)
    if (isSchema(root[key]))
      for (const name of Object.keys(root[key] as Schema))
        defsKeys.add(`${key}/${name}`)

  const { sites, edges } = graph(root, defsKeys)
  const cyclic = cyclicNodes(edges)
  if (cyclic.size === 0) return input

  // Relax every unguarded recursive edge at its innermost required property
  // or non-empty array. Edges with neither are combinator-only (anyOf → $ref).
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
        delete relax.owner[relax.field]
      }
    }
  }
  // A cycle of only combinator edges (A: anyOf[$ref B], B: allOf[$ref A])
  // describes no finite value; drop those refs so Gemini still accepts it.
  const bareCyclic = cyclicNodes(bare)
  for (const [node, site] of bareSites) {
    const component = bareCyclic.get(node)
    if (component !== undefined && bareCyclic.get(site.target) === component)
      delete site.holder.$ref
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

// Anthropic rejects a request with more than 20 strict tools ("Too many
// strict tools (23)"). Strict only adds grammar-constrained decoding (the AI
// SDK still validates input), so tools past the cap are sent non-strict.
const ANTHROPIC_MAX_STRICT_TOOLS = 20
const servesAnthropic = (provider: string, modelId: string) =>
  provider.includes("anthropic") || /anthropic|claude/i.test(modelId)

type CallOptions = Parameters<
  NonNullable<LanguageModelV4Middleware["transformParams"]>
>[0]["params"]
type CallTool = NonNullable<CallOptions["tools"]>[number]

function capStrictTools(tools: CallTool[]): CallTool[] {
  let strict = 0
  return tools.map((tool) => {
    if (tool.type !== "function" || tool.strict !== true) return tool
    strict++
    return strict > ANTHROPIC_MAX_STRICT_TOOLS
      ? { ...tool, strict: false }
      : tool
  })
}

// Per-provider tool limits: Gemini's $ref loop rule (Vertex BYOK and Gateway
// google/* models) and Anthropic's strict tool cap.
export const providerToolLimitsMiddleware: LanguageModelV4Middleware = {
  specificationVersion: "v4",
  async transformParams({ params, model }) {
    let tools = params.tools
    if (!tools?.length) return params
    if (servesGemini(model.provider, model.modelId))
      tools = tools.map((tool) =>
        tool.type === "function"
          ? { ...tool, inputSchema: cachedSafeSchema(tool.inputSchema) }
          : tool
      )
    if (servesAnthropic(model.provider, model.modelId))
      tools = capStrictTools(tools)
    return tools === params.tools ? params : { ...params, tools }
  },
}
