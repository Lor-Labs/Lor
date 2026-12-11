import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"

// What Lor puts on an agent's computer (reference/agent-computer.md): the
// Cua driver, which drives both the browser and desktop apps, a few small
// scripts, and a Chrome extension that keeps each conversation's tabs in a
// group of its own. The image (packages/lor/computer-image) has the desktop,
// Chrome and the driver already; this writes Lor's own files, which live in
// the sandbox's memory and are written again on a new sandbox. Nothing here
// starts by itself: COMPUTER_UP_COMMAND runs after every start.

// Raise when anything below changes: a computer on an older version is set up
// again on its next use.
export const COMPUTER_SETUP_VERSION = 9

// Pinned: the driver's tool names and answers are part of the agent's prompt.
const CUA_DRIVER_VERSION = "0.73.0"

// The boot screen's X display (Chrome's), as on Orgo before.
export const BOOT_DISPLAY = 99

// Brings back what a stop ended: the accessibility bus (apps expose their
// buttons and fields through it) and one driver per screen. Each driver may
// attach to the logged-in Chrome (`--grant existing-profile`).
const COMPUTER_UP_SCRIPT = `#!/bin/bash
export PATH=/usr/local/bin:/usr/bin:/bin HOME=/root
mkdir -p /run/lor /var/log/lor
# The screens and their VNC (the image's lor-desktop, given LOR_VNC_PASSWORD),
# with the chats' screens listed on the volume by lor-screen.
/usr/local/bin/lor-desktop || exit 1
for n in $(cat /root/.lor/screens 2>/dev/null); do /usr/local/bin/lor-screen "$n" || exit 1; done
for _ in $(seq 1 100); do pgrep -x xfwm4 >/dev/null && break; sleep 0.1; done
if [ -z "$DBUS_SESSION_BUS_ADDRESS" ]; then
  wm=$(pgrep -x xfwm4 | head -1)
  [ -n "$wm" ] && export "$(tr '\\0' '\\n' < "/proc/$wm/environ" | grep '^DBUS_SESSION_BUS_ADDRESS=')"
fi
# Each daemon starts in a subshell that exits at once: a shell left waiting on
# one would hold this command's output open until it timed out.
if ! pgrep -f at-spi-bus-launcher >/dev/null; then
  (DISPLAY=:${BOOT_DISPLAY} setsid nohup /usr/libexec/at-spi-bus-launcher --launch-immediately \\
    </dev/null >/dev/null 2>&1 &)
fi
for x in /tmp/.X11-unix/X*; do
  n=\${x##*X}
  # A chat's screen has no desktop of its own to draw a wallpaper.
  if [ "$n" != ${BOOT_DISPLAY} ] && [ -s /opt/lor/wallpaper.jpg ]; then
    DISPLAY=":$n" feh --no-fehbg --bg-fill /opt/lor/wallpaper.jpg >/dev/null 2>&1
  fi
  if ! cua-driver status --socket "/run/lor/cua-$n.sock" >/dev/null 2>&1; then
    (DISPLAY=":$n" setsid nohup cua-driver serve --socket "/run/lor/cua-$n.sock" \\
      --grant existing-profile </dev/null >"/var/log/lor/cua-$n.log" 2>&1 &)
  fi
done
for _ in $(seq 1 50); do
  ok=1
  for x in /tmp/.X11-unix/X*; do
    cua-driver status --socket "/run/lor/cua-\${x##*X}.sock" >/dev/null 2>&1 || ok=0
  done
  [ "$ok" = 1 ] && exit 0
  sleep 0.2
done
echo "a Cua driver did not start" >&2
exit 1
`

// Lor's wallpaper on the boot screen's desktop (Xfce), only where Xfce's
// default still is: one the agent or a person picked since is kept.
const WALLPAPER_FILE = "/opt/lor/wallpaper.jpg"
const WALLPAPER_SCRIPT = `#!/bin/bash
export PATH=/usr/local/bin:/usr/bin:/bin HOME=/root DISPLAY=:${BOOT_DISPLAY}
[ -s ${WALLPAPER_FILE} ] || exit 0
# Xfce's desktop starts a moment after the session, and only then has its
# settings: waited for, up to 15 seconds.
props=
for _ in $(seq 1 75); do
  wm=$(pgrep -x xfwm4 | head -1)
  bus=$([ -n "$wm" ] && tr '\\0' '\\n' < "/proc/$wm/environ" 2>/dev/null | grep '^DBUS_SESSION_BUS_ADDRESS=')
  if [ -n "$bus" ] && pgrep -x xfdesktop >/dev/null; then
    export "$bus"
    props=$(xfconf-query -c xfce4-desktop -l 2>/dev/null | grep -E '/(last-image|image-path)$')
    [ -n "$props" ] && break
  fi
  sleep 0.2
done
for p in $props; do
  now=$(xfconf-query -c xfce4-desktop -p "$p" 2>/dev/null)
  case "$now" in
    ""|/usr/share/backgrounds/*) xfconf-query -c xfce4-desktop -p "$p" -s ${WALLPAPER_FILE} ;;
  esac
done
# Only a running desktop is told: with none, --reload becomes the desktop
# itself and never returns.
pgrep -x xfdesktop >/dev/null && xfdesktop --reload >/dev/null 2>&1
true
`

