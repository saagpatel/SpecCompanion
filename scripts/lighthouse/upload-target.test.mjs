import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

function filesMatching(...globs) {
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...globs],
    { encoding: "utf8" },
  );
  return paths.split("\0").filter(Boolean);
}

const configs = filesMatching(":(icase,glob)**/.lighthouserc.*", ":(icase,glob)**/lighthouserc.*");
assert.ok(configs.length, "expected to find Lighthouse CI configs");

for (const file of configs) {
  test(`${file} keeps Lighthouse reports local`, async () => {
    const config = file.endsWith(".json")
      ? JSON.parse(readFileSync(file, "utf8"))
      : (await import(pathToFileURL(resolve(file)).href)).default;
    if (config.ci.upload !== undefined) {
      assert.equal(config.ci.upload.target, "filesystem");
      assert.equal(config.ci.upload.outputDir, ".lighthouseci");
    }
  });
}

test("package scripts and workflows leave public upload opt-in", () => {
  const publicTarget = ["temporary", "public", "storage"].join("-");
  for (const file of filesMatching(":(glob)**/package.json")) {
    const { scripts = {} } = JSON.parse(readFileSync(file, "utf8"));
    for (const [name, command] of Object.entries(scripts)) {
      assert.ok(!command.includes(publicTarget), `${file} script ${name} sets the public target`);
    }
  }
  for (const file of filesMatching(".github/workflows/*.yml", ".github/workflows/*.yaml")) {
    assert.ok(!readFileSync(file, "utf8").includes(publicTarget), `${file} sets the public target`);
  }
});
