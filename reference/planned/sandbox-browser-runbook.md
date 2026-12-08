# Sandbox browser and run setup runbook (code sessions)

> Status: planned, not started. Written 2026-11-03 with Jacob. Vendor,
> Blaxel and tool facts were checked on the web on 2026-11-03; check them
> again at the spike. Covers LOR-125 (revamp `.lor/environment.json`).

Status legend: `[ ]` todo · `[x]` done. Update the checkboxes as steps land,
and add to the **Deviations log** at the bottom when reality forces a change.

This runbook does three things in one pass:

1. **A real browser in the session sandbox.** Chromium runs next to the dev
   server, so `http://localhost:3000` works. People watch and drive it in the
   Browser panel. Lor drives the same browser to check its own work. It
   replaces the iframe of `dev-environment-runbook.md` §3 and step 3b.
2. **Run setup v2** (LOR-125). `.lor/environment.json` marks which
   services make up "the app" (`"default": false` for the rest). It
   extends step 4b of `dev-environment-runbook.md`.
3. **Sandbox size on the Lor environment.** A memory setting (8 or 16 GB)
   on the `environment` row, not in the repo file.

Out of scope: the hosted browser for web tasks with logins (#gtm). That stays
in `agent-browser.md`. Both browsers share the Browser panel and Lor's
browser commands where they can.

## Why the iframe fails

The Browser panel today is an iframe of the port's preview URL
(`lor-….preview.bl.run`). The page's origin is the preview host, not
localhost. That breaks real apps (found 2026-11-03):

- **Next.js 16 dev never hydrates.** Next 16 answers 403 to requests for
  `/_next/*` dev resources when the `Origin` is not localhost or in
  `allowedDevOrigins` (`block-cross-site-dev.js` in Next 16.4.3). The HMR
  WebSocket always sends an `Origin`. `reactDebugChannel` is on by default
  and feeds over that socket. The page renders its server HTML, and buttons
  that wait for hydration stay disabled. Next has no env var for this, so
  `SANDBOX_PROCESS_ENV` cannot fix it the way it fixes Vite.
- **Auth origin checks** (better-auth `trustedOrigins`, CSRF guards) reject
  the preview origin on sign-in.
- **Other ports go to the wrong machine.** A client call to
  `http://localhost:3001` goes to the viewer's own computer, not the
  sandbox.
- **Private previews need a cookie** that is third-party in the iframe
  (and always third-party in the desktop app, origin `tauri://localhost`).
- JSON and plain-text pages showed white text on white in OS dark mode.
  The iframe's `scheme-light` class fixes that (2026-11-03). It goes away
  with the iframe.

A hosted browser (Browserbase, Steel, Kernel) cannot fix this. It runs
outside the sandbox and would load the same preview URL. Chrome skips proxies
for localhost, and Kernel's private networking rejects loopback addresses.

## Decisions (Jacob, 2026-11-03)

- **Build it on Blaxel, behind the provider seam.** No sandbox provider has
  a better primitive. E2B Desktop, Daytona, Hopx and Blaxel's own templates
  all show the desktop through noVNC over a WebSocket, and none of them gives
  secure take-over with several viewers. Moving providers costs about 1,200
  lines of sandbox code and the credit metering. Features use only
  `ensureProcess`, `exposePort` and `portReady`, and never assume that
  processes survive idle: the beta runbook plans to evaluate Boat right
  after launch (Boat keeps the disk, not memory or processes).
- **No Cua.** It controls a whole desktop with screenshots and clicks (no
  DOM refs). Its hosted cloud ended 2026-10-18, its computer server is no
  longer maintained, and its live-view daemon is FSL-licensed and streams over
  UDP.
- **The browser runs in the session sandbox** for code sessions. The hosted
  vendor in `agent-browser.md` stays for web tasks: CAPTCHA solving,
  per-channel logins that outlive sandboxes, non-datacenter IPs.
- **Live view v1: VNC over WebSocket.** x11vnc or KasmVNC behind a private
  preview, with noVNC as the client. It needs no TURN relay and shows native
  dialogs and dropdowns. neko over WebRTC comes later, and only if VNC
  quality is not good enough. It needs a TURN relay unless Blaxel exposes
  UDP.
- **No CDP screencast for the interactive view.** Steel measured 4–12 fps
  and missing native dialogs, and moved its cloud to WebRTC.
- **Lor drives the browser over CDP from inside the sandbox.** It uses a
  command-line tool (agent-browser `--cdp` or playwright-cli) that returns
  page snapshots with element refs. CDP binds to 127.0.0.1 and is never
  exposed.
- **One browser per session**, shared by everyone who watches. One person
  controls it at a time, and Lor pauses while a person has control.
- **Keep `.lor/environment.json`.** Lor writes it and fixes it, as it does
  now. Products where people "just tell the agent" (Codex, Claude Code,
  Jules) have no Start buttons. Every product with Start buttons keeps a
  structured service list (Conductor, Replit, Ona, Dev Containers). The file
  never holds secrets or the sandbox size.
- **Sandbox size lives on the Lor environment.** Three reasons:
  - The repo is cloned inside the sandbox after the sandbox is created, so
    a size in the file arrives too late.
  - Blaxel cannot change memory in place: a memory change redeploys the VM.
    `createIfNotExists` ignores a new size.
  - Size is a cost setting on the shared credit pool, and one sandbox may
    hold several repos later.

  People with `environment: ["manage"]` set it. Lor asks for a change; it
  never makes one.
- **Multi-repo stays later.** The schema already allows it
  (`environment_repo`); this runbook builds nothing for it (see Later).

## Research summary (2026-11-03)

**Sandbox providers.** All of them cost about $0.33 an hour at 8 GB.

| Provider | Live view | Agent control | Notes |
|---|---|---|---|
| Blaxel | Hub templates: `xfce-vnc` (TigerVNC + noVNC on 6901), `chromium` (headless CDP), `playwright-chromium` | DIY over CDP | Standby resume under 25 ms. Idle WebSockets close after 15 min. Live traffic keeps the sandbox active and billed |
| E2B Desktop | noVNC, x11vnc `-shared` | xdotool; CDP DIY | 8 GiB max, 24 h cap. `view_only` is only a URL setting |
| Daytona | noVNC through previews | Mouse/keys/screenshot, accessibility tree; CDP DIY | Containers lose memory on stop. Default org cap 4 vCPU / 8 GB |
| Runloop | Live view (technology undocumented) | Playwright over CDP | $0.42–0.63 an hour |
| Cua | Cloud ended 2026-10-18 | Screenshot/click | Not used |

**Building blocks.**

| Part | Choice | Alternatives |
|---|---|---|
| Display | Xvfb (or the Xorg dummy driver) + openbox, about 1280×800 | — |
| Browser | Headful Chromium: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir=<on /workspace> --no-sandbox --disable-dev-shm-usage` | Kernel's `kernel-images` as a reference design (about 1.09 GB, needs `--privileged`) |
| Live view | x11vnc or KasmVNC + websockify, noVNC client (MPL-2.0) | neko v3 (WebRTC, Apache-2.0, built-in control lock, needs TURN) |
| Agent control | agent-browser `--cdp` (`snapshot -i`, `@e1` refs) or playwright-cli `attach --cdp` | Playwright `connectOverCDP` + `ariaSnapshot({ mode: "ai" })`; Chrome DevTools MCP |

**Run setup in other products.** Patterns worth copying:

- The agent writes the config (Devin opens a PR; Codex and Conductor write
  their own).
- Named run sets with a default: Conductor `default`, Compose profiles,
  Ona `manual` triggers, `turbo --filter`.
- `dependsOn` with readiness checks: process-compose `http_get`, Ona
  `ready`.
- Port metadata and a page to open: Dev Containers `portsAttributes`.
- Notes for the agent: Cursor terminal descriptions, Devin `knowledge`.
- Size as a minimum clamped by the workspace: Dev Containers
  `hostRequirements` and Codespaces' allowed machine types.
- Secrets by name only, outside the file.

**Blaxel sizing.**

- Memory is set in MB at create.
- CPU follows memory, but the docs disagree on the ratio: 16 GB gives 6 or
  8 cores. Check with `nproc`.
- The root filesystem's writable layer lives in RAM, about half of memory,
  and `/dev/shm` uses RAM too. Browser profile and cache go on `/workspace`.
- An ephemeral volume's size cannot change after create.
- A persistent volume can be re-attached to a new, larger sandbox, but this
  runbook doesn't need it.
- Standby has no compute charge.
- `QUOTA_EXCEEDED` is the account tier's memory limit, so bigger sandboxes
  reach it sooner (`SandboxCapacityError`).

## Design

### 1. Run setup v2 (`.lor/environment.json`)

Smaller than first planned (Jacob, 2026-11-03): the file keeps v1's shape,
so existing files stay valid, and gains one optional field per service.

```json
{
  "install": "pnpm install",
  "services": [
    { "name": "web", "command": "pnpm dev", "port": 3000, "cwd": "apps/web" },
    { "name": "api", "command": "pnpm dev", "port": 8787, "cwd": "apps/api" },
    { "name": "www", "command": "pnpm dev", "port": 3001, "cwd": "apps/www", "default": false }
  ]
}
```

- `"default": false`: not part of "the app" people usually run (a
  monorepo's docs site, a rarely used tool). Every other service is.
- **Start app** (the live view's toolbar, and the app menu in both modes)
  starts every default service that is stopped or exited, together, and
  opens the first default service in the browser once its port listens.
  Other services keep their own Start in the menu.
- Lor runs the default services when asked to run the app, unless someone
  asks for others, and marks rarely used services `"default": false` when it
  writes the file.
- Dropped from the first design, because the real browser and the repo's
  instruction files cover them: `ready` (a listening port is enough; dev
  servers compile on the first request), `dependsOn` (starting together
  works, and Lor can fix a strict order), `open` (Chromium's own address
  bar), `description` (`AGENTS.md`/`CLAUDE.md`) and named `profiles` (one
  default set plus per-service Start covers the monorepo case). The keyed
  `services` object went with them.

### 2. Sandbox size

- `environment.sandbox_memory_mb`: nullable integer. Null means the default
  (`LOR_CODE_SANDBOX_MEMORY_MB`). The API accepts only 8192 and 16384 for
  now. Code sessions only; chat sessions keep their size.
- `createSessionSandbox` reads it through the session's
  `agent_session.environment_id`, after the session's own
  `agent_session.sandbox_memory_mb` (LOR-156). A sandbox keeps its size until
  it is replaced.
- **Live sessions** (LOR-156, built 2026-11-09). The session menu's
  Environment & sandbox (`PATCH /sessions/{id}/setup`, anyone who can write
  in the channel) picks the session's environment and size, also for a
  session started without an environment. A new size replaces the sandbox:
  it is deleted, recreated at the new size and restored from the newest
  checkpoint (installed packages, running servers and edits since Lor's last
  turn are lost), then gets the environment's files. Refused while Lor is
  working. A `session_setup_changed` event tells the people and Lor.
- The environment editor shows the cost: 1.25 credits per GB-hour, so 16 GB
  costs 20 credits an hour while it runs. In the beta that also doubles
  Lor's subsidy per sandbox-hour (`beta-pricing-runbook.md`, Cost basis).
  Hosted beta caps the size at 16 GB.
- **Lor asks.** When builds, servers or the browser die from lack of memory
  (exit 137, `Killed`, all processes restarted after an out-of-memory
  crash), Lor says so and calls `suggest_session_setup`
  (`packages/lor/src/dev-env/session-setup.ts`): its result is a card in
  the session that opens Environment & sandbox with the suggestion picked. It
  suggests an environment the same way when the work lacks env vars.

### 3. Browser process

- **Image** (`packages/lor/sandbox-image/Dockerfile`): Xvfb, openbox,
  Chromium, the VNC server, websockify and the agent browser command. Copy
  the details from Blaxel's `xfce-vnc` and `chromium` hub templates (fake
  D-Bus socket, hostname fix, `slim: false`).
- **One browser per sandbox**, started on first use: the Browser panel
  through `ensureProcess` (named process `browser`), Lor's `lor-browser` as
  a detached process. A lock in the start script keeps it to one copy. The
  script runs the display, Chromium, the VNC server and the gateway (§4),
  and restarts Chromium when it exits. Turn fencing does not kill it.
  Nothing assumes it survives idle: each use checks it first.
- Chromium's profile and cache go under `${WORKSPACE_MOUNT}/.cache/lor-browser`
  (disk, not RAM, and outside the repo).
- Add 9222 (CDP), the VNC port and the gateway port to `HIDDEN_PORTS`.
- **Lor's browser command.** A small `lor-browser` command in the image
  wraps agent-browser with `--cdp 9222` and refuses while a person has
  control. It is a command, not a Lor tool, so it works the same in Pi,
  Claude Code and Codex. Lor posts screenshots with `share_file`. The
  prompt tells Lor to check its UI changes in the browser and how to start
  the run setup's services.
- **What `lor-browser` allows** (Jacob, 2026-11-03):
  - Lor clicks, types and runs scripts (`click`, `fill`, `eval`, ...) only
    on localhost pages, and only reads other sites (`open`, `snapshot`,
    `screenshot`, `get`). Acting on outside sites belongs to the hosted
    browser, which has approvals (`agent-browser.md`).
  - Commands outside its three lists are refused: `close`, `connect`,
    `chat`, `auth`, `plugin`, `stream`, `install`, `batch` and so on.
  - So are flags that would point it at another browser (`--cdp`,
    `--provider`, `--engine`, `--profile`, ...).
  - It is a guard against mistakes, not a security boundary: the sandbox
    runs as root. agent-browser lives off `PATH` (`/opt/agent-browser`), so
    Lor reaches it through `lor-browser`.
  - Page output carries agent-browser's content boundaries and is capped at
    40,000 characters.
- **Code sessions only.** Only the code-session prompt tells Lor about the
  browser. Chat sandboxes (4 GB) have the image but never start it.
- **A command, not a registered tool** (Jacob, 2026-11-03). Lor runs
  `lor-browser` through its harness's own shell tool. Snapshots come back
  as the command's text output, and screenshots as files that Lor publishes
  with `share_file`. The transcript renders these shell calls as browser
  steps (step 4) instead of a typed `browser` tool.

### 4. Live view

- **Gateway** (a small Node process in the sandbox, part of `browser`):
  - It serves the noVNC WebSocket and relays it to the local VNC server.
  - It checks a per-viewer token on connect.
  - It forwards input (RFB key, pointer and clipboard messages) only from
    the controller, so view-only is enforced in the sandbox, not by a URL
    setting. If KasmVNC's view-only users cover this, use them instead and
    record it in the log.
  - It also pushes the page URL and title from CDP, for the address bar.
  - Control lives in files the API writes through process exec, which keeps
    it provider-neutral. `lor-browser` (step 3) already reads
    `$LOR_BROWSER_DIR/controller` (default
    `/workspace/.cache/lor-browser/controller`): the display name of the
    person who has control, or no file when Lor may drive. The gateway's
    viewer tokens go next to it.
- **API** (code sessions, channel write access, like the terminal):
  - `POST /sessions/{id}/browser` runs `ensureProcess` and `portReady`,
    writes a viewer token, and returns the gateway's `wss` URL through a
    private `exposePort`.
  - `POST /sessions/{id}/browser/navigate` changes the page over CDP.
  - `POST /sessions/{id}/browser/control` takes or releases control and
    emits a socket event to the session room.
- **Panel** (`session-browser-panel.tsx`):
  - The noVNC client (`@novnc/novnc` RFB) runs inside our app, the way
    xterm.js runs for the terminal. The view scales to the panel.
  - The address bar shows the real `localhost:<port>/path` from the
    gateway. Back, forward and reload go over CDP.
  - Start (profile) and Open (service) from §1 stay. "Take control" and
    "Hand back" sit in the toolbar; watchers see who controls.
  - The view disconnects when the page has been hidden for 2 minutes, as
    the iframe does now, because live traffic keeps the sandbox billed. It
    reconnects on show and after Blaxel's 15-minute idle WebSocket close.
  - "Open in your browser" stays (the preview URL), so the TCP relay and
    `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` stay.
- **Desktop:** the CSP already allows `wss://*.bl.run`. Add the custom
  preview domain when `LOR_PREVIEW_DOMAIN` is set.
- **Phone:** a Browser row in the session sheet opens the view full screen.
  noVNC supports touch. Typing on iOS is unverified.

### 5. Element annotations

People point at elements on the page and send notes to Lor ("make this
button match the header"). Prior art: Cursor's browser element picker sends
the element to its agent; React Grab (MIT) copies an element's HTML and its
component file for coding agents.

- **Pick.** "Annotate" in the toolbar takes control and turns on Chromium's
  own element picker over CDP (`Overlay.setInspectMode` with
  `searchForNode`). Chromium draws the DevTools hover highlight inside the
  page, so it shows in the live view for every viewer, whatever the
  transport. A click fires `Overlay.inspectNodeRequested` with the node's
  `backendNodeId`.
- **Context.** The gateway reads the node over CDP:
  - a unique CSS selector;
  - its role and accessible name;
  - its text and a truncated `outerHTML`;
  - its box, and a cropped screenshot (`Page.captureScreenshot` with a
    clip);
  - the page URL.
- **Note.** The panel opens a note box next to the element's box. People
  can pick several elements with a note each, then send them together. Each
  picked element gets a numbered marker, drawn by a small overlay in a CDP
  isolated world (shadow root, no pointer events) so the app's own scripts
  never see it.
- **Send.** The notes go into the session as one message with element
  chips: selector, snippet and screenshot for each. Lor finds the source
  file in the repo from that context, makes the change, then checks it
  with `lor-browser` (same selector, new screenshot).
- **Not in v1:** component source paths (React Grab style; it needs a hook
  that runs before the page's scripts), and comments that stay on the page
  across reloads.

### 6. Provider requirements

Everything in the sandbox is plain Linux processes in our image, so the
browser moves with the sandbox. A provider needs:

- a custom image, root (or a user that can run Chromium with
  `--no-sandbox`) and 1–2 GB of spare memory (the spike measures it);
- long-running background processes (`ensureProcess`);
- HTTPS and WebSocket ingress to a port with a short-lived credential
  (`exposePort`);
- outbound internet (and only for a later WebRTC transport: TCP or UDP out
  to a TURN relay).

Rules that keep it portable:

- Browser code uses only `ensureProcess`, `exposePort` and `portReady`.
- Paths come from the seam, not from `WORKSPACE_MOUNT` (Boat allows files
  only under `/home/user` and `/tmp`).
- Nothing assumes the browser survives idle. After a stop, `ensureProcess`
  starts it again, and the profile on disk brings back the logins. Open
  tabs are lost unless Chromium restores the last session.
- The image build (`bl push` today) and preview domains are the only other
  per-provider parts.

### 7. Working together (Jacob, 2026-11-11)

One browser, several people and Lor in it at once. Control stays with one
person (or Lor); everything here works without it.

- **Who is here.** The gateway's events socket (one per open view) says who
  has the view open, with a color each. The panel's toolbar shows them, the
  person in control first.
- **Pointers.** Each view sends its pointer as a fraction of the display, so
  it lines up in every viewer's own size. The bridge script draws the others'
  pointers over the picture with their name: full size for the person in
  control, smaller for people watching.
- **Lor's pointer.** `lor-browser` acts over CDP, so there is no X pointer to
  stream. The gateway keeps one CDP connection and installs a small agent in
  every page, in an isolated world. It reports the trusted mouse and key
  input the page receives while nobody has control, which is Lor's. Viewers
  see a "Lor" pointer glide to where each command acts, click with a ripple
  and show "…" while it types. It rests there, dimmed, for a minute. Mouse
  moves without movement are dropped: after a load or a layout change
  Chromium re-sends the position of the X pointer a person left behind.
- **Shared annotations.** Annotate needs no control: a layer over the picture
  takes the person's clicks and drags and sends them to the gateway, which
  asks the page's agent what is there. A click annotates an element, a drag
  over text annotates the highlighted text (with the quote). The pin, the
  outline or highlight and a one-line bubble are drawn on the page itself, so
  the stream and Lor's screenshots show them; the note box is in the person's
  own view, and everyone sees the note as it is typed. Annotations live in
  the gateway (memory, lost when the browser restarts), come back after a
  reload of the same address, and number across everyone. Only the author
  edits or removes one.
- **Send to Lor** takes every finished note from everyone in one message
  (authors named when there are several), with a screenshot of each, then
  clears them.
- **Share.** "Copy link to this browser" is the session's own URL with
  `?side=preview` (`?side=browser` before LOR-201, still read), for people
  in the workspace. An agent posts the same link as a card with
  `share_preview` (`agents-and-chats.md`, decision 58). "Open in a new tab"
  and "Copy link anyone can open" are the port's preview URL for the page on screen
  (also when Lor opened it). On a private preview the link carries a token
  that lasts 15 minutes, and the panel says so; a lasting public link to the
  app is not built.
- **Not built:** threads or replies on a note. (A link for people outside
  the app and annotations that outlive the sandbox came with §8.)

### 8. Preview links (Jacob, 2026-11-11)

Like a Vercel preview deployment's link: a URL to send a stakeholder (the
design team), who watches the session's browser, points and annotates on
their own page, with no Lor app open.

- **Shared screen** (Jacob: first). The link opens the session's one live
  browser, so everyone sees the same page and it moves when Lor or the
  person in control navigates. Each visitor getting their own copy of the
  app (a true preview deployment, with the toolbar injected into its pages)
  is later.
- **The link.** `/preview/<token>` in the web app, outside the app shell: a
  header (session title, workspace, who is here) and the live view. One link
  per session (`session_preview_link`), made by anyone who can write in the
  channel from the Browser tab's Share menu. Private unless switched to
  public, renewed for 7 days whenever it is made or changed, dead when it is
  turned off, when it lapses or when the session is archived. A link that
  doesn't open reads as not found, whatever the reason. Turning it off or
  making it private also ends the views it already gave: their grants say
  `via: "preview"` and are deleted, the gateway closes them within a minute
  (its grant check), and pages that may still watch get a new grant.
- **Who sees what** (Jacob):

  | Visitor | Private link | Public link |
  |---|---|---|
  | Signed out | "Sign in to see this preview" | Watches: the screen, the pointers, the notes |
  | Signed in, not in the workspace | "This preview is private" | Watches, points, annotates |
  | In the workspace | Watches, points, annotates | Same |
  | Can write in the session's channel | Also takes control | Same |

  A private link is for the whole workspace, also when the session's channel
  is private: making the link is the share. Nobody sends to Lor from a
  preview page; a member's Send in the app takes everyone's notes.
- **Take control** now means only the browser's real mouse and keyboard
  (click, type, scroll, navigate; Lor's commands wait meanwhile). Pointing
  and annotating never need it. It stays with people who can write in the
  channel: whoever drives can go anywhere in that Chromium, with the logins
  its profile holds.
- **Roles are enforced in the sandbox.** The API writes what a viewer may do
  into their grant: `can: ["annotate", "send"]`, or `anonymous`. The gateway
  drops everything but watching from a viewer without `annotate` (no pointer,
  no notes), and gives the notes' screenshots and clearing other people's
  notes only to `send` (people in the app). The image's
  `/opt/lor-browser/version` says its gateway does this (3); the API refuses
  preview views on older sandboxes, where a grant's roles would be ignored.
- **A public link never wakes or holds the sandbox on its own.** A
  signed-out visitor gets a view only while someone signed in has the browser
  open: every signed-in view says so once a minute (a Redis key, 150 s), and
  the API checks it before it touches the sandbox, which would wake it. The
  page shows "This preview is asleep" and asks again every 20 s, also after
  the gateway dropped it (asking at once would find the key still set and
  wake the sandbox again). The gateway drops signed-out viewers 2 minutes
  after the last signed-in one leaves, and takes at most 24 of their
  connections (12 viewers) of its 60.
- **Annotations outlive the sandbox.** The gateway keeps them in the
  browser's folder (`annotations.json`, each screenshot as a file), so they
  survive its restart. The API copies that list into
  `session_browser_annotation` whenever a signed-in author's notes settle and
  after a Send, and writes it back into a new sandbox's folder before its
  browser starts; the gateway also loads a list that appears while it has
  none. The sandbox's list is the truth while it lives: rows it no longer has
  are deleted. Screenshots are not stored, so a note restored into a new
  sandbox goes to Lor without one.
- **Later:** each visitor's own copy of the app; a draggable Vercel-style
  toolbar on the preview page (Jacob); sending from a preview page; a guest
  role for people without a Lor account who should annotate.

## Steps

Each step is a review chunk of about 300–400 lines.

- [x] **0. Spike** (2026-11-03).
  - [x] Image with Xvfb, openbox, headful Chromium, x11vnc, websockify and
    noVNC; RAM and CPU measured locally and on Blaxel (notes below).
    KasmVNC was not compared: x11vnc was fast enough.
  - [x] noVNC through a private preview: Jacob in Safari on macOS, "feels
    pretty damn responsive to be a remote desktop", and in iPhone Safari,
    "worked pretty good too". The Tauri app needs the panel (step 4).
    The spike sandbox and image were deleted afterwards.
  - [x] agent-browser attaches to the headful Chromium over CDP. Chosen;
    playwright-cli not tried.
  - [x] A Next.js 16 app hydrates at localhost with no `allowedDevOrigins`
    edit. better-auth sign-in moves to the live QA in step 6.
  - Dropped: asking Blaxel about UDP (WebRTC is on hold).
  - Moved to the Boat evaluation: WebSockets through Boat's port exposure
    and the browser restart after a stop.
  - Exit: the default code sandbox stays 8 GB (the stack used 1.8 GB with a
    Next dev server and two tabs); x11vnc; agent-browser.
  - Local run, 2026-11-03 (Docker on arm64, the workbench's Debian trixie
    base). Image section and `browser/lor-browser-start` added to
    `sandbox-image/`; not pushed to Blaxel yet.
    - Packages: Chromium 156, x11vnc 0.9.17, noVNC 1.6, websockify 0.12,
      agent-browser 0.41.1. The browser layer adds 1.06 GB to the image.
    - Memory (PSS): Chromium with three real tabs (a Next app, GitHub,
      react.dev) about 673 MB; Xvfb, openbox, x11vnc and websockify about
      67 MB; the agent-browser daemon 20 MB; a fresh Next 16.4.5 dev server
      about 480 MB. The container total was 1.08 GiB, CPU about 1% at rest.
      Idle on `about:blank` the stack took about 240 MB.
    - `agent-browser connect 9222` attaches to the headful Chromium (no
      second browser). `snapshot -i`, `open`, `tab new`, `eval` and
      `screenshot` work.
    - A `create-next-app` Next 16.4.5 page opened at
      `http://localhost:3000` hydrates (React fibers on the DOM, origin
      localhost, no blocked cross-origin requests in the dev log), with no
      `allowedDevOrigins` edit. Not yet tried with better-auth.
    - playwright-cli was not tried; agent-browser covers what Lor needs.
  - Blaxel run, 2026-11-03: image `sandbox/workbench-browser-spike` (pushed
    with `bl push --name`, so `workbench` was untouched), one 8 GB sandbox
    with the production egress config (`proxy: { routing: [] }`).
    - 8 GB gives 4 cores (`nproc`), so the API schema's MB / 2048 rule holds.
    - **Blaxel's egress proxy re-signs HTTPS** ("Blaxel MITM CA", in
      `SANDBOX_EXTRA_CA_CERTS`). Chromium trusts only its NSS store, so every
      outside site failed with `ERR_CERT_AUTHORITY_INVALID`.
      `lor-browser-start` now imports that CA with `certutil` (new package
      `libnss3-tools`) before it starts Chromium; react.dev and GitHub then
      loaded. `NO_PROXY` covers localhost, so dev servers never touch the
      proxy.
    - The private preview carries the noVNC page and its WebSocket:
      `vnc.html` 200 with `bl_preview_token`, then the cookie alone; the
      `/websockify` upgrade answers 101 with the cookie and 401 without.
    - A Next 16.4.5 dev app at `http://localhost:3000` hydrates in the
      sandbox's Chromium, with no blocked requests in the dev log.
    - Memory (PSS) with two tabs (the Next app, GitHub): Chromium 624 MB,
      Next dev 462 MB, display and VNC 76 MB, agent-browser 17 MB; 1.8 GB
      used of 8 GB. CPU idle with no viewer connected.
    - Chromium's restart loop works: killing Chromium brought it back on the
      same profile within seconds.
    - Standby keeps it: after the sandbox sat idle, Chromium, noVNC and
      the Next dev server were still running with both tabs.
    - CPU with Jacob connected from Safari for 90 s: the sandbox stayed
      81–95% idle on 4 cores. x11vnc and Xvfb together took about 3–12% of
      one core (websockify under 1%). Chromium itself reached 43% of one
      core while rendering, which any browser spends.
- [x] **1. Sandbox size on the environment** (2026-11-03; Jacob runs
  `db:push` for the new nullable `environment.sandbox_memory_mb` column).
  - Rollout order: `db:push` first, then deploy the API and the worker.
    The API's environment list and every code-session run select the
    column, so either fails with "column does not exist" until it is there.
  - `CODE_SANDBOX_MEMORY_OPTIONS_MB` (8192, 16384) in
    `dev-env/environments.ts`; the API refuses other values, which is also
    the 16 GB hosted-beta cap. Null means the default
    (`LOR_CODE_SANDBOX_MEMORY_MB`).
  - A run reads its environment's size (`environmentSandboxMemoryMb`) and
    passes it to `openSessionSandbox`, used only when a sandbox is created.
    The Changes panel's restore, which can also create one, reads it
    through the session (`sessionSandboxMemoryMb`).
  - `GET …/environments` lists `sandboxSizes` with `creditsPerHour` and
    `defaultSandboxMemoryMb`; the rate is `SANDBOX_CREDITS_PER_GB_HOUR` in
    `@repo/billing` (must match `autumn.config.ts`). The environment dialog
    shows the two sizes with their cost; picking the default stores null.
  - Lor's prompt: on out-of-memory failures, say so and suggest 16 GB in
    the environment settings, never change it itself. Filing it as a change
    proposal comes when `change-proposals.md` can carry the operation.
- [x] **2. Run setup v2** (2026-11-03, the smaller design in §1; not run
  live yet). `repo-setup.ts`: optional `default` on each service, reported
  as `default: boolean` by `GET /sessions/{id}/setup`. Panel: Start app in
  the live toolbar and the app menu, starting the stopped default services
  through the existing per-service route. Prompt line in `code-session.ts`.
- [x] **3. Browser process and Lor's browser command.** Image (`bl push`),
  the `browser` process and start script, `HIDDEN_PORTS`, `lor-browser`
  with the control-file check, prompt lines, and screenshots through
  `share_file`. Built and pushed 2026-11-03 (commit `b0476c15`); not yet
  used in a real code session.
  - `sandbox-image/browser/lor-browser-start`: one browser per sandbox
    (flock on `run.lock`, held by every child), proxy CA import, a 256 MB
    disk cache.
  - `sandbox-image/browser/lor-browser`: starts the browser detached on
    first use (detached processes outlive turn fencing), the control check,
    the localhost rule and the command lists above.
  - `packages/lor/src/dev-env/browser.ts`: the browser's ports, added to
    `HIDDEN_PORTS` (so services in the run setup can't use them either).
  - `code-session.ts`: the "Checking the app" prompt line, every harness.
  - [x] `harness-bootstrap.ts`, then `bl push` of `workbench` (2026-11-03,
    rootfs 3,141 MiB; the build checks `agent-browser --version`). Existing
    sandboxes keep their image until replaced.
- [x] **4. Live view** (built 2026-11-03; live QA in step 6). Gateway, the three API routes, the panel with the
  noVNC client, address bar over CDP, take control and hand back, the
  hidden-tab and idle reconnects, desktop CSP, and the phone row. Tool
  rows for shell calls that start with `lor-browser` render as browser
  steps ("Opened localhost:3000", "Clicked Sign in"), on web and mobile.
  - [x] 4a+4b, sandbox and server (2026-11-03, not pushed or run yet):
    - `sandbox-image/browser/gateway.mjs` (Node + `ws`) replaces
      websockify on 6080. One-time viewer tokens in `viewers/`, written by
      the API with the sandbox's clock and valid 2 minutes. The person in
      `controller-id` is relayed to the x11vnc on 5900, everyone else to a
      second, `-viewonly` x11vnc on 5901. A role change closes the affected
      connections with code 4001, and the client reconnects. The gateway
      hands control back to Lor after 2 minutes without a connection from
      the controller.
    - `packages/lor/src/dev-env/browser.ts`: `openBrowserView`,
      `setBrowserControl` (taking always wins; only the controller hands
      back) and `openBrowserPage` (refused while someone else drives).
    - API: `POST /sessions/{id}/browser` (`ready` with the `wss` URL, role
      and controller, or `unavailable` for sandboxes older than the
      browser), `/browser/control` (`{ take }`, broadcasts
      `session:browser:control` to the thread room) and `/browser/open`
      (`{ port, path }`). Write access in a live code session, like the
      terminal.
  - [x] Image pushed with the gateway (2026-11-03). The API treats a
    sandbox without `/opt/lor-browser/gateway.mjs` as `unavailable`: the
    step-3 build's websockify view had no tokens and no view-only.
  - [x] 4c + 4d, panel (2026-11-03, not run live yet):
    - `session-browser-live-view.tsx`: `useSessionBrowserLive` asks the API
      for a view, connects noVNC (`@novnc/novnc` 1.7, loaded on first use,
      its own 55 KB chunk), reconnects with a new token after any
      disconnect (0.3–10 s, then a Reconnect button) and pauses after
      2 minutes hidden. It follows `session:browser:control`.
      `SessionBrowserControl` shows who drives, with Take control / Hand
      back.
    - `session-browser-panel.tsx`: live mode when the API says `ready`.
      Toolbar: the app menu (ports, services, "Ask Lor to set up the app"
      when nothing runs), control, "Open in your browser" (the last page
      opened from the panel). Start and Open go through `/browser/open`.
      Older sandboxes keep the iframe toolbar.
    - `apps/web/vite.config.ts`: build and dependency target ES2022, since
      noVNC uses top-level await (Vite 6's default targets reject it).
    - To check in live QA: macOS Command shortcuts (Linux Chromium expects
      Control, so Cmd+C/V/A may do nothing), copying and pasting between
      the person's machine and the browser (noVNC's clipboard events are
      not wired yet), and text size, since the 1280×800 display is scaled
      down to fit the panel.
  - [x] 4e browser-step rows (2026-11-03): `@repo/utils/browser-step`
    turns a `lor-browser …` command into a step ("Opened localhost:3000",
    "Read the page", "Clicked an element", "Filled a field"; typed values
    never show). The web and mobile tool trails use it for bash rows, with
    a browser icon, and for the streaming summary line. Chained commands
    stay as the command Lor ran. Display only: stored labels are unchanged.
  - [x] 4f phone (2026-11-03, image pushed, not run live yet):
    - The gateway serves noVNC's own page (`vnc.html`, the image's
      `novnc` package, read-only). `/browser` also returns `pageUrl`: that
      page with the same one-time token, `view_only` by role and no
      automatic reconnect.
    - Session sheet (code sessions): "Watch the browser" and "Use the
      browser" (`apps/mobile/src/lib/session-browser.ts`). Using it takes
      control first, opens the page in an in-app browser
      (`expo-web-browser`) and hands control back when it closes on iOS;
      elsewhere the gateway hands it back 2 minutes after the view closes.
      JS only, so `eas update` ships it.
  - [x] 4g panel polish (2026-11-03, Jacob; patterns from OpenAI Dots, xAI
    Grok Bot, Meta Muse and CopilotKit's OpenBot/OpenDots/openmuse clones):
    - The view sits in a rounded 16:10 frame (container units, so it fits
      both ways). Pill on the frame: "Lor" with a live dot while Lor works,
      "{Name} has control", or a primary "You have control" with a primary
      ring on the frame.
    - Footer under the frame: status line ("Lor is using the browser ·
      Opened localhost:3000", from `lor:tool` events through
      `browserStep`; "{Name} has control."; "You have control. Lor waits
      until you hand it back."; "Watching") and one toggle: Take control
      (outline), Take over when someone else drives, Hand back (filled).
      Taking still always wins (Jacob).
    - States: "Starting the browser…" until the first connection, then a
      corner "Reconnecting…" or "Switching control…" pill instead of a full
      overlay; the error with Reconnect only after the retries run out;
      Paused with Resume.
    - Expand: the same nodes become a fixed overlay (`bg-black/60`, like
      the dialog backdrop), so noVNC keeps its connection and rescales. Esc
      and a backdrop click close it while watching; while you drive, Esc
      goes to the page (closing the app's own dialogs), and the Shrink
      button closes it.
  - [x] 4k Selkies replaces VNC (2026-11-05; built, image not pushed, not
    run in the app yet). Spike (sandbox `spike-stream-*`): Selkies 2.2.1
    (H.264 over a WebSocket, WebCodecs in the page, no TURN) felt "almost
    instant" to Jacob; voxl 0.3.3 connected but never sent a frame. As
    built:
    - `lor-browser-start`: Xvfb at 3840x2400, sized to 1280x800 with
      `selkies resize` (an `xrandr --newmode` with zero timings does
      nothing on a fresh Xvfb). Selkies on a Unix socket in secure mode
      (`--tokens-file`): one controller and one viewer token, made at start,
      known only to the gateway. Software x264 at 60 fps, CRF 23, 4:4:4,
      paint-over CRF 8; resize on; sidebar, audio, files and the rest off.
      Chromium gets `--enable-unsafe-swiftshader` (no GPU; without it WebGL
      pages such as stripe.com and linear.app break).
    - Gateway: a grant per viewer (`viewers/<id>`, made by the API) is the
      URL path, `/v/<id>/`; Selkies' client takes its prefix from the page
      URL. No cookies, so the view works in a cross-site iframe (Blaxel's
      private-preview cookie is `SameSite=None` without `Partitioned`, which
      Safari drops in iframes); the gateway's preview (`browser-view`) is
      public. A grant lapses 10 minutes after its last connection and 12
      hours after it was made. HTTP and WebSockets go to Selkies with the
      controller or viewer token; watchers' `r,`/`s,` (display size) are
      dropped. A role change closes the stream with 4001. The gateway
      keeps Chromium's windows the display's size over CDP (openbox does not
      follow an RandR change), and injects a bridge script into Selkies'
      page: it posts `control` (role, controller), `input` (throttled to 1 s),
      `disconnected` and `expired` to the parent, and reloads the page when
      its role changes.
    - Panel: an iframe filling the frame (no 16:10 box), so the controller's
      panel sizes the display: a narrow panel can show a site's mobile
      layout, and Lor sees the same. Idle hand-back counts the bridge's
      `input` messages. Selkies maps Mac Command to Control and syncs the
      clipboard; `session-browser-keys.ts`, `@novnc/novnc` and the ES2022
      build target are gone. The phone opens the same URL.
    - Sandboxes from images before this one report `unavailable` (the
      panel's port preview), checked by `/usr/bin/selkies`.
    - Fixed after the first prod deploy (2026-11-05): the desktop app
      showed nothing, since Selkies' `frame-ancestors *` doesn't cover
      `tauri://localhost`; the gateway drops that header from the page.
      Firefox couldn't decode the H.264 stream; `--encoder=h264enc,jpeg`
      lets it fall back to JPEG. Both checked by Jacob, image pushed.
    - LOR-136 (2026-11-09, image not pushed): the cursor was X's bitmap
      fallback (the image had no cursor theme). Bibata Modern Ice (Jacob's
      pick) now lives in `/opt/lor-browser/icons` (the deployed sandbox's
      `/usr/share/icons` is empty) with `XCURSOR_PATH`, and
      `/etc/gtk-3.0/settings.ini` names it, since Chromium takes the theme
      from GTK. Pages drew half size for a Retina controller: Selkies'
      HiDPI default doubled the display and set `Xft.dpi` 192, which a
      running Chromium ignores. `--use-css-scaling='true|locked'` keeps the
      display in CSS pixels at 96 DPI (slightly softer text on Retina).
    - LOR-131 (2026-11-09, image not pushed): switching control no longer
      goes dark. The gateway tells pages first and closes old-role streams
      500 ms later with Selkies' 4002 (4001 showed its "Invalid token"
      screen). The bridge posts `freeze` (a JPEG of the picture) before it
      reloads and `picture` once the new page draws; the panel shows the
      freeze in between. The gateway watches the control files (the API's
      writes land at once, the 1 s tick stays as fallback), fits Chromium
      right after the controller's `r,` and pings the events socket. The
      panel switches optimistically and says "Switching control…" only
      after 700 ms. Measured locally: file write to live picture 0.2-0.4 s.
    - LOR-134 (2026-11-09, image not pushed): `lor-browser show [url]`
      opens the page (when given) and prints a confirmation; without a URL
      it needs no control. The web opens the session's Browser tab for
      people whose panel is collapsed (`useLorBrowserShow`) and the tool
      trail shows a card with View (`BrowserShowCard`). Mobile shows the
      step text only.
    - QA owed: two viewers in the app, Safari, the phone (Selkies' touch
      input; typing on iOS unverified with the sidebar off), CPU under
      scrolling, Lor screenshots after a resize.
  - [x] 4j smoother picture, step one (2026-11-04). Jacob: typing feels
    fine, scrolling and page changes feel janky in production. Measured in
    a fresh sandbox: Chromium scrolls react.dev at 60 fps with about 20% of
    a core per process (no GPU), so the stream loses the frames. x11vnc's
    defaults are `-wait 20 -defer 20` (from `x11vnc -help`). Both servers
    now run `-wait 5 -defer 5 -nowait_bog`; image pushed. If that is not
    enough: noVNC's `qualityLevel`/`compressionLevel`, then a video stream
    spike (voxl first: H.264 over a WebSocket, no TURN; neko needs TURN).
  - [x] 4i Lor asks for the browser back (2026-11-04, Jacob: Lor must be
    able to take it back; no second browser):
    - `lor-browser`: a command that needs control, while a person has it,
      waits up to 45 s for the `controller` file to go, then runs; if it
      stays, it fails and Lor asks in the chat. Snapshots and screenshots
      still run at once.
    - The panel sees that command start (`lor:tool`,
      `needsBrowserControl` in `@repo/utils/browser-step`). The person in
      control sees "Lor wants the browser. It goes back in N s unless you
      keep using it." with Keep and Hand back; their panel hands back after
      15 s without a key, click or scroll in the view (at least 5 s after
      the request). Others see "Lor is waiting for {name} to hand the
      browser back." A phone controller has no panel, so Lor waits the 45 s
      and asks in the chat.
  - [x] 4h keyboard and clipboard (2026-11-03,
    `session-browser-keys.ts`, for the person in control only; Jacob ran it
    live the same day: "working great"):
    - Mac: Command reaches the sandbox as Control, Cmd+Left/Right as
      Home/End and Cmd+Up/Down as Control+Home/End. Keys pressed while
      Command is held go as taps, because macOS sends no keyup for them.
    - Paste (Cmd/Ctrl+V): the paste event's text, else
      `navigator.clipboard.readText()` (Safari asks first), goes to the
      sandbox with `clipboardPasteFrom` before the V keystroke.
    - Copy: text x11vnc sends within 3 s of a Cmd/Ctrl+C or X goes to the
      person's clipboard (`writeText`; Safari may refuse without a fresh
      click). Plain selections never overwrite it.
    - A browser step in the web tool trail has "Open browser", which opens
      the session's Browser panel when a session panel is open.
    - Later (Jacob): Lor asking for help (an amber "Lor needs you" strip
      and a dot on the Browser tab, through a new `lor-browser` request
      command), a live card in chat (an extra stream per viewer), and our
      own address bar over CDP with Chromium in app mode. Probably
  two chunks: view and navigation, then control.
- [x] **5. Element annotations** (2026-11-03, not run live yet; no image
  push). Simpler than §5 first said:
  - The picker runs as a script the API sends through process exec
    (`ANNOTATE_SCRIPT` in `dev-env/browser.ts`, named `browser-annotate`,
    through the seam helper `runNamed`; each run replaces the last), not
    inside the gateway. It finds the open tab over CDP, turns on
    `Overlay.setInspectMode`, waits up to 50 s for the click, and reads the
    element in an isolated world: selector, role, name, text, a
    300-character HTML snippet and the page URL. Then it takes a JPEG crop
    (`Page.captureScreenshot` with a clip in document coordinates;
    unverified across scrolled pages).
  - Renamed to **annotations** (LOR-148, 2026-11-07). Each pick draws a
    numbered pin, an outline and a Linear-style note box (author, `#n`,
    auto-growing textarea, Enter saves, Esc cancels, Remove) on the page
    itself, in a closed shadow root from an isolated world, so everyone
    watching and Lor's screenshots see it. It follows its element every
    frame (found again by selector after a re-render). A saved note
    collapses to a one-line bubble by its pin; clicking your own pin while
    picking opens it again. State lives in attributes on the host
    (`data-lor-annotation`, `data-state`, `data-note`, `data-saved`,
    `data-lor-by`) so later runs read it.
  - API: `POST /sessions/{id}/browser/annotate`: `{ mode: "pick", id,
    number }` (person in control only; `timeout` asks again, `reopened`
    for a click on your pin), `{ mode: "wait", id }` (until that note is
    saved or removed), `stop` (keeps an open note as written, returns your
    notes) and `clear` (removes your annotations).
  - Panel (`session-browser-annotations.tsx`): Annotate in the footer takes
    control if needed, then picks, waits for the note and picks again until
    Done. While annotating, a bar replaces the footer (status, Done or
    Annotate, Discard, Send to Lor) and Lor's idle hand-back waits. Drafts
    survive switching sessions. Send to Lor uploads the crops
    (`uploadAttachment`), sends one message (each element's label, note,
    selector, page and snippet, with "A screenshot of each element is
    attached, in order."), clears your pins and hands control back so Lor
    can make and check the fix. Discard hands control back if Annotate took
    it.
  - No element chips in the transcript and no prompt line: the message is
    plain markdown that Lor reads as it is.
- [x] **8. Preview links** (2026-11-11; built, needs `db:push` and an image
  push, not run in the app yet).
  - Rollout order: `db:push` (two new tables), then the API and web. The
    image can go any time: until a session's sandbox has it, its preview link
    says "This preview isn't running" and its Browser tab works as before.
  - `packages/db/src/schemas/session-previews.ts`: `session_preview_link`
    and `session_browser_annotation`.
  - `dev-env/browser.ts`: `openBrowserView` takes a viewer with what they may
    do (or `anonymous`), checks the gateway's version for preview views, and
    puts stored annotations back; `readBrowserAnnotations`.
  - `apps/api/src/lib/session-previews.ts`: who a link lets in, the
    signed-in-viewer key in Redis, the annotations' copy.
  - API: `GET/PUT/DELETE /sessions/{id}/browser/share` and
    `POST /sessions/{id}/browser/seen` (people who can write in the
    channel); `GET /previews/{token}`, `POST /previews/{token}/view` and
    `/seen` with no auth middleware (they read the caller's session when
    there is one), 60 requests a minute per IP.
  - Gateway: roles from the grant, the signed-out viewers' count in
    `presence`, their limit and the 2-minute drop (close code 4005),
    `annotations.json`. Fixed on the way: a gateway that connected to a page
    already open never installed its page agent (its world's context event
    arrived before `createIsolatedWorld` answered), so it saw no page until
    the next navigation.
  - Web: `/preview/$token` (`components/preview/preview-page.tsx`) on the
    panel's own live view and hooks, which now take where their grants come
    from (`BrowserViewSource`). The Share menu makes, copies, opens up and
    turns off the link; "Copy link to this browser" (the session's URL) gave
    way to it, and the preview page's "Open in Lor" uses `?side=preview`
    (`?side=browser` before LOR-201).
  - Checked 2026-11-11 against the repo's gateway in a sandbox: a signed-out
    viewer's pointer and pick are refused and it is only counted; a guest
    annotates but gets no export and can't clear by id; notes and
    screenshots come back after a gateway restart; a list written into the
    folder is loaded; a signed-out viewer alone is dropped after 2 minutes.
    Not run: every API route (the tables don't exist yet), the Redis gate,
    the copy to the database and back.
  - Added in review (2026-11-11): turning a link off or making it private
    ends its visitors' views (`endPreviewViews`; checked against the
    gateway: the preview viewer closed with 4004 within a minute, a member on
    the same browser stayed), and a signed-out viewer dropped as asleep waits
    20 s before it asks again.
- [ ] **6. Remove the iframe and run live QA.** Delete the iframe path and
  its `scheme-light` fix. Keep "Open in your browser". Live QA on a Next.js
  16 monorepo with better-auth: profile start, sign in, Lor checks a UI
  change, two viewers, take control, annotations, idle and return.
  Then move this doc to the root as the as-built reference (link sweep).
- [x] **7. Reliable Start and working together** (2026-11-11; built, image
  not pushed, not run in the app yet).
  - [x] 7a Start that tells the truth (no image push; `repo-setup.ts`,
    `previews.ts`, `sandbox-ports.ts`). Found in a production sandbox:
    - Services got `HOST=0.0.0.0`. Blaxel adds its own IPv6 listener beside a
      server bound to 0.0.0.0 and keeps it after the server stops, so the
      port read as running with nothing behind it, and the next server that
      binds `::` failed with EADDRINUSE. Services now get no `HOST` (the
      browser and the preview proxy reach loopback), a listener no process
      owns never counts as running, and the panel says when the sandbox still
      holds a port (`portHeld`).
    - A dev server in watch mode stays alive after it crashed, so Start
      showed "Starting" forever. One read per poll (`SETUP_STATUS`) now
      returns each service's step (`install` or its own command, from a
      `.phase` file), time since start, time since its log last changed, the
      log's end and the ports its process group listens on. The panel shows
      Installing, Starting, "nothing on port N yet" after 30 s of silence,
      or "on port M, not N", each with the log and "Ask Lor to fix it".
    - A zombie (the sandbox's init never reaps orphans) no longer counts as
      alive.
    - `POST …/setup/services/{name}/restart` and `…/stop`: end the service's
      process group, then whatever else listens on its port.
    - Lor's prompt: `install` holds every step a new sandbox needs before a
      server starts, the file is checked by running its commands as written,
      and services avoid the sandbox's own ports.
    - Panel (`session-browser-run.tsx`): one control in the toolbar
      (Running, Starting, Installing, Stopped, "{service} needs a look") that
      opens every service with its state, live log, Start, Restart, Stop and
      Open, and the other ports. It replaces the Open app menu.
  - [x] 7b Collab gateway (§7; needs an image push).
    `gateway-collab.mjs` (the CDP page agent, pointers, annotations) and
    `bridge.js` (the script in Selkies' page, now a file) next to
    `gateway.mjs`. The API writes the person's name into the grant. Checked
    2026-11-11 in a sandbox with the repo's gateway beside the image's own
    and two more viewers: Lor's pointer for `click`, `fill` and `hover` (and
    none after a reload under a resting X pointer), the other viewers'
    pointers, a note on an element and on a text selection typed
    live, the export with its screenshots, pins after a reload, and taking
    and handing back control.
  - [x] 7c Panel. The page says `hello` (version 2) when its gateway has
    §7; then annotating goes through the page (`useSessionBrowserSharedAnnotations`)
    and the toolbar shows who is here (checked 2026-11-11 with the panel's
    own hooks and view mounted against that gateway; Send to Lor needs the
    app and was not run). Sandboxes from older images keep the
    step-5 picker through the API until they are replaced; delete
    `ANNOTATE_SCRIPT`, `/browser/annotate` and `useSessionBrowserAnnotations`
    once none are left. Share menu as in §7. "Open in a new tab" opens its
    tab in the click (the old button navigated the app's own tab on the web,
    and was disabled until a page had been opened from the panel).
  - QA owed in the app: two people and Lor in one session, the pointer
    offset with a display resized by the controller, Safari, the desktop
    app's copy and new-tab paths.

## Later

- **Multi-repo.** One environment with several repos and one sandbox. Each
  repo is cloned into its own folder, and its file's services are named
  `repo/service`. Profiles that span repos live on the environment.
- **Larger sizes** (32 GB) once there's real demand and a price.
- **Annotations that stay on the page** across reloads, anchored by selector
  and text, and component source paths for picked elements.
- **Recording** of browser sessions.

## Open questions

- Whether 16 GB stays the hosted-beta cap. (The default stays 8 GB, and
  Lor uses agent-browser: spike, 2026-11-03.)
- Whether Lor's browser use counts against anything beyond sandbox time.
- How the Browser panel picks between this browser and the hosted vendor
  browser when a code session needs a site with logins.

## Sources

- Next.js: `node_modules/next/dist/server/lib/router-utils/block-cross-site-dev.js`
  (16.4.3), [allowedDevOrigins](https://nextjs.org/docs/app/api-reference/config/next-config-js/allowedDevOrigins),
  [tester-army/e2e#751](https://github.com/tester-army/e2e/issues/751)
- Blaxel: [templates](https://docs.blaxel.ai/Sandboxes/Templates),
  [hub source](https://github.com/blaxel-ai/sandbox/tree/main/hub),
  [overview](https://docs.blaxel.ai/Sandboxes/Overview.md),
  [update sandbox](https://docs.blaxel.ai/api-reference/compute/update-sandbox.md),
  [latest image / createIfNotExists](https://docs.blaxel.ai/knowledge-base/configuration-and-operation/ensure-sandboxes-use-the-latest-deployed-image.md),
  [WebSocket 15-minute limit](https://docs.blaxel.ai/knowledge-base/troubleshooting/websocket-connection-timeouts-and-15-minute-limit.md),
  [standby billing](https://docs.blaxel.ai/knowledge-base/configuration-and-operation/understanding-sandbox-active-vs-standby-states-and-billing.md),
  [volumes](https://docs.blaxel.ai/Sandboxes/Volumes.md),
  [quotas](https://docs.blaxel.ai/Security/Quotas.md),
  [pricing](https://blaxel.ai/pricing)
- Other sandboxes: [E2B desktop](https://github.com/e2b-dev/desktop),
  [Daytona computer use](https://www.daytona.io/docs/en/computer-use.md),
  [Runloop browser](https://docs.runloop.ai/docs/devboxes/capabilities/browser),
  [Cua](https://github.com/trycua/cua), [Cua Cloud ended](https://cua.ai/docs/fleets.md)
- Hosted browsers: [Kernel private networking](https://www.kernel.sh/docs/browsers/private-networking.md),
  [Browserbase live view](https://docs.browserbase.com/platform/browser/observability/session-live-view),
  [Steel on WebRTC](https://steel.dev/blog/webrtc),
  [Chrome proxy bypass](https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md)
- Building blocks: [neko WebRTC](https://neko.m1k1o.net/docs/v3/configuration/webrtc),
  [neko room control](https://neko.m1k1o.net/docs/v3/api/room-control),
  [KasmVNC](https://github.com/kasmtech/KasmVNC), [noVNC](https://github.com/novnc/noVNC),
  [kernel-images](https://github.com/onkernel/kernel-images),
  [agent-browser](https://github.com/vercel-labs/agent-browser),
  [playwright-cli](https://github.com/microsoft/playwright-cli),
  [Playwright connectOverCDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)
- Element annotations: [CDP Overlay domain](https://chromedevtools.github.io/devtools-protocol/tot/Overlay/),
  [React Grab](https://github.com/aidenybai/react-grab),
  [Cursor 2.0 browser](https://cursor.com/changelog/2-0)
- Run setup: [Cursor environment.json schema](https://www.cursor.com/schemas/environment.schema.json),
  [Codex cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments),
  [Claude Code cloud environments](https://code.claude.com/docs/en/cloud-environments),
  [Copilot setup steps](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/customize-the-agent-environment),
  [Dev Containers reference](https://containers.dev/implementors/json_reference/),
  [Codespaces minimum spec](https://docs.github.com/en/codespaces/setting-up-your-project-for-codespaces/configuring-dev-containers/setting-a-minimum-specification-for-codespace-machines),
  [Ona config](https://ona.com/docs/ona/reference/ona-config-schema.md),
  [Conductor settings](https://www.conductor.build/docs/reference/settings/reference),
  [Devin blueprints](https://docs.devin.ai/onboard-devin/environment/blueprint-reference),
  [process-compose health](https://f1bonacc1.github.io/process-compose/health/)

## Deviations log

- 2026-11-03: build order is 0, 3, 4, 2, 5, 1, 6 (Jacob). The spike showed
  8 GB is enough, so the size setting no longer blocks the browser, and run
  setup v2's `open` and `ready` fields mostly drive the browser.
- 2026-11-03: the person in control is a plain-text `controller` file in the
  browser's folder, not a control file under `/workspace/tmp`, so the bash
  `lor-browser` reads it without a JSON parser.
- 2026-11-03: the image does not need Blaxel's D-Bus or hostname fixes;
  Chromium ran without them in the spike.
- 2026-11-03: view-only is two x11vnc servers (one `-viewonly`), not a
  gateway that parses RFB and drops viewers' input. x11vnc enforces it,
  and there is no RFB message table to keep in step with noVNC.
- 2026-11-05: the live view is Selkies (H.264), not VNC (4k). The two
  x11vnc servers, websockify and noVNC are gone; view-only is Selkies'
  viewer token. The view is an iframe of Selkies' page under a grant path on
  a public preview, not our own client on a private preview.
- 2026-11-05: Chromium keeps its own tabs and address bar (Jacob tried app
  mode with a Lor toolbar in the spike and chose Chromium's own).
- 2026-11-03: no address bar or CDP URL feed in the panel. The live view
  shows Chromium's own tabs and address bar, which the person in control
  uses; the panel keeps Start/Open buttons (`/browser/open`) and "Open in
  your browser".
- 2026-11-07 (LOR-148, Jacob): element comments became annotations drawn on
  the page next to their element (pin, outline, note box), replacing the note
  card under the live view; picking continues after each note until Done.
- 2026-11-11 (Jacob): annotations no longer need control or Chromium's
  inspect mode (§7). The gateway holds them, not attributes on the page, and
  the note box moved from the page into each person's own view, so several
  people annotate at once while Lor or someone else drives.
- 2026-11-11: services no longer get `HOST=0.0.0.0` (step 7a). Previews
  still work: the preview proxy connects over loopback.
- 2026-11-11 (Jacob): preview links (§8). Annotations moved from the
  gateway's memory to a file in the browser's folder and a copy in Postgres.
  The Browser tab's "Copy link to this browser" became the preview link.