// One driver call on one screen: lor-cua <display> <tool>, JSON on stdin.
const CUA_CALL_SCRIPT = `#!/bin/bash
exec env DISPLAY=":$1" cua-driver call --socket "/run/lor/cua-$1.sock" "$2"
`

// Chrome's DevTools port, the one Orgo's own Chrome wrapper used.
export const CHROME_DEVTOOLS_PORT = 9223

// Chrome runs an extension's old code when the same folder is loaded again,
// whatever its manifest's version says (checked 2026-12-04): a change to the
// extension below needs a new folder, so raise this with it.
const TAB_GROUPS_DIR = "/opt/lor/tab-groups-1"

// Appears when Chrome has started and the extension is loaded.
const CHROME_READY_FILE = "/run/lor/chrome-ready"

// The one Chrome: one profile for the agent and the people who sign in for
// it, in one window. A launch while it runs only adds a tab: Chrome would
// open a second window, and the Cua driver's browser tools attach to one
// (checked 2026-12-03). Tabs are not brought back after a stop: no
// conversation would own them. Background tabs are not slowed down, since
// each conversation works in a tab of its own. Chrome refuses to run as
// root, which everything on the computer is, without --no-sandbox. It
// forgets the tab-group extension when it exits, so every start loads it. The
// profile folder keeps Orgo's name, so a computer rebuilt from an Orgo
// backup keeps its logins.
const CHROME_SCRIPT = `#!/bin/sh
devtools=http://127.0.0.1:${CHROME_DEVTOOLS_PORT}/json
# Ready only once the tab-group extension is in: a load that failed is
# tried again by the next call, not taken for done.
load() {
  /usr/local/bin/lor-load-extension ${CHROME_DEVTOOLS_PORT} ${TAB_GROUPS_DIR} \
    && touch ${CHROME_READY_FILE}
}
if curl -sf -m 2 "$devtools/version" >/dev/null 2>&1; then
  [ -e ${CHROME_READY_FILE} ] || load >>/var/log/lor/chrome.log 2>&1
  # The first address given; a menu entry's flags (--incognito) are not one.
  url=chrome://newtab/
  for a in "$@"; do case "$a" in -*) ;; *) url=$a; break ;; esac; done
  curl -sf -m 10 -X PUT "$devtools/new?$url" >/dev/null
  exit
fi
rm -f ${CHROME_READY_FILE}
# Locks left by a Chrome on a sandbox since deleted (the profile is on the
# volume) would make this one refuse the profile.
rm -f /root/.config/google-chrome-orgo/Singleton*
(
  for _ in $(seq 1 150); do
    curl -sf -m 2 "$devtools/version" >/dev/null 2>&1 && break
    sleep 0.2
  done
  load
) </dev/null >>/var/log/lor/chrome.log 2>&1 &
# --test-type hides the warning bar --no-sandbox brings on every start.
# The hint ties Chrome's window to its icon in the dock (bamf): started
# through this script, it would show there a second time.
exec env BAMF_DESKTOP_FILE_HINT=/usr/share/applications/google-chrome.desktop \\
  /usr/bin/google-chrome-stable --no-sandbox --disable-gpu --no-first-run \\
  --no-default-browser-check --remote-debugging-port=${CHROME_DEVTOOLS_PORT} \\
  --user-data-dir=/root/.config/google-chrome-orgo \\
  --disable-background-timer-throttling --disable-backgrounding-occluded-windows \\
  --disable-renderer-backgrounding --hide-crash-restore-bubble \\
  --start-maximized --test-type "$@"
`

export const CHROME_COMMAND = "/usr/local/bin/lor-chrome"

