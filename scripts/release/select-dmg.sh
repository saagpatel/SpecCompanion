#!/usr/bin/env bash
# Prints the path of this version's Apple silicon disk image in a directory, and refuses when it
# is missing. An image left by an earlier build (another version) is never picked up.
# usage: select-dmg.sh <dmg-directory> <version>
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: select-dmg.sh <dmg-directory> <version>" >&2; exit 64; }
image="$1/Spec Companion_$2_aarch64.dmg"
if [[ ! -f "$image" ]]; then
  echo "select-dmg: no disk image named 'Spec Companion_$2_aarch64.dmg' in $1" >&2
  exit 1
fi
printf '%s\n' "$image"
