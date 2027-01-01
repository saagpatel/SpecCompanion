import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { problems } from "./check-versions.mjs";

const real = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const with_ = (file, change) => (name) => (name === file ? change(real(name)) : real(name));

test("the repository's own versions agree", () => {
  assert.deepEqual(problems(real), []);
});

test("one file with another version is named", () => {
  for (const [file, from, to] of [
    ["package.json", /"version": "[^"]+"/, '"version": "9.9.9"'],
    ["src-tauri/tauri.conf.json", /"version": "[^"]+"/, '"version": "9.9.9"'],
    ["src-tauri/Cargo.toml", /^version = "[^"]+"/m, 'version = "9.9.9"'],
    ["src-tauri/Cargo.lock", /(name = "spec-companion"\nversion = )"[^"]+"/, '$1"9.9.9"'],
    ["src/components/layout/Sidebar.tsx", /\bv\d+\.\d+\.\d+\b/, "v9.9.9"],
  ]) {
    const found = problems(with_(file, (text) => text.replace(from, to)));
    // The others are compared with package.json, so changing it makes all the rest disagree.
    if (file === "package.json") assert.ok(found.length > 1, file);
    else {
      assert.equal(found.length, 1, file);
      assert.match(found[0], new RegExp(file.replace(".", "\\.")));
    }
  }
});

test("a second Unreleased heading is refused", () => {
  const found = problems(with_("CHANGELOG.md", (text) => `${text}\n## [Unreleased]\n`));
  assert.match(found.join("\n"), /2 "Unreleased" headings/);
});

test("a changelog with no Unreleased heading is refused", () => {
  const found = problems(
    with_("CHANGELOG.md", (text) => text.replace(/^## \[Unreleased\]\n/m, "")),
  );
  assert.match(found.join("\n"), /0 "Unreleased" headings/);
});
