#!/bin/sh
# The release's install check, run inside a distro's container with the release files in /dist and
# this folder in /pkg: install Bingsu with install.sh, then fail if any library it needs is missing.
# It doesn't start Bingsu (no screen or sound here); a person still does that.
set -eu

# shellcheck source=/dev/null
id=$(. /etc/os-release && printf '%s' "$ID")
# Arch's container comes without a package database.
[ "$id" = arch ] && pacman -Syu --noconfirm >/dev/null

if [ "${BINGSU_FORMAT:-}" = appimage ]; then
  # What any desktop has and an AppImage leaves to the system: GTK, sound, and the graphics
  # drivers (Mesa's GL, EGL and GBM), which have to match the computer's GPU.
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libgtk-3-0t64 libasound2t64 libpulse0 \
    libgl1 libegl1 libgbm1 libdrm2 >/dev/null
fi

BINGSU_FROM=/dist sh /pkg/install.sh

if [ "${BINGSU_FORMAT:-}" = appimage ]; then
  [ -s "$HOME/.local/share/icons/bingsu.png" ] || { echo "install.sh didn't find the AppImage's icon." >&2; exit 1; }
  cd /tmp && "$HOME/.local/bin/bingsu" --appimage-extract >/dev/null
  bin=/tmp/squashfs-root/usr/bin/bingsu
  LD_LIBRARY_PATH=$(find /tmp/squashfs-root -name '*.so*' -exec dirname {} \; | sort -u | tr '\n' :)
  export LD_LIBRARY_PATH
else
  bin=/usr/bin/bingsu
  # The tray library is opened while running, so ldd can't see it: check the package brought it.
  ldconfig -p | grep -q 'libayatana-appindicator3\.so\.1' || { echo "The tray library didn't come with the package." >&2; exit 1; }
fi

missing=$(ldd "$bin" | grep 'not found' || true)
if [ -n "$missing" ]; then
  echo "Bingsu installed, but these libraries are missing:" >&2
  echo "$missing" >&2
  exit 1
fi
echo "Bingsu installed with every library it needs."
