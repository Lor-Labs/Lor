import { randomUUID } from "node:crypto"
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { and, asc, db, desc, eq, schema } from "@repo/db"
import type { ComputerBackup } from "@repo/db/schema"
import { env } from "@repo/env/server"
import { logger } from "../logger"
import { runOnMachine } from "./machine"
import { notReinstalledOf } from "./setup"

// Backups of agents' computers (reference/agent-computer.md): one archive a
// night of what a new machine lacks, kept in a private bucket, and put back
// on the machine that replaces a lost one. The computer uploads and
// downloads through a link that works for an hour, so no storage key is ever
// on it. The scripts are sent with each run, not installed: a computer on
// any setup version can be backed up.

// How many of a computer's backups are kept.
const BACKUPS_KEPT = 7
const LINK_SECONDS = 60 * 60
// One upload request holds 5 GB at most.
const BACKUP_MAX_BYTES = 4.5 * 1024 ** 3
const JOB_MAX_MS = 30 * 60_000

let refused = false

function bucket(): string | null {
  const name = env.LOR_COMPUTER_BACKUP_BUCKET
  if (!name) return null
  if (name === env.S3_BUCKET_NAME) {
    if (!refused) {
      refused = true
      logger.error(
        "Agent computer: LOR_COMPUTER_BACKUP_BUCKET is the public attachments bucket; backups are off"
      )
    }
    return null
  }
  return name
}

export function computerBackupsConfigured(): boolean {
  return bucket() !== null
}

let client: S3Client | null = null

function s3(): S3Client {
  client ??= new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
    // A checksum in the link would have to match a file not made yet.
    requestChecksumCalculation: "WHEN_REQUIRED",
  })
  return client
}

// One shell command on the machine: Blaxel's by default, Orgo's for the
// last backup of a computer moving off it (agent-computer.ts).
export type MachineRunner = (input: {
  command: string
  timeoutSec: number
  abortSignal?: AbortSignal
}) => Promise<{ exitCode: number; output: string }>

const onMachine =
  (machineId: string): MachineRunner =>
  (input) =>
    runOnMachine(machineId, input)

// Starts a script on the machine apart from the command that sent it, and
// waits for its end: a backup or a restore can take longer than the
// 5 minutes one command may run. A run of the same name still going is
// ended first. Returns its exit code and the end of its output.
async function runJob(
  run: MachineRunner,
  name: string,
  script: string,
  abortSignal?: AbortSignal
): Promise<{ exitCode: number; output: string }> {
  // The pid file is the name's, so the next run ends this one; the script
  // and its exit code are this run's own, so a retry never reads an earlier
  // attempt's.
  const pid = `/run/lor/${name}.pid`
  const base = `/run/lor/${name}-${randomUUID().slice(0, 8)}`
  const signal = abortSignal ? { abortSignal } : {}
  const end = `[ -e ${pid} ] && kill -- "-$(cat ${pid})" 2>/dev/null`
  const started = await run({
    command: `mkdir -p /run/lor /var/log/lor
${end}
rm -f /run/lor/${name}-*.sh /run/lor/${name}-*.exit
cat > ${base}.sh <<'LOR_JOB_END'
${script}LOR_JOB_END
chmod 700 ${base}.sh
(setsid nohup bash -c 'echo $$ > ${pid}; bash ${base}.sh; echo $? > ${base}.exit; rm -f ${base}.sh ${pid}' </dev/null >/var/log/lor/${name}.log 2>&1 &)`,
    timeoutSec: 30,
    ...signal,
  })
  if (started.exitCode !== 0) {
    throw new Error(`The ${name} did not start: ${started.output.slice(-300)}`)
  }
  const deadline = Date.now() + JOB_MAX_MS
  try {
    for (;;) {
      const waited = await run({
        command: `for _ in $(seq 1 240); do [ -e ${base}.exit ] && break; sleep 1; done
cat ${base}.exit 2>/dev/null || echo running
tail -c 1500 /var/log/lor/${name}.log`,
        timeoutSec: 280,
        ...signal,
      })
      const [first = "", ...rest] = waited.output.split("\n")
      if (/^\d+$/.test(first.trim())) {
        return {
          exitCode: Number(first.trim()),
          output: rest.join("\n").trim(),
        }
      }
      if (Date.now() > deadline) {
        throw new Error(`The ${name} did not finish in time`)
      }
    }
  } catch (err) {
    // Given up on (cancelled, or out of time): ended on the machine too,
    // before the caller lets go of the computer.
    await run({ command: end, timeoutSec: 20 }).catch(() => {})
    throw err
  }
}

// The desktop's look (panel, window frame, theme) comes from the image, not
// from a backup: one taken on Orgo would bring its panel back beside the
// dock. Left out of new backups and skipped when an older one is restored.
const DESKTOP_LOOK = [
  "root/.config/xfce4/panel",
  "root/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml",
  "root/.config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml",
  "root/.config/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml",
]

