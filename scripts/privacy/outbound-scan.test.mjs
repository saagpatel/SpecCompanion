import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { dependencyNames, findUndeclared, readShipped } from "./outbound-scan.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");

function shipped() {
  const files = readShipped(root);
  return {
    outbound: JSON.parse(read("src/lib/outbound.json")),
    files,
    dependencies: dependencyNames(read("package.json"), read("src-tauri/Cargo.toml"), files),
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
  assert.match(withFile("src/App.tsx", hidden).join(), /App\.tsx: 1 in "networkCalls"/);
  const second = "\nasync fn extra(c: &C) { c.post(addr()).send().await; }";
  assert.match(
    withFile("src-tauri/src/services/llm_generator.rs", second).join(),
    /llm_generator\.rs: 3 in "networkCalls", the privacy record says 2/,
  );
});

test("a new started program or opened link fails", () => {
  const program = '\nfn f() { std::process::Command::new("curl"); }';
  assert.match(withFile("src-tauri/src/utils.rs", program).join(), /utils\.rs: 1 in "programs"/);
  for (const link of ["window.open(u)", "location.href = u", '<a target="_blank" href={u}>']) {
    assert.match(withFile("src/App.tsx", `\n${link}`).join(), /App\.tsx: 1 in "links"/, link);
  }
});

test("a new user of a function that sends fails", () => {
  const app = shipped();
  const [name] = Object.keys(app.outbound.audit.senders);
  app.files["src-tauri/src/lib.rs"] += `\n// ${name}(`;
  assert.match(findUndeclared(app).join(), new RegExp(`lib\\.rs uses ${name}, which sends`));
});

test("window rules that let the page reach outside fail", () => {
  const withRules = (change) => {
    const app = shipped();
    const config = JSON.parse(app.files["src-tauri/tauri.conf.json"]);
    config.app.security.csp = change(config.app.security.csp);
    app.files["src-tauri/tauri.conf.json"] = JSON.stringify(config);
    return findUndeclared(app).join();
  };
  assert.match(
    withRules(() => null),
    /the window has no rules/,
  );
  assert.match(
    withRules((csp) => csp.replace("img-src 'self'", "img-src *")),
    /img-src allows \*/,
  );
  assert.match(
    withRules((csp) => csp.replace("ipc:", "https:")),
    /connect-src allows https:/,
  );
  assert.match(
    withRules((csp) => csp.replace("form-action 'none'", "")),
    /leave out form-action/,
  );
  assert.match(
    withRules((csp) => csp.replace("default-src 'self'", "default-src 'self' 'unsafe-inline'")),
    /default-src allows 'unsafe-inline'/,
  );
});

test("an address filled in at run time fails", () => {
  assert.match(
    withFile("src-tauri/src/utils.rs", '\nlet u = format!("https://{}", host);').join(),
    /utils\.rs names an address/,
  );
});

test("a new package fails until someone sorts it", () => {
  const app = shipped();
  app.dependencies.push("some-new-package");
  assert.match(findUndeclared(app).join(), /package some-new-package is not sorted/);
});

test("a package that is imported but not declared is seen", () => {
  const files = {
    "src/x.ts": 'import {\n  a,\n} from "hidden-one/sub";\nawait import("@hidden/two");',
  };
  assert.deepEqual(dependencyNames("{}", "", files), ["hidden-one", "@hidden/two"]);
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