// Chrome ignores --load-extension (checked on 158, 2026-12-04); the DevTools
// command Extensions.loadUnpacked works on the debugging port. Standard
// library only, so the setup needs no WebSocket package.
const LOAD_EXTENSION_SCRIPT = String.raw`#!/usr/bin/env python3
# Loads an unpacked extension into the running Chrome through DevTools
# (Extensions.loadUnpacked): Chrome ignores --load-extension, and forgets an
# extension loaded this way when it exits. Standard library only.
import base64, json, os, socket, struct, sys, urllib.request

port, path = int(sys.argv[1]), sys.argv[2]
version = json.load(
    urllib.request.urlopen("http://127.0.0.1:%d/json/version" % port, timeout=5)
)
resource = "/" + version["webSocketDebuggerUrl"].split("/", 3)[3]
sock = socket.create_connection(("127.0.0.1", port), timeout=15)
sock.sendall(
    (
        "GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\n"
        "Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
        % (resource, port, base64.b64encode(os.urandom(16)).decode())
    ).encode()
)
buffer = b""
while b"\r\n\r\n" not in buffer:
    chunk = sock.recv(4096)
    if not chunk:
        sys.exit("DevTools closed the connection")
    buffer += chunk
head, buffer = buffer.split(b"\r\n\r\n", 1)
if b" 101 " not in head.split(b"\r\n", 1)[0]:
    sys.exit("DevTools refused the connection: %r" % head[:80])


def read(count):
    global buffer
    while len(buffer) < count:
        chunk = sock.recv(65536)
        if not chunk:
            sys.exit("DevTools closed the connection")
        buffer += chunk
    data, buffer = buffer[:count], buffer[count:]
    return data


payload = json.dumps(
    {"id": 1, "method": "Extensions.loadUnpacked", "params": {"path": path}}
).encode()
mask = os.urandom(4)
length = (
    bytes([0x80 | len(payload)])
    if len(payload) < 126
    else bytes([0x80 | 126]) + struct.pack(">H", len(payload))
)
sock.sendall(
    b"\x81" + length + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
)
while True:
    first, second = read(2)
    size = second & 0x7F
    if size == 126:
        size = struct.unpack(">H", read(2))[0]
    elif size == 127:
        size = struct.unpack(">Q", read(8))[0]
    body = read(size)
    if first & 0x0F != 1:
        continue
    answer = json.loads(body)
    if answer.get("id") == 1:
        if "error" in answer:
            sys.exit("Chrome did not load the extension: %s" % answer["error"])
        print(answer["result"]["id"])
        break
`

const TAB_GROUPS_MANIFEST = `{
  "manifest_version": 3,
  "name": "Lor tab groups",
  "version": "1.0.0",
  "description": "Keeps each of the agent's conversations in a tab group of its own.",
  "permissions": ["tabs", "tabGroups", "storage"],
  "background": { "service_worker": "background.js" }
}
`

// Tab groups for conversations (Jacob, 2026-12-04): people watching the
// computer see whose tabs are whose, and a conversation's tabs can be closed
// together. Chrome's DevTools protocol has no tab-group commands, so an
// extension does it, told by the address a tab is opened at.
const TAB_GROUPS_SCRIPT = String.raw`// Lor opens every tab at a marker address before sending it to its page:
//   http://127.0.0.1:<port>/json/version?lor-tab=<id>.<color>.<conversation>.<title, base64url>
// and closes a conversation's tabs by opening
//   http://127.0.0.1:<port>/json/version?lor-close=<conversation>
// One value with no "&": Chrome's /json/new cuts an address there.
const MARKER =
  /^http:\/\/127\.0\.0\.1:\d+\/json\/version\?lor-(tab|close)=([\w.-]+)$/

function text(base64url) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/")
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

// A conversation's group, kept by its id, not its title: two conversations
// can have the same title. Session storage outlives this worker's naps and
// ends with the browser, like the groups.
async function groupOf(conversation) {
  const saved = (await chrome.storage.session.get(conversation))[conversation]
  if (saved === undefined) return null
  return chrome.tabGroups.get(saved).then(
    () => saved,
    () => null
  )
}

// url: the address at the moment of the event. The tab goes on to its real
// page a fraction of a second later.
async function handle(tabId, url) {
  const match = MARKER.exec(url || "")
  if (!match) return
  if (match[1] === "close") {
    const groupId = await groupOf(match[2])
    if (groupId !== null) {
      const tabs = await chrome.tabs.query({ groupId })
      await chrome.tabs.remove(tabs.map((tab) => tab.id))
    }
    await chrome.storage.session.remove(match[2])
    await chrome.tabs.remove(tabId).catch(() => {})
    return
  }
  const [, color, conversation, title] = match[2].split(".")
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (!tab || !title || tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
    return
  }
  const existing = await groupOf(conversation)
  if (existing !== null) {
    await chrome.tabs.group({ tabIds: tabId, groupId: existing })
    return
  }
  const groupId = await chrome.tabs.group({ tabIds: tabId })
  await chrome.storage.session.set({ [conversation]: groupId })
  await chrome.tabGroups.update(groupId, { title: text(title), color })
}

// One at a time: created and updated both fire for a new tab, and two
// conversations may open tabs at the same moment.
let queue = Promise.resolve()
function enqueue(tabId, url) {
  queue = queue
    .then(() => handle(tabId, url))
    .catch((err) => console.warn("Lor tab groups:", err))
}

chrome.tabs.onCreated.addListener((tab) => {
  enqueue(tab.id, tab.pendingUrl || tab.url)
})
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) enqueue(tabId, change.url)
})
// The tab Chrome started with was there before this extension was loaded.
chrome.tabs.query({}).then((tabs) => {
  for (const tab of tabs) enqueue(tab.id, tab.url || tab.pendingUrl)
})
`

