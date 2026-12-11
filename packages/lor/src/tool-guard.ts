import { createHash } from "node:crypto"
import { env } from "@repo/env/server"
import { logger } from "./logger"
import type { RunToolResultStore } from "./run"

// Tools whose effects land outside the run (memory writes, Linear mutations,
// billed sandbox investigations). Their executions are recorded per run and
// replayed from the store on a retried step, so a recovery never repeats a
// completed action or re-bills an investigation. Doubles as the durable
// account of "what did that run actually do" for the Act handoff briefing
// (reference/automation-primitives.md §5).
export const SIDE_EFFECT_TOOLS = new Set([
  "memory_write",
  "memory_edit",
  "memory_link",
  "create_linear_issue",
  "update_linear_issue",
  "comment_linear",
  "comment_github",
  // A retried step must not merge twice (the second finds nothing open).
  "merge_pull_request",
  "create_attio_record",
  "update_attio_record",
  "create_attio_list_entry",
  "update_attio_list_entry",
  "create_attio_note",
  "create_attio_task",
  "update_attio_task",
  "create_notion_page",
  "append_notion_content",
  "edit_notion_content",
  "update_notion_properties",
  "add_notion_comment",
  "resolve_betterstack_incident",
  "update_betterstack_error_state",
  // Railway deployments: a retried step must not restart or redeploy twice.
  "restart_railway_service",
  "redeploy_railway_service",
  "rollback_railway_deployment",
  // PostHog writes: a retried step must not create or toggle twice.
  "create_posthog_insight",
  "create_posthog_dashboard",
  "create_posthog_annotation",
  "update_posthog_error",
  "assign_posthog_error",
  "create_posthog_flag",
  "update_posthog_flag",
  "enable_posthog_flag",
  "disable_posthog_flag",
  "set_posthog_flag_rollout",
  "propose_instructions",
  "react_to_message",
  // Adopts the run's thread as a plan; replay must not create a duplicate.
  "start_plan",
  // Loop runs: a retried step must not double-complete the loop.
  "complete_loop",
  // Creates a draft loop row + card message; replay must not duplicate them.
  "propose_loop",
  // The agent's own Loops: a retried step must not make one twice or post
  // the same "changed" line twice.
  "create_loop",
  "update_loop",
  // create_listener, update_listener and remove_listener stay out: a later
  // pause, resume or re-create in the same run must run again. One listener
  // per event (the table's unique index) keeps a retried create from
  // making two.
  "propose_workspace_change",
  // The channel agent's post in the chat; a retried step must not repeat it.
  "send_message",
  // A retried step must not save the same fact twice.
  "remember",
  // A retried step must not set the same wake-up twice.
  "wake_up",
  "cancel_wake_up",
  // The agent's code sessions: a retry must not start or message one twice.
  // stop_session stays out: a later stop in the same run must stop again.
  "start_session",
  "message_session",
])

