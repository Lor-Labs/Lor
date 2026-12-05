import { randomUUID } from "node:crypto"
import { db, eq, schema } from "@repo/db"
import type { PreviewPicture } from "@repo/db/schema"
import { artifactPublicUrl, putArtifactObject } from "./artifacts/storage"
import { captureBrowserPicture } from "./dev-env/browser"

// A code session's preview picture (LOR-201): taken when an agent shares the
// preview in a chat and while people watch it live, kept on the session
// (agent_session.preview_picture). The chat card shows the latest one while
// the sandbox sleeps; the share's own goes to Discord. Never wakes the
// browser: no page open means no picture.

export type TakenPreviewPicture = PreviewPicture & { jpeg: Buffer }

export async function takePreviewPicture(
  session: { id: string; workspaceId: string },
  options: {
    // Skip when the saved one is newer than this, so watchers don't each
    // take one.
    olderThanMs?: number
  } = {}
): Promise<TakenPreviewPicture | null> {
  if (options.olderThanMs) {
    const [row] = await db
      .select({ picture: schema.agentSession.previewPicture })
      .from(schema.agentSession)
      .where(eq(schema.agentSession.id, session.id))
    const takenAt = row?.picture ? Date.parse(row.picture.capturedAt) : 0
    if (Date.now() - takenAt < options.olderThanMs) return null
  }
  const shot = await captureBrowserPicture(session.id)
  if (shot.status !== "ok" || shot.jpeg.byteLength === 0) return null
  const key = `previews/${session.workspaceId}/${session.id}/${randomUUID()}.jpg`
  await putArtifactObject(key, new Uint8Array(shot.jpeg), "image/jpeg")
  const picture: PreviewPicture = {
    url: artifactPublicUrl(key),
    width: shot.width,
    height: shot.height,
    capturedAt: new Date().toISOString(),
    page: shot.url.replace(/^https?:\/\//, "").replace(/\/$/, "") || null,
  }
  await db
    .update(schema.agentSession)
    .set({ previewPicture: picture })
    .where(eq(schema.agentSession.id, session.id))
  return { ...picture, jpeg: shot.jpeg }
}
