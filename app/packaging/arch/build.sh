#!/bin/bash
# Builds Bingsu's Arch package inside an archlinux container, as root:
#   build.sh <Bingsu-linux-amd64.deb> <version> <output .pkg.tar.zst>
# makepkg won't run as root, so it runs as a throwaway user.
set -euo pipefail
deb=$(realpath "$1") version=$2 out=$(realpath -m "$3")

pacman -Syu --noconfirm --needed base-devel >/dev/null
useradd -m builder
work=$(mktemp -d)
cp "$(dirname "$0")/PKGBUILD" "$deb" "$work/"
chown -R builder "$work"
(cd "$work" && su builder -c "BINGSU_VERSION=$version makepkg --nodeps --noconfirm")
cp "$work"/bingsu-"$version"-1-x86_64.pkg.tar.zst "$out"
ls -l "$out"