// Canonical JSON (sorted object keys) so the same logical input always hashes
// to the same key regardless of property order.
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    return `{${entries.join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

// Identity of one tool execution within a run. toolCallIds regenerate when a
// step is retried; tool name + canonical input doesn't.
export function toolExecutionKey(toolName: string, input: unknown): string {
  if (
    [
      "restart_railway_service",
      "redeploy_railway_service",
      "rollback_railway_deployment",
    ].includes(toolName) &&
    input &&
    typeof input === "object"
  ) {
    const { confirmDatabase: _confirmation, ...action } = input as Record<
      string,
      unknown
    >
    input =
      toolName === "restart_railway_service" && action.deploymentId
        ? { deploymentId: action.deploymentId }
        : action
  }
  return createHash("sha256")
    .update(`${toolName}\n${stableStringify(input)}`)
    .digest("hex")
}

export type ToolGuard = {
  // Bytes produced by tools since the last step boundary.
  takeStepBytes: () => number
}

type AnyToolExecute = (
  input: unknown,
  options: unknown
) => Promise<unknown> | unknown

type WrappableTool = {
  execute?: AnyToolExecute
  normalizeExecutionInput?: (
    input: unknown,
    options: unknown
  ) => Promise<unknown>
}

// Wraps every tool's execute with the per-call output cap and (for
// side-effecting tools) the per-run idempotency store. Returns the same
// toolset type — only execute is replaced.
export function guardTools<T extends Record<string, unknown>>(
  tools: T,
  opts: { store: RunToolResultStore | null }
): { tools: T; guard: ToolGuard } {
  const perCallBytes = env.AGENT_RUN_MAX_TOOL_OUTPUT_BYTES_PER_CALL
  let stepBytes = 0
  // Side-effecting calls in flight, by execution key: an identical call made
  // while one runs (the same call twice in one step) waits for it and gets
  // its result instead of running the action again.
  const inFlight = new Map<string, Promise<unknown>>()
  const normalizing = new Map<string, Promise<unknown>>()

  const guard: ToolGuard = {
    takeStepBytes: () => {
      const n = stepBytes
      stepBytes = 0
      return n
    },
  }

  const wrapped = Object.fromEntries(
    Object.entries(tools).map(([name, t]) => {
      const original = (t as WrappableTool).execute
      if (typeof original !== "function") return [name, t]
      const execute: AnyToolExecute = async (input, options) => {
        const normalize = (t as WrappableTool).normalizeExecutionInput
        if (normalize) {
          const targetKey = `target:${toolExecutionKey(name, input)}`
          let pending = normalizing.get(targetKey)
          if (!pending) {
            pending = (async () => {
              const saved = await opts.store?.get(targetKey)
              if (saved !== undefined) return saved
              const resolved = await normalize(input, options)
              await opts.store?.put(targetKey, name, resolved)
              return resolved
            })()
            normalizing.set(targetKey, pending)
            void pending.catch(() => normalizing.delete(targetKey))
          }
          input = await pending
        }
        const sideEffect = SIDE_EFFECT_TOOLS.has(name)
        const key = sideEffect ? toolExecutionKey(name, input) : null
        if (key && opts.store) {
          const cached = await opts.store.get(key).catch(() => undefined)
          if (cached !== undefined) {
            logger.info({ tool: name }, "Tool result served from run cache")
            // A replayed output still enters the context, so it counts too.
            stepBytes += Math.min(
              Buffer.byteLength(JSON.stringify(cached) ?? ""),
              perCallBytes
            )
            return cached
          }
        }
        const running = key ? inFlight.get(key) : undefined
        if (running) {
          logger.info({ tool: name }, "Tool call joined an identical one")
          // The shared output enters the context again, so it counts too.
          const shared = await running
          stepBytes += Math.min(
            Buffer.byteLength(JSON.stringify(shared) ?? ""),
            perCallBytes
          )
          return shared
        }
        const run = runGuarded(original, input, options)
        if (key) {
          inFlight.set(key, run)
          void run.finally(() => inFlight.delete(key)).catch(() => {})
        }
        return run
      }
      const runGuarded = async (
        original: AnyToolExecute,
        input: unknown,
        options: unknown
      ) => {
        const sideEffect = SIDE_EFFECT_TOOLS.has(name)
        const key = sideEffect ? toolExecutionKey(name, input) : null
        let output = await original(input, options)
        // Preserve the execution outcome even if the receipt exceeds the cap.
        const failed =
          typeof output === "object" && output !== null && "error" in output
        const unknownOutcome =
          typeof output === "object" &&
          output !== null &&
          "outcome" in output &&
          output.outcome === "unknown"
        const replayable = !failed || unknownOutcome
        const size = Buffer.byteLength(JSON.stringify(output) ?? "")
        if (size > perCallBytes) {
          logger.warn(
            { tool: name, size, cap: perCallBytes },
            "Tool output exceeded per-call cap; dropped"
          )
          output =
            sideEffect && replayable
              ? {
                  error: `This action ${unknownOutcome ? "may have completed" : "completed"}, but its result was too large (${size} bytes) and was dropped. Check the target; do not repeat this action.`,
                  outcome: unknownOutcome ? "unknown" : "completed",
                }
              : {
                  error: `tool output was too large (${size} bytes) and was dropped; narrow the request`,
                }
        }
        stepBytes += Math.min(size, perCallBytes)
        // Known failures may retry. An unknown write outcome must be replayed,
        // because a timeout can happen after the provider applied the mutation.
        if (key && opts.store && replayable) {
          await opts.store.put(key, name, output).catch((err) => {
            logger.warn({ err, tool: name }, "Tool result store write failed")
          })
        }
        return output
      }
      return [name, { ...(t as object), execute }]
    })
  ) as T

  return { tools: wrapped, guard }
}
