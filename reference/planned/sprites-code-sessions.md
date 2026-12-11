# Code sessions on Fly Sprites 2

Status: planned, agreed with Jacob 2026-12-10, not started. Trials and
measurements are in `agent-computer.md` ("Trials, Sprites 2 and NoMac").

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
- One exec runs at most 10 minutes (`timeout_ms` 600000; default 30 s),
  and an exec session ends 20 to 50 s after its client disconnects,
  whatever `max_run_after_disconnect` says. A process in a transient
  systemd unit (`systemd-run`, systemd is the init) survives both, and a
  suspend, with its PID. So the provider runs commands and the harness
  bridge in units and follows their output from byte offsets.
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

## How it works

**The workbench.** Every box starts from it: Lor's tools, no repo.
`sprites/build-workbench.ts` makes it as Boat's template is made
(`boat/build-template.ts`): a new Sprite from Fly's base image, the image
folder copied in, `setup.sh` run with sudo (git, Node, pnpm, Pi, Claude Code,
Codex, the bridge, ttyd, tmux, zsh, the session browser), then a Fly
checkpoint. The Sprite (`lor-workbench-<version>`) is kept cold and its
checkpoint is `LOR_SPRITES_WORKBENCH`. No image or registry: a new version is
the script run again. (Fly can also start a Sprite from our own image on
GHCR; kept as the way out if `setup.sh` and Fly's Ubuntu 26.04 base don't get
along.) A code session is a fork of its repo's prebuild (below), or of the
workbench when there is none, named `ses-<sessionId>`.

**One gateway service.** Each box runs one Sprites service, `gateway`, on
boot: Lor's in-sandbox proxy (today's preview proxy, `previews.ts`) grown to
route by a header to the harness bridge, the terminal (ttyd), the session
browser's view and any preview port. One service means one URL per box.
The person's dev servers from `.lor/environment.json` become Sprites services
too, so a cold wake starts them again and the gateway holds the request
until their port answers (up to 90 s, under Fly's 100 s).

**Lor's preview relay.** Browsers can't hold the org token, so the Preview,
Terminal and browser tabs and `share_preview` cards go through a relay of
Lor's: it checks the viewer may see the session, adds the token and the
target header, and proxies HTTP and WebSockets. Each preview gets its own
origin (`<port>--<session>.preview.lor.chat`), so dev servers see a root
path and their own host. This also ends the browser view's public preview
(its Safari cookie workaround).

**Turns keep the box awake.** An open but idle connection does not
(measured 2026-12-11: a quiet WebSocket through the service URL, and the
box suspended about 60 s in and dropped it). So a turn holds a keep-awake
lease from opening its sandbox to closing it: 15 minutes at a time,
renewed every 5, released at the end, so a crashed worker's lease runs out
within 15 minutes. Nothing guesses how long a turn takes.

**Credentials.** As on Boat: the harness credential goes in the turn's
process env, never to disk (`SessionSandbox.provider`). Fly's connectors hold
org-level credentials, not one person's Claude or ChatGPT token, so they
don't replace this.

**The 20-box limit.** When creating or waking a box would pass it, Lor stops
the session box idle longest (cold: memory gone, files kept) to make room.
Only when every box is in a running turn does a new session wait with a
notice.

**Delete after 2 days idle.** The worker's minute sweep deletes `ses-` boxes
whose session was last used 2 days ago (`LOR_CODE_SANDBOX_TTL`, default
`2d`), and archived sessions' boxes after 10 minutes, as on Blaxel. The next
use forks the repo's prebuild again and restores the work folder from the
session's checkpoint branch.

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

**What's in it.** The clone (`shallowCloneCommand`, remote set back to the
plain URL) and what `install` leaves behind. No secrets: no git token, env
files or harness credentials. One per workspace, repo and base branch
(`pb-<workspaceId>-<repo and branch hash>`), never shared across workspaces.

**Kept in** `repo_prebuild` (needs `db:push`): workspace, repo, branch, Sprite name,
Fly checkpoint id, workbench version, commit, hash of the lockfiles and
`environment.json`, state (`building`, `ready`, `failed`), failures in a row,
error, built and last used times.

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
5. Take the Fly checkpoint, write the row as `ready`, delete the build box's
   older checkpoints. The box is left to sleep and go cold.
