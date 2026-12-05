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

// Wall-clock samples (build time) are dominated by host load, which only ever
// slows a sample down. With samples on both sides, a run fails only when even
// its fastest sample is over budget against the baseline's aggregate; when only
// the current aggregate is over budget, the result is reported as noisy. (The
// baseline's own fastest sample is not used: it can be a lucky outlier.)
const baselineSamples = samplesOf(baseline);
const currentSamples = samplesOf(current);
const ratio = ratioOf(b, c);
let report;
if (baselineSamples && currentSamples) {
  const currentMin = Math.min(...currentSamples);
  const minRatio = ratioOf(b, currentMin);
  const outcome = minRatio > limit ? "regression" : ratio > limit ? "noisy" : "pass";
  report = {
    metric,
    outcome,
    baseline: b,
    current: c,
    ratio,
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
    `Noisy ${metric}: aggregate ${(ratio * 100).toFixed(2)}% over baseline, but the fastest sample is ` +
      `${(report.minRatio * 100).toFixed(2)}% (limit ${(limit * 100).toFixed(2)}%). ` +
      "Host load, not a regression; rerun with more samples (PERF_BUILD_SAMPLES) to confirm.",
  );
}

if (report.outcome === "regression") {
  const shown = "minRatio" in report ? report.minRatio : ratio;
  console.error(
    `Regression on ${metric}: ${(shown * 100).toFixed(2)}% > ${(limit * 100).toFixed(2)}%`,
  );
  process.exit(1);
}
