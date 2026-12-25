import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { dependencyNames, findUndeclared, readShipped } from "./outbound-scan.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");

function shipped() {
  return {
    outbound: JSON.parse(read("src/lib/outbound.json")),
    files: readShipped(root),
    dependencies: dependencyNames(read("package.json"), read("src-tauri/Cargo.toml")),
  };
}

const withFile = (file, text) => {
  const app = shipped();
  app.files[file] = (app.files[file] ?? "") + text;
  return findUndeclared(app);
};

test("the privacy text matches every address and network call in the app", () => {
  assert.deepEqual(findUndeclared(shipped()), []);
});

test("a new plain address fails, in Rust, in the page and without a scheme", () => {
  assert.match(
    withFile("src-tauri/src/utils.rs", '\nconst U: &str = "https://stats.example.com/v1";').join(),
    /utils\.rs names an address.*stats\.example\.com/,
  );
  assert.match(
    withFile("index.html", '<img src="https://pixel.example.net/a.gif">').join(),
    /pixel/,
  );
  assert.match(withFile("src/App.tsx", '\nconst host = "collect.example.io";').join(), /collect/);
  assert.match(withFile("src/App.tsx", '\nconst ip = "203.0.113.9:443";').join(), /203\.0\.113\.9/);
});

test("a new call site fails even when its address is built from pieces", () => {
  const hidden = '\nfetch(["ht", "tps:", "//", "stats", ".exa", "mple"].join(""));';
  assert.match(withFile("src/App.tsx", hidden).join(), /App\.tsx makes 1 network call/);
  const second = "\nasync fn extra(c: &C) { c.post(addr()).send().await; }";
  assert.match(
    withFile("src-tauri/src/services/llm_generator.rs", second).join(),
    /makes 3 network call\(s\), the privacy record says 2/,
  );
});

test("an address filled in at run time fails", () => {
  assert.match(
    withFile("src-tauri/src/utils.rs", '\nlet u = format!("https://{}", host);').join(),
    /utils\.rs names an address/,
  );
});

test("a new networking package fails", () => {
  const app = shipped();
  app.dependencies.push("ureq");
  assert.match(findUndeclared(app).join(), /package ureq can open connections/);
});

test("text about an address the app stopped using fails", () => {
  const app = shipped();
  app.files["src-tauri/src/services/llm_generator.rs"] = "";
  assert.match(findUndeclared(app).join(), /names api\.anthropic\.com, but no code uses it/);
});

test("local addresses and XML namespaces are not outside addresses", () => {
  const app = shipped();
  app.files["src/x.ts"] =
    '"http://127.0.0.1:4105/" "http://localhost:1420" "http://www.w3.org/2000/svg"';
  assert.deepEqual(findUndeclared(app), []);
});

test("shipped code may not load a test file, because those are not read", () => {
  assert.match(
    withFile("src/App.tsx", '\nimport "./pages/Settings.test";').join(),
    /App\.tsx loads a test file/,
  );
});
