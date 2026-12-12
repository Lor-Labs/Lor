# Code sessions on Fly Sprites 2

Status: agreed with Jacob 2026-12-10 (LOR-210). Slices 1 to 3 built
2026-12-11 and run in the app against Fly; slice 4 built 2026-12-11, its
sweep not yet run against a real idle box; slice 5 built 2026-12-11
(charging from Fly's usage); slice 6 built 2026-12-11 and run in the app
(prebuilds; needs `db:push` for `repo_prebuild`). Off
until `LOR_CODE_SANDBOX_PROVIDER=sprites`. Trials and measurements are in
`agent-computer.md` ("Trials, Sprites 2 and NoMac") and below.

Code sessions move from Blaxel (and Boat) to Fly Sprites 2, because Blaxel
would need its $200 plan to hold both agent computers and dev boxes. Chat
sessions and agent computers stay on Blaxel.

## Decisions (Jacob, 2026-12-10)

1. **Sprites only for code sessions, with no automatic fallback.** The
   provider switch stays in code so they can be moved back to Blaxel by
   hand (an env var and a deploy).
2. **Suspend when idle** (`config.auto_idle: "suspend"`): a box asleep keeps
   its memory and processes, and wakes in about 2 s.
3. **No network lock.** A network policy stops suspend, so there is none
   (Blaxel has none today either).
4. **Delete after 2 days idle.** The work folder comes back from the
   session's git checkpoints (`code-checkpoints.ts`), as a lost sandbox does
   today.
5. **Box time is the workspace price agreed 2026-12-09**
   (`beta-pricing-runbook.md`, "Workspace pricing plan"): 20 credits an hour
   awake, 40 for a 16 GB box, nothing asleep. Charged when the box goes
   quiet, not by an hourly sweep (below).
6. **Virginia only** and the $20 plan (20 boxes awake or suspended at once,
   cold ones unlimited) are fine for now.
7. **A prebuild per repo, in the first build** (2026-12-11), for fast
   starts: the repo cloned and its packages installed ("Prebuilds", below).
   The box every prebuild starts from is the workbench.
8. **The preview relay is a small service of its own.**

## Facts this rests on (measured 2026-12-10 unless marked)

- Fork from a checkpoint 1.9 s, first command 2.9 s. Up to 100 checkpoints
  kept per Sprite, 10,000 live forks per checkpoint, fork depth 8, 30
  checkpoint/fork operations a minute (docs).
- A request to a service URL wakes the box and waits for the service: awake
  0.38 s, suspended 2.1 s (same process), cold 13.2 s for a server that takes
  8 s to start. Fly waits at most 100 s for the first byte.
- Awake means: a running exec, an open TCP connection or TTY, a service with
  open connections (docs). About 30 s after the last one it suspends; long
  idle drops it to cold (processes end, services restart on wake).
- Billing (docs): per second, CPU used ($0.0385/CPU-hour) and memory used up
  to 16 GB ($0.022/GB-hour), nothing asleep but stored data ($0.02/GB-month).
  Suspend works up to 16 GB of memory. 8 vCPU per Sprite.
- Open TCP connections drop when a box sleeps, warm or cold; clients
  reconnect (docs). A suspended box's memory is saved to storage after a
  while rather than dropped (the suspend docs); a test box was still
  suspended, not cold, after 3 hours.
- An exec over HTTP runs at most 10 minutes (`timeout_ms` 600000, default
  30 s). A WebSocket exec has no limit: one held open ran an 11-minute
  command to the end.
- An exec session ends 20 to 90 s after its connection closes, whatever is
  asked: `max_run_after_disconnect` (`10m`, `600s`, `30m`), `detachable=true`
  with and without a TTY all ended the same way, leaving no tmux session
  (2026-12-11). Fly's docs and SDK describe detachable sessions; the Sprites
  2 beta doesn't keep them. Reattaching within that window (`?id=`)
  replays the session's whole output.
- A WebSocket exec takes its script and env as stdin (stream 0, then 4 for
  its end), so only its marker is on the command line Fly lists, and runs
  as the user asked (`user=sprite`).
- An exec streams its whole output; the final event repeats it, capped at
  1 MiB. Fly's file write resets a file's mode to 0644; exec stdin (up to
  10 MiB) with `cat >` keeps it.
- A checkpoint on a Sprite that is itself a fork allows 100 live forks
  (10,000 otherwise), so one prebuild checkpoint serves at most 100 live
  sessions; a new checkpoint of the same prebuild gives another 100.
- `GET /v1/usage?group_by=sprite` returns `cpu_time_sec` and
  `reserved_memory_byte_sec` per Sprite with `last_recorded_at`; it gives
  cost, not awake time.
- A service URL needs the org token in a header; without it a browser is
  redirected to Fly.
- (2026-12-11) A service's host is one DNS label,
  `<service>--<sprite>--default--<org>`, so it must fit in 63 characters:
  `ses-<uuid>` didn't resolve. Session Sprites are `s` + the session id in
  base36 (`sessionSpriteName`, 26 characters).
- (2026-12-11) Fly runs services as the `sprite` user, and its supervisor
  can't signal a root process: a service started through `sudo` lost its
  env and kept running after a stop. So Lor works as `sprite` there (it has
  passwordless sudo). A service can be only an endpoint (a port, no
  process). Its log outlives its runs; `logs?follow=true` streams new lines
  with their stream. The service list has no running state; each service's
  own GET does.
- (2026-12-11) A cold box's request to a port with no Fly-managed process
  behind it got a 502 after 7.7 s; with the process as that port's service,
  it waited for the server (6 s to start) and answered 200 in 9.7 s. Fly
  reaches a server bound to `127.0.0.1` or `0.0.0.0`, not one bound only to
  `::1`.
- (2026-12-11) A suspended test box was still suspended, not cold, nearly 6
  hours later. A fork of the workbench took 1.9 s and its first command 4 s.

## How it works

**The workbench.** Every box starts from it: Lor's tools, no repo.
`sprites/build-workbench.ts` makes it as Boat's template is made
(`boat/build-template.ts`): a new Sprite from Fly's base image, the image
folder copied in, `setup.sh` run as root for the `sprite` user
(`LOR_USER`, `LOR_HOME=/home/sprite`: git, Node, pnpm, Pi, Claude Code,
Codex, the bridge, ttyd, tmux, zsh, the session browser) on a WebSocket
exec held open, then a Fly checkpoint. The Sprite (`lor-workbench-<version>`) is kept cold and its
checkpoint is the one new sessions fork. No image or registry: a new version
is the script run again. **Which workbench is current** (decided
2026-12-11): the one Fly labels `lor-current`, its checkpoint in a
`lor-checkpoint:<id>` label. The script moves the label when a build
finishes, and Lor reads it (cached 5 minutes, `currentWorkbench`), so a new
workbench needs no env change or deploy; `--promote <sprite>` moves it back.
Old workbenches stay, cold. `LOR_SPRITES_WORKBENCH` pins one instead. A
separate Sprites org for testing comes later, so a test build can't become
production's. `setup.sh` runs on Fly's Ubuntu 26.04 as is. It defines an endpoint-only
`bridge` service on 8790 that forks inherit. A code session is a fork of its
repo's prebuild (below), or of the workbench when there is none, sized from
its environment before its first boot.

**How Lor uses a Sprite** (as built 2026-12-11, `sprites.ts`; Fly's own
split: services for servers and daemons, exec for commands, a keep-awake
lease while an agent works).
- **The user.** Lor works as `sprite`, Fly's user, whose home holds the
  harness bootstrap; anything that needs root uses sudo.
- **Commands** (a turn's `run`): a WebSocket exec held open for as long as
  the command runs, its script and env as stdin. A dropped connection
  reattaches and skips the output already read. Lor ends one at its timeout
  (30 minutes). A worker that dies leaves its commands to end on their own
  within a minute; fencing stops them sooner by their marker label.
- **Lor's own short commands** (reads, fencing, file moves): exec over HTTP.
  Files are read with `base64` and written through exec stdin.
- **The harness bridge** is the `bridge` service (process and port 8790),
  Fly's pattern for an agent: it outlives the turn's connection while it
  waits on an approval, and the turn's lease keeps the box awake while it
  works. Its env, the turn's credential among it, is in a file only
  `sprite` can read, removed by the service once read. Its output is read
  from the service's log after a start line of its own, until
  `bridge-ready`. Fencing and the turn's end stop it.
- **Named processes** (`ensureProcess`: dev servers from Start, the
  terminal, the session browser, preview proxies) are Fly services, the
  process name as the description (`lor:<name>`). One that serves a port is
  that port's service (`p-<port>`), so a request to a sleeping box waits for
  it. Not restarted on a crash, as on Blaxel; a cold boot starts them again
  until they are stopped.
- **The in-box preview proxy** (`previews.ts`) still fronts dev servers: it
  reaches a server on either loopback (Fly can't reach `::1`) and rewrites
  their Origin. It now waits up to 45 s for a server that isn't up, so a
  request that woke the box isn't answered 502 while the dev server boots.

**Ports and URLs.** Each exposed port has a Fly service (`p-<port>`, and
`bridge`), so Fly gives it a URL, wakes the box for a request and waits for
the port. The worker reaches the bridge at its service URL with the org
token in a header.

**Lor's preview relay** (`apps/preview-relay`, as built). Browsers can't
hold the org token, so the Preview, Terminal and browser tabs go through a
relay of Lor's. Each exposed port is served at
`<label>.<LOR_PREVIEW_RELAY_URL host>`, where the label names the session,
port and access and is signed with a key derived from
`BETTER_AUTH_SECRET` (`packages/utils` `preview-relay.ts`), so the relay
keeps no routes and a label can't be edited into another session's. A
private one also needs a short-lived token, swapped for a cookie on its
host. The relay looks up the port's Fly URL, adds the org token and proxies
HTTP and WebSockets. Limit: an app's own `Authorization` header can't pass
through, since Fly reads the token there.

**Turns keep the box awake.** An open but idle connection does not
(measured 2026-12-11: a quiet WebSocket through the service URL, and the
box suspended about 60 s in and dropped it). So a turn holds a keep-awake
lease from opening its sandbox to closing it: 5 minutes at a time,
renewed every minute, released at the end, so a crashed worker's lease runs
out within 5 minutes (Jacob, 2026-12-11). Nothing guesses how long a turn
takes. A Sprite has one lease and a new one replaces it: the relay holds a
1-minute one, renewed every 20 s, while a viewer's WebSocket is open (a
quiet terminal), and lets it run out, so the box sleeps about a minute
after the last viewer goes; a turn's lease comes back within a minute of a
viewer's replacing it. Fly's idle timeout stays at its default, 30 s.
Otherwise the box is awake only while a command runs or requests flow; a
process left running in the background doesn't keep it awake and freezes
with it.

**Credentials.** As on Boat: the harness credential goes in the turn's
process env, never to disk (`SessionSandbox.provider`). Fly's connectors hold
org-level credentials, not one person's Claude or ChatGPT token, so they
don't replace this.

**The plan's limit** (as built 2026-12-11). Suspended Sprites don't count
toward it: Fly's own summary counts them as `cold` (two suspended boxes,
`warm` 0), so the limit is on Sprites running at the same moment, and no
idle box needs stopping to make room (the planned rule is dropped). A
create or a wake Fly refuses for the limit (402, or a code naming a limit)
fails the turn as `SandboxCapacityError`; the wake is checked over HTTP
(`spritesHealthy`) so the refusal keeps its status. Not hit yet: the org's
limits are 100 running and 100 warm today.

**Delete after 2 days idle** (as built 2026-12-11). The worker's hourly
sandbox job (`chargeClosedSandboxHours`, beside Boat's) deletes code session
Sprites (`s` + 25 base36 characters) with no CPU or memory in Fly's usage
since the cutoff (`LOR_CODE_SANDBOX_TTL`, default `2d`), never a running
one or one made since. Fly keeps no last-use time on a Sprite
(`last_running_at` is null), and Lor's own session activity counts only
messages, while Fly's usage records any awake time: a turn, the terminal, a
preview. Measured: boxes idle for an hour showed zero CPU and memory in
that hour, used ones didn't. Each is checked again just before its delete
(Fly has no conditional delete), and with Code Storage off none is
deleted, since only a checkpoint brings the work back. Archived sessions' boxes go 10 minutes after
archive, as on Blaxel (`deleteSessionSandbox`). The next turn forks a new
box and restores the work folder from the session's Code Storage
checkpoint (`prepareCodeWorkFolder`, unchanged); edits made only in the
terminal since the last turn's checkpoint are not kept.

An archived session's Changes and Files tabs make no box (Jacob,
2026-12-12): with the session archived they read its newest checkpoint from
Code Storage instead (`snapshotChanges`, `snapshotTree`, `snapshotFile` in
`code-checkpoints.ts`; the API's `withCodeSandbox` snapshot argument), and
the response carries `savedAt`, which the panel shows as read-only: no
staging, no commit box, a note to unarchive. It shows no commits. Staging,
commit and pull still restore a box; the web hides them so nobody does by
accident. With Code Storage off or no checkpoint, they say the files are
gone, still without a box.

## Prebuilds

A prebuild is one repo, for one workspace, ready to work in: the workbench
with one branch cloned and `.lor/environment.json`'s `install` run
(packages, generated code, workspace builds), saved as a Fly checkpoint. A
session forks it and starts in seconds instead of cloning and installing.
"Checkpoint" on its own keeps meaning a session's saved work in Code
Storage.

**A prebuild is only a cache.** No session ever waits on one or fails
because of one. Whatever goes wrong with a prebuild, the session takes
today's path: fork the workbench, shallow clone from GitHub, install. So
the worst case is today's speed, never an error people didn't have before.

**What's in it.** The clone, in `/workspace/.lor-prebuild` (remote set back
to the plain URL), and what `install` leaves behind, package caches
included. No secrets: no git token, env files or harness credentials. One
per workspace, repo and base branch (Sprite `pb-<hash of the three>-<time>`),
never shared across workspaces.

**Kept in** `repo_prebuild` (needs `db:push`): workspace, repo, branch,
whether it is the default branch, sessions seen from it, Sprite name, Fly
checkpoint id, workbench, commit, setup hash (the root lockfiles and
`environment.json`), state (`pending`, `building`, `ready`, `failed`),
failures in a row and the hash they failed on, error, built and last used
times, and when a build started (`building_at`: one stuck building for two
hours, its worker gone, is built again).

**As built** (2026-12-11, `packages/lor/src/sandbox/prebuilds.ts`):
- A new code session's Sprite forks its branch's ready prebuild, else the
  default branch's, made from the current workbench (`findPrebuild`, from
  `createSessionSandbox`); Fly refusing the fork leaves the workbench and
  marks the prebuild for a rebuild.
