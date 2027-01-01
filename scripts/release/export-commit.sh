#!/usr/bin/env bash
# Writes the committed files of one named commit into an empty folder. Ignored and untracked files in the
# working copy (a .env, a key, public/debug.log) are never part of it.
# usage: export-commit.sh <empty-directory> <full-commit-sha>   (run inside the repository)
# It never reads HEAD, so a checkout that moves meanwhile changes nothing.
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: export-commit.sh <empty-directory> <full-commit-sha>" >&2; exit 64; }
destination=$1
commit=$2
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "export-commit: the commit must be a full 40-character sha" >&2; exit 64; }
[[ -d "$destination" ]] || { echo "export-commit: $destination is not a directory" >&2; exit 1; }
[[ -z "$(ls -A "$destination")" ]] || { echo "export-commit: $destination is not empty" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel)"
git archive --format=tar "$commit" | tar -x -C "$destination"
