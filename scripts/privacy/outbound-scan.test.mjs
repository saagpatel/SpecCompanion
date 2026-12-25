import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  WAYS_OUT,
  dependencyNames,
  findUndeclared,
  readShipped,
  withoutComments,
} from "./outbound-scan.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const CONFIG = "src-tauri/tauri.conf.json";
const SENDER = "src-tauri/src/services/llm_generator.rs";

/** The app as it is. `change` may alter its files, its record or its packages. */
function problems(change = () => {}) {
  const files = readShipped(root);
  const app = {
    files,
    outbound: JSON.parse(read("src/lib/outbound.json")),
    dependencies: dependencyNames(read("package.json"), read("src-tauri/Cargo.toml"), files),
  };
  change(app);
  return findUndeclared(app).join("\n");
}
const adding = (file, text) =>
  problems(({ files }) => (files[file] = `${files[file] ?? ""}\n${text}`));

test("the app does only what the record says", () => {
  assert.equal(problems(), "");
});

// One row for each pattern in WAYS_OUT, in the same order.
const SAMPLES = {
  networkCalls: [
    ["use reqwest::Client;", "Http(#[from] reqwest::Error)"],
    ["request.send().await", "x\n  .send( )"],
    ["ureq::get(u)", "hyper::client()", "tokio_tungstenite::connect_async(u)"],
    ["TcpStream::connect(a)", "UdpSocket::bind(a)", "a.to_socket_addrs() as ToSocketAddrs"],
    [
      'repo.find_remote("origin")',
      "let mut o = FetchOptions::new();",
      "PushOptions::new()",
      "RepoBuilder::new()",
    ],
    ["Repository::clone(u, p)", "Repository::clone_recurse(u, p)", "for m in repo.submodules() {"],
    ["await fetch(u)", "window.fetch (u)", "fetch?.(u)"],
    [
      "new WebSocket(u)",
      "new XMLHttpRequest()",
      "navigator.sendBeacon(u)",
      "new RTCPeerConnection()",
    ],
    ["axios.post(u)"],
    ['from "@tauri-apps/plugin-http"', 'from "@tauri-apps/plugin-upload"'],
  ],
  programs: [
    ['Command::new("git")', "std::process::Command::new(p)"],
    ['sidecar("x")'],
    [
      "use tauri_plugin_shell::init;",
      'app.shell().command("git")',
      'invoke("plugin:shell|open", { path })',
      'from "@tauri-apps/plugin-shell"',
    ],
  ],
  links: [
    ["window.open(u)"],
    ["location.assign(u)", "window.location.href = u", "window.location = u"],
    ["<a href={u}>"],
    [
      "openUrl(u)",
      "app.opener().reveal(p)",
      "app.open_path(u, None)",
      'invoke("plugin:opener|open_url", { url })',
    ],
    ['<meta http-equiv="refresh">', "<webview src=x>"],
  ],
};

test("each way out is noticed", () => {
  for (const [kind, rows] of Object.entries(SAMPLES)) {
    assert.equal(rows.length, WAYS_OUT[kind].length, `${kind} has a row for each pattern`);
    rows.forEach((samples, at) => {
      for (const sample of samples) {
        assert.ok(
          [...sample.matchAll(WAYS_OUT[kind][at])].length > 0,
          `${WAYS_OUT[kind][at]} finds ${sample}`,
        );
        assert.match(
          adding("src/x.ts", sample),
          new RegExp(`src/x\\.ts: \\d+ in "${kind}"`),
          sample,
        );
      }
    });
  }
  assert.deepEqual(Object.keys(SAMPLES), Object.keys(WAYS_OUT));
});

test("a new address is noticed however it is written", () => {
  for (const address of [
    '"https://stats.example.com/v1"',
    '"wss://stats.example.com"',
    '"//stats.example.com/x.js"',
    '"stats.example.com"',
    '"stats.example.de/v1"',
    '"203.0.113.9:443"',
    'format!("https://{}", host)',
    '"http://" + host',
  ]) {
    assert.match(adding("src/App.tsx", address), /App\.tsx names /, address);
  }
  assert.match(adding("index.html", '<img src="https://pixel.example.net/a.gif">'), /pixel/);
  for (const own of [
    '"http://127.0.0.1:4105/"',
    '"http://localhost:1420"',
    '"http://www.w3.org/2000/svg"',
  ]) {
    assert.equal(adding("src/App.tsx", own), "", own);
  }
});

