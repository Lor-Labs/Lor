import { randomBytes } from "node:crypto"
import { and, db, eq, inArray, notInArray, schema } from "@repo/db"
import { resolveChannelAccess } from "@repo/db/queries/channel-access"
import {
  type BrowserAnnotation,
  cleanBrowserAnnotation,
  endPreviewViews,
  endUserBrowserViews,
  readBrowserAnnotations,
} from "@repo/lor/dev-env/browser"
import { takePreviewPicture } from "@repo/lor/preview-picture"
import { logger } from "@/lib/logger"
import { getRedisClient } from "@/lib/redis"

// Preview links for a code session's browser
// (reference/planned/sandbox-browser-runbook.md §8): who a link lets in and
// what they may do, the annotations' copy in the database, and whether
// someone signed in is watching (a public link's signed-out visitors never
// wake the sandbox on their own).

export const PREVIEW_LINK_DAYS = 7
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// A signed-in viewer's page says it is open every minute.
const SEEN_TTL_SECONDS = 150

export const newPreviewToken = () => randomBytes(24).toString("base64url")

export const previewExpiry = () =>
  new Date(Date.now() + PREVIEW_LINK_DAYS * 24 * 60 * 60_000)

// A link that still opens: not expired, on a code session that isn't
// archived.
export async function findPreviewLink(token: string) {
  const row = await db
    .select({
      link: schema.sessionPreviewLink,
      session: schema.agentSession,
      workspaceName: schema.workspace.name,
      workspaceSlug: schema.workspace.slug,
    })
    .from(schema.sessionPreviewLink)
    .innerJoin(
      schema.agentSession,
      eq(schema.sessionPreviewLink.sessionId, schema.agentSession.id)
    )
    .innerJoin(
      schema.workspace,
      eq(schema.agentSession.workspaceId, schema.workspace.id)
    )
    .where(eq(schema.sessionPreviewLink.token, token))
    .limit(1)
    .then((rows) => rows[0])
  if (!row || row.link.expiresAt.getTime() < Date.now()) return null
  if (row.session.mode !== "code" || row.session.archivedAt) return null
  return row
}

export type PreviewLink = NonNullable<
  Awaited<ReturnType<typeof findPreviewLink>>
>

// `watch`: sees the screen, the pointers and the notes. `annotate`: also
// points and leaves notes. `control`: may also take the browser's mouse and
// keyboard, like anyone who can write in the session's channel.
export type PreviewAccess =
  | { status: "sign_in_required" }
  | { status: "no_access" }
  | {
      status: "ready"
      member: boolean
      annotate: boolean
      control: boolean
    }

// Private: people in the session's workspace. Public: anyone watches, and
// any signed-in Lor account points and annotates.
export async function previewAccess(
  { link, session }: PreviewLink,
  userId: string | null
): Promise<PreviewAccess> {
  if (!userId) {
    return link.access === "public"
      ? { status: "ready", member: false, annotate: false, control: false }
      : { status: "sign_in_required" }
  }
  const member = await db
    .select({ id: schema.workspaceMember.id })
    .from(schema.workspaceMember)
    .where(
      and(
        eq(schema.workspaceMember.workspaceId, session.workspaceId),
        eq(schema.workspaceMember.userId, userId)
      )
    )
    .limit(1)
    .then((rows) => rows.length > 0)
  if (!member && link.access === "private") return { status: "no_access" }
  const channel = member
    ? await resolveChannelAccess(userId, session.channelId)
    : null
  return {
    status: "ready",
    member,
    annotate: true,
    control: channel?.ok === true && channel.access.canWrite,
  }
}

const seenKey = (sessionId: string) => `browser:seen:${sessionId}`

export async function markBrowserSeen(sessionId: string): Promise<void> {
  try {
    const redis = await getRedisClient()
    await redis.set(seenKey(sessionId), "1", { EX: SEEN_TTL_SECONDS })
  } catch (err) {
    logger.warn({ err, sessionId }, "Couldn't record the browser viewer")
  }
}

// Fails closed: without Redis a signed-out visitor waits rather than wakes
// a sandbox.
export async function browserSeenRecently(sessionId: string): Promise<boolean> {
  try {
    const redis = await getRedisClient()
    return (await redis.exists(seenKey(sessionId))) === 1
  } catch {
    return false
  }
}

// For a sandbox whose browser folder has no annotations yet. A failed read
// throws: an empty list would let the gateway's next save erase them.
export async function storedAnnotations(
  sessionId: string
): Promise<BrowserAnnotation[]> {
  const rows = await db
    .select()
    .from(schema.sessionBrowserAnnotation)
    .where(eq(schema.sessionBrowserAnnotation.sessionId, sessionId))
    .orderBy(schema.sessionBrowserAnnotation.number)
    .catch((err: unknown) => {
      logger.warn({ err, sessionId }, "Couldn't read the stored annotations")
      throw err
    })
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    color: row.color,
    by: { userId: row.authorId ?? "former-member", name: row.authorName },
    note: row.note,
    element: row.element,
  }))
}

