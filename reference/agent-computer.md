# The agent's computer, and which provider runs what

> Status: the agent's computer moved from Orgo to Blaxel on 2026-12-09
> (built, not yet run; see "On Blaxel, as built"); sections before that one
> describe it on Orgo where they name Orgo's stops and starts. Slice 1,
> the computer as a tool, was built on 2026-12-03 and run end to end against a
> local database, and tab groups for conversations and charging on
> 2026-12-04; it is not deployed and needs `db:push`. The rest of this
> doc is the 2026-11-24 provider research and is still planned: vendor facts
> were checked on the vendors' own pages on 2026-11-23 and 2026-11-24 unless a
> line says otherwise. It is the design behind "Next" item 1 in
> `always-on-agents.md` §13 (decisions 25, 29, 36 and 43). "A Mac for code
> sessions" was added 2026-11-27.

## What was decided (Jacob, 2026-11-24)

| What | Default | Fallback | Status |
|---|---|---|---|
| Coding sessions (Claude Code, Codex) | Blaxel | Boat, for overflow | Boat as the default was shelved on 2026-12-03 until it passes a two-week trial (LOR-199) |
| The agent's computer | Blaxel, a sandbox and a volume each | None: one provider | Orgo from 2026-12-03, moved to Blaxel 2026-12-09 ("On Blaxel, as built") |
| iOS and Android testing | Expo Simulators, on the team's own Expo account | – | Nothing to build |
| A Mac for code sessions | NoMac, a Mac attached to the session | Namespace | Asked for 2026-11-27. Provider recommended, not confirmed; nothing built. See below |
| A shared channel drive | Blaxel Agent Drive | – | Wait: private preview, one region |
| A person's own computer, Lor's own servers | Another branch of the provider seam | – | Later |

Why not Blaxel for everything: it is the going rate for a managed sandbox
(E2B and Daytona cost the same at this size) and Boat is about nine times
cheaper per running hour. Lor charges 10 credits ($0.10) for an 8 GB
sandbox-hour (`SANDBOX_CREDITS_PER_GB_HOUR`, `beta-pricing-runbook.md`), so a
Blaxel hour loses about 23¢ and a Boat hour earns about 6¢.

Everything stays behind the provider seam (`packages/lor/src/sandbox/`,
`sandbox-ports.ts`), so the default is a setting, not a rewrite. That also
covers two risks: Baseten bought Blaxel on 2026-09-10 and has promised only
that "the product doesn't change", and Boat is a small, new company whose
size and funding were not verified.

## The agent's computer

Decided with Jacob between 2026-12-01 and 2026-12-03, after trials on Blaxel
and Orgo. It replaces the 2026-11-24 design (its own desktop image on Blaxel
or Boat), which was never built.

### Decisions

- **The computer is a tool call.** A tool starts it, never a turn (decision
  29). It is off until the agent needs it, stops 15 minutes after its last
  use (`LOR_AGENT_COMPUTER_IDLE_MINUTES`) and boots again on the next call.
  Losing memory on a stop is accepted: files, installed apps and browser
  logins are on its disk; open apps and running commands are not.
- **Orgo (orgo.ai), billed by the hour, in the US.** An 8 GB computer costs
  $0.055 an hour running and about $2 a month stopped, with no plan fee and
  no charge per start. E2B and Daytona stop at 8 GB, Blaxel keeps installed
  apps in memory, Boat runs only in Europe.
- **One provider, no fallback in the code.** What keeps it movable is the
  Cua driver (the same on any Linux, macOS or Windows machine, so a person's
  own computer can be added behind the same tools) and the nightly backup,
  which a machine anywhere can be rebuilt from.
- **The Cua driver drives everything on screen,** websites included; there
  is no `lor-browser` on the computer.
- **A computer is its own row** (`computer`), which one agent points to, so
  a computer can be handed to another agent later. Two agents never share
  one: they would share every login. A new computer starts empty.
- **Several chats at once.** The agent's chats share the one Chrome (one
  login profile is one Chrome window), each with its tabs in a named,
  coloured tab group of its own (2026-12-04), and each gets a screen of its
  own for desktop apps. Screens and tab groups belong to the chat, not to
  the conversation, and the first screen is Chrome's alone (2026-12-05, see
  "Screens per chat"). Orgo allows four screens, so a fourth chat using
  desktop apps is told the computer is busy.
- **On by default** (Jacob, 2026-12-06; opt-in until then). The Computer
  group in a tool profile follows the workspace like every other group, so
  an agent has a computer unless its profile turns the group off. A
  deployment with no `ORGO_API_KEY` has no group and no computers.
- **Charging:** 10 credits an hour for 8 GB while it runs, the sandbox rate
  (1.25 credits per GB-hour); a stopped computer costs the team nothing.
  Built 2026-12-04. No usage limits for now (Jacob, 2026-12-04).

### Slice 1, as built (2026-12-03)

- **The record:** `computer` (`packages/db/src/schemas/computers.ts`): the
  agent, Orgo's id for the machine, `status`, `setup_version`, the screens
  and which conversation holds each, and `last_used_at`. Its foreign keys
  set null instead of cascading, so the row outlives a deleted agent until
  the machine it names is deleted too.
- **Orgo client:** `packages/lor/src/computer/orgo.ts`, plain REST with
  `ORGO_API_KEY`. Computers live in the Orgo workspace named by
  `LOR_ORGO_WORKSPACE`, made on first use.
- **Lifecycle:** `packages/lor/src/computer/agent-computer.ts`. A use
  creates the machine on the agent's first call (named `lor-<row id>`, so a
  retry returns the same one), starts it when stopped, and runs the setup
  when `setup_version` is behind. Starts, stops, screen claims and tab
  opening hold a Postgres advisory lock per agent. A call that finds the
  machine not running asks Orgo and starts it once. A machine deleted on
  Orgo's side gets a new row: Orgo refuses a deleted computer's name for
  good (410 `HOURLY_COMPUTER_DELETED`).
- **What is put on it:** `packages/lor/src/computer/setup.ts`: the Cua
  driver (pinned), `at-spi2-core`, and three scripts. `lor-computer-up`
  starts the accessibility bus and one driver per screen after every boot,
  since Orgo's image has no systemd. `lor-chrome` is the one Chrome, with
  the flags that keep background tabs at full speed; while it runs, another
  launch only adds a tab, and its tabs are not restored after a stop. A
  prebuilt Orgo image would save this setup (15 to 20 seconds) but needs
  Orgo's $399 plan.
