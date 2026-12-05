import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const npmExecPath = process.env.npm_execpath;
if (!npmExecPath) {
  console.error("npm_execpath is not set; run this script through pnpm, npm, or yarn.");
  process.exit(1);
}

// A single wall-clock sample is dominated by scheduler noise on shared CI and
// developer machines. Use an odd-sized median so one slow process launch cannot
// turn an otherwise unchanged build into a false regression; compare-metric.mjs
// also compares the fastest samples. PERF_BUILD_SAMPLES asks for more repeats.
// npm and older pnpm expose a JavaScript entry point; pnpm 12 exposes a native
// executable, which must be run directly rather than through node.
const launcher = /\.[cm]?js$/.test(npmExecPath)
  ? { command: process.execPath, args: [npmExecPath] }
  : { command: npmExecPath, args: [] };
const requested = Number(process.env.PERF_BUILD_SAMPLES ?? 3);
if (!Number.isInteger(requested) || requested < 3 || requested % 2 === 0) {
  console.error("PERF_BUILD_SAMPLES must be an odd integer of at least 3.");
  process.exit(2);
}
const sampleCount = requested;
const samplesMs = [];
let failedStatus = 0;

for (let sample = 0; sample < sampleCount; sample += 1) {
  const start = performance.now();
  const result = spawnSync(launcher.command, [...launcher.args, "run", "build"], {
    stdio: "inherit",
  });
  samplesMs.push(Math.round(performance.now() - start));

  if (result.status !== 0) {
    failedStatus = result.status ?? 1;
    break;
  }
}

const sortedSamples = [...samplesMs].sort((a, b) => a - b);
const buildMs = sortedSamples[Math.floor(sortedSamples.length / 2)];

mkdirSync(".perf-results", { recursive: true });
writeFileSync(
  ".perf-results/build-time.json",
  JSON.stringify(
    {
      buildMs,
      minMs: Math.min(...samplesMs),
      samplesMs,
      aggregation: "median",
      capturedAt: new Date().toISOString(),
      command: "npm_execpath run build",
    },
    null,
    2,
  ),
);

if (failedStatus !== 0) {
  process.exit(failedStatus);
}