6. The prebuild it replaces is deleted once it's no longer the newest
   (after a grace period, if a fork turns out to need its source: checked
   while building, see Open).

On failure (clone, install or Fly): the row records the error and keeps
pointing at the last good prebuild, if any. It is tried again on the next
session; after 3 failures in a row it isn't tried again until the lockfiles
or `environment.json` change, and the error shows in the session like a
failed Start.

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
5. A session whose box was deleted after 2 days idle does the same, then
   restores its work folder from its Code Storage checkpoint, as today.

### Code Storage

Not part of prebuilds. Code Storage holds each session's own saved work,
which is what a prebuild never has, and restores it into any box, a prebuild
fork included. It isn't a mirror of GitHub's default branch (it only has
the commits sessions pushed), so it can't stand in when GitHub is down.

### Cleanup and cost

A prebuild unused for 30 days is deleted, as are a workspace's when the
repo leaves its GitHub install (`installation_repositories.removed`, already
handled) or the workspace is deleted. Cold, a prebuild is stored data only:
a 3 GB repo with its packages is about 6 cents a month. A build is a few
minutes of box time; Lor absorbs it rather than charging a team for a box
nobody opened.

## Charging

Every way into a box goes through Lor (the worker's exec and bridge, the
relay), so Lor knows when a box is in use and can clock awake time itself:

- An awake stretch starts at the first exec, bridge connection or relayed
  request, and ends 30 s after the last one closes, when Fly suspends it.
- At its end the worker charges it once: seconds × 20 credits an hour
  (40 at 16 GB), rounded up to a whole credit, keyed on the box and the
  stretch's start so a retry never charges twice.
- A daily job reads Fly's usage per box and logs any box whose Fly cost
  doesn't fit the stretches Lor charged, which catches anything that kept a
  box awake without Lor seeing it.

This is our own clock, not Fly's bill: the price is per awake hour, and Fly
bills memory and CPU used, so its numbers can't say how long a box was
awake. It needs the billing build's box-hour price (other session); until
then it charges at today's per-GB-hour rate.

## Slices

1. **Provider.** `packages/lor/src/sandbox/sprites.ts`: client, fork,
   streaming exec, files, services, stop, delete, status. Wired into
   `session-sandbox.ts` as provider `"sprites"` for code sessions when
   `LOR_CODE_SANDBOX_PROVIDER=sprites`. `packages/lor/sandbox-image/sprites/
   build-workbench.ts`. Env: `SPRITES_TOKEN`, `LOR_SPRITES_WORKBENCH`,
   `LOR_CODE_SANDBOX_PROVIDER` (`LOR_CODE_SANDBOX_TTL` comes with slice 4).
2. **Gateway and services.** The gateway service, `sandbox-ports.ts`'s
   Sprites branch (`exposePort` returns relay URLs, `ensureProcess` makes a
   service), `repo-setup.ts` services as Sprites services, the bridge
   reached through the gateway.
3. **Relay.** A small service of its own (`apps/preview`), so preview
   traffic can't slow the realtime server; wildcard DNS and TLS for
   `*.preview.lor.chat`.
4. **Sleep, limit, delete and restore.** Suspend config, the 20-box rule,
   the sweep, restore from checkpoints on a new fork.
5. **Charging.** Awake stretches and the daily check (`apps/worker`,
   `packages/billing`).
6. **Prebuilds.** `repo_prebuild`, the `prebuild` job, fork-from-prebuild
   in `code-session.ts`'s work-folder setup, the lockfile check, cleanup.
7. **Later:** people's own apps on public service URLs.

## Open

- Whether the session browser's stream (Selkies) runs through a WebSocket
  relay as well as through Blaxel's preview: checked in slice 3.
- What a fork keeps when the prebuild it came from is deleted: checked in
  slice 6; it decides whether a replaced prebuild goes at once or after a
  grace period.
- How long a suspended box stays warm before Fly drops it to cold: still
  suspended after 3 hours on 2026-12-11.