test("a request goes to the address on record and to no other", () => {
  const instead = (address) =>
    problems(({ files }) => {
      const before = files[SENDER];
      files[SENDER] = before.replace('"https://api.anthropic.com/v1/messages"', address);
      assert.notEqual(files[SENDER], before);
    });
  assert.match(instead('"http://api.anthropic.com/v1/messages"'), /sends to "http:/);
  assert.match(
    instead('std::env::var("BASE").unwrap_or("https://api.anthropic.com".into())'),
    /sends to std::env/,
  );
  assert.match(instead("settings.endpoint"), /sends to settings\.endpoint/);
  assert.match(adding(SENDER, 'c.post("https://api.anthropic.com/v1/files")'), /sends to .* and /);
});

test("a client that follows redirects is noticed", () => {
  const without = problems(({ files }) => {
    files[SENDER] = files[SENDER].replace(".redirect(reqwest::redirect::Policy::none())", "");
  });
  assert.match(without, /follows redirects/);
  assert.match(
    adding("src-tauri/src/utils.rs", "Client::new()"),
    /utils\.rs has a client that follows/,
  );
});

test("a new place that leads to a request is noticed", () => {
  for (const [file, text] of [
    ["src-tauri/src/commands/test_gen.rs", "generate_test_with_llm(a, b).await?;"],
    ["src-tauri/src/commands/spec.rs", "super::test_gen::generate_tests(db, request).await"],
    ["src/components/spec/SpecUploader.tsx", 'api.generateTests({ mode: "llm" })'],
    ["src/pages/SpecView.tsx", "const make = useGenerateTests();"],
    ["src/components/test/TestGenerationPanel.tsx", "generateTests.mutate(all)"],
  ]) {
    assert.match(adding(file, text), new RegExp(`${file}.*leads to a request`), text);
  }
});

test("the policy cannot be loosened, taken out or laid over", () => {
  const withPolicy = (change) =>
    problems(({ files }) => {
      const config = JSON.parse(files[CONFIG]);
      config.app.security.csp = change(config.app.security.csp);
      files[CONFIG] = JSON.stringify(config);
    });
  const swap = (from, to) => withPolicy((csp) => csp.replace(from, to));
  assert.match(
    withPolicy(() => null),
    /sets no policy/,
  );
  assert.match(swap("img-src 'self'", "img-src *"), /lets img-src use \*/);
  assert.match(swap("ipc:", "https:"), /lets connect-src use https:/);
  assert.match(
    swap("default-src 'self'", "default-src 'unsafe-inline'"),
    /lets default-src use 'unsafe-inline'/,
  );
  for (const rule of ["default-src 'self'", "form-action 'none'", "base-uri 'none'"]) {
    assert.match(swap(rule, ""), new RegExp(`leaves out ${rule.split(" ")[0]}`));
    assert.match(swap(rule, rule.split(" ")[0]), new RegExp(`leaves out ${rule.split(" ")[0]}`));
  }
  const laidOver = (name, text) => problems(({ files }) => (files[`src-tauri/${name}`] = text));
  assert.match(
    laidOver("tauri.macos.conf.json", '{"app":{"security":{"csp":null}}}'),
    /tauri\.macos\.conf\.json sets no policy/,
  );
  assert.equal(laidOver("tauri.macos.conf.json", '{"app":{"windows":[]}}'), "");
  assert.match(laidOver("Tauri.linux.toml", "x"), /cannot read/);
});

test("the record may not list what is gone", () => {
  const gone = problems(({ files }) => delete files[SENDER]);
  assert.match(gone, /names api\.anthropic\.com, but the source does not/);
  assert.match(gone, /lists src-tauri\/src\/services\/llm_generator\.rs, which is gone/);
  assert.match(
    problems(({ dependencies }) => dependencies.splice(0, 1)),
    /lists package .*, which is gone/,
  );
  const quiet = problems(({ files }) => (files["src/hooks/useTestGeneration.ts"] = ""));
  assert.match(quiet, /mentions useGenerateTests, .* 0 time/);
});

test("a package counts until someone sorts it, declared or only imported", () => {
  assert.match(
    problems(({ dependencies }) => dependencies.push("new-one")),
    /package new-one is in neither/,
  );
  const files = {
    "src/x.ts":
      'import {\n  a,\n} from "hidden/sub";\nimport "side";\nawait import("@hidden/two");\nexport * from "./own";',
  };
  const cargo =
    '[dependencies]\nserde = "1"\n[dependencies.big-one]\nversion = "1"\n[build-dependencies]\ntool = "1"\n[target."cfg(unix)".dependencies]\nlibc = "0.2"\n';
  assert.deepEqual(dependencyNames('{"dependencies":{"react":"1"}}', cargo, files), [
    "react",
    "hidden",
    "side",
    "@hidden/two",
    "serde",
    "big-one",
    "libc",
  ]);
});

test("comments do not count, and nothing hides behind what only looks like one", () => {
  for (const comment of [
    "// see https://docs.example.com and fetch(x)",
    "/* new WebSocket(u)\n */",
    "/// See https://docs.rs/git2",
  ]) {
    const file = comment.startsWith("///") ? "x.rs" : "x.ts";
    assert.equal(withoutComments(file, `a${comment}\nb`).replace(/\s/g, ""), "ab", comment);
  }
  for (const [file, code] of [
    ["x.ts", 'const a = "//"; fetch(u)'],
    ["x.ts", "const a = `/*`; fetch(u) // */"],
    ["x.rs", 'let a = \'"\'; send("https://x.example.com")'],
    ["x.rs", 'let a = r#"/* " "#; b()'],
    ["x.rs", "fn f<'a>(x: &'a str) { g(\"//\") }"],
    ["x.json", '{"a": "https://x.example.com"}'],
  ]) {
    assert.equal(withoutComments(file, code).trim(), code.split(" // ")[0], code);
  }
});

test("ordinary code raises no alarm", () => {
  for (const [file, code] of [
    ["src/App.tsx", "const location = useLocation();"],
    ["src-tauri/src/utils.rs", 'let location = 3; run("install.sh"); let x = "log.info";'],
    ["src-tauri/src/utils.rs", "pub fn fetch(id: i64) {} \n db.fetch(1);"],
    ["src/App.tsx", "query.refetch();"],
  ]) {
    assert.equal(adding(file, code), "", code);
  }
});

test("only files that do not ship are left out", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "outbound-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const files = {
    "index.html": "a",
    "public/smoke.test.js": "ships",
    "public/__mocks__/a.js": "ships",
    "src/App.tsx": 'import "./lib/__mocks__";',
    "src/App.test.tsx": "x",
    "src/__mocks__/tauri.ts": "x",
    "src-tauri/build.rs": "ships",
    "src-tauri/Info.plist": "ships",
    "src-tauri/capabilities/default.json": "{}",
    "src-tauri/tauri.conf.json": "{}",
    "src-tauri/tauri.macos.conf.json": "{}",
    "src-tauri/src/lib.rs":
      "// #[cfg(test)] mod utils;\nmod utils;\n#[cfg(test)]\nmod only_test;\n#[cfg(test)]\nmod net;\n#[cfg(not(test))]\nmod net;\n#[cfg(test)]\nmod tests {\n    fetch(u);\n}\nfn last() {}\n",
    "src-tauri/src/utils.rs": "ships",
    "src-tauri/src/net.rs": "ships",
    "src-tauri/src/only_test.rs": "x",
    "src-tauri/src/only_test/deep.rs": "x",
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const shipped = readShipped(folder);
  const left = Object.keys(files).filter((name) => !(name in shipped));
  assert.deepEqual(left, [
    "src/App.test.tsx",
    "src/__mocks__/tauri.ts",
    "src-tauri/src/only_test.rs",
    "src-tauri/src/only_test/deep.rs",
  ]);
  assert.doesNotMatch(shipped["src-tauri/src/lib.rs"], /fetch/);
  assert.match(shipped["src-tauri/src/lib.rs"], /fn last/);
  for (const load of [
    'import "./lib/__mocks__";',
    'import x from "./a.test";',
    'require("../test-setup")',
  ]) {
    assert.match(adding("src/App.tsx", load), /App\.tsx loads a test file/, load);
  }
});