- **Tools:** `packages/lor/src/agent-computer-tool.ts`. `use_computer` runs
  a shell command (as root, up to 300 seconds, Orgo's limit).
  `computer_action` passes one call to the Cua driver with the conversation
  as the driver session. `open_tab` opens a tab for the conversation and
  attaches the driver's browser tools in one call: the tab is created at a
  unique local address, found by it, then sent to the page, because the
  driver gives tabs new ids on every listing. Launching Chrome through the
  driver is refused: a second window is one its browser tools can't attach
  to. Screenshots reach the
  model as JPEGs in the step after the call and are saved as a note
  (`agent-history.ts`).
- **The sweep:** `sweepAgentComputers`, every minute in the worker's
  maintenance queue. It trims the disk and stops computers idle past the
  limit, and deletes the machine of a deleted agent. A row is marked
  `starting` before a start and `stopping` before a stop, and the sweep
  reads every row that is not `stopped`, so a start or stop that failed
  halfway is stopped at the next idle limit instead of running unseen.

Checked on a local stack (Postgres and Redis in Docker, real Orgo): an agent
with the Computer group on ran a shell command (its computer was created and
set up in 13 and 17 seconds on two runs); the idle sweep stopped the
computer and the next call started it again in about 35 seconds with its
files and installs; two chats asked at the same moment each got a tab of
their own and one used a text editor on its screen; and a computer whose
agent was removed was deleted on Orgo within a minute.

### Tab groups, as built (2026-12-04)

Decided with Jacob: each conversation's tabs sit in a Chrome tab group named
after its chat ("general"), or after the agent for its own conversation, so
people watching the computer see whose tabs are whose. The title is cut at
16 characters: with the person's name added it took too much of the tab
strip (Jacob, 2026-12-04), and the colour already tells apart two
conversations in one chat. It is done by code, never by the model or Chrome's menus.

- **An extension does the grouping.** Chrome's DevTools protocol has no
  tab-group commands (checked on 158). `setup.ts` puts a small extension on
  the computer (`tabs`, `tabGroups`, `storage`). `open_tab` already opens a
  tab at a unique local address before sending it to its page; that address
  now also carries the conversation, its group's colour and its title
  (`tabMarker`), and the extension groups the tab when it appears. Groups are
  kept by conversation id, so two conversations with the same title stay
  apart. Opening a tab takes the same 0.3 to 0.4 seconds as before.
- **Loading it.** Chrome ignores `--load-extension`, and forgets an extension
  loaded through DevTools when it exits, so `lor-chrome` loads it after every
  start (`lor-load-extension`, `Extensions.loadUnpacked`, standard-library
  Python). A cold `open_tab` waits for that before it sends the first tab on.
  Chrome keeps running an extension's old code when the same folder is loaded
  again: a changed extension needs a new folder (`TAB_GROUPS_DIR`).
- **Closing.** `computer.browser_used_at` records when each conversation last
  used the browser. The sweep closes the tab group of a conversation idle
  past the limit on a computer others keep running, by opening a "close"
  address the extension acts on. The conversation's old tab handles then
  answer `browser_tab_not_found`, and its prompt tells it to open the page
  again. A stop closes every tab.
- **Setup version 2:** a computer set up before this is set up again on its
  next use.

Checked on a local stack with real Orgo: two chats asked seconds apart and
their tabs landed in their chats' groups; a
conversation whose record was aged in the test database had its group closed
by the next sweep while the other's stayed; asked again, it met
`browser_tab_not_found` and opened the page again in a new group. On a trial
computer: Chrome's first tab is grouped, the extension wakes from sleep for a
new tab, and two conversations with the same title get two groups.

Chrome's own menu ("Add tab to new group") also works through the Cua driver
but needs the window in front and depends on Chrome's wording; ruled out.

### Charging, as built (2026-12-04)

Running time is charged like sandbox time, by the same jobs
(`beta-pricing-runbook.md`); Orgo has no usage report, so Lor counts it.

- **`computer_usage`:** one row per stretch of running, opened when the
  computer becomes usable and closed when it stops (`computer/usage.ts`). A
  start that fails before that costs the team nothing; the 30 to 60 seconds
  of boot are Lor's. Closed at the stop for the idle stop, a block and a
  deleted agent; at its last use when the machine turned out to have been
  stopped or deleted on Orgo's side.
- **The hourly charge:** `computerUsage` turns the rows into the same hourly
  GB-second buckets as Blaxel's and Boat's, named `cmp-<computer id>`, and
  `charge-sandbox-hours` sends each closed hour once to Autumn's
  `sandbox_gb_hours`. Internal exemptions and beta caps apply as for
  sandboxes. Each bucket carries Orgo's own price for the margin.
- **The guard:** in hosted beta, every use first checks that the workspace
  is active and has credits left (`guardComputer`, as `guardSandbox`), and
  the agent is told to tell the person. The 5-minute
  `sweep-blocked-sandboxes` stops a computer still running in a beta
  workspace that is out of credits, expired or halted, with its disk kept.
- **Not charged:** the roughly $2 a month a stopped computer's disk costs.

Checked on a local stack with real Orgo: a first use opened a row; with the
test workspace enrolled in a beta and its credits marked used up, the sweep
stopped the computer (marked in use, so not for idling) and closed the row
at 207 seconds; a later use opened a second row, and the idle stop closed
it. Not exercised: the charge to Autumn itself (no Autumn key locally) and
the refusal inside a turn (a team out of credits gets no turn to begin with).

### Backup and rebuild, as built (2026-12-05)

Jacob chose a true nightly run over a backup before each idle stop, 7
backups kept, and an automatic rebuild.

- **What is backed up** (`packages/lor/src/computer/backup.ts`): one
  `tar.gz` of the home folder `/root` (files, the Chrome profile with its
  logins, command-line logins), `/usr/local` and `/opt` (apps installed
  outside the package manager), the package sources and keys an agent added
  under `/etc/apt`, and the list of packages installed by hand. Left out:
  caches, what Chrome downloads again, Orgo's own files and Lor's setup
  (`NOT_BACKED_UP`, a list written against Orgo's image of 2026-12-05).
  Chrome on these machines encrypts cookies with its fixed key (`v10`, no
  keyring), which is why logins survive a move to another machine.
- **Where:** `LOR_COMPUTER_BACKUP_BUCKET`, a private bucket reached with the
  `S3_*` credentials. Unset, or set to the public attachments bucket: no
  backups. The computer uploads and downloads with a link that works for an
  hour, so no storage key is on it. Rows are in `computer_backup`; a
  computer's newest 7 are kept, and all are deleted with a deleted agent's
  computer.
- **The nightly run:** `backup-agent-computers`, 09:00 UTC (1 am Pacific),
  in the background like the sweep, three computers at a time. It takes
  every computer used since its last backup (`computer.backed_up_at`). A
  running one is backed up as it is. A stopped one is started, backed up and
  stopped again with no `computer_usage` row, so the team is not charged;
  it costs Lor about 3 minutes of Orgo time, under half a cent. The
  computer's lock is held throughout: the idle sweep leaves it alone, and a
  use that comes in waits, then starts it as usual.
- **The scripts run apart from the command that sends them** (`runJob`):
  Orgo ends a command at 5 minutes, a large home folder takes longer. They
  are sent with each run, not installed by the setup, so the setup version
  did not change.
- **The rebuild:** a use that finds the machine gone at Orgo makes a new
  row and machine as before, moves the backups to the new row and notes the
  newest in `computer.restore_backup_id`, so a start that fails halfway
  still restores. The archive is unpacked over `/` before Lor's setup, then
  the packages the old machine had and the new one lacks are installed
  with apt, one by one when the lot is refused. The agent is told its
  computer was rebuilt, from which backup, and which packages could not be
  installed again. With no backup, or one that can't be put back, it gets
  an empty computer and is told that it was lost (`ComputerStart`).

Checked on a local stack with real Orgo and real storage (the bucket guard
and the schedule changed for the run only): a running computer was backed up in
12 seconds; a stopped one was started, backed up and stopped again in 75
seconds with no usage row added and its last use untouched, and a run with
nothing used since skipped it. The archive was 5.4 MB for a computer with
Chrome used, an apt package and a tool in `/usr/local/bin`. With the machine
deleted at Orgo, the agent's next command came back after 21 seconds on a
new machine with its file, the apt package and the tool, Chrome's stored
cookies with their original dates, Chrome opening without a "profile in
use" prompt, and the agent telling the person its computer had been
rebuilt. Taking the computer from its agent deleted the machine, the rows
and the stored archives. Not exercised: a real signed-in account after a
rebuild (a site may still ask to sign in again on a new machine), the
keep-7 pruning, a restore that fails, and an archive of several GB.

Limits: an archive over 4.5 GB fails (one upload request holds 5 GB), with
an error in the worker's log each night. Apps installed by snap or built
from source outside the three folders are not carried. A use during a
stopped computer's backup waits for it, up to a few minutes. After a
restore that failed, the nightly backups of the empty computer push the
old ones out within 7 nights.

### The live view, as built (2026-12-05)

Designed with Jacob in Paper ("Agent computer view (LOR-175)"). His calls:
anyone in a chat with the agent may watch and take control; opening the
view wakes a sleeping computer, opening the chat's panel does not; a
teammate's control can be taken over at once; no Stop button; backups are
not shown anywhere.

- **In a chat's panel:** an agent with a computer has a small picture of
  its screen at the right of its row (`computer-tile.tsx`): a recent
  screenshot while awake, dimmed with a moon while asleep. Which agents
  have one is `computer:list`; the picture is `computer:preview`, one Orgo
  screenshot per computer per 15 seconds whoever asks.
- **The overlay** (`computer-overlay.tsx`): the screen across the window in
  a frame, the control on a tab hanging from it ("Verse is driving / Take
  control", "You have control / Hand back", "Jacob has control / Take
  over"). Frame and tab take the agent's colour while you drive. The chat's
  other agents with computers are a click away at the top. It grows out of
  the picture that was clicked. Escape closes it unless you drive.
- **The screen is VNC, relayed by Lor.** Orgo streams RFB over a WebSocket
  whose password also opens a root shell on the machine, and Orgo has no
  view-only password. So the browser never gets it: noVNC in the browser
  (pinned to 1.5.0's `lib` build; later ones use top-level await, which the
  app's build targets refuse) talks over the app's own socket
  (`computer:view:data`, `computer-channel.ts`) to the realtime server,
  where `RfbRelay` (`packages/lor/src/computer/rfb.ts`) signs in to Orgo
  itself, tells the browser no password is needed, passes the picture down
  and reads every message going up: mouse, keyboard and clipboard only from
  the person in control, a resize or power-off from nobody.
- **Control** is on the row (`computer.controller_id`, `control_at`), so it
  holds across realtime servers. While a person has it, the agent's
  `computer_action` calls are refused with who has it and told to wait
  (`AgentComputerHeldError`); `use_computer` still runs. It lapses after 3
  minutes without input, and ends when its holder closes the view. Their
  input counts as use, so the idle stop waits for them; watching does not.
- **Waking:** `computer:view:open` starts a stopped computer exactly as a
  use by the agent does (charged, beta guard included).
- **The wallpaper** (`packages/lor/src/computer/wallpaper.jpg`, setup
  version 3): put on the machine after setup and set where Orgo's default
  still is, so one picked since is kept. It is sent as a command of its
  own and kept to 1280x720: Orgo passes a command as one argument, which
  Linux caps at 128 KB.

Checked on a local stack with real Orgo: the picture in the panel; the
overlay showing the live desktop with the wallpaper and the agent's tab
group; take control, a click and typing into Chrome's address bar on the
computer, hand back; typing as a watcher changed nothing; with a person
marked in control the agent's `open_tab` was refused and it said it would
wait; opening a sleeping computer from its picture woke it in about 40
seconds and showed its screen. Not exercised: two people at once (take
over, the "is watching" line), several agents' computers in one chat, a
view open for half an hour (Orgo ends it; the overlay opens it again
once), and mobile, which has no view.

Limits: each viewer is a connection through the realtime server, about 1
to 4 MB for a full repaint. Clipboard goes only from the person in control.
A paused tab keeps its view open. Control held when the realtime server
restarts stays until it lapses (3 minutes).

### Screens per chat, as built (2026-12-05)

Jacob asked what two conversations at once look like. Run on a real
computer (one agent asked in two chats at the same moment, each for a tab
and a desktop app): nothing collided, each saw the other's tab in the tab
list marked not its own, and the driver typed into an app that was not in
front. Two things were wrong, and he agreed to both fixes:

- **The first conversation's app shared Chrome's screen,** so the other
  chat's tab covered it. Now the boot screen is Chrome's alone and
  `claimScreen` never hands it out: three chats can have desktop apps open
  at once, the fourth is told the computer is busy.
- **A follow-up message was a new conversation** (each top-level message to
  the agent is one), so it got a new screen and a second tab group of the
  same name. Now both belong to the chat: `chatKeyOf` is the chat's channel
  id, or the conversation's id outside a chat (the agent's own work, a
  session). `ComputerScreen.chatKey` and the keys of
  `computer.browser_used_at` hold it, and the extension's groups are kept
  by it. The driver session stays per conversation, so two requests in one
  chat at the same moment keep their own snapshots; they share the screen.
- **The view shows every screen.** Beside the agents, the overlay lists
  "Browser" and one screen per chat with desktop apps open, named after the
  chat when the viewer can see that chat and "Other work" otherwise
  (`computerScreenChoices`). Control is of the whole computer and stays
  through a change of screen: a closed view hands it back after 5 seconds
  unless that person has opened the computer again.
- **A chat's screen has the wallpaper too** (setup version 4): Orgo's extra
  screens have a window manager and no desktop, so `lor-computer-up` paints
  it with `feh`.

Checked the same way: `general` and `product` got screens 100 and 101 with
the boot screen left free; a follow-up in `general` typed into the editor
its first request had left open and its tab joined the same group; the
view switched between Browser and both chats' screens, and typing while in
control landed in the chat's app. Two bugs found and fixed on the way: two
opens arriving together could finish in the wrong order (the order is now
taken on arrival), and picture data of the screen just left reached the
next screen's client (it now drops everything before its open is answered).

Limits: a second request in a chat does not know which tabs the first one
left (the tab list marks only the tab just opened as its own). Two chats'
tab groups can get the same colour (it comes from the chat's id). A shell
command from a chat with no screen yet runs on Chrome's display.

### The view on a phone, as built (2026-12-06)

Jacob asked for the view on mobile and approved the design in the same
Paper file, page "Mobile" (M1 to M9). Built; compiled, not yet run on a
phone.

- **Where it is.** In a chat's details an agent with a computer shows its
  screen at the right of its row (`computer-tile.tsx`); the picture opens
  the computer, the rest of the row still opens the agent's page. Under
  the name the row says the computer's own state: mobile knows one working
  state for a chat, not one per agent, so it does not say what each agent
  is doing. The view is a screen of the chat's stack
  (`apps/mobile/src/app/channel/[channelId]/computer.tsx`,
  `components/computer/computer-view.tsx`), always dark, closed by its X
  or, while watching, a drag down. The swipe back from the screen's edge
  is off while it is open, for the chat's screen too: it belongs to the
  computer.
- **The server did not change.** The phone's own socket opens the view
  and carries its bytes, with the same events and the same rules: anyone
  in the chat watches and takes control, the agent waits, control lapses
  after 3 minutes.
- **The screen is noVNC in a page inside the app**
  (`computer-screen.tsx`, an Expo DOM component in `@expo/dom-webview`,
  already a dependency; `@novnc/novnc` pinned to 1.5.0 as on web). The
  app holds the connection, so the bytes cross to the page and back as
  base64 text: down by `push(session, data)`, up by `onSend`. `session`
  is a number raised for every view opened; the page starts a new client
  for each and drops bytes for any other.
- **Touch is read by the page, not by noVNC**, which is view-only here.
  A phone shows no pointer; a tap leaves a mark where it landed. In
  control one finger works the computer: a tap clicks, a
  drag turns the wheel where it started, a hold is a right click, a hold
  and then a drag is a mouse drag. A finger beside the picture does
  nothing. Two fingers zoom and move the person's own view. Watching,
  every touch moves the view. The page writes the
  pointer messages to the stream noVNC writes to
  (`apps/mobile/src/lib/rfb-input.ts`).
- **Typing is the phone's keyboard.** A hidden field takes it; what it
  did to the field goes up as keys (backspaces for what went, then what
  came), written by the app straight to the socket. While it is up the
  control tab is a row of the keys a phone lacks (esc, tab, ctrl, the
  arrows; ctrl holds for the next key) and Paste, which types the phone's
  clipboard. The curly quotes and long dashes a phone's keyboard swaps in
  are typed as the plain ones.
- **Only this view turns with the phone**, as the call screen share
  viewer does; sideways the controls are a rail at the left.
- **Leaving.** Leaving the app or losing the connection closes the view,
  which hands control back; it opens again on return.
- **Smaller things.** Picture quality 4 over mobile data, 6 otherwise.
  The touch hint shows the first time on a device
  (`lor.computer-touch-hint`). The page has its own copy of web's channel
  (`apps/mobile/src/lib/rfb-channel.ts`), so the web view, which was run
  for real, did not change, apart from one fix found while porting it:
  a dropped view was opened again quietly every time, not once.

Checked: the type check, lint, and `expo export --platform ios`, which
builds the app and the screen's page with noVNC in it; and a second,
independent read of the code against noVNC's, Expo's and the relay's
source, whose findings are fixed. The mobile app does not start in a
browser (its push notification code throws there), so none of this was
seen running. Owed on an iPhone and an Android phone: how smoothly the
picture arrives through the page; touch (tap, scroll, hold, drag,
pinch); the keyboard, the key row and Paste, and that a tap on the screen
while typing keeps the keyboard up; turning the phone; that no swipe
from the edge leaves the view; coming back from the background; a narrow
phone (360 points); two people. If the picture stutters, the fallback is
a socket opened from inside the page with the session token
(`socket.handshake.auth.token`), which needs the realtime server to
allow the page's origin.

Limits: when a teammate takes over while a person is dragging, the
mouse button stays down on the computer until the next click (the relay
drops the release with the rest of that person's input; web has the same
gap).

### Asking a person to sign in, as built (2026-12-07)

Jacob asked how a person learns the agent needs a login. Before this the
agent only said so in a sentence. Now it asks with `send_message`'s
`awaitsReply` and a new `onComputer` (`message.awaits_computer`, needs
`db:push`), so the ask rides on the question plumbing of LOR-180: the
people it mentions get the notification and see the agent as waiting on
them. Under the post, in place of "Waiting for your answer", they see
"Needs you on its computer" with **Open computer** (the live view) and
**I'm done**, which posts a reply that mentions the agent and so wakes it
(`AgentNeed.computerAgentId`; `agent-ask.tsx` on web and mobile). The
agent still never types or asks for a password.

Checked: type check and lint. Not run. Not built: a private form for
passwords, saved logins or a password manager (Grok Bot and Dots have
both), and the ask in a thread, which shows as a plain question.

### Review fixes (2026-12-07)

From CodeRabbit's review of the pull request into `main` (#374). Type
checked and linted, not run. Needs `db:push` (`computer.used_before_at`,
`computer_backup.ready`), and setup version 5 sets every computer up again
on its next use.

- **Kept together in one transaction:** marking a computer running and
  opening its usage; marking it stopped and closing it; replacing a lost
  computer's row, moving its backups and noting the one to restore.
- **Billing:** a use is noted before its command runs, so when that
  command finds the machine stopped from Orgo's side, its time ends at the
  use before (`used_before_at`). Computers' hours are charged again on six
  later runs (the charge is keyed, so once), and blocked computers are
  found and stopped apart from sandboxes, in the background.
- **The lock:** whoever waits for a computer's lock asks again every
  750 ms and holds no connection meanwhile.
- **Backups:** a backup's row is written before the upload (`ready`
  false until the bucket confirms it), so an upload cut short is still
  found and deleted. A restore reads the archive through before writing; a
  failed download keeps the restore for the next use. Each backup or
  restore run has files of its own and is ended on the machine when given
  up on. The nightly job runs at 09:00, 11:00 and 13:00 UTC; the later runs
  only take what a restarted worker left, and a computer is backed up once
  in 20 hours.
- **The live view:** Orgo gets 20 seconds to let the relay in; a viewer
  who stops driving mid-drag lets the mouse button go; control that lapsed
  is only cleared if it was not taken again meanwhile; a person taken out
  of the chat loses the view within 30 seconds and cannot take control; a
  refused take sends back who really has it; opening the view asks Orgo
  whether the machine runs.
- **Chrome:** it counts as ready only once the tab-group extension is in.

Left as they are: closing an idle chat's tab group can race a chat that
comes back in the same second (it opens its tabs again); the extension is
still loaded over the DevTools port, not a pipe (that loader was run on
real machines and a pipe-based one was not); the web overlay is not a
focus-trapping dialog.

### Made with the agent, as built (2026-12-08)

Jacob, after the first deploy: the chat showed no computers, because a
computer only existed once its agent had used one. From now on a new
agent's computer is made ahead, so the people who made the agent see it in
the chat and can open it.

- **What happens.** Whoever makes an agent queues a BullMQ job with its id
  (`enqueueAgentComputer` in `packages/auth`, queue `agent-computer`): the
  API's create handler, and the auth package after a new workspace's
  template made its first agent. The worker runs it
  (`provisionAgentComputer`), one agent after another: makes the machine,
  runs Lor's setup, stops it (`provisionComputer`). The chat shows it
  starting within a second or two, then asleep; opening it wakes it like
  any other. It was a minute sweep, then a Redis publish, for a few hours;
  Jacob picked a job so one made while the worker is down is not lost.
- **Not charged.** No usage is opened, so the team pays from the first use
  (the agent's, or a person opening it). Lor pays Orgo for the setup run
  and the stopped disk, about $2 a month for each agent, used or not.
- **Still new to the agent.** `started_at` stays empty until its first real
  start, which tells the agent its computer was just made. One never
  started is not backed up, and one lost before any use is not reported as
  lost.
- **Who gets none.** An agent whose tool profile has the Computer group
  off when it is made, a team that may not run one (hosted beta, out of
  credits), every agent from before this, and one whose job could not be
  queued (Redis down). Theirs is made on first use as before.
- **When it fails.** The job tries three times, a minute apart and longer,
  but only until the computer's row exists. A setup that failed is
  finished by the first use, and a machine that was never made is made
  when someone opens the computer or the agent uses it
  (`wakeAgentComputer` no longer refuses a row without a machine). The
  computer's lock skips the job when a first use is already making it.

Checked: type check and lint. Not run.

### On Blaxel, as built (2026-12-09)

Jacob, after using computers in production: a person clicking a computer
that is still booting waits 30 to 60 s on Orgo. Agent computers moved to
Blaxel, which wakes from standby in under 25 ms with memory kept. Coding
sessions' dev boxes were to move to Orgo; dropped on 2026-12-09 over its
$399-a-month plan for a custom image. Boat drops out of both: its EU latency shows
in mouse and keys. Run against Blaxel and the dev database on 2026-12-09
(below, "Measured on Blaxel").

- **The machine:** `packages/lor/src/computer/machine.ts`. One sandbox and
  one volume per computer, both named `agc-<computer id>`, in
  `BL_REGION`, from `LOR_AGENT_COMPUTER_IMAGE`. Unset image: no computers
  and no Computer group. 4 GB (2 vCPUs) by default
  (`LOR_AGENT_COMPUTER_MEMORY_GB`, Jacob: start small), an 8 GB volume
  (`LOR_AGENT_COMPUTER_DISK_GB`; Blaxel refused 10 GB on our tier) as
  `/root`, since a sandbox's own writes live in its memory.
- **The image:** `packages/lor/computer-image` (`bl push` from that
  folder). Ubuntu 24.04, Xfce, TigerVNC, websockify, Chrome and the Cua
  driver, all as root like Orgo's. `lor-desktop` starts the boot screen
  (`:99`) and websockify on 6080; `lor-screen <n>` adds a screen: its own
  Xvnc on 5900 + n and an xfwm4, listed in websockify's token file as
  `screen-<n>`. The Cua driver's installer keeps its binary in
  `/root/.cua-driver`, which the volume hides, so the image copies it to
  `/usr/local/bin`; on an image without that, the setup installs it again
  (onto the volume). The image also has CJK fonts, and sends every way a
  person opens the browser (the dock's icon, the menu's Chrome entry) to
  `lor-chrome`, since Chrome started bare refuses to run as root. Lor's setup (`setup.ts`) skips what the image has and
  writes Lor's own scripts, which live in memory and are written again on
  a new sandbox (setup version 8: Chrome starts maximized and is tied to
  its dock icon, and the
  wallpaper script waits for Xfce's desktop: run before `xfdesktop` is up,
  `xfdesktop --reload` became the desktop itself and never returned, seen
  on a local run of the image).
- **The desktop's look (Jacob, 2026-12-09: clean, like a Mac, not stock
  Linux):** `packages/lor/computer-image/desktop/`. A thin see-through bar
  on top (Lor's mark opens the menu, then the tray and the clock), a dock
  at the bottom (Plank: Chrome, Files, Terminal, Text Editor, Settings;
  it hides under a maximized window), round red, yellow and green window
  buttons on the left (Orchis's light frame with buttons drawn at build by
  `window-buttons.sh`), elementary's icons, Inter, no desktop icons, one
  workspace, and xfwm4's compositor for shadows and transparency. All
  system defaults (`/etc/xdg`, a system dconf database for the dock), since
  a computer's own settings are on its volume, which starts empty. Apple's
  layout and polish, none of Apple's own artwork. `librsvg2-common` draws
  SVG icons: without it they are silently blank. bamf's index is rebuilt
  with Lor's dock entries, and Chrome gets `BAMF_DESKTOP_FILE_HINT` from
  `lor-chrome`, or a running app shows in the dock a second time. A backup
  does not carry the look (`DESKTOP_LOOK` in `backup.ts`): a computer
  restored from an Orgo backup would get Orgo's panel beside the dock.
  Run on Blaxel 2026-12-09. The image must be pushed with `slim = false`
  (`blaxel.toml`): Blaxel's default slimming dropped the app entries,
  icons and dock launchers. Chrome's "--no-sandbox" bar is hidden with
  `--test-type` (setup version 9); Thunar's root warning is still there.
- **Asleep, not stopped:** the idle sweep stops the charge and saves the
  apt package list to `/root/.lor/packages`; nothing is stopped. Blaxel
  keeps the sandbox on standby with its memory, so a use or a person
  opening it is instant, with apps and tabs as they were (`started` null).
  Unused for `LOR_AGENT_COMPUTER_ASLEEP_TTL` (3 days), Blaxel deletes the
  sandbox; the next use makes a new one on the volume, installs the saved
  packages again and runs the setup (`started` "restarted"). Sandbox and
  volume both gone: rebuilt from the newest backup as before.
- **Screens:** up to four, the boot screen included, as on Orgo. A chat's
  screen is display 100 and up, listed on the volume (`/root/.lor/screens`)
  so a new sandbox brings it back.
- **Commands:** each is a named Blaxel process. One with a timeout of 50 s
  or less waits in the request and takes its output from the answer when
  it is short (one round trip); a longer one is polled, since
  `waitForCompletion` stops at 60 s. Blaxel answers 422 to a waited command
  past its timeout, which reads as killed (-1). Stdout and stderr are kept
  apart (driver answers are JSON on stdout). Each request to the sandbox is
  bounded by a deadline and the caller's cancel (the SDK takes no signal),
  and output that can't be read says so instead of coming back empty.
  Backups stage their archive in `/root/.lor/tmp`, on the volume, not in the
  sandbox's memory; a restore streams it twice (read through, then
  unpacked), since staged on the volume it restores, the archive and its
  files would need room at once.
- **The live view:** one private preview of port 6080 (`vnc`), its token in
  the address the relay connects to (`?token=<screen>&bl_preview_token=…`),
  with a VNC password derived from `BETTER_AUTH_SECRET` and the computer's
  name, never stored and never sent to a browser. Blaxel closes long
  connections. The relay reconnects by itself (`rfb.ts`) only before the
  browser has had its ServerInit; after that it ends the view "lost" and
  the viewer reopens itself quietly with a fresh decoder (2026-12-11): a
  new stream spliced into a running one would land mid-update and against
  the old session's zlib state. The picture in the chat is an ImageMagick capture of the boot
  screen.
- **Charging (Jacob, 2026-12-09):** the seconds the sandbox was active,
  from Blaxel's billing like any sandbox (1.25 credits per GB-hour, 5 an
  hour at 4 GB), under its `agc-` name. Blaxel puts it on standby a few
  seconds after its last request, so a team pays for use, not for the
  15 minutes Lor still counts it awake (status, tab groups, the view).
  A command keeps it active while it runs (`keepAlive`), and so does a
  person watching, whose view keeps asking for screen updates.
  `computer_usage` says which workspace a computer charges and which hours:
  only those a stretch overlaps, and never the hour its machine was made,
  since Blaxel reports one total per sandbox and hour and that hour's setup
  can't be told from its use (2026-12-11). So neither a setup ahead nor the
  nightly backup of a computer asleep is charged. Computers need
  `BL_ACCOUNT_ID` (Blaxel's billing) besides the image. A blocked team's
  awake computers, read from the `computer` table rather than billing, are
  put to sleep with Lor's running commands killed and the screen's preview
  removed, never the desktop's own processes; the row is marked stopped
  only once that worked. Blaxel
  costs $0.0414 per GB-hour active ($0.17 an hour at 4 GB, against 5
  credits charged); asleep costs the snapshot's storage ($0.20/GB-month)
  and the volume ($0.12/GB-month, about $1 at 8 GB).
- **Computers from Orgo:** a row whose `provider` is not `blaxel` counts as
  gone on its next use. Its live Orgo machine is backed up first (started
  if stopped) and then stopped; a failed backup fails that use and leaves
  everything as it was. It is rebuilt on Blaxel from that backup (the
  Chrome profile keeps Orgo's folder name, so logins survive). The Orgo
  machine's id is kept on the new row (`computer.orgo_machine_id`), so a
  start that fails after the swap still restores and cleans up on its
  retry; the machine is deleted, and the column cleared, only once the
  backup is restored. Otherwise it stays on the row, stopped, for the files
  to be recovered by hand (deleted with the agent). The sweep stops one
  still running on Orgo. Without a backup bucket it comes back empty and
  its Orgo machine is kept. With `ORGO_API_KEY` unset it moves from its
  newest nightly backup and Orgo is not touched. Each usage stretch records
  its provider (`computer_usage.provider`, `orgo` for every row from before
  the push), and Orgo hours the old worker had not charged yet are charged
  by the new one under the same `cmp-` keys (`orgoComputerUsage`, to be
  removed once no Orgo computer is left). Both columns need `db:push`
  before this deploys. A restore whose start or status read goes
  unanswered keeps its backup pointer and is run again on the next use
  (which ends the earlier one first), never reported as lost.

### Measured on Blaxel (2026-12-09, 4 GB, us-pdx-1)

Run from a Lor session sandbox in Europe against Blaxel in Oregon and the
Railway dev database, so every round trip is about 125 to 180 ms; from
Lor's own servers each figure below is lower.

| What | Time |
|---|---|
| First use: sandbox and volume made, setup (driver installed again: image from before the fix) | 43 s |
| A short command on an awake computer | 1.0 s (Blaxel itself: 0.2 to 0.3 s) |
| Waking from standby, Chrome still open, first command | 5.1 to 5.5 s |
| Opening the live view (wake, preview, token) | 3.4 to 5.1 s, then the relay signs in |
| The chat's picture | 1.6 to 2 s |
| A new sandbox on the volume after the old was deleted | 43 s (apt reinstall included) |

- A 75 s command finished; one past its 5 s timeout came back -1 with its
  output so far; a failing one kept its exit code and both streams.
- Chrome opened a tab in the chat's group; a chat got screen 100 with
  its own driver; the relay signed in to both screens through the
  preview and got 1280x800.
- Asleep and woken: Chrome was still running (memory kept).
- Sandbox deleted: the next use made a new one on the volume, with the
  file left in `/root`, the apt package installed again and screen 100
  back.
- websockify killed mid-view: the relay reconnected once and got the
  whole screen again.
- A view asking for the whole screen every 5 s stayed up 20 minutes
  (980 MB) with no drop and no reconnect: Blaxel's 15-minute limit did not
  close a connection in use.
- Blaxel's billing reported the computer under `agc-<id>` (0.42 GB-hours
  in the test hour).
- In the app (web, API and realtime run locally): the chat showed the
  computer's picture; the view opened on the desktop; Chrome appeared as
  the agent opened a tab, in the chat's tab group; Take control, a click
  and key presses reached Chrome; the agent's screen action was refused
  with the person's name meanwhile and its shell command still ran; Hand
  back returned it.

### Measured on Orgo (2026-12-03, 8 GB, US)

| Disk in use | Stop | Start until a command answers |
|---|---|---|
| New computer | n/a | about 5 s |
| 2.7 GB | 30 to 32 s | 32 to 34 s (the same after 0, 6, 15 and 52 minutes stopped) |
| 13 GB of ordinary program files | 105 s | 50 to 52 s |
| 13 GB with 10 GB of random data | 79 s | 66 s |

- Every stop saves the whole used disk and every start fetches it. Deleted
  files still count until the disk is trimmed, which the sweep does before
  each stop.
- A stop keeps files, apt installs, Chrome's cookies and added screens.
- Two callers typing at once on two screens each got exactly their own
  text; two driver sessions each worked a tab of the same Chrome, one of
  them hidden.
- Asking Orgo to create a computer with a name already taken returns the
  existing one. A command sent to a stopped computer is refused with 400
  "Desktop instance not available".
- A GTK4 dialog exposed no accessibility tree, so some apps need a picture
  and pixel clicks.
- The Cua driver's browser tools: tab ids are new on every listing (earlier
  ones stay valid), approving a browser again (`browser_prepare`) cancels a
  session's earlier handles, and a second Chrome window is refused.

### Limits today

- Everything on the computer runs as root, and Chrome runs with
  `--no-sandbox` because of that; Chrome shows its warning bar for it at
  every start.
- Outside hosted beta nothing stops a computer for lack of credits: its
  time goes to the pool as overage, like a sandbox's.
- A first setup, or a new sandbox on the volume, holds one database
  connection for as long as it takes (about 45 seconds).
- The volume is 8 GB (Blaxel's cap on our tier). What is written outside
  `/root` lives in the sandbox's memory (4 GB) and is gone with the
  sandbox, after 3 days unused: apt packages are installed again, other
  programs outside `/root` are not.
- A conversation's tabs are closed only after it has been idle for the
  limit. A person opening a second Chrome window can leave new tabs out of
  the tools' reach.
- When the tab-group extension fails to load, tabs still work, ungrouped, and
  a "close" leaves one stray tab.
- Named pointers show the other viewers on the same screen (web sends
  and shows them, a phone only shows them); the agent's website actions
  go through Chrome's DevTools and move no pointer.

### What is left

1. **Before production (2026-12-09):** done: the image pushed with the
   look and `slim = false`, and a run of it on Blaxel with a backup and a
   restore (the machine deleted, rebuilt in 19 s with its file back). Left:
   `LOR_AGENT_COMPUTER_IMAGE` and `BL_ACCOUNT_ID` on the API, the
   worker and realtime (the image pushed again for `lor-desktop` waiting on
   websockify), with `ORGO_API_KEY` kept until the Orgo computers
   have moved and `LOR_COMPUTER_BACKUP_BUCKET` set, or they come back
   empty; the first charged hour checked in Autumn; and the price (5
   credits an hour at 4 GB against Blaxel's $0.17 active).
2. **The view's second pass:** live QA with two people; the phone's view
   run on real phones; each agent's own state on mobile; opening a
   computer from a notification. Named pointers built 2026-12-09 and run
   with two viewers (web, and a second viewer's socket), with a control
   handoff between them.
3. **Dev boxes on Orgo:** dropped (Jacob, 2026-12-09): Orgo builds a custom
   image only on its Scale plan ($399 a month), and the workbench image is
   far too large to install on every new box. Coding sessions stay where
   they are (`LOR_SANDBOX_PRIMARY`, Blaxel first with Boat for overflow).
4. **A restore a person starts:** on hold; Jacob does not want backups in
   the UI.
5. **Later:** usage limits, a person's own machine through the Cua driver, a
   residential IP, a Git repository of the agent's own, hiding Chrome's
   `--no-sandbox` bar (a non-root Chrome, or its test flag).

## A Mac for code sessions (2026-11-27)

Jacob wants code sessions able to run on a Mac: first so agents can build
and test iOS and Mac apps, later so a person can pick Linux, Mac or Windows
for any kind of app. Linux stays the default, on Boat and Blaxel. Daytona's
Macs were ruled out at about $60 a day: a short request must not pay for a
whole day, which also rules out every vendor with a 24-hour minimum.

Recommended, not yet confirmed or built:

- **Provider: NoMac's Platform API,** with Namespace as the fallback behind
  the same seam. Per minute, one-minute minimum, $0.90 an hour ($0.60 with
  the +50% bonus on a $1,000 credit purchase). What fits Lor:
  - a Mac per user or session, started with our own id as its `label`;
    `reuse: true` answers the one already running
  - a drive per label at `~/drive` (20 GB), kept between Macs, so builds
    keep their caches; 10 drives included, then 1¢ per GB changed at each
    save
  - commands over HTTPS or SSH, folder sync, screenshots and screen
    recordings; Xcode 27.2, the iOS 27 Simulator, Node, Swift and Homebrew
    preinstalled
  - an embeddable screen with take-over (`POST .../view` with
    `control: true`, `allowed_origins`) for the session's Browser tab
  - webhooks (`mac.ready`, `mac.ended`, `credit.low`) and usage per label,
    for credit metering
  - iOS Simulator sessions on their own at $0.90 an hour (Expo Simulators
    charge $6)
- **Shape: an attached Mac first.** The session keeps its Linux sandbox;
  the agent gets tools to start a Mac, sync the repo to it, build, run the
  app in the simulator or on the desktop, screenshot, record and stop it,
  while people watch the embedded screen. Running the whole session on the
  Mac (Claude Code over SSH there) comes next and needs a macOS version of
  the harness start-up, terminal, live view, checkpoints and Changes panel,
  command policy (it parses bash), env files and metering. Windows comes
  last: its PowerShell port is the expensive one. Daytona's Windows
  sandboxes are per second ($0.0858 per vCPU-hour, on request), so they
  stay the Windows candidate.
- **Price:** a Mac hour costs Lor $0.60 to $0.90, so Macs need their own
  rate, about 100 to 120 credits an hour against 10 for an 8 GB Linux hour.
  The $30 beta pool would cover about 25 Mac hours.
- **Later, at steady volume:** rent Mac minis by the month (about $85 to
  $149) and run two macOS VMs on each. That beats NoMac above roughly 100
  to 250 Mac hours a month per Mac, but Lor runs the machines.

Catches: NoMac is a small, new company and does not name its chip (a
third-party comparison says M6 or M5 Pro). An account runs one Mac at a
time by default and up to 5 self-serve; more needs an agreement. AWS,
Scaleway and Daytona attribute their 24-hour minimum to Apple's macOS
licence, and NoMac does not say how per-minute billing fits it.

### Checked again, with Namespace and Windows (2026-12-10)

Jacob asked how Namespace would fit before a Sprites trial for Linux
sessions, for Macs, iOS simulators and Windows. The plan above stands: a
session or agent lives on Linux, and a Mac, a phone simulator or a Windows
machine is attached for the task that needs it, behind one seam with a
provider for each. No provider does all three well, so the choice for
Linux does not decide the others.

- **Namespace for Linux sessions: no.** Its Devboxes are now sold for
  coding agents (custom images from a Dockerfile, egress policies that
  inject secrets, a TypeScript SDK, pools, snapshots), but the count of
  Devboxes, stopped ones included, is 3 a workspace on the free plan, 30
  on Team ($100 a month) and 50 on Business or Devbox Plus ($250): the
  wall Lor is leaving Blaxel over. A 4 vCPU / 8 GB box is $0.24 an hour for
  all the time it runs plus 15 idle minutes, a stop keeps the disk and no
  memory, a run ends at 3, 5 or 24 hours by plan even mid-work, and its
  shareable URLs need a Namespace sign-in, so previews would go through a
  relay of ours.
- **Namespace for Macs: the fallback still.** Per minute, $2.40 an hour
  (4 vCPU / 7 GB instance) to $3.60 (6 vCPU / 14 GB, the smaller Mac
  Devbox), M5 Max or M4 Pro, Xcode on each macOS version, a disk kept
  between stops, VNC, and a screenshot, click and type API. Two 6 vCPU Macs
  at once on the free plan, four on Team, eight on Business; 3 hours a run
  on the free plan. NoMac is still $0.90 an hour.
- **A phone alone:** NoMac Simulator $0.90 an hour; Limrun about $0.08 to
  $0.10 a minute; Expo Simulators $0.10 a minute, 115 minutes a session;
  Appetize $0.06 a minute past a $59 to $89 plan (third-party figures for
  the last three, 2026-11).
- **Windows:** Namespace instances at $0.24 an hour (2 vCPU / 4 GB) on Team
  and up, over RDP, which the view's relay does not speak; its Windows
  Devboxes are early access and lose their disk at each stop. Orgo lists
  Windows computers at $0.10 an hour (8 GB), and Lor already has its client
  and its VNC relay, so it is the first to try; which Orgo plan Windows
  needs was not confirmed. Daytona's Windows is per second, on request.
- **Android** needs no second machine in principle (an emulator, or ReDroid
  as in Blaxel's own Android image, on Linux); not checked on Sprites.

### Trials, Sprites 2 and NoMac (2026-12-10)

Run from a Lor session sandbox in Europe, with the trial Sprites and Macs
deleted afterwards. About $0.12 of NoMac credit and under a cent of Sprites.

**Sprites 2 (Linux sessions), org `lor-sprites`:**

- A new 4 vCPU / 8 GB Sprite from Fly's base image (Ubuntu 26.04, Node 26,
  Python) ran in 3.8 s, in Ashburn. A command answers in about 0.37 s.
- Limits read from the API: `running_limit` 100 and `warm_limit` 100, with
  `cold` Sprites (disk only) counted and not limited. The plans Jacob saw
  ($20 for 20, $100 for 100, $200 for 200) raise running and warm, not the
  number of Sprites.
- A background process a command starts ends with the command. Long
  processes (dev servers, the terminal, a harness bridge) have to be
  Sprites services: started on boot, restarted on failure, with a URL each.
- Idle, the default is a warm stop: processes end, the next start takes
  about a second, services start again. With `auto_idle: "suspend"` a
  dev-server service kept its process and memory through a minute asleep;
  wake plus a command, 1.6 s. With a network policy (egress allowlist) the
  suspend fell back to a warm stop, as Fly's docs say: egress limits and
  kept memory exclude each other today.
- A checkpoint took 0.7 s; a fork from it 1.9 s, and its first command 2.9 s
  (its first boot), with the checkpoint's files and services. This is the
  golden image: the workbench installed once, checkpointed, a fork per
  session, with no registry.
- A service's URL needs the org token in an Authorization header (a browser
  without it is redirected), so previews and the terminal go through a
  relay of Lor's that adds it.
- Keep-awake leases of up to an hour work (for a turn). `GET /v1/usage`
  with `group_by=sprite` reports CPU seconds and memory per Sprite and
  hour, enough to charge from.

**NoMac (a Mac with Xcode and the iOS Simulator):**

- Account: $10 credit, 2 Macs and 2 simulators at once.
- A Mac was ready about 25 s after the start (17 s for a platform Mac
  through the REST API): an M5 Pro VM, 6 cores, 8 GB, macOS 26.6, Xcode
  27.2, the iOS 27.2 Simulator. A command takes about 2.7 s through the
  CLI.
- A SwiftUI app compiled in 5 s, the iPhone 18 Pro simulator booted in 6 s,
  and the app installed, launched and was screenshotted: 28 s for the
  whole build and run.
- A platform Mac (one started with a `label`) gives a signed view link
  with control that opens without a NoMac sign-in, valid 2 hours; the
  account's own Macs refuse it (`not_a_platform_mac`). The Mac showed
  Xcode's "External Agent Access" prompt at first start.
- Its public IP placed it in London, and the API names no region: to ask
  NoMac, since the live view's latency was the reason to leave Boat.
- Billed per minute with a one-minute minimum; a start holds a little
  credit until it ends.

Next (Jacob, 2026-12-12): on hold until code sessions on Sprites are
merged and proven in production (`sprites-code-sessions.md`). US Macs
aren't required. Then: ask NoMac for a higher limit, about the licence and
about keeping a Mac's state between sessions, and a spike of about a
dollar: start a Mac through the API, sync a sample iOS app or
`apps/mobile`, build and run it in the simulator, screenshot it, embed the
screen in the Preview tab and time the start.

## Provider facts

For a 2 vCPU / 4 GB computer. Hourly figures are worked out from each
vendor's listed rates.

| Provider | Running | Asleep | Memory kept asleep | Storage that outlives the machine | Desktop |
|---|---|---|---|---|---|
| Blaxel | $0.166/h | Snapshot storage, $0.20/GB-month | Yes, wakes in under 25 ms | Volumes ($0.12/GB-month), one per sandbox, attached at creation | Browser only today |
| Boat | $0.018/h | Free | No: processes end on stop | Disk kept at least 14 days; saved snapshots 10 per $20 of plan, then $0.056 a day | Browser only today |
| E2B | $0.166/h and a $150/month plan | Free | Yes, about 1 s to resume | None apart from the machine | Built in |
| Daytona | $0.166/h | Disk only | Not stated | Not checked | Built in (Linux, Windows) |
| Fly Sprites | Billed on use, up to about $0.165/h | About $0.02/GB-month | Not stated | 100 GB disk, checkpoints | Install your own |

- **Blaxel:** standby after about 15 s without a connection, kept
  "indefinitely". A deleted sandbox's own filesystem is gone; what a crash
  keeps is not documented. Tiers 0 and 1 enforce a maximum lifetime.
- **Boat:** a 4 vCPU / 8 GB box is $0.036/h. 100 running at once on the $20
  plan, 2,000 on the $2,000 plan. Limits measured in use are in
  `boat-fallback.md`.
- **Agent Drive (Blaxel):** a shared, replicated drive many sandboxes mount
  at once, attachable to a running sandbox, also readable as S3. Private
  preview, only in `us-was-1` (Lor pins `us-pdx-1`), no published price.
  Later use: one folder shared by the agent's computer and its sessions, and
  showing the agent's files without waking it. Not for the browser profile:
  many small files and databases that need file locking, which its docs
  don't cover (our judgment, not theirs).
- **Namespace:** Linux is $0.24/h for 4 vCPU / 8 GB, billed until a
  15-minute idle shutdown, files only after that. Devboxes are capped at 3,
  30 or 50 a workspace by plan, stopped ones included; its compute
  instances run 3 to 24 hours at most and are capped by vCPUs running at
  once. Checked again 2026-12-10 ("Checked again, with Namespace and
  Windows"): it fits for Macs and Windows, not for Linux sessions.
- **Macs** (checked 2026-11-26 and 2026-11-27):

  | Provider | Price | Billing | Notes |
  |---|---|---|---|
  | NoMac | $0.90/h, $0.60 with bonus credit | Per minute | Platform API (above), ready in about 30 s |
  | Namespace | $2.40/h (4 vCPU / 7 GB) to $3.60/h (6 vCPU / 14 GB); 1.5× past plan minutes | Per minute | M5 Max and M4 Pro, VNC, Xcode; 12, 24 or 48 macOS vCPUs at once by plan |
  | Macswarm | $99/month for 300 Pod-hours, then $0.40 | Per second, plus 10 idle minutes | For one developer's own Claude Code or Codex: no SSH, no screen, no API to drive it, wiped after each session |
  | Revyl, macbox | $0.05/min ($3/h) | Per minute | Revyl caps a Mac at 2 hours; macbox runs builds and tests only |
  | InstaBox | M2 $0.225/h to M4 Pro $0.625/h ($15 a day) | 24 h minimum, then per second | No Xcode preinstalled; Pro plan $20/month |
  | AWS EC2 Mac | M4 $1.23/h, M4 Pro $1.97/h | 24 h minimum, then per second | Dedicated host, disk extra |
  | Daytona | About $60 a day per Mac (launch coverage); its pricing page's "$0.0082/core/h" does not match | 24 h reservations | Launched 2026-11-17: M4, M4 Pro, M5 Pro, two sandboxes per Pro Mac, Xcode and a computer-use API built in; the Mac is erased when the reservation ends |
  | Monthly Mac mini | My Remote Mac $85, MacStadium $149, Scaleway €149 | Monthly | Third-party comparison pages |
- **Expo Simulators** (launched 2026-11-12): cloud iOS simulators and
  Android emulators an agent drives from a Linux box, $0.10 a minute on
  Expo's paid plans, any framework, the project linked to an Expo account.
  For Lor's own mobile app: an `EXPO_TOKEN` in the repo's environment and
  the `development-simulator` profile already in `apps/mobile/eas.json`.
  Not tried.
- **Cua:** Cua Cloud ended on 2026-10-18. What remains is run on your own
  machines, which is where a "bring your own computer" branch would start.
- **Lor's own servers:** not now. Reports say Hetzner raised dedicated
  prices three to four times over in June 2026, and the trackers disagree
  on current prices. `beta-pricing-runbook.md` reconsiders it at about
  $10k a month of sandbox spend.

## Sources

- Blaxel: https://blaxel.ai/pricing,
  https://docs.blaxel.ai/Sandboxes/Overview,
  https://docs.blaxel.ai/Sandboxes/Volumes,
  https://docs.blaxel.ai/Sandboxes/Snapshots,
  https://docs.blaxel.ai/Sandboxes/best-practices,
  https://docs.blaxel.ai/Agent-drive/Overview
- Baseten and Blaxel:
  https://www.baseten.co/blog/blaxel-is-joining-baseten-to-build-the-future-of-agentic-cloud/
- Boat: https://docs.boat.dev/pricing, https://docs.boat.dev/limits,
  https://docs.boat.dev/faq
- E2B: https://e2b.dev/pricing, https://docs.e2b.dev/sandbox/persistence
- Daytona: https://www.daytona.io/pricing,
  https://www.daytona.io/docs/en/computer-use/
- Fly Sprites: https://fly.io/sprites
- Namespace: https://namespace.so/pricing, https://namespace.so/docs/devbox,
  https://namespace.so/docs/architecture/compute/macos
- Macs: https://nomac.app/, https://nomac.app/llms.txt,
  https://www.daytona.com/docs/macos-sandboxes,
  https://www.daytona.io/dotfiles/macos-sandboxes,
  https://www.daytona.com/docs/windows-sandboxes,
  https://instabox.sh/docs/machines/macos, https://macswarm.com/pricing,
  https://macswarm.com/compare/cloud-mac-pricing/,
  https://revyl.com/compare/cloud-macs-for-ai-agents-compared/,
  https://juuz.com/cloud/mac-cloud-pricing/,
  https://macyou.co/blog/aws-ec2-mac-pricing-explained
- Expo Simulators: https://docs.expo.dev/eas/simulators/introduction/,
  https://expo.dev/blog/introducing-expo-simulators-cloud-simulators-built-for-agents
- Cua: https://github.com/trycua/cua/pull/5488
- Hetzner: https://news.ycombinator.com/item?id=48542064
