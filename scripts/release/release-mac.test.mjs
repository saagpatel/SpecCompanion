// The release script must stop before building when the tree is dirty or the Apple settings are missing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

test("nothing after the pinned commit reads the checkout", () => {
  const text = readFileSync(script, "utf8");
  const afterPin = text
    .slice(text.indexOf("commit=$(git rev-parse"))
    .split("\n")
    .slice(1)
    .join("\n");
  const code = afterPin
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(code, /\bHEAD\b/);
  assert.doesNotMatch(code, /git rev-parse|git status|git show/);
  // Helpers run from the export, never from the checkout.
  assert.doesNotMatch(code, /bash ["']?\$?root|bash scripts\//);
  assert.match(code, /release_tools="\$stage\/src\/scripts\/release"/);
});

const realNode = spawnSync("bash", ["-c", "command -v node"], { encoding: "utf8" }).stdout.trim();

// A checkout with its own helpers, plus stand-ins for pnpm and node that report where they ran.
function orchestrationFixture({ complete = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), "release-orch-"));
  const repo = join(base, "repo");
  const bin = join(base, "bin");
  const keys = join(base, "keys");
  for (const dir of [
    repo,
    bin,
    keys,
    join(repo, "scripts/release"),
    join(repo, "public"),
    join(repo, "fixtures/dogfood/py-unittest"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(script, join(repo, "scripts/release-mac.sh"));
  for (const name of [
    "build-in-stage.sh",
    "select-dmg.sh",
    "make-sample-zip.sh",
    "check-versions.mjs",
  ]) {
    copyFileSync(
      fileURLToPath(new URL(`./${name}`, import.meta.url)),
      join(repo, "scripts/release", name),
    );
  }
  writeFileSync(join(repo, "package.json"), JSON.stringify({ version: "1.2.3" }));
  writeFileSync(join(repo, "public/logo.svg"), "<svg/>");
  writeFileSync(join(repo, "fixtures/dogfood/py-unittest/x.py"), "x = 1\n");
  writeFileSync(join(repo, ".gitignore"), "*.log\nsrc-tauri/target\n");
  const git = (...args) =>
    spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      encoding: "utf8",
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  writeFileSync(join(repo, "public/debug.log"), "ignored local file");
  writeFileSync(join(keys, "key.p8"), "not a real key");

  if (complete) writeFileSync(join(base, "mutated"), "");
  const log = join(base, "calls.log");
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/bash\necho "pnpm $1|$(pwd -P)|$APPLE_API_KEY_PATH|$(ls public | tr '\\n' ' ')" >> "${log}"\n[ "$1" = tauri ] && mkdir -p "$CARGO_TARGET_DIR/aarch64-apple-darwin/release/bundle/dmg"${complete ? '\n[ "$1" = tauri ] && echo image > "$CARGO_TARGET_DIR/aarch64-apple-darwin/release/bundle/dmg/Spec Companion_1.2.3_aarch64.dmg"' : ""}\nexit 0\n`,
    { mode: 0o755 },
  );
  // The first node call after the pin changes the checkout: helpers vanish and HEAD moves.
  writeFileSync(
    join(bin, "node"),
    `#!/bin/bash
case "$1" in
  *check-versions.mjs) exit 0 ;;
esac
if [ ! -f "${base}/mutated" ]; then
  touch "${base}/mutated"
  rm -rf "${repo}/scripts/release"
  git -C "${repo}" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m moved
fi
exec "${realNode}" "$@"
`,
    { mode: 0o755 },
  );
  if (complete) {
    const fake = (name, body) =>
      writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    fake(
      "hdiutil",
      'if [ "$1" = attach ]; then while [ $# -gt 0 ]; do [ "$1" = -mountpoint ] && mkdir -p "$2/Spec Companion.app"; shift; done; fi; exit 0',
    );
    fake("defaults", "echo 1.2.3");
    fake("codesign", "exit 0");
    fake("spctl", "exit 0");
    fake("xcrun", "exit 0");
    // A copy into the published folder fails when asked to.
    fake(
      "cp",
      `if [ -n "$FAKE_COPY_FAILS" ]; then case "$*" in *release-artifacts*) echo "cp: disk full" >&2; exit 1 ;; esac; fi\nexec /bin/cp "$@"`,
    );
  }
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: base,
    TMPDIR: base,
    APPLE_SIGNING_IDENTITY: "x",
    APPLE_API_ISSUER: "y",
    APPLE_API_KEY: "z",
    APPLE_API_KEY_PATH: "key.p8",
  };
  return { base, repo, keys, log, env, git };
}

test(
  "helpers run from the export even when the checkout changes after the pin",
  { skip: !onAppleSilicon },
  () => {
    const f = orchestrationFixture();
    try {
      const pinned = f.git("rev-parse", "HEAD").stdout.trim();
      const result = spawnSync("bash", [join(f.repo, "scripts/release-mac.sh")], {
        cwd: f.keys,
        env: f.env,
        encoding: "utf8",
      });
      // It reaches the disk image step (run from the export), which is missing in this stand-in.
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /no disk image named/);
      assert.doesNotMatch(result.stderr, /No such file|not found/);
      assert.match(result.stdout, new RegExp(`from ${pinned}`));
      assert.notEqual(f.git("rev-parse", "HEAD").stdout.trim(), pinned);

      const calls = readFileSync(f.log, "utf8").trim().split("\n");
      const build = calls.find((line) => line.startsWith("pnpm install"));
      assert.ok(build, calls.join("\n"));
      const [, where, key, publicFiles] = build.split("|");
      assert.match(where, /spec-companion-release\./, "built in the private export");
      assert.ok(!where.startsWith(f.repo), "not built in the checkout");
      assert.match(key, /^\//, "the key path is absolute");
      assert.ok(key.endsWith("/keys/key.p8"));
      assert.match(publicFiles, /logo\.svg/);
      assert.doesNotMatch(
        publicFiles,
        /debug\.log/,
        "an ignored file never reaches the build folder",
      );
      assert.ok(
        !readdirSync(join(f.repo, "src-tauri/target")).includes("release.lock"),
        "lock removed at exit",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "a second release stops while one holds the lock, and leaves the lock alone",
  { skip: !onAppleSilicon },
  () => {
    const f = orchestrationFixture();
    try {
      mkdirSync(join(f.repo, "src-tauri/target/release.lock"), { recursive: true });
      const result = spawnSync("bash", [join(f.repo, "scripts/release-mac.sh")], {
        cwd: f.keys,
        env: f.env,
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /another release run is in progress/);
      assert.ok(readdirSync(join(f.repo, "src-tauri/target")).includes("release.lock"));
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "each release goes to a new folder and never replaces an earlier one",
  { skip: !onAppleSilicon },
  () => {
    const f = orchestrationFixture({ complete: true });
    try {
      const run = () =>
        spawnSync("bash", [join(f.repo, "scripts/release-mac.sh")], {
          cwd: f.keys,
          env: f.env,
          encoding: "utf8",
        });
      const pinned = f.git("rev-parse", "HEAD").stdout.trim();
      const first = run();
      assert.equal(first.status, 0, first.stdout + first.stderr);
      const folder = join(
        f.repo,
        "src-tauri/target/release-artifacts",
        `1.2.3-${pinned.slice(0, 8)}`,
      );
      assert.deepEqual(readdirSync(folder).sort(), [
        "Spec Companion_1.2.3_aarch64.dmg",
        "Spec Companion_1.2.3_aarch64.dmg.sha256",
        "spec-companion-sample.zip",
      ]);
      assert.match(first.stdout, new RegExp(`git tag -a v1.2.3 ${pinned}`));
      const marker = join(folder, "Spec Companion_1.2.3_aarch64.dmg");
      const before = readFileSync(marker, "utf8");

      // The same commit again: refused, and the earlier folder is untouched.
      const refused = run();
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /already exists/);
      assert.equal(readFileSync(marker, "utf8"), before);

      // A new commit gets its own new folder beside the first.
      f.git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "next",
      );
      const next = run();
      assert.equal(next.status, 0, next.stdout + next.stderr);
      assert.equal(readdirSync(join(f.repo, "src-tauri/target/release-artifacts")).length, 2);
      assert.equal(readFileSync(marker, "utf8"), before);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "a failing copy leaves the folder and the staging copy and names them",
  { skip: !onAppleSilicon },
  () => {
    const f = orchestrationFixture({ complete: true });
    try {
      const result = spawnSync("bash", [join(f.repo, "scripts/release-mac.sh")], {
        cwd: f.keys,
        env: { ...f.env, FAKE_COPY_FAILS: "1" },
        encoding: "utf8",
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /copying the release failed/);
      const named = /folder (\S+) and the verified copy in (\S+) are left/.exec(result.stderr);
      assert.ok(named, result.stderr);
      assert.ok(readdirSync(named[1]) !== undefined, "the partial folder is left");
      const staged = readdirSync(join(named[2], "out"));
      assert.ok(
        staged.includes("Spec Companion_1.2.3_aarch64.dmg.sha256"),
        "the staging copy is kept",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);
