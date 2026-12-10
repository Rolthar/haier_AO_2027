#!/usr/bin/env bash
# Provisions a Raspberry Pi 5 running Raspberry Pi OS Trixie (desktop, 32-bit or 64-bit) as the
# Precision station. Idempotent: safe to run again after a change. Run as root from this folder:
#
#   sudo ./provision.sh
#
# It installs packages and Node, creates the `haier` user and /data/precision, installs the udev
# rule, the station and game services and the kiosk, sets auto-login, no screen blanking, the
# saved portrait rotation (kanshi), clock-sync waiting and no Wi-Fi power saving. It does not
# deploy the app (see README.md). The station has no device token: it never calls the cloud.
set -euo pipefail

# Ask dpkg, not uname: a Pi 5 on the 32-bit system still runs a 64-bit kernel.
case "$(dpkg --print-architecture)" in
  arm64) NODE_VERSION="v24.22.3" NODE_ARCH="arm64" ;;
  # Node 24 has no 32-bit ARM download. 22 is the newest release line that does.
  armhf) NODE_VERSION="v22.23.5" NODE_ARCH="armv7l" ;;
  *) echo "Unsupported system: $(dpkg --print-architecture)" >&2; exit 1 ;;
esac
APP_USER="haier"
HERE="$(cd "$(dirname "$0")" && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo $0" >&2
  exit 1
fi

echo "== Packages"
apt-get update
# build-essential and python3 compile better-sqlite3 on 32-bit (install-release.sh). The 32-bit
# Node binary needs libatomic1. PipeWire is the audio server: Chromium plays the TV page's sound
# through pipewire-pulse, and a Pi 5 has no audio output but HDMI. The desktop image has it
# already; naming it here covers a Lite image.
apt-get install -y --no-install-recommends gpiod chromium curl kanshi wtype rsync sqlite3 xz-utils   build-essential python3 libatomic1 \
  pipewire pipewire-pulse pipewire-alsa wireplumber

echo "== Node ${NODE_VERSION}"
if [[ "$(/opt/node/bin/node --version 2>/dev/null || true)" != "${NODE_VERSION}" ]]; then
  tmp="$(mktemp -d)"
  curl -fsSL "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz" \
    -o "${tmp}/node.tar.xz"
  rm -rf /opt/node
  mkdir -p /opt/node
  tar -xJf "${tmp}/node.tar.xz" -C /opt/node --strip-components=1
  rm -rf "${tmp}"
fi
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
ln -sf /opt/node/bin/npx /usr/local/bin/npx
ln -sf /opt/node/bin/corepack /usr/local/bin/corepack
corepack enable --install-directory /usr/local/bin pnpm

echo "== User ${APP_USER}"
if ! id "${APP_USER}" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "Haier station" "${APP_USER}"
fi
usermod -aG gpio,dialout,video,render "${APP_USER}"
mkdir -p /data/precision /opt/precision/releases /etc/haier
chown -R "${APP_USER}:${APP_USER}" /data/precision /opt/precision
touch /etc/haier/precision.env /etc/haier/precision-game.env
chmod 600 /etc/haier/precision.env /etc/haier/precision-game.env

echo "== udev rule for /dev/plasma"
install -m 644 "${HERE}/99-plasma.rules" /etc/udev/rules.d/99-plasma.rules
udevadm control --reload-rules
# tty for the /dev/plasma link, usb for the autosuspend setting.
udevadm trigger --subsystem-match=tty
udevadm trigger --subsystem-match=usb

echo "== Station server and game services"
install -m 644 "${HERE}/precision-station.service" /etc/systemd/system/precision-station.service
install -m 644 "${HERE}/precision-game.service" /etc/systemd/system/precision-game.service
systemctl daemon-reload
systemctl enable precision-station.service precision-game.service

echo "== Clock sync"
# time-sync.target now waits for a real NTP sync. The station does not wait for it (it must run
# with no internet); it shows clockSynced: false on /health and the iPad until the sync.
systemctl enable systemd-timesyncd.service systemd-time-wait-sync.service

echo "== Kiosk (user service, started from the labwc autostart)"
home="$(getent passwd "${APP_USER}" | cut -d: -f6)"
install -d -o "${APP_USER}" -g "${APP_USER}" "${home}/.config/systemd/user" "${home}/.config/labwc"
install -m 644 -o "${APP_USER}" -g "${APP_USER}" "${HERE}/precision-kiosk.service" \
  "${home}/.config/systemd/user/precision-kiosk.service"
# The mouse pointer: labwc draws one until a mouse moves, whatever the page asks for. Super+H
# hides it (it comes back if a mouse is moved); the kiosk service presses that with wtype.
rc="${home}/.config/labwc/rc.xml"
# Raspberry Pi OS may already keep settings there (touch mapping): add to the file, never replace it.
[ -f "${rc}" ] || printf '<?xml version="1.0"?>\n<labwc_config>\n</labwc_config>\n' >"${rc}"
grep -q HideCursor "${rc}" || sed -i -E \
  's#</(openbox_config|labwc_config)>#  <keyboard><default /><keybind key="W-h"><action name="HideCursor" /></keybind></keyboard>\n</\1>#' \
  "${rc}"
chown "${APP_USER}:${APP_USER}" "${home}/.config/labwc/rc.xml"
cat >"${home}/.config/labwc/autostart" <<'EOF'
# Apply the saved display layout (portrait rotation) from ~/.config/kanshi/config.
kanshi &
# Precision kiosk: hand the Wayland session to systemd, then start the kiosk service.
systemctl --user import-environment WAYLAND_DISPLAY XDG_RUNTIME_DIR XDG_SESSION_TYPE
systemctl --user restart precision-kiosk.service &
EOF
# install -d leaves the parent folders it creates owned by root, and Chromium then cannot
# create its profile under ~/.config.
chown -R "${APP_USER}:${APP_USER}" "${home}/.config"
loginctl enable-linger "${APP_USER}"
# When re-provisioning, the user's systemd must reread the kiosk unit.
uid="$(id -u "${APP_USER}")"
if [[ -S "/run/user/${uid}/bus" ]]; then
  sudo -u "${APP_USER}" XDG_RUNTIME_DIR="/run/user/${uid}" systemctl --user daemon-reload
fi

echo "== Desktop auto-login, no blanking"
raspi-config nonint do_boot_behaviour B4
raspi-config nonint do_blanking 1
# Auto-login as the app user rather than the first user.
if [[ -f /etc/lightdm/lightdm.conf ]]; then
  sed -i "s/^#\?autologin-user=.*/autologin-user=${APP_USER}/" /etc/lightdm/lightdm.conf
fi

echo "== Wi-Fi power saving off"
mkdir -p /etc/NetworkManager/conf.d
cat >/etc/NetworkManager/conf.d/90-wifi-powersave-off.conf <<'EOF'
[connection]
wifi.powersave = 2
EOF

echo "== Volatile journal (spares the SD card)"
mkdir -p /etc/systemd/journald.conf.d
cat >/etc/systemd/journald.conf.d/90-volatile.conf <<'EOF'
[Journal]
Storage=volatile
RuntimeMaxUse=64M
EOF

echo "Done. Deploy the app (README.md), set /etc/haier/precision.env, then reboot."
