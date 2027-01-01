// The sample zip holds committed files only, and the disk image is always this version's.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const zipScript = fileURLToPath(new URL("./make-sample-zip.sh", import.meta.url));
const exportScript = fileURLToPath(new URL("./export-commit.sh", import.meta.url));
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
    const sha = git("rev-parse", "HEAD").stdout.toString().trim();
    const made = spawnSync("bash", [zipScript, out, sha], { cwd: repo, encoding: "utf8" });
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

test("ignored files in the working copy are not in the exported build folder", () => {
  const repo = tempDir();
  const out = tempDir();
  try {
    mkdirSync(join(repo, "public"));
    writeFileSync(join(repo, "public/logo.svg"), "<svg/>");
    writeFileSync(join(repo, ".gitignore"), "*.log\n*.p8\n");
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
    writeFileSync(join(repo, "public/debug.log"), "local log");
    writeFileSync(join(repo, "public/signing.p8"), "key");
    writeFileSync(join(repo, "untracked.txt"), "not committed");

    const sha = git("rev-parse", "HEAD").stdout.toString().trim();
    const made = spawnSync("bash", [exportScript, out, sha], { cwd: repo, encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    const listing = spawnSync("find", [out, "-type", "f"], { encoding: "utf8" }).stdout;
    assert.match(listing, /public\/logo\.svg/);
    assert.doesNotMatch(listing, /debug\.log|signing\.p8|untracked\.txt/);

    const again = spawnSync("bash", [exportScript, out, sha], { cwd: repo, encoding: "utf8" });
    assert.equal(again.status, 1);
    assert.match(again.stderr, /not empty/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("both exports keep the pinned commit when HEAD moves between them", () => {
  const repo = tempDir();
  const first = tempDir();
  const second = tempDir();
  try {
    const git = (...args) =>
      spawnSync(
        "git",
        ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        {
          encoding: "utf8",
        },
      );
    const sample = join(repo, "fixtures/dogfood/py-unittest");
    mkdirSync(sample, { recursive: true });
    writeFileSync(join(sample, "wordcount.py"), "VERSION = 'pinned'\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "pinned");
    const pinned = git("rev-parse", "HEAD").stdout.trim();

    const one = spawnSync("bash", [exportScript, first, pinned], { cwd: repo, encoding: "utf8" });
    assert.equal(one.status, 0, one.stderr);

    // The checkout moves on before the second export and the sample zip.
    writeFileSync(join(sample, "wordcount.py"), "VERSION = 'moved'\n");
    git("commit", "-q", "-am", "moved");
    assert.notEqual(git("rev-parse", "HEAD").stdout.trim(), pinned);

    const two = spawnSync("bash", [exportScript, second, pinned], { cwd: repo, encoding: "utf8" });
    assert.equal(two.status, 0, two.stderr);
    const zip = join(second, "sample.zip");
    const made = spawnSync("bash", [zipScript, zip, pinned], { cwd: repo, encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);

    const cat = (dir) =>
      readFileSync(join(dir, "fixtures/dogfood/py-unittest/wordcount.py"), "utf8");
    assert.equal(cat(first), "VERSION = 'pinned'\n");
    assert.equal(cat(second), "VERSION = 'pinned'\n");
    const zipped = spawnSync("unzip", ["-p", zip, "py-unittest/wordcount.py"], {
      encoding: "utf8",
    });
    assert.equal(zipped.stdout, "VERSION = 'pinned'\n");

    const bad = spawnSync("bash", [exportScript, tempDir(), "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    });
    assert.equal(bad.status, 64);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});
