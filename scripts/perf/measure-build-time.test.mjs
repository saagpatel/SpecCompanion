// measure-build-time.mjs runs `<package manager> run build` once per sample.
// npm and older pnpm expose a JavaScript entry point in npm_execpath; pnpm 12
// exposes a native executable that must be run directly, not through node.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./measure-build-time.mjs", import.meta.url));

function measureWith(stubName, stubSource) {
  const dir = mkdtempSync(join(tmpdir(), "measure-build-"));
  try {
    const stub = join(dir, stubName);
    writeFileSync(stub, stubSource);
    chmodSync(stub, 0o755);
    const run = spawnSync(process.execPath, [script], {
      cwd: dir,
      env: { ...process.env, npm_execpath: stub, PERF_BUILD_SAMPLES: "3" },
      encoding: "utf8",
    });
    const calls = readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n");
    const result = JSON.parse(readFileSync(join(dir, ".perf-results", "build-time.json"), "utf8"));
    return { status: run.status, stderr: run.stderr, calls, result };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The native stub is a shell script, which Windows cannot execute directly.
test(
  "a native package-manager executable is run directly",
  { skip: process.platform === "win32" },
  () => {
    const { status, stderr, calls, result } = measureWith(
      "pnpm",
      '#!/bin/sh\necho "$*" >> calls.log\n',
    );
    assert.equal(status, 0, stderr);
    assert.deepEqual(calls, ["run build", "run build", "run build"]);
    assert.equal(result.samplesMs.length, 3);
    assert.equal(result.minMs, Math.min(...result.samplesMs));
  },
);

test("a JavaScript package-manager entry point is run through node", () => {
  const { status, stderr, calls } = measureWith(
    "npm-cli.js",
    'require("node:fs").appendFileSync("calls.log", process.argv.slice(2).join(" ") + "\\n");\n',
  );
  assert.equal(status, 0, stderr);
  assert.deepEqual(calls, ["run build", "run build", "run build"]);
});
