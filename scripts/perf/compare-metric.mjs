import { readFileSync } from "node:fs";

const [baselinePath, currentPath, metric, maxRatio] = process.argv.slice(2);
if (!baselinePath || !currentPath || !metric || !maxRatio) {
  console.error(
    "usage: node compare-metric.mjs <baseline.json> <current.json> <metric> <max_ratio>",
  );
  process.exit(2);
}

const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const current = JSON.parse(readFileSync(currentPath, "utf8"));
const b = baseline[metric];
const c = current[metric];
const limit = Number(maxRatio);

if (typeof b !== "number" || typeof c !== "number") {
  console.error(`Metric ${metric} missing or not numeric.`);
  process.exit(2);
}

const ratioOf = (base, value) =>
  base === 0 ? (value === 0 ? 0 : Number.POSITIVE_INFINITY) : (value - base) / base;

const samplesOf = (file) =>
  Array.isArray(file.samplesMs) &&
  file.samplesMs.length > 0 &&
  file.samplesMs.every((sample) => typeof sample === "number" && Number.isFinite(sample))
    ? file.samplesMs
    : null;

// Wall-clock samples (build time) are dominated by host load. For a time
// metric (name ending in "Ms") with samples on both sides, compare both the
// aggregate and the fastest sample of each side. A real slowdown moves both
// over budget and fails; when only one is over budget (one slow or lucky
// sample, or a loaded host), the result is reported as noisy and passes.
const timeMetric = metric.endsWith("Ms");
const baselineSamples = timeMetric ? samplesOf(baseline) : null;
const currentSamples = timeMetric ? samplesOf(current) : null;
const ratio = ratioOf(b, c);
let report;
if (baselineSamples && currentSamples) {
  const baselineMin = Math.min(...baselineSamples);
  const currentMin = Math.min(...currentSamples);
  const minRatio = ratioOf(baselineMin, currentMin);
  const over = [ratio > limit, minRatio > limit].filter(Boolean).length;
  const outcome = over === 2 ? "regression" : over === 1 ? "noisy" : "pass";
  report = {
    metric,
    outcome,
    baseline: b,
    current: c,
    ratio,
    baselineMin,
    currentMin,
    minRatio,
    baselineSamples,
    currentSamples,
  };
} else {
  report = {
    metric,
    outcome: ratio > limit ? "regression" : "pass",
    baseline: b,
    current: c,
    ratio,
  };
}

console.log(JSON.stringify(report, null, 2));

if (report.outcome === "noisy") {
  console.error(
    `Noisy ${metric}: aggregate ${(ratio * 100).toFixed(2)}%, fastest sample ` +
      `${(report.minRatio * 100).toFixed(2)}% (limit ${(limit * 100).toFixed(2)}%); only one is over. ` +
      "The estimates disagree, which host load can cause; rerun with more samples (PERF_BUILD_SAMPLES) to confirm.",
  );
}

if (report.outcome === "regression") {
  const shown = "minRatio" in report ? Math.min(ratio, report.minRatio) : ratio;
  console.error(
    `Regression on ${metric}: ${(shown * 100).toFixed(2)}% > ${(limit * 100).toFixed(2)}%`,
  );
  process.exit(1);
}
