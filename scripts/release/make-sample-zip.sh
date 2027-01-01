#!/usr/bin/env bash
# Writes the sample project zip from the committed files only, so an ignored file in the working
# copy (a .env, a key, a log) can never end up in a public download.
# usage: make-sample-zip.sh <output.zip> <full-commit-sha>   (run inside the repository)
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: make-sample-zip.sh <output.zip> <full-commit-sha>" >&2; exit 64; }
[[ "$2" =~ ^[0-9a-f]{40}$ ]] || { echo "make-sample-zip: the commit must be a full 40-character sha" >&2; exit 64; }
cd "$(git rev-parse --show-toplevel)"
git archive --format=zip --prefix=py-unittest/ -o "$1" "$2:fixtures/dogfood/py-unittest"
