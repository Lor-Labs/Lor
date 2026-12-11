# An agent's own computer on Blaxel (reference/agent-computer.md): an Xfce
# desktop on TigerVNC, reached through websockify on 6080, with Chrome and the
# Cua driver installed ahead so a new computer only runs Lor's small setup
# (packages/lor/src/computer/setup.ts). Everything runs as root, as on Orgo,
# and /root is the computer's Blaxel volume. `bl push` from this directory
# (never the repo root: bl prints the .env it finds when parsing fails); the
# deployment names it in LOR_AGENT_COMPUTER_IMAGE.
ARG SANDBOX_VERSION=latest
FROM ghcr.io/blaxel-ai/sandbox:${SANDBOX_VERSION} AS sandbox-api

# Canonical's own copy on ECR Public: Docker Hub rate-limits Blaxel's
# builders (429 on ubuntu:24.04, 2026-12-11).
FROM public.ecr.aws/ubuntu/ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
    xfce4 xfce4-terminal dbus-x11 at-spi2-core \
    tigervnc-standalone-server tigervnc-tools websockify \
    feh imagemagick x11-utils xdotool \
    curl ca-certificates gnupg python3 procps sudo less nano unzip \
    fonts-dejavu fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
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

# The desktop's look (Jacob, 2026-12-09: clean, like a Mac, not stock
# Linux): a see-through bar on top with Lor's mark, a dock (Plank), round
# window buttons, elementary's icons and Inter. All of it system defaults:
# a computer's own settings are in /root, its volume, which starts empty.
# librsvg2-common is what draws SVG icons; without it they are blank.
COPY desktop/ /usr/local/share/lor/desktop/
RUN apt-get update && apt-get install -y --no-install-recommends \
      plank xfce4-whiskermenu-plugin mousepad elementary-icon-theme \
      orchis-gtk-theme fonts-inter librsvg2-common \
      dconf-cli dconf-gsettings-backend \
    && rm -rf /var/lib/apt/lists/* \
    && find /usr/share/themes -maxdepth 1 -name 'Orchis-*' \
      ! -name Orchis-Light ! -name Orchis-Dark -exec rm -rf {} + \
    && cd /usr/local/share/lor/desktop \
    && bash window-buttons.sh \
    && install -D -m644 lor-menu.svg /usr/share/icons/hicolor/scalable/apps/lor-menu.svg \
    && (gtk-update-icon-cache -f /usr/share/icons/hicolor || true) \
    && install -D -m644 dock.theme /usr/share/plank/themes/Lor/dock.theme \
    && install -m644 lor-files.desktop lor-terminal.desktop lor-editor.desktop \
      lor-settings.desktop /usr/share/applications/ \
    # The dock matches a window to its icon through bamf's index: built again
    # with Lor's entries, and without Chrome's second entry, which a running
    # Chrome matched instead of the one in the dock.
    && rm -f /usr/share/applications/com.google.Chrome.desktop \
    && sh /var/lib/dpkg/info/bamfdaemon.postinst triggered \
    && install -D -m644 plank.desktop /etc/xdg/autostart/plank.desktop \
    && install -m644 panel.xml /etc/xdg/xfce4/panel/default.xml \
    && install -m644 xfwm4.xml xfce4-desktop.xml \
      /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/ \
    && sed -i \
      -e 's#\("ThemeName" type="string" value="\)[^"]*#\1Orchis-Light#' \
      -e 's#\("IconThemeName" type="string" value="\)[^"]*#\1elementary#' \
      -e 's#\("CursorThemeName" type="string" value="\)[^"]*#\1elementary#' \
      -e 's#\("FontName" type="string" value="\)[^"]*#\1Inter 10#' \
      -e 's#\("Antialias" type="int" value="\)[^"]*#\11#' \
      -e 's#\("HintStyle" type="string" value="\)[^"]*#\1hintslight#' \
      /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml \
    && mkdir -p /etc/dconf/profile /etc/dconf/db/local.d \
    && printf 'user-db:user\nsystem-db:local\n' > /etc/dconf/profile/user \
    && cp dock.dconf /etc/dconf/db/local.d/00-lor-dock \
    && dconf update

COPY --from=sandbox-api /sandbox-api /usr/local/bin/sandbox-api
COPY lor-desktop lor-screen entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/lor-desktop /usr/local/bin/lor-screen /usr/local/bin/entrypoint.sh

EXPOSE 8080 6080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
