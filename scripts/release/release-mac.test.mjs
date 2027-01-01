// The release script must stop before building when the tree is dirty or the Apple settings are missing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../release-mac.sh", import.meta.url));
const onAppleSilicon = process.platform === "darwin" && process.arch === "arm64";

function run(repo, env = {}) {
  const git = (...args) =>
    spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return {
    git,
    result: spawnSync("bash", [join(repo, "scripts/release-mac.sh")], {
      env: { PATH: process.env.PATH, HOME: repo, ...env },
      encoding: "utf8",
    }),
  };
}

function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "release-mac-"));
  mkdirSync(join(repo, "scripts"));
  copyFileSync(script, join(repo, "scripts/release-mac.sh"));
  return repo;
}

test("a dirty tree stops the release", { skip: !onAppleSilicon }, () => {
  const repo = makeRepo();
  try {
    run(repo);
    writeFileSync(join(repo, "stray.txt"), "not committed");
    const result = spawnSync("bash", [join(repo, "scripts/release-mac.sh")], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /uncommitted changes/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test(
  "missing Apple settings stop the release and no value is printed",
  { skip: !onAppleSilicon },
  () => {
    const repo = makeRepo();
    try {
      const { result } = run(repo, { APPLE_SIGNING_IDENTITY: "secret-identity-value" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /APPLE_API_ISSUER is not set/);
      assert.ok(!result.stdout.includes("secret-identity-value"));
      assert.ok(!result.stderr.includes("secret-identity-value"));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  },
);

test("a failing git status stops the release", { skip: !onAppleSilicon }, () => {
  const repo = makeRepo();
  try {
    run(repo);
    writeFileSync(join(repo, ".git/index"), "not an index");
    const result = spawnSync("bash", [join(repo, "scripts/release-mac.sh")], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /git status failed/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
