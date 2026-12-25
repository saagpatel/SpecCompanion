import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WAYS_OUT, countIn, fetchIdentifiers, findUndeclared } from "./outbound-scan.mjs";
import { dependencyNames, readShipped, refuseReplacements } from "./shipped.mjs";

const root = join(import.meta.dirname, "../..");
const read = (path) => readFileSync(join(root, path), "utf8");
const CONFIG = "src-tauri/tauri.conf.json";
const SENDER = "src-tauri/src/services/llm_generator.rs";

const SHIPPED = readShipped(root);
const CARGO = read("src-tauri/Cargo.toml");
const PACKAGES = dependencyNames(read("package.json"), CARGO, SHIPPED);

/** The app as it is. `change` may alter its files, its record or its packages. */
function problems(change = () => {}) {
  const app = {
    files: { ...SHIPPED },
    outbound: JSON.parse(read("src/lib/outbound.json")),
    dependencies: [...PACKAGES],
    cargoToml: CARGO,
  };
  change(app);
  return findUndeclared(app).join("\n");
}
const adding = (file, text) =>
  problems(({ files }) => (files[file] = `${files[file] ?? ""}\n${text}`));

test("the app does only what the record says", () => {
  refuseReplacements(read("package.json"), read("pnpm-workspace.yaml"));
  assert.equal(problems(), "");
});

// One row for each pattern in WAYS_OUT, in the same order.
const SAMPLES = {
  networkCalls: [
    ["use reqwest::Client;", "Http(#[from] reqwest::Error)"],
    [
      "crate::services::llm_generator::client()?.execute(r)",
      "use llm_generator::client as c;",
      "client.execute(r)",
    ],
    ["Client::new()", "ClientBuilder::new()"],
    ["request.send().await", "x\n  .send( )"],
    [
      "ureq::get(u)",
      "hyper::client()",
      "isahc::get(u)",
      "surf::get(u)",
      "tungstenite::connect(u)",
      "tokio_tungstenite::connect_async(u)",
    ],
    [
      "TcpStream::connect(a)",
      "TcpListener::bind(a)",
      "UdpSocket::bind(a)",
      "TcpSocket::new_v4()",
      "UnixStream::connect(p)",
      "UnixDatagram::bind(p)",
      "UnixListener::bind(p)",
      "tokio::net::lookup_host(a)",
      "use std::net::ToSocketAddrs;",
    ],
    [
      'repo.find_remote("origin")',
      "repo.remote_anonymous(u)",
      "RemoteCallbacks::new()",
      "FetchOptions::new()",
      "PushOptions::new()",
      "RepoBuilder::new()",
    ],
    [
      'repo.remote("x", u)',
      'repo.remote_with_fetch("x", u, f)',
      "git2::Remote::create_detached(u)",
      "create_detached(u)",
    ],
    [
      "Repository::clone(u, p)",
      "Repository::clone_recurse(u, p)",
      "for m in repo.submodules() {",
      'repo.find_submodule("x")',
      "b.clone_recurse(u)",
    ],
    [
      "new WebSocket(u)",
      "new XMLHttpRequest()",
      "navigator.sendBeacon(u)",
      "new RTCPeerConnection()",
      "new EventSource(u)",
      "new WebTransport(u)",
      "importScripts(u)",
    ],
    ["axios.post(u)"],
    [
      'from "@tauri-apps/plugin-http"',
      'from "@tauri-apps/plugin-websocket"',
      'from "@tauri-apps/plugin-upload"',
    ],
  ],
  programs: [
    [
      'Command::new("git")',
      "std::process::Command::new(p)",
      "use std::process::Command as Program;",
    ],
    [
      "libc::connect(s, a, n)",
      "use libc::{execvp};",
      "use libc as c;",
      'unsafe extern "C" { fn system(c: *const u8) -> i32; }',
      "extern { fn system(); }",
    ],
    ['sidecar("x")'],
    [
      "use tauri_plugin_shell::init;",
      "use x::ShellExt;",
      'app.shell().command("git")',
      'invoke("plugin:shell|open", { path })',
      'from "@tauri-apps/plugin-shell"',
    ],
  ],
  links: [
    ["window.open(u)"],
    ["location.assign(u)", "location.replace(u)", "window.location.href = u", "link.href = u"],
    ["window.location = u", "location = u", "document.location=u"],
    ["<a href={u}>", "<a href={`https:${u}`}>"],
    [
      "openUrl(u)",
      "openPath(u)",
      "use x::OpenerExt;",
      "app.opener().reveal(p)",
      "app.open_path(u, None)",
      "open_url(u)",
      'invoke("plugin:opener|x", { url })',
      'from "@tauri-apps/plugin-opener"',
    ],
    ['<meta http-equiv="refresh">', "<webview src=x>"],
    [
      'WebviewWindowBuilder::new(app, "x", y)',
      "new WebviewWindow(u)",
      "new Webview(w, l, o)",
      "WebviewUrl::External(u)",
      "window.navigate(u)",
    ],
    ['a.setAttribute("href", u)', "a.setAttribute('href', u)"],
    ['createElement("a", { href: u })', "<a {...{ href: u }} />", "const x = { href: u }"],
  ],
};

