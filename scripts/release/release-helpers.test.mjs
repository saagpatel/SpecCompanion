// The sample zip holds committed files only, and the disk image is always this version's.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const zipScript = fileURLToPath(new URL("./make-sample-zip.sh", import.meta.url));
const dmgScript = fileURLToPath(new URL("./select-dmg.sh", import.meta.url));

function tempDir() {
  return mkdtempSync(join(tmpdir(), "release-helpers-"));
}

test("an ignored file in the working copy is absent from the sample zip", () => {
  const repo = tempDir();
  try {
    const sample = join(repo, "fixtures/dogfood/py-unittest");
    mkdirSync(join(sample, "tests"), { recursive: true });
    writeFileSync(join(sample, "wordcount.py"), "def count_words(s):\n    return len(s.split())\n");
    writeFileSync(join(sample, "tests/test_wordcount.py"), "import unittest\n");
    writeFileSync(join(repo, ".gitignore"), ".env\n*.log\n");
    const git = (...args) =>
      spawnSync("git", [
        "-C",
        repo,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        ...args,
      ]);
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    writeFileSync(join(sample, ".env"), "SECRET=never-ship-this\n");
    writeFileSync(join(sample, "run.log"), "local log\n");

    const out = join(repo, "sample.zip");
    const made = spawnSync("bash", [zipScript, out], { cwd: repo, encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    const listing = spawnSync("unzip", ["-Z1", out], { encoding: "utf8" }).stdout;
    assert.match(listing, /^py-unittest\/wordcount\.py$/m);
    assert.match(listing, /^py-unittest\/tests\/test_wordcount\.py$/m);
    assert.doesNotMatch(listing, /\.env|run\.log/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a stale disk image from another version is never selected", () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, "Spec Companion_0.9.0_aarch64.dmg"), "old");
    const refused = spawnSync("bash", [dmgScript, dir, "1.0.0"], { encoding: "utf8" });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /no disk image named/);

    writeFileSync(join(dir, "Spec Companion_1.0.0_aarch64.dmg"), "new");
    const chosen = spawnSync("bash", [dmgScript, dir, "1.0.0"], { encoding: "utf8" });
    assert.equal(chosen.status, 0, chosen.stderr);
    assert.equal(chosen.stdout.trim(), join(dir, "Spec Companion_1.0.0_aarch64.dmg"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
