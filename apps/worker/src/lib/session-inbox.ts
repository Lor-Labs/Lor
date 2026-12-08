import { env } from "@repo/env/server"
import { addSessionInboxMessage } from "@repo/lor/channel-agent"
import {
  AGENT_INBOX_CLASSIFY_JOB,
  AGENT_INBOX_QUEUE,
  type AgentInboxClassifyJobData,
} from "@repo/realtime-types/queues"
import { Queue } from "bullmq"
import { parseRedisUrl } from "@/lib/approval-notify"
import { logger } from "@/lib/logger"

let classifyQueue: Queue<AgentInboxClassifyJobData> | null = null

// A session line the worker posted (a commit, a push, a pull request) for
// the agents subscribed to the session (decision 59): they read it unwoken,
// and the inbox classifier wakes one that should step in. As the API's
// postSessionEvent does for the lines the webhooks post.
export async function deliverSessionLine(input: {
  workspaceId: string
  channelId: string
  threadRootId: string
  messageId: string
  except: string[]
}): Promise<void> {
  const waits = await addSessionInboxMessage({
    workspaceId: input.workspaceId,
    channelId: input.channelId,
    threadRootId: input.threadRootId,
    messageId: input.messageId,
    except: input.except,
  }).catch((err: unknown) => {
    logger.warn({ err }, "Session line for subscribed agents failed")
    return false
  })
  if (!waits) return
  classifyQueue ??= new Queue(AGENT_INBOX_QUEUE, {
    connection: { ...parseRedisUrl(env.REDIS_URL), maxRetriesPerRequest: null },
  })
  await classifyQueue
    .add(
      AGENT_INBOX_CLASSIFY_JOB,
      { channelId: input.channelId, messageId: input.messageId },
      { removeOnComplete: true, removeOnFail: 100 }
    )
    .catch((err: unknown) =>
      logger.warn({ err }, "Session line classification failed")
    )
}