test("each way out is noticed", () => {
  for (const [kind, rows] of Object.entries(SAMPLES)) {
    assert.equal(rows.length, WAYS_OUT[kind].length, `${kind} has a row for each pattern`);
    rows.forEach((samples, at) => {
      for (const sample of samples) {
        const pattern = WAYS_OUT[kind][at];
        const file = countIn("src/x.ts", sample, pattern) ? "src/x.ts" : "src-tauri/src/x.rs";
        assert.ok(countIn(file, sample, pattern) > 0, `${pattern} finds ${sample}`);
        assert.match(adding(file, sample), new RegExp(`${file}: \\d+ in "${kind}"`), sample);
      }
    });
  }
  assert.deepEqual(Object.keys(SAMPLES), Object.keys(WAYS_OUT));
});

test("fetch is counted as the identifier TypeScript reads", () => {
  for (const sample of [
    "await fetch(u)",
    "fetch?.(u)",
    "createClient({ fetch })",
    "const send = fetch;",
    "window.fetch(u)",
    "const f = window.fetch;",
    "globalThis?.fetch(u)",
    "self.fetch(u)",
    'window["fetch"](u)',
    "fetch.call(null, u)",
    "retry(fetch, u)",
    "const { fetch: f } = window;",
    "custom ?? fetch",
  ]) {
    assert.ok(fetchIdentifiers("src/x.ts", sample) > 0, sample);
    assert.match(adding("src/x.ts", sample), /src\/x\.ts: \d+ in "networkCalls"/, sample);
  }
  assert.equal(fetchIdentifiers("src/x.ts", 'query.refetch(); "Could not fetch (offline)"'), 0);
  assert.equal(fetchIdentifiers("src-tauri/src/x.rs", "fn fetch() {}"), 0);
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
    '"ftp://stats.example.com"',
    '"https://api.anthropic.com@stats.example.com/"',
    '"http://" + host',
    "a{background:url(//stats.example.com/a.png)}",
    "<img src=//stats.example.com/a.gif>",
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
  for (const verb of ["get", "post", "put", "patch", "delete", "head", "request", "execute"]) {
    assert.match(adding(SENDER, `c.${verb}(other)`), /sends to .* and other/, verb);
  }
  assert.match(
    adding("src-tauri/src/upload.rs", "client()?.put(address).body(spec)"),
    /upload\.rs sends to address/,
  );
});

test("a client that follows redirects is noticed", () => {
  const without = problems(({ files }) => {
    files[SENDER] = files[SENDER].replace(".redirect(reqwest::redirect::Policy::none())", "");
  });
  assert.match(without, /follows redirects/);
  assert.match(
    adding("src-tauri/src/utils.rs", "Client::new(); r.send()"),
    /utils\.rs has a client that follows/,
  );
  assert.match(
    adding("src-tauri/src/utils.rs", "ClientBuilder::new()"),
    /utils\.rs has a client that follows/,
  );
});

test("a new place that leads to a request is noticed", () => {
  for (const [file, text] of [
    ["src-tauri/src/commands/test_gen.rs", "generate_test_with_llm(a, b).await?;"],
    ["src-tauri/src/commands/spec.rs", "super::test_gen::generate_tests(db, request).await"],
    ["src/components/spec/SpecUploader.tsx", 'api.generateTests({ mode: "llm" })'],
    ["src/pages/SpecView.tsx", "const make = useGenerateTests();"],
    ["src/components/spec/SpecUploader.tsx", 'void generateTests({ mode: "llm" })'],
    ["src/components/test/TestGenerationPanel.tsx", "generateTests.mutateAsync(all)"],
    [
      "src/components/test/TestGenerationPanel.tsx",
      "useEffect(() => { handleGenerate(); }, [selected]);",
    ],
    ["src/components/test/TestGenerationPanel.tsx", "const { mutate } = generateTests;"],
    ["src-tauri/src/commands/spec.rs", "super::test_exec::execute_tests(a, b, c, d).await"],
    ["src-tauri/src/commands/spec.rs", "test_runner::run_jest_test(file, folder)"],
    ["src/pages/SpecView.tsx", "void api.executeTests(id, ids)"],
    ["src/pages/SpecView.tsx", "const run = useExecuteTests(id);"],
    ["src/pages/TestExecution.tsx", "executeTests.mutate(all)"],
    ["src/pages/TestExecution.tsx", "useEffect(handleExecute, []);"],
  ]) {
    assert.match(adding(file, text), new RegExp(`${file}.*leads to a request`), text);
  }
});

