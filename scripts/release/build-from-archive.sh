#!/usr/bin/env bash
# Builds the app from a fresh export of the committed files, in a private temporary folder, so
# nothing ignored in the working copy can reach the build. Signing and Apple approval happen
# only when the four APPLE_* variables are set in the environment (see release-mac.sh).
#
# usage: build-from-archive.sh <output-directory> <full-commit-sha>
#   BUNDLES   comma-separated Tauri bundles to build (default: app,dmg)
# The Tauri bundle folder is copied to <output-directory>/bundle.
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: build-from-archive.sh <output-directory> <full-commit-sha>" >&2; exit 64; }
output=$1
commit=$2
bundles=${BUNDLES:-app,dmg}

source_dir=$(cd "$(dirname "$0")/../.." && pwd)
build_root=$(mktemp -d "${TMPDIR:-/tmp}/spec-companion-release.XXXXXX")
case "$build_root" in
  */spec-companion-release.*) ;;
  *) echo "build-from-archive: unexpected build folder" >&2; exit 1 ;;
esac
cleanup() {
  rm -rf "$build_root"
}
trap cleanup EXIT

(cd "$source_dir" && bash scripts/release/export-commit.sh "$build_root" "$commit")
cd "$build_root"
# The version checks read the exported files, so they describe what is built.
node scripts/release/check-versions.mjs
pnpm install --frozen-lockfile
CARGO_TARGET_DIR="$build_root/target" pnpm tauri build --target aarch64-apple-darwin --bundles "$bundles"

mkdir -p "$output"
cp -R "$build_root/target/aarch64-apple-darwin/release/bundle" "$output/bundle"
