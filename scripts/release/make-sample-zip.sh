#!/usr/bin/env bash
# Writes the sample project zip from an export of the release commit (made by release-mac.sh),
# so no ignored local file can be in it.
# usage: make-sample-zip.sh <exported-source-directory> <output.zip>
set -euo pipefail

[[ $# -eq 2 ]] || { echo "usage: make-sample-zip.sh <exported-source-directory> <output.zip>" >&2; exit 64; }
source_dir=$(cd "$1" && pwd)
output=$2
[[ -d "$source_dir/fixtures/dogfood/py-unittest" ]] || { echo "make-sample-zip: no sample in $source_dir" >&2; exit 1; }

cd "$source_dir/fixtures/dogfood"
find py-unittest -type f | LC_ALL=C sort | zip -q -X "$output" -@