const TAB_ADDRESS = `http://127.0.0.1:${CHROME_DEVTOOLS_PORT}/json/version`
// Chrome's tab group colours, without grey.
const TAB_GROUP_COLORS = [
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
]
const CONVERSATION_ID = /^[\w-]{1,64}$/

function conversationKey(conversationId: string): string {
  if (!CONVERSATION_ID.test(conversationId)) {
    throw new Error("Not a conversation id")
  }
  return conversationId
}

// What a new tab opens at before it goes to its page: an address no other
// tab has, served by Chrome itself, which also tells the extension the
// conversation's group, its colour and its title. The driver gives a tab a
// new id every time it lists them, so "the tab that was not there before"
// can't be told by id.
export function tabMarker(conversationId: string, title: string): string {
  const key = conversationKey(conversationId)
  let sum = 0
  for (const char of key) sum += char.charCodeAt(0)
  const color = TAB_GROUP_COLORS[sum % TAB_GROUP_COLORS.length]
  const encoded = Buffer.from(title, "utf8").toString("base64url")
  return `${TAB_ADDRESS}?lor-tab=${randomUUID()}.${color}.${key}.${encoded}`
}

// A new tab at `address` in the running Chrome. Exit 7: Chrome is not
// running, and is started through the driver instead (see
// openComputerBrowserTab).
export const newTabCommand = (address: string) =>
  `curl -sf -m 3 ${TAB_ADDRESS} >/dev/null || exit 7\n${CHROME_COMMAND} '${address}'`

// After a start of Chrome: waits for the extension, so the first tab is
// still at its marker address when the extension looks. Never fails: a tab
// outside a group still works.
export const CHROME_READY_COMMAND = `for _ in $(seq 1 100); do [ -e ${CHROME_READY_FILE} ] && break; sleep 0.2; done; true`

// Closes the tabs of a conversation's group. Nothing to do when Chrome is
// not running.
export const closeTabGroupCommand = (conversationId: string) =>
  `curl -sf -m 3 ${TAB_ADDRESS} >/dev/null || exit 0\n${CHROME_COMMAND} '${TAB_ADDRESS}?lor-close=${conversationKey(conversationId)}'`

const file = (path: string, content: string) =>
  `cat > ${path} <<'LOR_FILE_END'\n${content}LOR_FILE_END\nchmod +x ${path}`
const data = (path: string, content: string) =>
  `cat > ${path} <<'LOR_FILE_END'\n${content}LOR_FILE_END`

