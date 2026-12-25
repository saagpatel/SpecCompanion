import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dependencyNames, readShipped, refuseReplacements, shippedCode } from "./shipped.mjs";

const squeeze = (text) => text.replace(/\s/g, "");

test("comments and tests do not count", () => {
  for (const [file, text, left] of [
    ["x.ts", "a // see https://docs.example.com and fetch(x)\nb", "ab"],
    ["x.tsx", "<p>{/* fetch(u) */}{a}</p>; /* new WebSocket(u)\n */ b", "<p>{}{a}</p>;b"],
    ["x.rs", 'a /// See https://docs.rs/git2\nb /* c /* d */ don"t e */ f', "abf"],
    ["x.ts", "/** @see //docs.example.com */ fetch(u);", "fetch(u);"],
    [
      "x.ts",
      "/** @see {@link Foo} // old\n * @param // x */ function f(a) { b(a) }",
      "functionf(a){b(a)}",
    ],
    ["x.css", "a{} /* https://docs.example.com */ b{}", "a{}b{}"],
    ["x.html", "<!-- https://docs.example.com --><p>", "<p>"],
    ["x.htm", "<!-- https://docs.example.com --><p>", "<p>"],
    [
      "x.html",
      '<!--><script src="a"></script><!-- <script>b</script> -->',
      '<scriptsrc="a"></script>',
    ],
    ["x.plist", '<!DOCTYPE plist PUBLIC "x" "http://www.apple.com/x.dtd"><plist>', "<plist>"],
    ["x.rs", "#[cfg(test)] mod tests {}\nfn a() { b() }", "fna(){b()}"],
    ["x.rs", 'mod a { #[cfg(test)] mod t { fn x() { "}" } }\n fn c() {} }', "moda{fnc(){}}"],
    ["x.rs", "#[cfg(test)]\n#[allow(x)]\npub(crate) fn a() { send() }\nfn b() {}", "fnb(){}"],
    ["x.rs", "#[cfg(test)]\nuse a::B;\nfn c() {}", "#[cfg(test)]usea::B;fnc(){}"],
  ]) {
    assert.equal(squeeze(shippedCode(file, text)), left, text);
  }
});

test("a mark on a part of something hides nothing behind it", () => {
  const sends = 'impl Backend { fn a() { Command::new("curl") } }';
  for (const code of [
    `enum Backend { Real, #[cfg(test)] Fake }\n${sends}`,
    `struct Backend { #[cfg(test)] fake: bool, }\n${sends}`,
    `fn b() { C { #[cfg(test)] fake, } }\n${sends}`,
    `fn b() { match x { #[cfg(test)] Fake => 1, _ => { 2 } } }\n${sends}`,
    `enum E { A(#[cfg(test)] fn(u8), u8) }\n${sends}`,
    `struct F(#[cfg(test)] unsafe fn(), u8);\n${sends}`,
  ]) {
    assert.equal(shippedCode("x.rs", code), code);
  }
});

test("nothing hides behind what only looks like a comment", () => {
  for (const [file, code] of [
    ["x.ts", 'const a = "//"; fetch(u)'],
    ["x.ts", "const a = `/*`; fetch(u)"],
    ["x.ts", 'const h = u.replace(/^https?:\\/\\//, ""); await fetch(h);'],
    ["x.ts", 'const b = u.replace(/\\/*$/, ""); await fetch(b); const c = "*/";'],
    ["x.ts", 'const c = s.replace(/`/g, ""); const d = `https://x.example.com`;'],
    ["x.ts", "const e = `${`//`}`; fetch(v)"],
    ["x.tsx", "const p = <p>See https://x.example.com {fetch(u)}</p>;"],
    ["x.tsx", "const p = <p>// {fetch(u)}</p>;"],
    ["x.rs", 'let a = \'"\'; send("https://x.example.com")'],
    ["x.rs", 'let a = r#"/* " "#; b()'],
    ["x.rs", 'let a = br"\\"; b("//")'],
    ["x.rs", "fn f<'a>(x: &'a str) { g(\"//\") }"],
    ["x.rs", 'let a = cr#"/* " "#; b()'],
    ["x.rs", `let a = ['\u{1F600}','"']; send("//x.example.com")`],
    ["x.json", '{"a": "https://x.example.com"}'],
    ["x.css", 'a{content:"/*"} b{background:url(https://x.example.com)} c{content:"*/"}'],
    ["x.css", "a{background:url(/*)} b{background:url(https://x.example.com/*/)}"],
    ["x.css", "a{background:url(a\\)/*)} b{background:url(//x.example.com)} /*"],
    ["x.html", "<title><!--</title><script src=x></script><title>--></title>"],
    ["x.html", "<noscript><!--</noscript><img src=//x.example.com><textarea>--></textarea>"],
    ["x.svg", '<!DOCTYPE svg [<!ENTITY a SYSTEM "https://x.example.com">]><svg/>'],
    ["x.html", '<script>a = "<!--"; fetch(u); b = "-->"</script>'],
    ["x.html", '<p title="<!--"><script src="//x.example.com"></script><p title="-->">'],
    ["x.scss", "$a: '//x.example.com'; // @import"],
    ["x.svg", "<![CDATA[<!--]]><image href='//x.example.com'/><![CDATA[-->]]>"],
  ]) {
    assert.equal(shippedCode(file, code), code);
  }
});

