#!/usr/bin/env bash
# Checks the saved score twice: Living Spec itself must be able to read it, then it must match
# the fresh score field by field (see compare-saved-score.rb).
set -eu

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "usage: check-saved-score.sh <repo-root> <fresh status.json> [cargo]" >&2
  exit 64
fi
repo_root=$1
fresh=$2
cargo_bin=${3:-cargo}
saved_dir="$repo_root/living-spec/living-spec"

# The crate's own reader is the status contract. Rendering loads the spec, the annotations and
# the saved status with it, and fails on a malformed or incomplete score.
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT HUP INT TERM
for file in spec.md annotations.json status.json; do
  cp "$saved_dir/$file" "$scratch/$file"
done
if ! (cd "$repo_root" && "$cargo_bin" run --locked --manifest-path living-spec/Cargo.toml -- render "$scratch" --out "$scratch/spec.html") > "$scratch/render.log" 2>&1; then
  echo 'Living Spec cannot read the saved score in living-spec/living-spec/status.json:' >&2
  cat "$scratch/render.log" >&2
  echo 'Run `make living-spec-refresh` and commit the result.' >&2
  exit 1
fi

ruby "$repo_root/living-spec/scripts/compare-saved-score.rb" "$saved_dir/status.json" "$fresh"
