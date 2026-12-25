// Compares what the app tells people it sends (src/lib/outbound.json) with the
// shipped source. It checks where data can go, not what is in it: whoever adds
// a call has to write that part, and a person has to read it.
//   1. window rules: the page itself may not connect, load or post anywhere
//   2. addresses: every URL, bare domain or IP written in the source
//   3. ways out: network calls, started programs and opened links, by file
//   4. senders: who calls the functions that send
//   5. packages: every direct dependency is sorted into networked or offline
// It does not read the packages themselves, and it can be fooled by code that
// is written to fool it.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SHIPPED = ["src", "src-tauri/src", "src-tauri/capabilities", "src-tauri/build.rs", "public"];
const SHIPPED_FILES = ["index.html", "src-tauri/tauri.conf.json", "src-tauri/Info.plist"];
const TEXT_FILE = /\.(rs|[cm]?[jt]sx?|json|html|css|svg|plist|toml)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const IMPORTS_TEST =
  /\b(from|import|require)\b[\s(]*["'`][^"'`\n]*\.(test|spec)(\.[cm]?[jt]sx?)?["'`]/;
const LOOPBACK = /^((ipc\.)?localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
const NAMESPACE = /^https?:\/\/www\.w3\.org\/(1999|2000)\/[\w/]+$/;

// What the page may use. Anything else in the window rules is a way out.
const PAGE_SOURCES = new Set([
  "'self'",
  "'none'",
  "data:",
  "blob:",
  "ipc:",
  "http://ipc.localhost",
]);
// These do not fall back to default-src, so they must be written out.
const PAGE_RULES = ["default-src", "form-action", "base-uri"];

const WAYS_OUT = {
  networkCalls: [
    // Rust
    /\breqwest\b/g,
    /\.send\s*\(\s*\)/g,
    /\b(ureq|hyper|isahc|surf|tungstenite|tokio_tungstenite)::/g,
    /\b(TcpStream|TcpListener|UdpSocket|ToSocketAddrs)\b/g,
    /\b(RemoteCallbacks|FetchOptions|PushOptions|RepoBuilder|find_remote|remote_anonymous|Repository::clone)\b/g,
    // JavaScript
    /\bfetch\b\s*(\(|\]|\?\.|["'`]\s*\])/g,
    /\b(XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|WebTransport|sendBeacon|importScripts)\b/g,
    /\baxios\b/g,
    /@tauri-apps\/plugin-(http|websocket|upload|opener|shell)/g,
  ],
  programs: [/\bCommand::new\b/g, /\bsidecar\b/g],
  links: [
    /\bwindow\s*\.\s*open\b/g,
    /\blocation\s*\.\s*(assign|replace|href)\b|\blocation\s*=(?!=)/g,
    /\btarget\s*[=:]\s*["'{]+_/g,
    /\bopen_?url\b/gi,
    /<webview\b|http-equiv/gi,
  ],
};