test("only files that do not ship are left out", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "outbound-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const files = {
    "index.html": "a",
    "public/smoke.test.js": "ships",
    "public/__mocks__/a.js": "ships",
    "src/App.tsx": 'import "./lib/send.spec";',
    "src/lib/send.spec.ts": "ships",
    "src/__mocks__/tauri.ts": "ships",
    "src-tauri/build.rs": "ships",
    "src-tauri/Info.plist": "ships",
    "src-tauri/capabilities/default.json": "{}",
    "src-tauri/tauri.conf.json": "{}",
    "src-tauri/tauri.macos.conf.json": "{}",
    "src-tauri/tauri.linux.conf.json5": "{}",
    "src-tauri/tauri.app-store.conf.json": "{}",
    "src-tauri/permissions/own.toml": "ships",
    "src-tauri/src/main.rs": "#[cfg(test)] mod shared;",
    "src-tauri/src/shared.rs": "ships",
    "public/a.svg": "ships",
    "src/a.css": "ships",
    "src/a.scss": "ships",
    "public/old.htm": "ships",
    "public/OLD.HTML": "ships",
    "src-tauri/src/lib.rs":
      "// #[cfg(test)] mod utils;\nmod utils;\nmod shared;\n#[cfg(test)]\nmod only_test;\n#[cfg(test)]\nmod net;\n#[cfg(not(test))]\nmod net;\n#[cfg(test)]\nmod tests {\n    fetch(u);\n}\nfn last() {}\n",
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
  assert.deepEqual(left, ["src-tauri/src/only_test.rs", "src-tauri/src/only_test/deep.rs"]);
  assert.doesNotMatch(shipped["src-tauri/src/lib.rs"], /fetch/);
  assert.match(shipped["src-tauri/src/lib.rs"], /fn last/);
  writeFileSync(
    join(folder, "src-tauri/src/main.rs"),
    '#[cfg(test)] mod net;\n#[path = "net.rs"]\nmod real;',
  );
  assert.throws(() => readShipped(folder), /not understood/);
  for (const taken of ['include!("../sender.inc");', 'include ! { "../sender.inc" }']) {
    writeFileSync(join(folder, "src-tauri/src/main.rs"), taken);
    assert.throws(() => readShipped(folder), /include! is not understood/, taken);
  }
  writeFileSync(join(folder, "src-tauri/src/main.rs"), 'include_str!("x.json");');
  readShipped(folder);
});

test("a file it cannot read stops it, a picture does not", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "outbound-"));
  t.after(() => rmSync(folder, { recursive: true }));
  mkdirSync(join(folder, "public"));
  mkdirSync(join(folder, "src-tauri"));
  for (const name of ["a.png", "b.woff2", "c.ttf", "d.otf", "e.avif"])
    writeFileSync(join(folder, "public", name), "");
  assert.deepEqual(readShipped(folder), {});
  for (const name of ["public/sender.wasm", "public/a.pdf", "public/plain"]) {
    writeFileSync(join(folder, name), "");
    assert.throws(() => readShipped(folder), /cannot read this kind/, name);
    rmSync(join(folder, name));
  }
  for (const name of [
    "Cargo.toml",
    ".cargo",
    "src-tauri/.cargo",
    ".pnpmfile.cjs",
    ".pnpmfile.mjs",
    ".npmrc",
  ]) {
    writeFileSync(join(folder, name), "");
    assert.throws(() => readShipped(folder), /does not read this/, name);
    rmSync(join(folder, name));
  }
});

