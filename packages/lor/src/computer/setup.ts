// What Lor puts on an agent's computer (reference/agent-computer.md): the
// Cua driver, which drives both the browser and desktop apps, and three
// small scripts. Orgo's image has no systemd, so nothing here starts by
// itself: COMPUTER_UP_COMMAND runs after every start. A custom Orgo image
// would save the setup time but needs Orgo's Scale plan.

// Raise when anything below changes: a computer on an older version is set up
// again on its next use.
export const COMPUTER_SETUP_VERSION = 1

// Pinned: the driver's tool names and answers are part of the agent's prompt.
const CUA_DRIVER_VERSION = "0.73.0"

// The boot screen's X display on an Orgo computer.
export const BOOT_DISPLAY = 99

// Brings back what a stop ended: the accessibility bus (apps expose their
// buttons and fields through it) and one driver per screen. Each driver may
// attach to the logged-in Chrome (`--grant existing-profile`).
const COMPUTER_UP_SCRIPT = `#!/bin/bash
export PATH=/usr/local/bin:/usr/bin:/bin HOME=/root
mkdir -p /run/lor /var/log/lor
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

// One driver call on one screen: lor-cua <display> <tool>, JSON on stdin.
const CUA_CALL_SCRIPT = `#!/bin/bash
exec env DISPLAY=":$1" cua-driver call --socket "/run/lor/cua-$1.sock" "$2"
`

// The DevTools port Orgo's own Chrome wrapper uses.
export const CHROME_DEVTOOLS_PORT = 9223

// The one Chrome: one profile for the agent and the people who sign in for
// it, in one window. A launch while it runs only adds a tab: Chrome would
// open a second window, and the Cua driver's browser tools attach to one
// (checked 2026-12-03). Tabs are not brought back after a stop: no
// conversation would own them. Background tabs are not slowed down, since
// each conversation works in a tab of its own. Chrome refuses to run as
// root, which everything on an Orgo computer is, without --no-sandbox.
const CHROME_SCRIPT = `#!/bin/sh
devtools=http://127.0.0.1:${CHROME_DEVTOOLS_PORT}/json
if curl -sf -m 2 "$devtools/version" >/dev/null 2>&1; then
  curl -sf -m 10 -X PUT "$devtools/new?\${1:-chrome://newtab/}" >/dev/null
  exit
fi
exec /usr/bin/google-chrome-stable --no-sandbox --disable-gpu --no-first-run \\
  --no-default-browser-check --remote-debugging-port=${CHROME_DEVTOOLS_PORT} \\
  --user-data-dir=/root/.config/google-chrome-orgo \\
  --disable-background-timer-throttling --disable-backgrounding-occluded-windows \\
  --disable-renderer-backgrounding --hide-crash-restore-bubble "$@"
`

export const CHROME_COMMAND = "/usr/local/bin/lor-chrome"

// A new tab at `address` in the running Chrome. Exit 7: Chrome is not
// running, and is started through the driver instead (see
// openComputerBrowserTab).
export const newTabCommand = (address: string) =>
  `curl -sf -m 3 http://127.0.0.1:${CHROME_DEVTOOLS_PORT}/json/version >/dev/null || exit 7\n${CHROME_COMMAND} '${address}'`

const file = (path: string, content: string) =>
  `cat > ${path} <<'LOR_FILE_END'\n${content}LOR_FILE_END\nchmod +x ${path}`

const SETUP_SCRIPT = `export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq at-spi2-core
curl -fsSL https://cua.ai/driver/install.sh -o /tmp/cua-install.sh
CUA_DRIVER_RS_VERSION=${CUA_DRIVER_VERSION} CUA_DRIVER_BIN_DIR=/usr/local/bin \\
  CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 CUA_DRIVER_NO_MODIFY_PATH=1 \\
  bash /tmp/cua-install.sh
cua-driver telemetry disable
${file("/usr/local/bin/lor-computer-up", COMPUTER_UP_SCRIPT)}
${file("/usr/local/bin/lor-cua", CUA_CALL_SCRIPT)}
${file(CHROME_COMMAND, CHROME_SCRIPT)}
# The dock's Chrome icon opens the same Chrome, so a person signs in where
# the agent works.
for f in /root/.config/xfce4/panel/launcher-*/*.desktop; do
  if grep -q google-chrome "$f" 2>/dev/null; then
    sed -i 's#^Exec=.*#Exec=${CHROME_COMMAND}#' "$f"
  fi
done
`

// 15 to 20 seconds on a new computer (measured 2026-12-03); apt's mirrors
// decide. Run as a file with
// `bash -e`, since errexit is off inside an `||` list.
export const COMPUTER_SETUP_COMMAND = `mkdir -p /var/log/lor
cat > /tmp/lor-setup.sh <<'LOR_SETUP_END'
${SETUP_SCRIPT}LOR_SETUP_END
bash -e /tmp/lor-setup.sh >/var/log/lor/setup.log 2>&1 || { tail -c 1500 /var/log/lor/setup.log; exit 1; }`

export const COMPUTER_UP_COMMAND = "/usr/local/bin/lor-computer-up"

// Before a stop: Orgo saves every block ever written, deleted files
// included, until the disk is trimmed, and a start then fetches them all
// (13 GB took 66 s to start untrimmed, 36 s trimmed, measured 2026-12-03).
export const COMPUTER_TRIM_COMMAND = "sync; /usr/sbin/fstrim / || true"

// A driver call with its JSON arguments, which may hold any characters.
export function cuaCallCommand(
  display: number,
  tool: string,
  args: Record<string, unknown>
): string {
  const json = Buffer.from(JSON.stringify(args), "utf8").toString("base64")
  return `printf %s '${json}' | base64 -d | /usr/local/bin/lor-cua ${display} ${tool}`
}
