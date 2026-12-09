# An agent's own computer on Blaxel (reference/agent-computer.md): an Xfce
# desktop on TigerVNC, reached through websockify on 6080, with Chrome and the
# Cua driver installed ahead so a new computer only runs Lor's small setup
# (packages/lor/src/computer/setup.ts). Everything runs as root, as on Orgo,
# and /root is the computer's Blaxel volume. `bl push` from this directory
# (never the repo root: bl prints the .env it finds when parsing fails); the
# deployment names it in LOR_AGENT_COMPUTER_IMAGE.
ARG SANDBOX_VERSION=latest
FROM ghcr.io/blaxel-ai/sandbox:${SANDBOX_VERSION} AS sandbox-api

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
    xfce4 xfce4-terminal dbus-x11 at-spi2-core \
    tigervnc-standalone-server tigervnc-tools websockify \
    feh imagemagick x11-utils xdotool \
    curl ca-certificates gnupg python3 procps sudo less nano unzip \
    fonts-dejavu fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
    elementary-xfce-icon-theme greybird-gtk-theme \
    && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub \
      | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
    && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
      > /etc/apt/sources.list.d/google-chrome.list \
    && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
    && (apt-get purge -y xfce4-screensaver light-locker || true) \
    && rm -rf /var/lib/apt/lists/*

# Pinned with CUA_DRIVER_VERSION in setup.ts, which skips the install when
# this marker matches. The installer keeps the binary in /root/.cua-driver,
# which the computer's volume hides, so the binary itself goes to /usr/local.
ARG CUA_DRIVER_VERSION=0.73.0
RUN curl -fsSL https://cua.ai/driver/install.sh -o /tmp/cua-install.sh \
    && CUA_DRIVER_RS_VERSION=${CUA_DRIVER_VERSION} CUA_DRIVER_BIN_DIR=/usr/local/bin \
      CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 CUA_DRIVER_NO_MODIFY_PATH=1 \
      bash /tmp/cua-install.sh \
    && cp --remove-destination "$(readlink -f /usr/local/bin/cua-driver)" /usr/local/bin/cua-driver \
    && rm -rf /root/.cua-driver \
    && mkdir -p /usr/local/lib/lor \
    && echo ${CUA_DRIVER_VERSION} > /usr/local/lib/lor/cua-driver-version \
    && rm -f /tmp/cua-install.sh

# The sandbox runtime has no system bus; a stand-in stops apps from failing
# to connect (as in Blaxel's own desktop image).
RUN mkdir -p /var/run/dbus && touch /var/run/dbus/system_bus_socket \
    && chmod 666 /var/run/dbus/system_bus_socket

# Every way a person opens the browser (the dock's icon, the menu) goes to
# Lor's one Chrome (lor-chrome, written by the setup): Chrome started bare
# refuses to run as root.
COPY lor-chrome.desktop /usr/share/xfce4/helpers/lor-chrome.desktop
RUN printf 'WebBrowser=lor-chrome\n' > /etc/xdg/xfce4/helpers.rc \
    && sed -i 's#^Exec=/usr/bin/google-chrome-stable#Exec=/usr/local/bin/lor-chrome#' \
      /usr/share/applications/google-chrome.desktop

COPY --from=sandbox-api /sandbox-api /usr/local/bin/sandbox-api
COPY lor-desktop lor-screen entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/lor-desktop /usr/local/bin/lor-screen /usr/local/bin/entrypoint.sh

EXPOSE 8080 6080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