test("every package counts, declared or only imported", () => {
  const files = {
    "src/x.ts":
      'import {\n  a,\n} from "hidden/sub";\nimport "side";\nawait import("@hidden/two");\nexport * from "./own";\nimport a from "./a"; import { b } from "same-line"; const c = require("old");\ns.replace(/`/g, ""); await import("behind-a-regex"); u.replace(/https?:\\/\\//, ""); import("behind-another");',
    "src/a.css": '@import "evil-package/x.css"; @plugin "evil-plugin"; @config "evil-config";',
    "src/b.scss": '@reference "evil-ref"; @forward "evil-forward"; @use "evil-use";',
    "index.html": '<script type="module">import "evil-inline";</script>',
  };
  const cargo =
    '[dependencies]\nserde = "1"\n[dependencies.big-one]\nversion = "1"\n[build-dependencies]\ntool = "1"\n[target."cfg(unix)".dependencies]\nlibc = "0.2"\n';
  const page =
    '{"dependencies":{"react":"npm:preact@10","b":"npm:@c/d@1"},"optionalDependencies":{"tracker":"1"},"devDependencies":{"tool":"1"}}';
  assert.deepEqual(dependencyNames(page, cargo, files), [
    "react",
    "preact",
    "b",
    "@c/d",
    "tracker",
    "hidden",
    "side",
    "@hidden/two",
    "same-line",
    "old",
    "behind-a-regex",
    "behind-another",
    "evil-package",
    "evil-plugin",
    "evil-config",
    "evil-ref",
    "evil-forward",
    "evil-use",
    "evil-inline",
    "serde",
    "big-one",
    "tool",
    "libc",
  ]);
});

test("a dependency counts however Cargo.toml writes it", () => {
  const names = (cargo) => dependencyNames("{}", cargo);
  for (const [cargo, wanted] of [
    ['[dependencies] # shipped\na = "1" # one\n"b-c" = "1"\nd.version = "1"', ["a", "b-c", "d"]],
    ['["dependencies"]\na = "1"\n[[bin]]\nname = "x"', ["a"]],
    ['[ dependencies . "a-b" ] # [x]\nversion = "1"', ["a-b"]],
    ["[target.'cfg(any(unix, windows))'.dependencies] # x\na = \"1\"", ["a"]],
    ['[dependencies]\nfine = { version = "1", package = "git2" }', ["fine", "git2"]],
    ['[dependencies.fine]\npackage = "git2"', ["fine", "git2"]],
    [
      '[dev-dependencies]\na = { package = "b", path = "../b" }\n[target.x.build-dependencies.c]\nversion = "1"',
      ["c"],
    ],
    ['[build-dependencies]\na = { version = "1", package = "b" }', ["a", "b"]],
    ['[package]\nbuild = "build.rs"\n[lib]\nname = "x"\n[features]\npath = []', []],
    ["[package]\nbuild = false", []],
    ['[package]\ndescription = "Reads dependencies" # dependencies', []],
  ]) {
    assert.deepEqual(names(cargo), wanted, cargo);
  }
  for (const cargo of [
    'dependencies = { a = "1" }',
    'dependencies.a = "1"',
    "[dependencies.a.b]",
    `target.'cfg(target_os = "macos")'.dependencies.curl = "1"`,
    "[target]\nx = { dependencies = {} }",
    '[patch.crates-io]\nreqwest = { git = "https://x.example.com/r" }',
    '["patch"."https://github.com/a/b"]\nc = { path = "../c" }',
    'patch.crates-io.reqwest = { path = "../r" }',
    "[patch.crates-io]",
    "[replace]",
    'patch.crates-io.reqwest = "1"',
    '[replace]\n"reqwest:0.12.0" = { path = "../r" }',
    '[dependencies]\nreqwest = { git = "https://x.example.com/r" }',
    '[dependencies.reqwest]\npath = "../r"',
    '[dependencies]\nreqwest = { version = "1", registry = "mine" }',
    '[dependencies]\nreqwest = { version = "1", registry-index = "https://x.example.com/index" }',
    '[package]\nworkspace = "../other"',
    '[build-dependencies]\ntauri-build = { git = "https://x.example.com/r" }',
    '[target.x.build-dependencies.cc]\npath = "../cc"',
    'build-dependencies = { a = "1" }',
    '[lib]\npath = "other/lib.rs"',
    '[[bin]]\nname = "x"\npath = "other/main.rs"',
    'lib.path = "other/lib.rs"',
    '[package]\nbuild = "other.rs"',
  ]) {
    assert.throws(() => names(cargo), /not understood/, cargo);
  }
});

