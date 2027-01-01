#!/usr/bin/env bash
# Writes the sample project zip from the committed files only, so an ignored file in the working
# copy (a .env, a key, a log) can never end up in a public download.
# usage: make-sample-zip.sh <output.zip>   (run inside the repository; uses HEAD)
set -euo pipefail

[[ $# -eq 1 ]] || { echo "usage: make-sample-zip.sh <output.zip>" >&2; exit 64; }
cd "$(git rev-parse --show-toplevel)"
git archive --format=zip --prefix=py-unittest/ -o "$1" HEAD:fixtures/dogfood/py-unittest