// What a new machine has anyway, what is another machine's own, and caches.
// Paths are from /, as tar sees them.
const NOT_BACKED_UP = [
  ...DESKTOP_LOOK,
  "root/.cache",
  "root/.vnc_password",
  "root/.local/share/Trash",
  "root/.npm/_cacache",
  // Chrome: the lock of the machine it ran on, and what it fetches again.
  "root/.config/google-chrome*/Singleton*",
  "root/.config/google-chrome*/*/Cache",
  "root/.config/google-chrome*/*/Code Cache",
  "root/.config/google-chrome*/*/GPUCache",
  "root/.config/google-chrome*/*/Dawn*Cache",
  "root/.config/google-chrome*/*/Service Worker/CacheStorage",
  "root/.config/google-chrome*/*ShaderCache",
  "root/.config/google-chrome*/component_crx_cache",
  "root/.config/google-chrome*/optimization_guide_model_store",
  "root/.config/google-chrome*/OnDeviceHeadSuggestModel",
  "root/.config/google-chrome*/Safe Browsing",
  "root/.config/google-chrome*/WasmTtsEngine",
  "root/.config/google-chrome*/CertificateRevocation",
  "root/.config/google-chrome*/BrowserMetrics*",
  // Orgo's image (looked at 2026-12-05), Lor's computer image and setup.
  "opt/google",
  "opt/sublime_text",
  "opt/desktop-api",
  "opt/init.sh",
  "opt/mkvncpasswd.py",
  "opt/orgo-stream.sh",
  "opt/startup.sh",
  "opt/lor",
  "root/.cua-driver",
  "usr/local/bin/google-chrome",
  "usr/local/bin/google-chrome-stable",
  "usr/local/bin/orgo-*",
  "usr/local/sbin/orgo-*",
  "usr/local/bin/lor-*",
  "usr/local/bin/cua-driver*",
  "usr/local/bin/sandbox-api",
  "usr/local/bin/entrypoint.sh",
  "usr/local/lib/lor",
  "usr/local/share/lor",
  "root/.lor/packages",
  "root/.lor/screens",
  "root/.lor/tmp",
  "etc/apt/sources.list.d/google-chrome.list",
  "usr/share/keyrings/google-chrome.gpg",
  "etc/apt/sources.list.d/ubuntu.sources",
  "etc/apt/sources.list.d/google-chrome.sources",
  "etc/apt/sources.list.d/sublime-text.list",
  "usr/share/keyrings/ubuntu-*",
  "etc/apt/trusted.gpg.d/ubuntu-*",
]

// The home folder (files, browser logins, command-line logins), where apps
// installed outside the package manager go, the package sources an agent
// added, and the list of packages installed by hand. tar's exit code 1 is a
// file that changed while it was read, which a running computer always has.
// Staged on the volume: the sandbox's own disk is its memory.
const backupScript = (uploadUrl: string) => `mkdir -p /root/.lor/tmp
out=/root/.lor/tmp/backup.tgz
rm -f "$out"
mkdir -p /var/lib/lor
apt-mark showmanual > /var/lib/lor/packages 2>/dev/null || true
paths=()
for p in root usr/local opt etc/apt/sources.list.d etc/apt/keyrings \\
  etc/apt/trusted.gpg.d usr/share/keyrings var/lib/lor/packages; do
  [ -e "/$p" ] && paths+=("$p")
done
tar -czf "$out" -C / --anchored --ignore-failed-read --warning=no-file-changed \\
  --warning=no-file-removed --warning=no-file-ignored \\
${NOT_BACKED_UP.map((path) => `  --exclude='${path}' \\`).join("\n")}
  "\${paths[@]}"
rc=$?
if [ "$rc" -gt 1 ]; then echo "tar failed ($rc)"; rm -f "$out"; exit 1; fi
size=$(stat -c %s "$out")
if [ "$size" -gt ${Math.floor(BACKUP_MAX_BYTES)} ]; then
  echo "the backup is too large: $size bytes"; rm -f "$out"; exit 3
fi
curl -sS -f --retry 2 -m 1500 -T "$out" -H 'content-type: application/gzip' \\
  '${uploadUrl}'
rc=$?
rm -f "$out"
[ "$rc" = 0 ] || { echo "the upload failed ($rc)"; exit 4; }
echo "size=$size"
`

