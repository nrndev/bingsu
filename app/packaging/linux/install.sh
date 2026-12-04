#!/bin/sh
# Installs Bingsu on Linux:
#   curl -fsSL https://github.com/nrndev/bingsu/releases/latest/download/install.sh | sh
#
# It picks the .deb, .rpm or Arch package for this distro and chip, checks its SHA-256 against the
# release's SHA256SUMS.txt, and installs it with apt, dnf, zypper or pacman, which ask for your
# password. Other distros get the AppImage in ~/.local/bin, with a menu entry. Run it again to update.
#
# BINGSU_FORMAT=appimage installs the AppImage on any distro. BINGSU_FROM=<folder> installs from
# downloaded files instead (the release's install check uses it).
set -eu

TAG=latest # the release workflow writes the release's tag here
REPO=https://github.com/nrndev/bingsu/releases
if [ "$TAG" = latest ]; then BASE=$REPO/latest/download; else BASE=$REPO/download/$TAG; fi

say() { printf '%s\n' "$*"; }
die() { printf 'Bingsu: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

[ "$(uname -s)" = Linux ] || die "this installer is for Linux. Mac and Windows downloads: $REPO/latest"

case "$(uname -m)" in
  x86_64 | amd64) CHIP=x86_64 DEBCHIP=amd64 ;;
  aarch64 | arm64) CHIP=aarch64 DEBCHIP=arm64 ;;
  *) die "Bingsu is built for x86_64 and ARM64 computers; this one is $(uname -m)." ;;
esac

# Bingsu needs glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 36). musl distros like Alpine have none.
glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | cut -d' ' -f2) || true
[ -n "$glibc" ] || die "Bingsu needs a distro with glibc 2.35 or later, like Ubuntu 22.04, Debian 12 or Fedora 36."
major=${glibc%%.*} minor=${glibc#*.}
minor=${minor%%.*}
if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 35 ]; }; then
  die "Bingsu needs glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 36 or newer). This system has $glibc."
fi

# Which package: from /etc/os-release, and the package manager that's really there.
# shellcheck source=/dev/null
ids=$(. /etc/os-release 2>/dev/null && printf ' %s %s ' "${ID:-}" "${ID_LIKE:-}") || ids=
format=appimage
case "$ids" in
  *" debian "* | *" ubuntu "*) has apt-get && format=deb ;;
  *" fedora "* | *" rhel "* | *" centos "*) has dnf && format=dnf ;;
  *" suse "* | *" opensuse "*) has zypper && format=zypper ;;
  *" arch "*) [ "$CHIP" = x86_64 ] && has pacman && format=pacman ;;
esac
[ "${BINGSU_FORMAT:-}" = appimage ] && format=appimage

case "$format" in
  deb) file=Bingsu-linux-$DEBCHIP.deb ;;
  dnf | zypper) file=Bingsu-linux-$CHIP.rpm ;;
  pacman) file=Bingsu-linux-x86_64.pkg.tar.zst ;;
  appimage) file=Bingsu-linux-$CHIP.AppImage ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
chmod 755 "$tmp" # apt reads the package as its own user

fetch() {
  if [ -n "${BINGSU_FROM:-}" ]; then cp "$BINGSU_FROM/$1" "$tmp/$1"
  elif has curl; then curl -fL --progress-bar -o "$tmp/$1" "$BASE/$1"
  elif has wget; then wget -q --show-progress -O "$tmp/$1" "$BASE/$1"
  else die "needs curl or wget to download."; fi
}

say "Downloading $file…"
fetch SHA256SUMS.txt || die "couldn't download the checksums from $BASE."
fetch "$file" || die "couldn't download $file from $BASE."
grep "  $file\$" "$tmp/SHA256SUMS.txt" >"$tmp/sum" || die "$file isn't in the release's SHA256SUMS.txt."
(cd "$tmp" && sha256sum -c --quiet sum) || die "$file doesn't match its SHA-256. Nothing was installed."
chmod 644 "$tmp/$file"

if [ "$format" = appimage ]; then
  bin=$HOME/.local/bin
  apps=${XDG_DATA_HOME:-$HOME/.local/share}/applications
  icons=${XDG_DATA_HOME:-$HOME/.local/share}/icons
  mkdir -p "$bin" "$apps" "$icons"
  install -m 755 "$tmp/$file" "$bin/bingsu"
  # The AppImage's icons: the one at its root is only a link into usr/share/icons, so take the biggest there.
  (cd "$tmp" && "$bin/bingsu" --appimage-extract 'usr/share/icons/*' >/dev/null 2>&1) || true
  icon=$(find "$tmp/squashfs-root/usr/share/icons" -name '*.png' -exec ls -S {} + 2>/dev/null | head -n1) || true
  [ -n "$icon" ] && cp "$icon" "$icons/bingsu.png"
  cat >"$apps/bingsu.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Bingsu
Comment=Voice typing, notes and meetings that stay on your computer
Exec=$bin/bingsu
Icon=$icons/bingsu.png
Categories=Utility;AudioVideo;
Terminal=false
EOF
  say "Bingsu is installed in $bin/bingsu, and it's in your apps menu."
  say "To remove it: rm $bin/bingsu $apps/bingsu.desktop $icons/bingsu.png"
  exit 0
fi

if [ "$(id -u)" -eq 0 ]; then sudo=
elif has sudo; then sudo=sudo
else die "installing $file needs sudo. Install sudo, or run this as root."; fi

say "Installing $file with $format. It may ask for your password."
case "$format" in
  deb)
    $sudo apt-get update -qq
    $sudo apt-get install -y "$tmp/$file"
    remove="sudo apt remove bingsu" ;;
  dnf)
    $sudo dnf install -y "$tmp/$file"
    remove="sudo dnf remove bingsu" ;;
  zypper)
    $sudo zypper --non-interactive install --allow-unsigned-rpm "$tmp/$file"
    remove="sudo zypper remove bingsu" ;;
  pacman)
    # No -Sy here: Arch syncs and upgrades together. If a library 404s, run sudo pacman -Syu first.
    $sudo pacman -U --noconfirm --needed "$tmp/$file"
    remove="sudo pacman -R bingsu" ;;
esac

say "Bingsu is installed. Open it from your apps menu."
say "To update, run this command again. To remove it: $remove"
