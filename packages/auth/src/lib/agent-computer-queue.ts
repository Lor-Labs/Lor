import { env } from "@repo/env/server"
import {
  AGENT_COMPUTER_QUEUE,
  type AgentComputerJobData,
  agentComputerJob,
} from "@repo/realtime-types/queues"
import { Queue } from "bullmq"
import { logger } from "./logger"

const ENQUEUE_TIMEOUT_MS = 5_000

let queue: Queue<AgentComputerJobData> | null = null
function getQueue(): Queue<AgentComputerJobData> {
  if (queue) return queue
  const url = new URL(env.REDIS_URL)
  const dbIndex = Number.parseInt(url.pathname.slice(1), 10)
  queue = new Queue<AgentComputerJobData>(AGENT_COMPUTER_QUEUE, {
    connection: {
      host: url.hostname,
      port: Number(url.port) || 6379,
      username: url.username || undefined,
      password: url.password || undefined,
      tls: url.protocol === "rediss:" ? {} : undefined,
      db: Number.isFinite(dbIndex) ? dbIndex : 0,
      // Producer only: fail fast instead of retrying for good.
      maxRetriesPerRequest: 1,
    },
    defaultJobOptions: {
      removeOnComplete: { age: 86400, count: 1000 },
      removeOnFail: { age: 7 * 86400, count: 1000 },
    },
  })
  return queue
}

// A new agent's computer is made by the worker ahead of its first use
// (reference/agent-computer.md). Never throws: without it the computer is
// made on first use. Time-bounded: a queue waits for Redis to be ready
// before sending anything, and workspace creation awaits this.
export async function enqueueAgentComputer(agentId: string): Promise<void> {
  const job = agentComputerJob({ agentId })
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Redis did not answer in time")),
      ENQUEUE_TIMEOUT_MS
    )
  })
  await Promise.race([getQueue().add(job.name, job.data, job.opts), timeout])
    .catch((err: unknown) =>
      logger.warn({ err, agentId }, "Agent computer job not queued")
    )
    .finally(() => clearTimeout(timer))
}
