// Compares the shipped source with src/lib/outbound.json, which holds what the
// app tells people it sends. It fails when the source reaches somewhere, or
// asks for something to be sent, in a place the record does not list. What is
// sent and when is for a person to write, and for a person to read.
//
// It looks at the source as text. It does not look inside packages, and code
// written to fool it can fool it.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const SHIPPED = ["src", "src-tauri/src", "src-tauri/capabilities", "public"];
const SHIPPED_FILES = ["index.html", "src-tauri/build.rs", "src-tauri/Info.plist"];
const TAURI_CONFIG = /^(tauri(\.\w+)?\.conf\.json5?|Tauri(\.\w+)?\.toml)$/;
const TEXT_FILE = /\.(rs|[cm]?[jt]sx?|json|html|css|svg|plist|toml)$/;
const TEST_FILE = /^src\/(.*\.(test|spec)\.[cm]?[jt]sx?|(.*\/)?__mocks__\/.*|test-setup\.ts)$/;
const LOADS_TEST =
  /\b(from|import|require)\b[\s(]*["'`][^"'`\n]*(\.(test|spec)(\.[cm]?[jt]sx?)?|__mocks__(\/[^"'`\n]*)?|test-setup(\.ts)?)["'`]/;

const LOOPBACK = /^((ipc\.)?localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
const NAMESPACE = /^https?:\/\/www\.w3\.org\/(1999|2000)\/[\w/]+$/;
const ADDRESSES = [
  /\b(?:https?|wss?|ftp):\/\/([^\s"'`<>\\)]*)/gi,
  /["'`]\/\/([\w-]+\.[^\s"'`<>\\)]*)/g,
  /["'`]((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|ai|app|co|cloud|xyz|me|us|uk|eu|de|fr|tech|site|online))(?=["'`/:])/gi,
  /["'`](\d{1,3}(?:\.\d{1,3}){3})(?=["'`/:])/g,
];

// What the page may use. Anything else in the policy is a way out.
const PAGE_SOURCES = new Set(
  "'self' 'none' data: blob: ipc: http://ipc.localhost http://localhost:1420".split(" "),
);
// These do not fall back to default-src, so they must be written out.
const PAGE_RULES = ["default-src", "form-action", "base-uri"];

export const WAYS_OUT = {
  networkCalls: [
    /\breqwest\b/g,
    /\.send\s*\(\s*\)/g,
    /\b(ureq|hyper|isahc|surf|tungstenite|tokio_tungstenite)::/g,
    /\b(TcpStream|TcpListener|UdpSocket|ToSocketAddrs)\b/g,
    /\b(RemoteCallbacks|(Fetch|Push)Options|RepoBuilder|find_remote|remote_anonymous)\b/g,
    /\bRepository::clone\w*|\bsubmodules?\s*\(|\.clone_recurse\b/g,
    /(?<![\w.]|\bfn |\bfunction )(window\.|globalThis\.|self\.)?fetch\s*(\(|\?\.)/g,
    /\b(XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|WebTransport|sendBeacon|importScripts)\b/g,
    /\baxios\b/g,
    /@tauri-apps\/plugin-(http|websocket|upload)\b/g,
  ],
  programs: [
    /\bCommand::new\b/g,
    /\bsidecar\b/g,
    /\b(ShellExt|tauri_plugin_shell)\b|\.shell\s*\(\s*\)|plugin:shell|@tauri-apps\/plugin-shell/g,
  ],
  links: [
    /\bwindow\s*\.\s*open\b/g,
    /\blocation\s*\.\s*(assign|replace|href)\b|\bwindow\.location\s*=(?!=)/g,
    /\bhref=\{/g,
    /\b(OpenerExt|open_url|open_path|openUrl|openPath)\b|\.opener\s*\(\s*\)|plugin:opener|@tauri-apps\/plugin-opener/g,
    /<webview\b|http-equiv/gi,
  ],
};

function walk(root, path, out = []) {
  let stat;
  try {
    stat = statSync(join(root, path));
  } catch {
    return out;
  }
  if (stat.isDirectory()) {
    for (const name of readdirSync(join(root, path))) walk(root, `${path}/${name}`, out);
  } else if (TEXT_FILE.test(path) && !TEST_FILE.test(path)) out.push(path);
  return out;
}

// Texts come first in each pattern, so a "//" inside one is not taken for a comment.
const RUST =
  /r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\.|[^'\\])'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const SCRIPT =
  /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

export function withoutComments(file, text) {
  const pattern = file.endsWith(".rs") ? RUST : /\.[cm]?[jt]sx?$/.test(file) ? SCRIPT : null;
  if (!pattern) return text;
  return text.replace(pattern, (found) => (/^\/[/*]/.test(found) ? " " : found));
}

/** The shipped source without comments and tests, by path. */
export function readShipped(root) {
  const config = readdirSync(join(root, "src-tauri")).filter((name) => TAURI_CONFIG.test(name));
  const paths = [...SHIPPED, ...SHIPPED_FILES, ...config.map((name) => `src-tauri/${name}`)];
  const files = {};
  for (const path of paths.flatMap((p) => walk(root, p))) {
    const text = withoutComments(path, readFileSync(join(root, path), "utf8"));
    files[path] = path.endsWith(".rs")
      ? text.replace(/#\[cfg\(test\)\]\s*mod\s+\w+\s*\{[\s\S]*?^\}/gm, "")
      : text;
  }
  // The compiler leaves out a module when every line that declares it is marked as a test.
  for (const [file, text] of Object.entries(files)) {
    if (!file.endsWith(".rs")) continue;
    const folder = file.replace(/(\/(lib|main|mod))?\.rs$/, "");
    const declared = [
      ...text.matchAll(/(#\[cfg\(test\)\]\s*)?(?:pub(?:\([^)]*\))?\s+)?\bmod\s+(\w+)\s*;/g),
    ];
    for (const [, , name] of declared) {
      if (declared.some(([, isTest, other]) => other === name && !isTest)) continue;
      for (const path of Object.keys(files)) {
        if (path === `${folder}/${name}.rs` || path.startsWith(`${folder}/${name}/`)) {
          delete files[path];
        }
      }
    }
  }
  return files;
}

/** Direct dependencies that ship: declared ones, and any other the page imports. */
export function dependencyNames(packageJson, cargoToml, files = {}) {
  const names = Object.keys(JSON.parse(packageJson).dependencies ?? {});
  for (const [file, text] of Object.entries(files)) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const [, name] of text.matchAll(
      /(?:^\s*(?:import|export)\b[^"'`;()=]*\bfrom\s*|^\s*import\s*|^\s*\}\s*from\s*|\b(?:import|require)\s*\(\s*)["'`]((?:@[\w.-]+\/)?[\w][\w.-]*)(?:\/[^"'`]*)?["'`]/gm,
    )) {
      names.push(name);
    }
  }
  let inDependencies = false;
  for (const line of cargoToml.split("\n")) {
    const table = line.match(/^\s*\[(.+)\]\s*$/)?.[1];
    if (table) {
      inDependencies = /(^|\.)dependencies$/.test(table);
      const single = table.match(/(?:^|\.)dependencies\.([\w-]+)$/)?.[1];
      if (single) names.push(single);
    } else if (inDependencies) {
      const name = line.match(/^\s*([\w-]+)\s*(=|\.)/)?.[1];
      if (name) names.push(name);
    }
  }
  return [...new Set(names)];
}

function policyProblems(files) {
  const problems = [];
  const check = (file, csp) => {
    if (typeof csp !== "string") {
      problems.push(`${file} sets no policy (csp), so the page can reach anywhere`);
      return;
    }
    const rules = new Map(
      csp.split(";").map((rule) => {
        const [name, ...sources] = rule.trim().split(/\s+/);
        return [name, sources];
      }),
    );
    for (const name of PAGE_RULES) {
      if (!rules.get(name)?.length) problems.push(`the policy in ${file} leaves out ${name}`);
    }
    for (const [name, sources] of rules) {
      for (const source of sources) {
        const inlineStyle = name === "style-src" && source === "'unsafe-inline'";
        if (!PAGE_SOURCES.has(source) && !inlineStyle) {
          problems.push(`the policy in ${file} lets ${name} use ${source}`);
        }
      }
    }
  };
  const main = "src-tauri/tauri.conf.json";
  check(main, JSON.parse(files[main]).app?.security?.csp);
  for (const [file, text] of Object.entries(files)) {
    const [, name] = file.match(/^src-tauri\/([^/]+)$/) ?? [];
    if (file === main || !name || !TAURI_CONFIG.test(name)) continue;
    // Tauri lays these over the main one, for one system each.
    if (!name.endsWith(".json")) problems.push(`${file} is in a format this check cannot read`);
    else if ("csp" in (JSON.parse(text).app?.security ?? {}))
      check(file, JSON.parse(text).app.security.csp);
  }
  return problems;
}

/** The text from `start` up to the bracket that closes the call. */
function argument(text, start) {
  let depth = 1;
  let end = start;
  for (; end < text.length && depth > 0; end++) {
    if (text[end] === "(") depth++;
    if (text[end] === ")") depth--;
  }
  return text.slice(start, end - 1).trim();
}

const count = (text, pattern) => [...text.matchAll(pattern)].length;

/** One plain sentence for each place that does not match the record. */
export function findUndeclared({ outbound, files, dependencies }) {
  const { audit } = outbound;
  const problems = policyProblems(files);
  const hosts = new Set(outbound.destinations.map((d) => d.host.toLowerCase()));
  const source = Object.entries(files).filter(([file]) => file !== "src/lib/outbound.json");
  const seen = new Set();

  for (const [file, text] of source) {
    if (LOADS_TEST.test(text))
      problems.push(`${file} loads a test file, which this check does not read`);

    for (const [shown, rest] of ADDRESSES.flatMap((pattern) => [...text.matchAll(pattern)])) {
      const plain = shown.replace(/^["'`]/, "");
      if (audit.notContacted.includes(plain) || NAMESPACE.test(plain)) continue;
      const host = rest
        .replace(/^[^/@]*@/, "")
        .match(/^(\[[^\]]*\]|[^/:?#;]*)/)[0]
        .toLowerCase();
      if (hosts.has(host)) seen.add(host);
      else if (!LOOPBACK.test(host)) {
        problems.push(
          `${file} names ${plain}. If the app contacts it, say so to people; if not, add it to notContacted`,
        );
      }
    }

    for (const [kind, patterns] of Object.entries(WAYS_OUT)) {
      const found = patterns.reduce((n, pattern) => n + count(text, pattern), 0);
      const listed = audit[kind][file] ?? 0;
      if (found !== listed)
        problems.push(`${file}: ${found} in "${kind}", the record says ${listed}`);
    }

    // A request goes to exactly the address on record, not to one that can be configured.
    const requests = [...text.matchAll(/\.post\s*\(/g)].map((m) =>
      argument(text, m.index + m[0].length),
    );
    const listed = audit.requests[file] ?? [];
    if (requests.join() !== listed.join()) {
      problems.push(
        `${file} sends to ${requests.join(" and ") || "nothing"}, the record says ${listed.join(" and ") || "nothing"}`,
      );
    }
    const clients = count(text, /\bClient::(new|builder|default)\s*\(/g);
    if (
      clients !==
      count(text, /\.redirect\s*\(\s*(?:reqwest::)?redirect::Policy::none\(\)\s*,?\s*\)/g)
    ) {
      problems.push(
        `${file} has a client that follows redirects, so a request can end up elsewhere`,
      );
    }
  }

  for (const [name, listed] of Object.entries(audit.senders)) {
    for (const [file, text] of source) {
      const uses = count(text, new RegExp(`\\b${name.replace(".", "\\.")}\\b`, "g"));
      if (uses !== (listed[file] ?? 0)) {
        problems.push(
          `${file} mentions ${name}, which leads to a request, ${uses} time(s); the record says ${listed[file] ?? 0}`,
        );
      }
    }
  }

  for (const host of hosts) {
    if (!seen.has(host))
      problems.push(`the text for people names ${host}, but the source does not`);
  }
  const lists = [
    ...Object.keys(WAYS_OUT).map((kind) => audit[kind]),
    audit.requests,
    ...Object.values(audit.senders),
  ];
  for (const file of new Set(lists.flatMap(Object.keys))) {
    if (!(file in files)) problems.push(`the record lists ${file}, which is gone`);
  }
  const sorted = [...audit.networkPackages, ...audit.offlinePackages];
  for (const name of dependencies) {
    if (!sorted.includes(name))
      problems.push(`package ${name} is in neither networkPackages nor offlinePackages`);
  }
  for (const name of sorted) {
    if (!dependencies.includes(name))
      problems.push(`the record lists package ${name}, which is gone`);
  }
  return problems;
}
