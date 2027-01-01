#!/usr/bin/env bash
# Builds the app inside an export of one commit (made by release-mac.sh in a private folder), so
# nothing ignored in the working copy can reach the build. Signing and Apple approval happen only
# when the four APPLE_* variables are set in the environment (see release-mac.sh).
#
# usage: build-in-stage.sh <exported-source-directory> <output-directory>
#   BUNDLES   comma-separated Tauri bundles to build (default: app,dmg)
# The Tauri bundle folder is copied to <output-directory>/bundle.
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: build-in-stage.sh <exported-source-directory> <output-directory>" >&2; exit 64; }
source_dir=$(cd "$1" && pwd)
output=$2
bundles=${BUNDLES:-app,dmg}

cd "$source_dir"
# The version checks read the exported files, so they describe what is built.
node scripts/release/check-versions.mjs
pnpm install --frozen-lockfile
CARGO_TARGET_DIR="$source_dir/target" pnpm tauri build --target aarch64-apple-darwin --bundles "$bundles"

mkdir -p "$output"
cp -R "$source_dir/target/aarch64-apple-darwin/release/bundle" "$output/bundle"
