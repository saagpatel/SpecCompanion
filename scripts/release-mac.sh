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
# It builds from a fresh export of the committed files in a private temporary folder, so neither
# an ignored file in this checkout nor anything left by an earlier build can reach the app.
# Output goes to src-tauri/target/release-artifacts/: the disk image, its checksum and the sample.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

fail() {
  echo "release-mac: $*" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || fail "this builds for Apple silicon and must run on an Apple silicon Mac"

status_output=$(git status --porcelain --untracked-files=all) || fail "git status failed, so the tree cannot be checked"
if [[ -n "$status_output" ]]; then
  fail "there are uncommitted changes. Commit or remove them so the download matches a commit."
fi

for name in APPLE_SIGNING_IDENTITY APPLE_API_ISSUER APPLE_API_KEY APPLE_API_KEY_PATH; do
  [[ -n "${!name:-}" ]] || fail "$name is not set"
done
[[ -f "$APPLE_API_KEY_PATH" ]] || fail "APPLE_API_KEY_PATH does not point to a file"

# Resolve the commit once. Every step below gets this full sha and none reads HEAD or the
# working tree again, so the signed app, the sample and the printed source name the same commit.
commit=$(git rev-parse --verify "HEAD^{commit}") || fail "cannot resolve HEAD"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "unexpected commit id"
version=$(git show "$commit:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')
echo "Building Spec Companion $version from $commit"

# Emptied first, then built from the committed files only.
rm -rf src-tauri/target/release-build
bash scripts/release/build-from-archive.sh "$root/src-tauri/target/release-build" "$commit"

dmg=$(bash scripts/release/select-dmg.sh "$root/src-tauri/target/release-build/bundle/dmg" "$version")

# Check the app inside the disk image that will be published, not a separate copy of it.
mount_point=$(mktemp -d)
cleanup() {
  hdiutil detach "$mount_point" -quiet 2>/dev/null || true
  rmdir "$mount_point" 2>/dev/null || true
}
trap cleanup EXIT
hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount_point" -quiet
app="$mount_point/Spec Companion.app"
[[ -d "$app" ]] || fail "the disk image does not hold Spec Companion.app"
built_version=$(defaults read "$app/Contents/Info" CFBundleShortVersionString)
[[ "$built_version" == "$version" ]] || fail "the app says version $built_version, the commit says $version"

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

# The sample is a tiny Python project made from committed files only.
bash scripts/release/make-sample-zip.sh "$out/spec-companion-sample.zip" "$commit"

echo
echo "Done. Version $version, commit $commit:"
ls -l "$out"
cat "$out/$(basename "$dmg").sha256"
echo
echo "To tag exactly this commit (a step for you, not run here):"
echo "  git tag -a v$version $commit -m \"Spec Companion $version\""
