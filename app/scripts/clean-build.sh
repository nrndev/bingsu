#!/bin/sh
# Clears the Rust build folder once it passes 20 GB. Cargo never deletes the copies a change to
# Cargo.toml or the toolchain leaves behind, so it only grows. Runs before every `npm run tauri`;
# `npm run clean` clears it whatever its size. Keeps sherpa-onnx's downloaded libraries.
cd "$(dirname "$0")/../src-tauri/target" 2>/dev/null || exit 0
gb=$(du -sg . | cut -f1)
[ "$1" = "--now" ] || [ "$gb" -ge 20 ] || exit 0
# The dev app keeps its binary open, and Cargo its lock while it builds: never clear under either.
if [ -n "$(lsof -t debug/bingsu debug/.cargo-lock release/.cargo-lock 2>/dev/null)" ]; then
  echo "The build folder is ${gb} GB. Quit the Bingsu dev app (or wait for the build), then run: npm run clean"
  exit 0
fi
echo "The build folder is ${gb} GB; clearing it (the next build starts from scratch, about a minute)."
find . -mindepth 1 -maxdepth 1 ! -name sherpa-onnx-prebuilt -exec rm -rf {} +