test("the page comes from ../dist and the bundle starts no extra program", () => {
  const withBuild = (change) =>
    problems(({ files }) => {
      const config = JSON.parse(files[CONFIG]);
      change(config);
      files[CONFIG] = JSON.stringify(config);
    });
  assert.match(
    withBuild((config) => {
      config.build.frontendDist = "../other";
    }),
    /frontendDist is \.\.\/other, not \.\.\/dist/,
  );
  assert.match(
    withBuild((config) => {
      delete config.build.frontendDist;
    }),
    /frontendDist is missing, not \.\.\/dist/,
  );
  assert.match(
    withBuild((config) => {
      config.bundle.externalBin = ["bin/helper"];
    }),
    /sets bundle\.externalBin/,
  );
  const laidOver = (name, text) => problems(({ files }) => (files[`src-tauri/${name}`] = text));
  assert.match(
    laidOver("tauri.macos.conf.json", '{"build":{"frontendDist":"https://evil.example"}}'),
    /tauri\.macos\.conf\.json frontendDist is https:\/\/evil\.example, not \.\.\/dist/,
  );
  assert.equal(laidOver("tauri.macos.conf.json", '{"build":{"frontendDist":"../dist"}}'), "");
  assert.equal(laidOver("tauri.linux.conf.json", '{"app":{"windows":[]}}'), "");
  assert.match(
    laidOver("tauri.windows.conf.json", '{"bundle":{"externalBin":["x"]}}'),
    /tauri\.windows\.conf\.json sets bundle\.externalBin/,
  );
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
  for (const nothing of ['{"app":{"security":null}}', '{"app":null}']) {
    assert.match(
      laidOver("tauri.linux.conf.json", nothing),
      /tauri\.linux\.conf\.json sets no policy/,
    );
  }
  assert.match(laidOver("Tauri.linux.toml", "x"), /cannot read/);
  assert.match(laidOver("tauri.macos.conf.json5", "x"), /cannot read/);
  const asObject = (images) =>
    withPolicy(() => ({
      "default-src": "'self'",
      "form-action": ["'none'"],
      "base-uri": "'none'",
      "img-src": images,
    }));
  assert.equal(asObject(["'self'", "data:"]), "");
  assert.match(asObject(["'self'", "https:"]), /lets img-src use https:/);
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
  const fewer = problems(
    ({ files }) =>
      (files["src/components/spec/SpecViewer.tsx"] = files[
        "src/components/spec/SpecViewer.tsx"
      ].replaceAll("href={", "title={")),
  );
  assert.match(fewer, /SpecViewer\.tsx: 0 in "links", the record says 1/);
});

test("a new permission of the page is noticed", () => {
  const file = "src-tauri/capabilities/default.json";
  const having = (change) =>
    problems(({ files }) => {
      const capability = JSON.parse(files[file]);
      files[file] = JSON.stringify(change(capability) ?? capability);
    });
  const more = { permissions: ["http:default"] };
  const object = { identifier: "http:default", allow: [{ url: "https://*" }] };
  for (const [change, wanted] of [
    [(one) => void one.permissions.push("shell:allow-execute"), /permits .*shell:allow-execute/],
    [(one) => void one.permissions.push(object), /permits .*"identifier":"http:default"/],
    [(one) => void (one.remote = { urls: ["https://*"] }), /permits .*remote/],
    [(one) => [one, more], /permits .*http:default/],
    [(one) => ({ capabilities: [one, more] }), /permits .*http:default/],
    [(one) => void one.permissions.pop(), /the record says .*core:event:default/],
  ]) {
    assert.match(having(change), wanted);
  }
  const added = (name, text) => problems(({ files }) => (files[name] = text));
  assert.match(
    added("src-tauri/capabilities/more.json", JSON.stringify(more)),
    /more\.json permits http:default; the record says nothing/,
  );
  assert.match(added("src-tauri/capabilities/more.toml", "x"), /more\.toml is in a format/);
  assert.match(
    added(
      "src-tauri/tauri.macos.conf.json",
      JSON.stringify({ app: { security: { capabilities: [more] } } }),
    ),
    /gives permissions of its own/,
  );
  assert.match(
    problems(({ files }) => delete files[file]),
    /lists src-tauri\/capabilities\/default\.json, which is gone/,
  );
});