// Copies the gateway's annotations into the database: its list is the truth
// while the sandbox lives, so rows it no longer has (sent to Lor, removed)
// go. Nothing changes while the sandbox has no list at all.
export async function syncAnnotations(sessionId: string): Promise<void> {
  const items = await readBrowserAnnotations(sessionId)
  if (!items) return
  const clean = items.map(cleanBrowserAnnotation)
  const authorIds = [
    ...new Set(
      clean.map((item) => item.by.userId).filter((id) => UUID.test(id))
    ),
  ]
  const known = new Set(
    authorIds.length > 0
      ? (
          await db
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(inArray(schema.user.id, authorIds))
        ).map((row) => row.id)
      : []
  )
  await db.transaction(async (tx) => {
    const table = schema.sessionBrowserAnnotation
    await tx.delete(table).where(
      clean.length > 0
        ? and(
            eq(table.sessionId, sessionId),
            notInArray(
              table.id,
              clean.map((item) => item.id)
            )
          )
        : eq(table.sessionId, sessionId)
    )
    for (const item of clean) {
      const values = {
        number: item.number,
        authorId: known.has(item.by.userId) ? item.by.userId : null,
        authorName: item.by.name,
        color: item.color,
        note: item.note,
        element: item.element,
      }
      await tx
        .insert(table)
        .values({ id: item.id, sessionId, ...values })
        .onConflictDoUpdate({
          target: table.id,
          set: values,
          // An id from another session's sandbox never overwrites this row.
          setWhere: eq(table.sessionId, sessionId),
        })
    }
  })
}

// A link turned off or made private stops working for people already on it.
export const endPreviewViewsSoon = (sessionId: string) =>
  void endPreviewViews(sessionId).catch((err: unknown) =>
    logger.warn({ err, sessionId }, "Couldn't end the preview link's views")
  )

// Sessions whose browser a person got a grant for, within a grant's 12-hour
// life (the gateway's GRANT_MAX_MS), so losing access can revoke them without
// touching (and waking) every sandbox in the workspace.
const GRANT_MAX_MS = 12 * 60 * 60_000
const viewerKey = (userId: string) => `browser:viewer:${userId}`

export async function rememberBrowserViewer(
  sessionId: string,
  userId: string
): Promise<void> {
  try {
    const redis = await getRedisClient()
    const key = viewerKey(userId)
    const now = Date.now()
    await redis.zAdd(key, { score: now, value: sessionId })
    await redis.zRemRangeByScore(key, 0, now - GRANT_MAX_MS)
    await redis.expire(key, GRANT_MAX_MS / 1000)
  } catch (err) {
    logger.warn({ err, sessionId }, "Couldn't record the browser viewer")
  }
}

// After someone loses access (workspace kick, project removal, a role
// change): in each browser they recently watched where they can no longer
// write in the channel, their grants go and control they hold goes back.
export async function endInaccessibleBrowserViews(
  userId: string
): Promise<void> {
  const redis = await getRedisClient()
  const sessionIds = await redis.zRangeByScore(
    viewerKey(userId),
    Date.now() - GRANT_MAX_MS,
    "+inf"
  )
  if (sessionIds.length === 0) return
  const sessions = await db
    .select({
      id: schema.agentSession.id,
      channelId: schema.agentSession.channelId,
    })
    .from(schema.agentSession)
    .where(inArray(schema.agentSession.id, sessionIds))
  for (const session of sessions) {
    try {
      const channel = await resolveChannelAccess(userId, session.channelId)
      if (channel.ok && channel.access.canWrite) continue
      await endUserBrowserViews(session.id, userId)
    } catch (err) {
      logger.warn(
        { err, userId, sessionId: session.id },
        "Couldn't end a browser view after lost access"
      )
    }
  }
}

// Remembers the grant, then checks access again: a removal that ran between
// the first check and the remembering missed this grant, so it goes here.
// A failed check counts as no access. False when the grant was taken back.
export async function confirmBrowserViewer(
  sessionId: string,
  userId: string,
  stillAllowed: () => Promise<boolean>
): Promise<boolean> {
  await rememberBrowserViewer(sessionId, userId)
  if (await stillAllowed().catch(() => false)) return true
  await endUserBrowserViews(sessionId, userId)
  return false
}

export const endInaccessibleBrowserViewsSoon = (userId: string) =>
  void endInaccessibleBrowserViews(userId).catch((err: unknown) =>
    logger.warn({ err, userId }, "Couldn't end browser views after lost access")
  )

// One copy at a time per session (in this API process): each reads the
// sandbox after the one before it wrote, so an older read never lands last.
const storing = new Map<string, Promise<void>>()

export function storeAnnotations(sessionId: string): Promise<void> {
  const run = (storing.get(sessionId) ?? Promise.resolve())
    .catch(() => {})
    .then(() => syncAnnotations(sessionId))
  storing.set(sessionId, run)
  run
    .finally(() => {
      if (storing.get(sessionId) === run) storing.delete(sessionId)
    })
    .catch(() => {})
  return run
}

// A watcher's minute ping refreshes the session's preview picture (LOR-201)
// at most this often; one picture at a time per session across API servers.
const PICTURE_EVERY_MS = 2 * 60_000
const pictureLockKey = (sessionId: string) => `preview:picture:${sessionId}`

export function refreshPreviewPictureSoon(session: {
  id: string
  workspaceId: string
}): void {
  void (async () => {
    const redis = await getRedisClient()
    const locked = await redis.set(pictureLockKey(session.id), "1", {
      NX: true,
      EX: Math.round(PICTURE_EVERY_MS / 1000),
    })
    if (locked !== "OK") return
    await takePreviewPicture(session, { olderThanMs: PICTURE_EVERY_MS })
  })().catch((err) =>
    logger.warn({ err, sessionId: session.id }, "Preview picture failed")
  )
}