- `prepareCodeWorkFolder` moves the clone into the session's folder,
  fetches the base branch with the session's GitHub token and checks it out
  (`prebuildCheckoutCommand`), then makes the session's branch as a fresh
  clone does. A session restored from its checkpoints doesn't use it.
- Every Sprites clone prints the repo's default branch (`git ls-remote
  --symref`, in the same command) and the setup hash; a prebuild whose hash
  differs gets `install` run again, and `notePrebuildSession` counts the
  session and may queue a build. No GitHub API call or webhook.
- The worker's `prebuild` job (two at once) runs `buildPrebuild`; the
  hourly sandbox job runs `deleteUnusedPrebuilds`.
- Run in the app: the first session on `buckymcyolo/ivyoak` (Lor test)
  queued a prebuild of `main`, ready 18 s later (no install step); the
  second forked it, and its folder, remote and branches matched a fresh
  clone's.

### When one is built

- **Which branch** (2026-12-11): the branch sessions start from, which is
  not always `main` (this repo's sessions start from `dev`). The repo's
  default branch gets one on its first session. Another base branch gets
  its own on the second session started from it, whenever that comes, so a
  team working off `dev` or a release branch gets one and a one-off
  doesn't.
- **The first session** on a repo, or on a branch with no prebuild of its
  own, takes the closest one there is: its branch's, else the default
  branch's (then it fetches its own branch, and install catches up any
  package changes), else today's path. It queues a build when the rule
  above says so. The next session gets the prebuild.
- **Rebuilt when it's out of date,** found at session start (below): the
  lockfiles or `environment.json` changed, the workbench version changed, or
  the prebuild is over 7 days old (so the fetch on top stays small).
- **Not from a GitHub webhook** and not from a GitHub API check: the
  session's own box notices, so there is nothing extra that can fail when
  GitHub is slow.
- A worker job, `prebuild`, deduplicated per workspace, repo and branch (two
  sessions starting at once queue one build), two builds at once overall.

### A build, step by step

1. Fork the workbench (always the workbench, never the last prebuild: stays
   inside Fly's fork depth of 8, and leftovers don't pile up).
2. Shallow clone the branch with a GitHub token in that command's
   env only, the same token and command a session uses.
3. Run `install` from `environment.json`, if the repo has one (nothing
   installed otherwise).
4. Check: install exited 0 and the clone has no tracked changes. Remove
   anything install left in temp folders and any `.env*` file that isn't
   tracked by git.
5. Take the Fly checkpoint and stop the box cold; write the row as `ready`.
6. The prebuild it replaces is deleted at once: a fork keeps its files and
   boots cold after its source is deleted (measured 2026-12-11).

On failure (clone, install or Fly): the row records the error and keeps
pointing at the last good prebuild, if any. It is tried again on the next
session; after 3 failures in a row on the same setup hash it isn't tried
again until the lockfiles or `environment.json` change. The error stays on
the row (not shown in the session yet).

### A session starting

1. Look up the row for the repo and the session's base branch, else the
   default branch's. Use it only if it's `ready` and on the current
   workbench version; otherwise fork the workbench (today's path).
2. Fork the prebuild. If Fly refuses (checkpoint gone, an error), fork the
   workbench instead and queue a rebuild.
3. In the box: `git fetch` the session's base branch and check it out, then
   its own branch. This is the same GitHub step as today's clone, so a
   GitHub failure fails the same way as today, with the same retry.
4. Compare the hash of the lockfiles and `environment.json` in the checkout
   with the row's. Same: done, packages installed. Different: run `install`
   (fast, most packages are there) and queue a rebuild.
5. A session whose box was deleted after 2 days idle restores its work
   folder from its Code Storage checkpoint, as today; the prebuild's clone
   is removed unused.

### Code Storage

Not part of prebuilds. Code Storage holds each session's own saved work,
which is what a prebuild never has, and restores it into any box, a prebuild
fork included. It isn't a mirror of GitHub's default branch (it only has
the commits sessions pushed), so it can't stand in when GitHub is down.

### Cleanup and cost

A prebuild unused for 30 days is deleted, row and Sprite, and so is any
prebuild Sprite no row names (the workspace was deleted, or a build died)
once it is 2 hours old. A repo leaving the GitHub install isn't handled on
its own; its prebuilds go after 30 days unused. Cold, a prebuild is stored data only:
a 3 GB repo with its packages is about 6 cents a month. A build is a few
minutes of box time; Lor absorbs it rather than charging a team for a box
nobody opened.

## Charging

As built 2026-12-11 (option A, Jacob: "a redo to something like B when we
do a billing overhaul"). The worker's hourly sandbox job reads Fly's usage
for each closed hour (`spritesSandboxUsage`, one call per hour, grouped by
Sprite) and charges it with Blaxel's and Boat's (`chargeSandboxUsage`):
each session Sprite's memory GB-seconds, named `ses-<session id>` so the
session gives the workspace, with charge keys tagged `sprites` so a session
that used two providers in one hour is charged for both. Fly's cost (CPU at
$0.0385 an hour, memory at $0.021875 a GB-hour) is kept beside it. A beta
team that may no longer run sandboxes has its runs stopped and its Sprite
suspended (`stopSpritesSandbox`).

Fly bills memory used, not the box's size, and its usage reports the same:
a session box averaged about 0.4 GB while awake (2026-12-11). At today's
1.25 credits a GB-hour that is about 0.5 credits an awake hour, and below
Fly's memory price, before CPU. The agreed price (20 credits an awake
hour) needs awake time, which Fly's usage doesn't give: option B (Lor's
own clock, as planned below) or another measure comes with the billing
overhaul. Decided (Jacob, 2026-12-11): the price is fixed in the billing
overhaul; until then it stays as built, with Sprites used only by internal
teams, whose sandbox time is free.

Planned (option B): every way into a box goes through Lor (the worker's
exec and bridge, the relay), so Lor knows when a box is in use and can
clock awake time itself:

- An awake stretch starts at the first exec, bridge connection or relayed
  request, and ends 30 s after the last one closes, when Fly suspends it.
- At its end the worker charges it once: seconds × 20 credits an hour
  (40 at 16 GB), rounded up to a whole credit, keyed on the box and the
  stretch's start so a retry never charges twice.
- A daily job reads Fly's usage per box and logs any box whose Fly cost
  doesn't fit the stretches Lor charged, which catches anything that kept a
  box awake without Lor seeing it.

## Slices

1. **Provider** (built 2026-12-11). `packages/lor/src/sandbox/sprites.ts`,
   wired into `session-sandbox.ts` as provider `"sprites"` for new code
   sessions when `LOR_CODE_SANDBOX_PROVIDER=sprites`; existing sandboxes stay
   where they are. `packages/lor/sandbox-image/sprites/build-workbench.ts`.
   Env: `SPRITES_TOKEN`, `LOR_CODE_SANDBOX_PROVIDER` (`LOR_SPRITES_WORKBENCH`
   only to pin a workbench).
2. **Processes and ports** (built 2026-12-11, moved onto Fly services the
   same day). `sandbox-ports.ts`'s Sprites branch: named processes as Fly
   services (`ensureProcess` takes the port a process serves), `exposePort`
   making the port's service and returning a relay URL.
3. **Relay** (built 2026-12-11). `apps/preview-relay`, its own service so
   preview traffic can't slow the realtime server. Env:
   `LOR_PREVIEW_RELAY_URL` (API, worker and relay), `BETTER_AUTH_SECRET`
   and `SPRITES_TOKEN` (relay).
4. **Sleep, limit, delete and restore** (built 2026-12-11).
   `deleteIdleSpritesSandboxes` in the worker's hourly job, the limit read
   as a capacity error on create and wake, restore unchanged. Env:
   `LOR_CODE_SANDBOX_TTL` (worker).
5. **Charging** (built 2026-12-11, option A): Fly's usage per closed hour
   through `chargeSandboxUsage`, blocked teams' Sprites suspended. Option B
   with the billing overhaul.
6. **Prebuilds** (built 2026-12-11). `repo_prebuild` (needs `db:push`), the
   `prebuild` worker job, fork-from-prebuild and the setup hash check in the
   work-folder setup, cleanup in the hourly job.
7. **Later:** people's own apps on public service URLs.

### Run in the app (2026-12-11)

Against the dev database with the local API, worker and relay, on the
workbench `lor-workbench-202612111720:ready` (Lor as `sprite`, Fly's own
pieces):
- An agent's Claude Code session ("Sandbox check 2" in #engineering of the
  Lor test workspace) made its Sprite, started the bridge as the `bridge`
  service, reached it at its URL and ran `id -un` (`sprite`), `uname -r`,
  `node -v` and a 90-second `sleep` on WebSocket execs. After the turn the
  bridge was stopped, the lease released and the Sprite suspended.
- An older code session's Changes panel made its Sprite. Its Terminal tab
  (ttyd as the `p-7681` service) opened a shell as `sprite` with sudo, and
  its Preview tab (the session browser as `p-6080`) showed a server started
  on port 5173, both through the relay.
- The workbench's own `setup.sh` ran about 16 minutes on one held WebSocket
  exec.
- The first run that day used systemd units on a root workbench
  (`lor-workbench-202612110426`, deleted); that design was dropped for this
  one.

### Deploying slices 1 to 3

1. A Railway service from `apps/preview-relay/Dockerfile`, with
   `BETTER_AUTH_SECRET`, `SPRITES_TOKEN` and `LOR_PREVIEW_RELAY_URL`, and a
   wildcard custom domain (`*.preview.lor.chat`) plus the bare one for
   `/healthz`.
2. On the API and worker: `SPRITES_TOKEN` and `LOR_PREVIEW_RELAY_URL`
   (the workbench is the one labelled current on Fly,
   `lor-workbench-202612111720`), then `LOR_CODE_SANDBOX_PROVIDER=sprites` to
   send new code sessions there, once the price is settled ("Charging").

## Open

- How long a suspended box stays warm before Fly drops it to cold: still
  suspended after 3 hours on 2026-12-11.