// Onto a new machine, before Lor's setup: the archive over /, then the
// packages the old machine had installed by hand and this one lacks, one by
// one when the lot is refused (a package its sources no longer have).
// Streamed, never staged: staged on the volume it restores, the archive and
// its files would need room at once, and the sandbox's own disk is its
// memory. So it is fetched twice: read through first, then unpacked. curl's
// 23 is tar closing the pipe, so the archive's fault, not the download's.
const restoreScript = (downloadUrl: string) => `rm -f /root/.lor/tmp/restore.tgz
# No curl --retry: a retry mid-stream would send the archive's start into
# tar again. A failed fetch is retried here, from the start.
fetch() { curl -sS -f -m 1500 '${downloadUrl}'; }
# Read through before anything is written: a broken archive leaves the
# machine as it was.
fetch | tar -tzf - >/dev/null 2>&1
got=("\${PIPESTATUS[@]}")
if [ "\${got[0]}" != 0 ] && [ "\${got[0]}" != 23 ]; then echo "the download failed"; exit 4; fi
[ "\${got[1]}" = 0 ] || { echo "the archive is broken"; exit 5; }
# A download cut short is unpacked again from the start: tar overwrites what
# it already wrote.
for attempt in 1 2 3; do
  fetch | tar -xzf - --anchored \\
${DESKTOP_LOOK.map((path) => `    --exclude='${path}' \\`).join("\n")}
    -C /
  got=("\${PIPESTATUS[@]}")
  [ "\${got[0]}" = 0 ] && [ "\${got[1]}" = 0 ] && break
  if [ "\${got[0]}" = 0 ] || [ "\${got[0]}" = 23 ]; then echo "tar failed (\${got[1]})"; exit 1; fi
  [ "$attempt" = 3 ] && { echo "the download failed partway"; exit 4; }
  sleep 5
done
rm -f /var/lib/lor/not-reinstalled
if [ -s /var/lib/lor/packages ]; then
  export DEBIAN_FRONTEND=noninteractive
  missing=$(comm -23 <(sort /var/lib/lor/packages) <(apt-mark showmanual | sort))
  if [ -n "$missing" ]; then
    apt-get update -qq >/dev/null 2>&1
    if ! apt-get install -y -qq $missing >/dev/null 2>&1; then
      for p in $missing; do
        apt-get install -y -qq "$p" >/dev/null 2>&1 || echo "$p" >> /var/lib/lor/not-reinstalled
      done
    fi
  fi
fi
echo "not-reinstalled=$(cat /var/lib/lor/not-reinstalled 2>/dev/null | tr '\\n' ' ')"
`

async function deleteObjects(keys: string[]): Promise<void> {
  const name = bucket()
  if (!name) return
  // One by one: a handful at most, and deleting one already gone is fine.
  for (const key of keys) {
    await s3().send(new DeleteObjectCommand({ Bucket: name, Key: key }))
  }
}

// Backs up a running machine and keeps the newest BACKUPS_KEPT. The caller
// holds the computer's lock, so it is not stopped meanwhile.
export async function backupComputer(
  computerId: string,
  machineId: string,
  run?: MachineRunner,
  abortSignal?: AbortSignal
): Promise<ComputerBackup> {
  const name = bucket()
  if (!name) throw new Error("No backup bucket is configured")
  const takenAt = new Date()
  const key = `computers/${computerId}/${takenAt.toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.tgz`
  const uploadUrl = await getSignedUrl(
    s3(),
    new PutObjectCommand({
      Bucket: name,
      Key: key,
      ContentType: "application/gzip",
    }),
    { expiresIn: LINK_SECONDS, signableHeaders: new Set(["content-type"]) }
  )
  // Its row first, not ready: whatever happens from here, the archive has a
  // row, so retention and the agent's deletion find it.
  const [pending] = await db
    .insert(schema.computerBackup)
    .values({ computerId, key, sizeBytes: 0, ready: false, createdAt: takenAt })
    .returning()
  if (!pending) throw new Error("The backup's row was not saved")
  const job = await runJob(
    run ?? onMachine(machineId),
    "backup",
    backupScript(uploadUrl),
    abortSignal
  )
  if (job.exitCode !== 0) {
    throw new Error(`The backup failed: ${job.output.slice(-400)}`)
  }
  // Asked of the bucket, not believed from the machine.
  const stored = await s3().send(
    new HeadObjectCommand({ Bucket: name, Key: key })
  )
  const [saved] = await db
    .update(schema.computerBackup)
    .set({ sizeBytes: stored.ContentLength ?? 0, ready: true })
    .where(eq(schema.computerBackup.id, pending.id))
    .returning()
  if (!saved) throw new Error("The backup's row was not saved")
  // From its start: a use during the backup is in the next one.
  await db
    .update(schema.computer)
    .set({ backedUpAt: takenAt })
    .where(eq(schema.computer.id, computerId))
  const all = await db
    .select({
      id: schema.computerBackup.id,
      key: schema.computerBackup.key,
      ready: schema.computerBackup.ready,
    })
    .from(schema.computerBackup)
    .where(eq(schema.computerBackup.computerId, computerId))
    .orderBy(desc(schema.computerBackup.createdAt))
  // Past the newest kept, and every earlier one that never finished (this
  // run holds the computer's lock, so none is still uploading).
  const old = [
    ...all.filter((backup) => backup.ready).slice(BACKUPS_KEPT),
    ...all.filter((backup) => !backup.ready),
  ]
  if (old.length > 0) {
    // The archive first: a row left over is tried again the next night.
    await deleteObjects(old.map((backup) => backup.key))
    for (const backup of old) {
      await db
        .delete(schema.computerBackup)
        .where(eq(schema.computerBackup.id, backup.id))
    }
  }
  return saved
}