const URL_TEXT = /\b(https?|wss?|ftp):\/\/([^\s"'`<>\\)]*)/gi;
const BARE_DOMAIN =
  /["'`]((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|ai|app|co|cloud|xyz|me|info|us|uk|eu|sh))(?=["'`/:])/gi;
const BARE_IP = /["'`](\d{1,3}(?:\.\d{1,3}){3})(?=["'`/:])/g;

function walk(path, out = []) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return out;
  }
  if (stat.isDirectory()) for (const name of readdirSync(path)) walk(join(path, name), out);
  else if (TEXT_FILE.test(path) && !TEST_FILE.test(path)) out.push(path);
  return out;
}

export function readShipped(root) {
  const files = {};
  for (const path of [...SHIPPED, ...SHIPPED_FILES].flatMap((p) => walk(join(root, p)))) {
    files[relative(root, path).split(sep).join("/")] = readFileSync(path, "utf8");
  }
  return files;
}

/** Direct dependencies that ship: declared ones, and any other the page imports. */
export function dependencyNames(packageJson, cargoToml, files = {}) {
  const npm = Object.keys(JSON.parse(packageJson).dependencies ?? {});
  for (const [file, text] of Object.entries(files)) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const [, name] of text.matchAll(
      /(?:^\s*(?:import|export)\b[^"'`;()=]*\bfrom\s*|^\s*import\s*|^\s*\}\s*from\s*|\b(?:import|require)\s*\(\s*)["'`]((?:@[\w.-]+\/)?[\w][\w.-]*)(?:\/[^"'`]*)?["'`]/gm,
    )) {
      npm.push(name);
    }
  }
  const cargo = [];
  let inDependencies = false;
  for (const line of cargoToml.split("\n")) {
    const table = line.match(/^\s*\[(.+)\]\s*$/)?.[1];
    if (table) {
      inDependencies = /(^|\.)dependencies$/.test(table);
      const single = table.match(/(?:^|\.)dependencies\.([\w-]+)$/)?.[1];
      if (single) cargo.push(single);
    } else if (inDependencies) {
      const name = line.match(/^\s*([\w-]+)\s*(=|\.)/)?.[1];
      if (name) cargo.push(name);
    }
  }
  return [...new Set([...npm, ...cargo])];
}

function pageProblems(config) {
  const { csp } = JSON.parse(config).app?.security ?? {};
  if (typeof csp !== "string")
    return ["the window has no rules (csp), so the page can connect anywhere"];
  const rules = new Map(
    csp.split(";").map((rule) => {
      const [name, ...sources] = rule.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  const problems = PAGE_RULES.filter((name) => !rules.has(name)).map(
    (name) => `the window rules leave out ${name}`,
  );
  for (const [name, sources] of rules) {
    if (sources.length === 0) problems.push(`the window rule ${name} is empty`);
    for (const source of sources) {
      const inlineStyle = name === "style-src" && source === "'unsafe-inline'";
      if (!PAGE_SOURCES.has(source) && !inlineStyle) {
        problems.push(`the window rule ${name} allows ${source}`);
      }
    }
  }
  return problems;
}

/** Returns one plain sentence per mismatch. An empty list means the text is true. */
export function findUndeclared({ outbound, files, dependencies }) {
  const problems = pageProblems(files["src-tauri/tauri.conf.json"]);
  const hosts = new Set(outbound.destinations.map((d) => d.host.toLowerCase()));
  const { audit } = outbound;
  const { notContacted } = audit;
  const seenHosts = new Set();

  const checkHost = (file, host, shown) => {
    const name = host.toLowerCase();
    if (hosts.has(name)) seenHosts.add(name);
    else if (!LOOPBACK.test(name)) {
      problems.push(`${file} names an address the privacy text does not mention: ${shown}`);
    }
  };

  for (const [file, text] of Object.entries(files)) {
    if (file === "src/lib/outbound.json") continue;
    if (IMPORTS_TEST.test(text)) {
      problems.push(`${file} loads a test file, which this check does not read`);
    }
    for (const [url, , rest] of text.matchAll(URL_TEXT)) {
      if (notContacted.includes(url) || NAMESPACE.test(url)) continue;
      const host = rest.replace(/^[^/@]*@/, "").match(/^(\[[^\]]*\]|[^/:?#;]*)/)[0];
      checkHost(file, host || "(built at run time)", url);
    }
    for (const [, host] of text.matchAll(BARE_DOMAIN)) {
      if (!notContacted.includes(host)) checkHost(file, host, host);
    }
    for (const [, host] of text.matchAll(BARE_IP)) checkHost(file, host, host);

    for (const [kind, patterns] of Object.entries(WAYS_OUT)) {
      const found = patterns.reduce((n, re) => n + [...text.matchAll(re)].length, 0);
      const declared = audit[kind][file] ?? 0;
      if (found !== declared) {
        problems.push(`${file}: ${found} in "${kind}", the privacy record says ${declared}`);
      }
    }
  }

  for (const [name, declared] of Object.entries(audit.senders)) {
    const word = new RegExp(`\\b${name}\\b`);
    const users = Object.keys(files).filter(
      (f) => f !== "src/lib/outbound.json" && word.test(files[f]),
    );
    for (const file of users) {
      if (!declared.includes(file)) problems.push(`${file} uses ${name}, which sends data out`);
    }
    for (const file of declared) {
      if (!users.includes(file)) problems.push(`the privacy record says ${file} uses ${name}`);
    }
  }
  for (const host of hosts) {
    if (!seenHosts.has(host)) problems.push(`the privacy text names ${host}, but no code uses it`);
  }
  for (const kind of Object.keys(WAYS_OUT)) {
    for (const file of Object.keys(audit[kind])) {
      if (!(file in files)) problems.push(`the privacy record lists ${file}, which is gone`);
    }
  }
  const sorted = new Set([...audit.networkPackages, ...audit.offlinePackages]);
  for (const name of dependencies) {
    if (!sorted.has(name)) {
      problems.push(`package ${name} is not sorted into networked or offline packages`);
    }
  }
  for (const name of sorted) {
    if (!dependencies.includes(name))
      problems.push(`the privacy record lists package ${name}, which is gone`);
  }
  return problems;
}
