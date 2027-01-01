#!/usr/bin/env bash
# Builds the signed, Apple-approved Mac download and checks it.
#
# Run it by hand in a terminal on the Mac that holds the signing certificate, from a clean
# checkout of the commit to release. It signs and sends the build to Apple through Tauri, which
# reads these four variables (the script never prints them, and none is stored in this repo):
#   APPLE_SIGNING_IDENTITY  the name of a "Developer ID Application" certificate in the keychain
#   APPLE_API_ISSUER        the App Store Connect issuer id
#   APPLE_API_KEY           the App Store Connect key id
#   APPLE_API_KEY_PATH      the path to that key's .p8 file
#
# Output goes to src-tauri/target/release-artifacts/: the disk image, its checksum and the sample.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

fail() {
  echo "release-mac: $*" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || fail "this builds for Apple silicon and must run on an Apple silicon Mac"

if [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
  fail "there are uncommitted changes. Commit or remove them so the download matches a commit."
fi

for name in APPLE_SIGNING_IDENTITY APPLE_API_ISSUER APPLE_API_KEY APPLE_API_KEY_PATH; do
  [[ -n "${!name:-}" ]] || fail "$name is not set"
done
[[ -f "$APPLE_API_KEY_PATH" ]] || fail "APPLE_API_KEY_PATH does not point to a file"

node scripts/release/check-versions.mjs
version=$(node -p 'require("./package.json").version')
commit=$(git rev-parse --short HEAD)
echo "Building Spec Companion $version from $commit"

pnpm install --frozen-lockfile
pnpm tauri build --target aarch64-apple-darwin --bundles app,dmg

bundle="src-tauri/target/aarch64-apple-darwin/release/bundle"
app="$bundle/macos/Spec Companion.app"
dmg=$(find "$bundle/dmg" -name '*.dmg' -type f | head -n 1)
[[ -d "$app" ]] || fail "the app was not built"
[[ -n "$dmg" ]] || fail "the disk image was not built"

echo "Checking the signature"
codesign --verify --deep --strict --verbose=2 "$app"
echo "Asking Gatekeeper"
spctl -a -vv "$app"
echo "Checking Apple's approval ticket"
xcrun stapler validate "$app"

rm -rf src-tauri/target/release-artifacts
mkdir -p src-tauri/target/release-artifacts
out="$root/src-tauri/target/release-artifacts"
cp "$dmg" "$out/"
(cd "$out" && shasum -a 256 "$(basename "$dmg")" > "$(basename "$dmg").sha256")

# The sample is a tiny Python project. It needs only python3 and its built-in unittest.
(cd fixtures/dogfood && find py-unittest -type f ! -name '*.pyc' ! -path '*/__pycache__/*' | LC_ALL=C sort | zip -q -X "$out/spec-companion-sample.zip" -@)

echo
echo "Done. Version $version, commit $commit:"
ls -l "$out"
cat "$out/$(basename "$dmg").sha256"
