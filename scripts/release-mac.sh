#!/usr/bin/env bash
# Builds the signed, Apple-approved Mac download and checks it.
#
# Run it by hand in a terminal on the Mac that holds the signing certificate, from a clean
# checkout of the commit to release. It signs and sends the build to Apple through Tauri, which
# reads these four variables (the script never prints them, and none is stored in this repo):
#   APPLE_SIGNING_IDENTITY  the name of a "Developer ID Application" certificate in the keychain
#   APPLE_API_ISSUER        the App Store Connect issuer id
#   APPLE_API_KEY           the App Store Connect key id
#   APPLE_API_KEY_PATH      the path to that key's .p8 file (made absolute here)
#
# It pins the commit once, exports that commit into a private folder and runs every helper from
# that export, so nothing in this checkout (switched branches, ignored files, edited helpers) can
# change what is built. One lock keeps two releases from running at once, and the disk image
# stays in this run's private folder until its checksum is made.
# Output goes to src-tauri/target/release-artifacts/: the disk image, its checksum and the sample.
set -euo pipefail

fail() {
  echo "release-mac: $*" >&2
  exit 1
}

# The key path is resolved before any change of folder, because the build runs elsewhere.
if [[ -n "${APPLE_API_KEY_PATH:-}" ]]; then
  [[ -f "$APPLE_API_KEY_PATH" ]] || fail "APPLE_API_KEY_PATH does not point to a file"
  key_directory=$(cd "$(dirname "$APPLE_API_KEY_PATH")" && pwd -P)
  export APPLE_API_KEY_PATH="$key_directory/$(basename "$APPLE_API_KEY_PATH")"
fi

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || fail "this builds for Apple silicon and must run on an Apple silicon Mac"

status_output=$(git status --porcelain --untracked-files=all) || fail "git status failed, so the tree cannot be checked"
if [[ -n "$status_output" ]]; then
  fail "there are uncommitted changes. Commit or remove them so the download matches a commit."
fi

for name in APPLE_SIGNING_IDENTITY APPLE_API_ISSUER APPLE_API_KEY APPLE_API_KEY_PATH; do
  [[ -n "${!name:-}" ]] || fail "$name is not set"
done
[[ -f "$APPLE_API_KEY_PATH" ]] || fail "APPLE_API_KEY_PATH does not point to a file"

# One release at a time. mkdir is atomic, so it is the lock.
mkdir -p "$root/src-tauri/target"
lock="$root/src-tauri/target/release.lock"
mkdir "$lock" 2>/dev/null || fail "another release run is in progress. If none is, remove $lock and try again."

stage=""
mount_point=""
keep_stage=""
cleanup() {
  if [[ -n "$mount_point" ]]; then
    hdiutil detach "$mount_point" -quiet 2>/dev/null || true
  fi
  if [[ -n "$stage" && -z "$keep_stage" ]]; then
    case "$stage" in
      */spec-companion-release.*) rm -rf "$stage" ;;
    esac
  fi
  rmdir "$lock" 2>/dev/null || true
}
trap cleanup EXIT

# Pin the commit, then read nothing else from this checkout.
commit=$(git rev-parse --verify "HEAD^{commit}") || fail "cannot resolve HEAD"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "unexpected commit id"
stage=$(mktemp -d "${TMPDIR:-/tmp}/spec-companion-release.XXXXXX")
mkdir "$stage/src" "$stage/out"
git archive --format=tar "$commit" | tar -x -C "$stage/src"
release_tools="$stage/src/scripts/release"

version=$(node -p 'require(process.argv[1]).version' "$stage/src/package.json")
echo "Building Spec Companion $version from $commit"

bash "$release_tools/build-in-stage.sh" "$stage/src" "$stage/build"
dmg=$(bash "$release_tools/select-dmg.sh" "$stage/build/bundle/dmg" "$version")

# Check the app inside the disk image that will be published, not a separate copy of it.
mount_point=$(mktemp -d "${TMPDIR:-/tmp}/spec-companion-mount.XXXXXX")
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

# The image is copied into this run's private folder and its checksum made there.
image_name=$(basename "$dmg")
cp "$dmg" "$stage/out/$image_name"
(cd "$stage/out" && shasum -a 256 "$image_name" > "$image_name.sha256")
bash "$release_tools/make-sample-zip.sh" "$stage/src" "$stage/out/spec-companion-sample.zip"

# Publish into a new folder named by version and short commit. Nothing earlier is replaced or
# deleted: an existing folder stops the run. The staging copy stays until the copy's checksum is
# right, and stays for good if the copy fails.
short_commit=${commit:0:8}
published="$root/src-tauri/target/release-artifacts/$version-$short_commit"
mkdir -p "$root/src-tauri/target/release-artifacts"
mkdir "$published" 2>/dev/null || fail "$published already exists. Nothing was replaced; move it aside if you mean to build again."
keep_stage=1
if ! cp "$stage/out/"* "$published/" || ! (cd "$published" && shasum -a 256 -c "$image_name.sha256" >/dev/null && [[ -s spec-companion-sample.zip ]]); then
  fail "copying the release failed. The partial folder $published and the verified copy in $stage are left as they are."
fi
keep_stage=""

echo
echo "Done. Version $version, commit $commit:"
ls -l "$published"
cat "$published/$image_name.sha256"
echo
echo "To tag exactly this commit (a step for you, not run here):"
echo "  git tag -a v$version $commit -m \"Spec Companion $version\""
