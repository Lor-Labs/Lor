import { randomUUID } from "node:crypto"
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { asc, db, desc, eq, schema } from "@repo/db"
import type { ComputerBackup } from "@repo/db/schema"
import { env } from "@repo/env/server"
import { logger } from "../logger"
import { runOrgoCommand } from "./orgo"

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

// Starts a script on the machine apart from the command that sent it, and
// waits for its end: a backup or a restore can take longer than the
// 5 minutes Orgo gives one command. A run of the same name still going is
// ended first. Returns its exit code and the end of its output.
async function runJob(
  machineId: string,
  name: string,
  script: string,
  abortSignal?: AbortSignal
): Promise<{ exitCode: number; output: string }> {
  const base = `/run/lor/${name}`
  const signal = abortSignal ? { abortSignal } : {}
  const started = await runOrgoCommand(machineId, {
    command: `mkdir -p /run/lor /var/log/lor
[ -e ${base}.pid ] && kill -- "-$(cat ${base}.pid)" 2>/dev/null
rm -f ${base}.exit
cat > ${base}.sh <<'LOR_JOB_END'
${script}LOR_JOB_END
chmod 700 ${base}.sh
(setsid nohup bash -c 'echo $$ > ${base}.pid; bash ${base}.sh; echo $? > ${base}.exit; rm -f ${base}.sh ${base}.pid' </dev/null >/var/log/lor/${name}.log 2>&1 &)`,
    timeoutSec: 30,
    ...signal,
  })
  if (started.exitCode !== 0) {
    throw new Error(`The ${name} did not start: ${started.output.slice(-300)}`)
  }
  const deadline = Date.now() + JOB_MAX_MS
  for (;;) {
    const waited = await runOrgoCommand(machineId, {
      command: `for _ in $(seq 1 240); do [ -e ${base}.exit ] && break; sleep 1; done
cat ${base}.exit 2>/dev/null || echo running
tail -c 1500 /var/log/lor/${name}.log`,
      timeoutSec: 280,
      ...signal,
    })
    const [first = "", ...rest] = waited.output.split("\n")
    if (/^\d+$/.test(first.trim())) {
      return { exitCode: Number(first.trim()), output: rest.join("\n").trim() }
    }
    if (Date.now() > deadline) {
      throw new Error(`The ${name} did not finish in time`)
    }
  }
}

// What a new machine has anyway, what is another machine's own, and caches.
// Paths are from /, as tar sees them.
const NOT_BACKED_UP = [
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
  // Orgo's image (looked at 2026-12-05) and Lor's setup.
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
const backupScript = (uploadUrl: string) => `out=/var/tmp/lor-backup.tgz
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
const restoreScript = (downloadUrl: string) => `in=/var/tmp/lor-restore.tgz
curl -sS -f --retry 2 -m 1500 -o "$in" '${downloadUrl}' || { echo "the download failed"; exit 4; }
tar -xzf "$in" -C /
rc=$?
rm -f "$in"
[ "$rc" = 0 ] || { echo "tar failed ($rc)"; exit 1; }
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
  machineId: string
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
  const job = await runJob(machineId, "backup", backupScript(uploadUrl))
  if (job.exitCode !== 0) {
    throw new Error(`The backup failed: ${job.output.slice(-400)}`)
  }
  // Asked of the bucket, not believed from the machine.
  const stored = await s3().send(
    new HeadObjectCommand({ Bucket: name, Key: key })
  )
  const [saved] = await db
    .insert(schema.computerBackup)
    .values({
      computerId,
      key,
      sizeBytes: stored.ContentLength ?? 0,
      createdAt: takenAt,
    })
    .returning()
  if (!saved) throw new Error("The backup's row was not saved")
  // From its start: a use during the backup is in the next one.
  await db
    .update(schema.computer)
    .set({ backedUpAt: takenAt })
    .where(eq(schema.computer.id, computerId))
  const old = (
    await db
      .select({ id: schema.computerBackup.id, key: schema.computerBackup.key })
      .from(schema.computerBackup)
      .where(eq(schema.computerBackup.computerId, computerId))
      .orderBy(desc(schema.computerBackup.createdAt))
  ).slice(BACKUPS_KEPT)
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
    .where(eq(schema.computerBackup.computerId, computerId))
    .orderBy(desc(schema.computerBackup.createdAt))
    .limit(1)
  return row ?? null
}

// A lost machine's backups now belong to the row of its replacement.
export async function moveComputerBackups(
  fromComputerId: string,
  toComputerId: string
): Promise<void> {
  await db
    .update(schema.computerBackup)
    .set({ computerId: toComputerId })
    .where(eq(schema.computerBackup.computerId, fromComputerId))
}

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
  const downloadUrl = await getSignedUrl(
    s3(),
    new GetObjectCommand({ Bucket: name, Key: backup.key }),
    { expiresIn: LINK_SECONDS }
  )
  const job = await runJob(
    machineId,
    "restore",
    restoreScript(downloadUrl),
    abortSignal
  )
  if (job.exitCode !== 0) {
    throw new Error(`The restore failed: ${job.output.slice(-400)}`)
  }
  const listed = /not-reinstalled=(.*)$/m.exec(job.output)?.[1] ?? ""
  return {
    from: backup.createdAt,
    notReinstalled: listed.split(/\s+/).filter(Boolean),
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
