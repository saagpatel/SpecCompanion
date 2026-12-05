// A wall-clock build-time sample is dominated by host load. The comparison
// must fail on a sustained slowdown but not on one slow sample or on a run
// whose fastest sample is still within budget.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./compare-metric.mjs", import.meta.url));

function compare(baseline, current, metric, ratio) {
  const dir = mkdtempSync(join(tmpdir(), "compare-metric-"));
  try {
    const b = join(dir, "baseline.json");
    const c = join(dir, "current.json");
    writeFileSync(b, JSON.stringify(baseline));
    writeFileSync(c, JSON.stringify(current));
    const run = spawnSync(process.execPath, [script, b, c, metric, String(ratio)], {
      encoding: "utf8",
    });
    return { status: run.status, report: JSON.parse(run.stdout), stderr: run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const median = (samples) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
const build = (samplesMs) => ({ buildMs: median(samplesMs), samplesMs, aggregation: "median" });
const baseline = build([4000, 4100, 4200]);

test("one slow outlier sample passes", () => {
  const result = compare(baseline, build([4050, 9000, 4150]), "buildMs", 0.15);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.report.outcome, "pass");
});

test("a loaded host whose fastest sample is within budget is noisy, not a regression", () => {
  const result = compare(baseline, build([4100, 8000, 8200]), "buildMs", 0.15);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.report.outcome, "noisy");
});

test("a sustained slowdown fails", () => {
  const result = compare(baseline, build([6000, 6100, 6200]), "buildMs", 0.15);
  assert.equal(result.status, 1);
  assert.equal(result.report.outcome, "regression");
});

test("metrics without samples keep the plain ratio comparison", () => {
  const ok = compare({ totalBytes: 1000 }, { totalBytes: 1050 }, "totalBytes", 0.08);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.report.outcome, "pass");
  const bad = compare({ totalBytes: 1000 }, { totalBytes: 1100 }, "totalBytes", 0.08);
  assert.equal(bad.status, 1);
  assert.equal(bad.report.outcome, "regression");
});