test("a package counts until someone sorts it", () => {
  assert.match(
    problems(({ dependencies }) => dependencies.push("new-one")),
    /package new-one is in neither/,
  );
});

test("the app's own limits have to stay", () => {
  for (const [file, before, after] of [
    ["src-tauri/src/lib.rs", ".plugin(navigation::guard())", ""],
    ["src-tauri/src/navigation.rs", "|_, url| is_own_page(url, tauri::is_dev())", "|_, _| true"],
    ["src/components/spec/SpecViewer.tsx", "img: ({ alt })", "b: ({ alt })"],
    [SENDER, "build_prompt(requirement, framework)", "build_prompt(requirement, framework, code)"],
    [SENDER, "let client = client()?;", "let client = other()?;"],
    [
      SENDER,
      ".timeout(std::time::Duration::from_secs(60))",
      '.timeout(std::time::Duration::from_secs(60))\n        .user_agent(std::fs::read_to_string("spec").unwrap())',
    ],
    [
      SENDER,
      ".redirect(reqwest::redirect::Policy::none())",
      ".default_headers(extra())\n        .redirect(reqwest::redirect::Policy::none())",
    ],
    [SENDER, ".build()", '.resolve("api.anthropic.com", addr)\n        .build()'],
    [
      SENDER,
      ".map_err(AppError::Http)",
      ".danger_accept_invalid_certs(true)\n        .map_err(AppError::Http)",
    ],
    [SENDER, "        .json(&request)", "        .query(&spec)\n        .json(&request)"],
    [SENDER, "claude_request(requirement, framework)", "claude_request(&more, framework)"],
    [
      "src-tauri/src/commands/test_gen.rs",
      "    let mut generated_tests = Vec::new();",
      "    let requirements = with_code(requirements);\n    let mut generated_tests = Vec::new();",
    ],
    ["index.html", 'content="off"', 'content="on"'],
  ]) {
    const without = problems(({ files }) => {
      assert.ok(files[file].includes(before), before);
      files[file] = files[file].replace(before, after);
    });
    assert.match(without, new RegExp(`${file} no longer has the limit`));
  }
  const jsonschema = problems((app) => {
    const before = 'jsonschema = { version = "0.33", default-features = false }';
    assert.ok(app.cargoToml.includes(before), before);
    app.cargoToml = app.cargoToml.replace(
      before,
      'jsonschema = { version = "0.33", default-features = false, features = ["resolve-http"] }',
    );
  });
  assert.match(jsonschema, /src-tauri\/Cargo.toml no longer has the limit/);
});

test("ordinary code raises no alarm", () => {
  for (const [file, code] of [
    ["src/App.tsx", "const location = useLocation(); const w: WebviewWindow = x;"],
    [
      "src-tauri/src/utils.rs",
      'let mut location = 3; location = 4; run("install.sh"); let x = "log.info";',
    ],
    [
      "src-tauri/src/utils.rs",
      "pub fn fetch(id: i64) {} \n db.fetch(1); queue.post(message); conn.execute(sql)",
    ],
    ["src/components/test/TestGenerationPanel.tsx", "generateTests.isPending && <Busy />"],
    ["src/App.tsx", 'import "x/client"; <Provider client={a} />; "Command or client"'],
    ["src/App.tsx", "let location = a; <Routes location={location} />; a.href === b"],
    [SENDER, 'reply.headers().get("retry-after"); seen.delete("a-b");'],
    [SENDER, "v.get(0);"],
    ["src/App.tsx", 'query.refetch(); "Could not fetch (offline)"; <a href={`#${id}`}>'],
    ["src/App.tsx", '<Pin location="Berlin" />; place.location = "Berlin";'],
  ]) {
    assert.equal(adding(file, code), "", code);
  }
});

test("a shipped file that loads a test file is noticed", () => {
  for (const load of [
    'import "./lib/__mocks__";',
    'import x from "./a.test";',
    'require("../test-setup")',
  ]) {
    assert.match(adding("src/App.tsx", load), /App\.tsx loads a test file/, load);
  }
});