// What the image has is skipped: an image built before a change of driver
// version still works, installing it on each new sandbox.
const SETUP_SCRIPT = `export DEBIAN_FRONTEND=noninteractive
if ! dpkg -s at-spi2-core feh imagemagick >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq at-spi2-core feh imagemagick
fi
if [ "$(cat /usr/local/lib/lor/cua-driver-version 2>/dev/null)" != ${CUA_DRIVER_VERSION} ] \\
  || ! cua-driver --version >/dev/null 2>&1; then
  curl -fsSL https://cua.ai/driver/install.sh -o /tmp/cua-install.sh
  CUA_DRIVER_RS_VERSION=${CUA_DRIVER_VERSION} CUA_DRIVER_BIN_DIR=/usr/local/bin \\
    CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 CUA_DRIVER_NO_MODIFY_PATH=1 \\
    bash /tmp/cua-install.sh
  mkdir -p /usr/local/lib/lor
  echo ${CUA_DRIVER_VERSION} > /usr/local/lib/lor/cua-driver-version
fi
# Its settings are in /root, the volume, which hides what the image wrote.
cua-driver telemetry disable
${file("/usr/local/bin/lor-computer-up", COMPUTER_UP_SCRIPT)}
${file("/usr/local/bin/lor-cua", CUA_CALL_SCRIPT)}
${file("/usr/local/bin/lor-wallpaper", WALLPAPER_SCRIPT)}
${file(CHROME_COMMAND, CHROME_SCRIPT)}
${file("/usr/local/bin/lor-load-extension", LOAD_EXTENSION_SCRIPT)}
mkdir -p ${TAB_GROUPS_DIR}
${data(`${TAB_GROUPS_DIR}/manifest.json`, TAB_GROUPS_MANIFEST)}
${data(`${TAB_GROUPS_DIR}/background.js`, TAB_GROUPS_SCRIPT)}
# The dock's Chrome icon opens the same Chrome, so a person signs in where
# the agent works.
for f in /root/.config/xfce4/panel/launcher-*/*.desktop; do
  if grep -q google-chrome "$f" 2>/dev/null; then
    sed -i 's#^Exec=.*#Exec=${CHROME_COMMAND}#' "$f"
  fi
done
`

// A few seconds on the image; 15 to 20 when it has to install (measured on
// Orgo 2026-12-03). Run as a file with
// `bash -e`, since errexit is off inside an `||` list.
export const COMPUTER_SETUP_COMMAND = `mkdir -p /var/log/lor
cat > /tmp/lor-setup.sh <<'LOR_SETUP_END'
${SETUP_SCRIPT}LOR_SETUP_END
bash -e /tmp/lor-setup.sh >/var/log/lor/setup.log 2>&1 || { tail -c 1500 /var/log/lor/setup.log; exit 1; }`

export const COMPUTER_UP_COMMAND = "/usr/local/bin/lor-computer-up"

// After the setup, as a command of its own: a command is passed as one
// argument, which Linux caps at 128 KB, and the picture alone is 90 KB of
// base64 (wallpaper.jpg is 1280x720 for that reason). Null: the file is not
// in this deployment, and the computer keeps Xfce's wallpaper.
export function computerWallpaperCommand(): string | null {
  try {
    const picture = readFileSync(
      new URL("./wallpaper.jpg", import.meta.url)
    ).toString("base64")
    return `mkdir -p /opt/lor
base64 -d > ${WALLPAPER_FILE} <<'LOR_FILE_END'
${picture}
LOR_FILE_END
/usr/local/bin/lor-wallpaper`
  } catch {
    return null
  }
}

// The packages installed by hand, kept on the volume when the computer goes
// to sleep: a new sandbox on that volume (after days unused) installs them
// again (REINSTALL_PACKAGES_COMMAND).
export const SAVE_PACKAGES_COMMAND =
  "mkdir -p /root/.lor && apt-mark showmanual > /root/.lor/packages.new && mv /root/.lor/packages.new /root/.lor/packages"

// Ends with `not-reinstalled=<names>` when some could not be installed, as
// a backup's restore does.
export const REINSTALL_PACKAGES_COMMAND = `[ -s /root/.lor/packages ] || exit 0
export DEBIAN_FRONTEND=noninteractive
missing=$(comm -23 <(sort -u /root/.lor/packages) <(apt-mark showmanual | sort -u))
[ -n "$missing" ] || exit 0
apt-get update -qq >/dev/null 2>&1
apt-get install -y -qq $missing >/dev/null 2>&1 && exit 0
failed=
for p in $missing; do apt-get install -y -qq "$p" >/dev/null 2>&1 || failed="$failed $p"; done
echo "not-reinstalled=$failed"`

export function notReinstalledOf(output: string): string[] {
  const listed = /not-reinstalled=(.*)$/m.exec(output)?.[1] ?? ""
  return listed.split(/\s+/).filter(Boolean)
}

// A driver call with its JSON arguments, which may hold any characters.
export function cuaCallCommand(
  display: number,
  tool: string,
  args: Record<string, unknown>
): string {
  const json = Buffer.from(JSON.stringify(args), "utf8").toString("base64")
  return `printf %s '${json}' | base64 -d | /usr/local/bin/lor-cua ${display} ${tool}`
}