test("a package put in place of another stops it", () => {
  const plain =
    'minimumReleaseAge: 1440\nminimumReleaseAgeExclude:\n  - foo\nallowBuilds:\n  esbuild: true\n# why\noverrides:\n  "a@^7": 7.1.2\n  b: ^1.2.3 # c\n  \'c\': ">=1.2 <2 || 3.x"\n  a>b: 1.0.0\n';
  refuseReplacements("{}", plain);
  for (const line of [
    "  react: npm:other@1",
    '  "react": "npm:other@1"',
    "  react: link:../other",
    "  react: file:../other",
    "  react: https://x.example.com/r.tgz",
    "  react: github:a/b",
    "  react: $other",
    "  ? react",
  ]) {
    assert.throws(() => refuseReplacements("{}", plain + line), /in place of another/, line);
  }
  for (const line of ["patchedDependencies:", "overrides: { react: npm:other@1 }", "catalog:"]) {
    assert.throws(() => refuseReplacements("{}", plain + line), /does not know this setting/, line);
  }
  for (const page of [
    '{"pnpm":{"overrides":{"a":"npm:b@1"}}}',
    '{"resolutions":{"a":"npm:b@1"}}',
    '{"overrides":{"a":"npm:b@1"}}',
  ]) {
    assert.throws(() => refuseReplacements(page, plain), /in place of another/, page);
  }
  for (const from of ["github:a/b", "file:../b", "https://x.example.com/b.tgz"]) {
    const page = JSON.stringify({ dependencies: { b: from } });
    assert.throws(() => dependencyNames(page, ""), /source of b is not understood/, from);
  }
});

test("the page may take in only what this check reads", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "outbound-"));
  t.after(() => rmSync(folder, { recursive: true }));
  for (const place of ["src/lib", "src-tauri", "public"])
    mkdirSync(join(folder, place), { recursive: true });
  writeFileSync(join(folder, "public/logo.png"), "");
  const reading = (file, text) => {
    writeFileSync(join(folder, file), text);
    try {
      return Object.keys(readShipped(folder)).length;
    } finally {
      rmSync(join(folder, file));
    }
  };
  for (const [file, text] of [
    ["src/lib/a.ts", 'import "../../other/send";'],
    ["src/lib/a.ts", 'export * from "/other/send";'],
    ["src/lib/a.ts", 'await import("../../other/send.ts?raw");'],
    ["src/lib/a.ts", "await import(`../../${name}`);"],
    ["src/lib/a.ts", 'import.meta.glob("../../other/*.ts");'],
    ["src/lib/a.ts", 'import.meta.glob(["./*.ts", "/other/*.ts"]);'],
    ["src/lib/a.ts", 'import.meta.glob("./*.ts", { base: "../../other" });'],
    ["src/lib/a.ts", "import.meta.glob(names);"],
    ["src/lib/a.ts", 'new Worker(new URL("../../other/w.ts", import.meta.url));'],
    ["src/a.css", '@import "../other/a.css";'],
    ["src/a.css", '@plugin "../other/plugin.js";'],
    ["src/a.css", '@config "../other/tailwind.config.js";'],
    ["src/a.css", '@reference "../other/a.css";'],
    ["src/a.css", '@forward "../other/a.css";'],
    ["src/a.css", "a { background: url(../other/a.svg); }"],
    ["src/lib/a.ts", 'import "#send";'],
    ["index.html", '<script type="module" src="/other/send.ts"></script>'],
    ["index.html", '<script type="module" src="other/send.ts"></script>'],
    ["index.html", '<link rel="stylesheet" href="./other/a.css">'],
    ["index.html", '<script type="module">import "/other/send.ts";</script>'],
    ["index.html", '<script type="module">import "#send";</script>'],
  ]) {
    assert.throws(() => reading(file, text), /does not read|not understood/, text);
  }
  for (const [file, text] of [
    ["src/lib/a.ts", 'import "../own"; import "/src/own"; import ".."; import "react";'],
    ["src/lib/a.ts", 'import.meta.glob("../pages/*.tsx"); new URL("./w.ts", import.meta.url);'],
    [
      "src/a.css",
      '@import "tailwindcss"; a { background: url("/logo.png") url(data:image/png,x); }',
    ],
    ["index.html", '<img src="data:image/png,x"><link href="https://x.example.com/a.css">'],
    ["index.html", '<link href="/logo.png"><a href="#x"></a><script src="/src/main.tsx"></script>'],
  ]) {
    assert.equal(reading(file, text), 1, text);
  }
});
