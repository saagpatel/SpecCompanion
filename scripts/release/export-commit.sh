#!/usr/bin/env bash
# Writes the committed files of HEAD into an empty folder. Ignored and untracked files in the
# working copy (a .env, a key, public/debug.log) are never part of it.
# usage: export-commit.sh <empty-directory>   (run inside the repository)
set -euo pipefail

[[ $# -eq 1 ]] || { echo "usage: export-commit.sh <empty-directory>" >&2; exit 64; }
destination=$1
[[ -d "$destination" ]] || { echo "export-commit: $destination is not a directory" >&2; exit 1; }
[[ -z "$(ls -A "$destination")" ]] || { echo "export-commit: $destination is not empty" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel)"
git archive --format=tar HEAD | tar -x -C "$destination"