export async function latestComputerBackup(
  computerId: string
): Promise<ComputerBackup | null> {
  const [row] = await db
    .select()
    .from(schema.computerBackup)
    .where(
      and(
        eq(schema.computerBackup.computerId, computerId),
        eq(schema.computerBackup.ready, true)
      )
    )
    .orderBy(desc(schema.computerBackup.createdAt))
    .limit(1)
  return row ?? null
}

// A lost machine's backups now belong to the row of its replacement.
export async function moveComputerBackups(
  fromComputerId: string,
  toComputerId: string,
  // The transaction that replaces the computer's row.
  executor: Pick<typeof db, "update"> = db
): Promise<void> {
  await executor
    .update(schema.computerBackup)
    .set({ computerId: toComputerId })
    .where(eq(schema.computerBackup.computerId, fromComputerId))
}

// The archive is there but could not be fetched onto the machine, or the
// restore's outcome is unknown (its start or a status read went unanswered):
// what was written is written again by the next try, which ends this one
// first (runJob). Worth another try on the next use.
export class BackupNotFetchedError extends Error {}

export type ComputerRestore = {
  // When the backup was taken.
  from: Date
  // Packages the new machine's sources no longer have.
  notReinstalled: string[]
}

// Puts a backup on a new machine. Null: there is nothing to restore from
// (the backup or the bucket is gone).
export async function restoreComputerBackup(
  machineId: string,
  backupId: string,
  abortSignal?: AbortSignal
): Promise<ComputerRestore | null> {
  const name = bucket()
  if (!name) return null
  const [backup] = await db
    .select()
    .from(schema.computerBackup)
    .where(eq(schema.computerBackup.id, backupId))
    .limit(1)
  if (!backup) return null
  // Gone from the bucket: nothing to wait for.
  const there = await s3()
    .send(new HeadObjectCommand({ Bucket: name, Key: backup.key }))
    .then(
      () => true,
      (err: unknown) => {
        const status = (err as { $metadata?: { httpStatusCode?: number } })
          .$metadata?.httpStatusCode
        if (status === 404) return false
        throw new BackupNotFetchedError("The backup could not be looked up")
      }
    )
  if (!there) return null
  const downloadUrl = await getSignedUrl(
    s3(),
    new GetObjectCommand({ Bucket: name, Key: backup.key }),
    { expiresIn: LINK_SECONDS }
  )
  const job = await runJob(
    onMachine(machineId),
    "restore",
    restoreScript(downloadUrl),
    abortSignal
  ).catch((err: unknown) => {
    if (abortSignal?.aborted) throw err
    // It may still be unpacking: never reported as lost from here.
    throw new BackupNotFetchedError(
      `The restore's outcome is unknown: ${err instanceof Error ? err.message : String(err)}`
    )
  })
  if (job.exitCode === 4) {
    throw new BackupNotFetchedError(
      `The backup was not fetched: ${job.output.slice(-400)}`
    )
  }
  // Broken, and nothing of it was written: an empty computer, as with none.
  if (job.exitCode === 5) return null
  if (job.exitCode !== 0) {
    throw new Error(`The restore failed: ${job.output.slice(-400)}`)
  }
  return {
    from: backup.createdAt,
    notReinstalled: notReinstalledOf(job.output),
  }
}

// With a deleted agent's computer: its backups hold its logins.
export async function deleteComputerBackups(computerId: string): Promise<void> {
  const rows = await db
    .select({ key: schema.computerBackup.key })
    .from(schema.computerBackup)
    .where(eq(schema.computerBackup.computerId, computerId))
    .orderBy(asc(schema.computerBackup.createdAt))
  if (rows.length === 0) return
  if (!bucket()) {
    // Kept, so the archives can still be found and deleted by hand.
    logger.error(
      { computerId, backups: rows.length },
      "Agent computer: backups left in storage, no backup bucket is configured"
    )
    return
  }
  await deleteObjects(rows.map((row) => row.key))
  await db
    .delete(schema.computerBackup)
    .where(eq(schema.computerBackup.computerId, computerId))
}
