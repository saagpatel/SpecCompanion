// Compares the shipped source with src/lib/outbound.json, which holds what the
// app tells people it sends. It fails when the source reaches somewhere, or
// asks for something to be sent, in a place the record does not list. What is
// sent and when is for a person to write, and for a person to read.
//
// It looks for the patterns it knows, in text, in the folders shipped.mjs reads.
// It does not look inside packages, and code written to fool it can fool it.
import ts from "typescript";
import { TAURI_CONFIG } from "./shipped.mjs";

const LOADS_TEST =
  /\b(from|import|require)\b[\s(]*["'`][^"'`\n]*(\.(test|spec)(\.[cm]?[jt]sx?)?|__mocks__(\/[^"'`\n]*)?|test-setup(\.ts)?)["'`]/;
const LOOPBACK = /^((ipc\.)?localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
const NAMESPACE = /^https?:\/\/www\.w3\.org\/(1999|2000)\/[\w/]+$/;
const ADDRESSES = [
  /\b(?:https?|wss?|ftp):\/\/([^\s"'`<>\\)]*)/gi,
  /["'`(=]\/\/([\w-]+\.[^\s"'`<>\\)]*)/g,
  /["'`]((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|ai|app|co|cloud|xyz|me|us|uk|eu|de|fr|tech|site|online))(?=["'`/:])/gi,
  /["'`](\d{1,3}(?:\.\d{1,3}){3})(?=["'`/:])/g,
];

// What the page may use. Anything else in the policy is a way out.
const PAGE_SOURCES = new Set(
  "'self' 'none' data: blob: ipc: http://ipc.localhost http://localhost:1420".split(" "),
);
// These do not fall back to default-src, so they must be written out.
const PAGE_RULES = ["default-src", "form-action", "base-uri"];

const RUST = /\.rs$/;
const PAGE = /\.([cm]?[jt]sx?|html?|svg)$/i;
/** Each pattern counts in every file, or in the kind of file named beside it. */
export const WAYS_OUT = {
  networkCalls: [
    /\breqwest\b/g,
    // The app's own client(), wherever it is taken, and any other.
    [/\bclient\b/g, RUST],
    /\bClient(Builder)?::/g,
    /\.send\s*\(\s*\)/g,
    /\b(ureq|hyper|isahc|surf|tungstenite|tokio_tungstenite)::/g,
    /\b(Tcp(Stream|Listener|Socket)|Unix(Stream|Listener|Datagram)|UdpSocket|ToSocketAddrs|lookup_host)\b/g,
    /\b(RemoteCallbacks|(Fetch|Push)Options|RepoBuilder|find_remote|remote_anonymous)\b/g,
    /\.remote\w*\s*\(|\bRemote::|\bcreate_detached\w*/g,
    /\bRepository::clone\w*|\b(find_)?submodules?\s*\(|\.clone_recurse\b/g,
    /\b(XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|WebTransport|sendBeacon|importScripts)\b/g,
    /\baxios\b/g,
    /@tauri-apps\/plugin-(http|websocket|upload)\b/g,
  ],
  programs: [
    // Every mention, so another name for it does not hide it.
    [/\bCommand\b/g, RUST],
    // The system itself can open a connection or start a program.
    [/\blibc\b|\bextern\s*["{]/g, RUST],
    /\bsidecar\b/g,
    /\b(ShellExt|tauri_plugin_shell)\b|\.shell\s*\(\s*\)|plugin:shell|@tauri-apps\/plugin-shell/g,
  ],
  links: [
    /\bwindow\s*\.\s*open\b/g,
    /\blocation\s*\.\s*(assign|replace|href)\b|(?<!\blocation\s*)\.\s*href\s*=(?![=>])/g,
    [
      /(?:\b(?:window|document|self|globalThis)\s*\.\s*location\s*|(?<!\b(?:const|let|var)\s+)(?<![.\w])location\s+)=(?![=>{])/g,
      PAGE,
    ],
    /\bhref=\{(?!["`]#)/g,
    /\b(OpenerExt|open_url|open_path|openUrl|openPath)\b|\.opener\s*\(\s*\)|plugin:opener|@tauri-apps\/plugin-opener/g,
    /<webview\b|http-equiv(?!="x-dns-prefetch-control" content="off")/gi,
    /\bWebviewWindowBuilder\b|\bnew Webview(Window)?\b|\bWebviewUrl::External\b|\.navigate\s*\(/g,
    /\.setAttribute\s*\(\s*["'`]href["'`]/g,
    /\bhref\s*:/g,
  ],
};

function policyProblems(files) {
  const problems = [];
  const check = (file, policy) => {
    const csp =
      policy && typeof policy === "object"
        ? Object.entries(policy)
            .map(([name, sources]) => [name, sources].flat().join(" "))
            .join("; ")
        : policy;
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
    if (!name.endsWith(".json")) {
      problems.push(`${file} is in a format this check cannot read`);
      continue;
    }
    const { app } = JSON.parse(text);
    const security = app === null ? null : app?.security;
    if (security === null || (security && "csp" in security)) check(file, security?.csp);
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

// How a request is doing. Asking that starts none.
const ONLY_ASKS = "(?!\\s*\\.\\s*(?:is(?:Pending|Idle|Error|Success)|error|data|status)\\b)";

const count = (text, pattern) => [...text.matchAll(pattern)].length;

export function countIn(file, text, pattern) {
  const [find, only] = Array.isArray(pattern) ? pattern : [pattern];
  return only && !only.test(file) ? 0 : count(text, find);
}

const PAGE_SCRIPT = /\.([cm]?[jt]sx?)$/i;

/** The identifier fetch, as TypeScript reads it, in a script or in a script written into a page. */
export function fetchIdentifiers(file, text) {
  const sources = [];
  if (PAGE_SCRIPT.test(file)) sources.push([file, text]);
  else if (/\.html?$/i.test(file)) {
    for (const [, script] of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script/gi))
      sources.push(["inline.js", script]);
  } else return 0;
  let found = 0;
  for (const [name, code] of sources) {
    const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (ts.isIdentifier(node) && node.text === "fetch") found++;
      if (
        ts.isStringLiteralLike(node) &&
        node.text === "fetch" &&
        ts.isElementAccessExpression(node.parent) &&
        node.parent.argumentExpression === node
      )
        found++;
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

/** What the page may ask of the app, compared word for word. */
function permissionProblems(files, listed) {
  const problems = [];
  for (const [file, text] of Object.entries(files)) {
    if (/^src-tauri\/tauri[^/]*\.json$/.test(file)) {
      const inside = JSON.parse(text).app?.security?.capabilities ?? [];
      if (inside.some((one) => typeof one !== "string"))
        problems.push(`${file} gives permissions of its own. Put them in src-tauri/capabilities`);
    }
    if (!file.startsWith("src-tauri/capabilities/")) continue;
    if (!file.endsWith(".json")) {
      problems.push(`${file} is in a format this check cannot read`);
      continue;
    }
    const read = JSON.parse(text);
    const all = [read.capabilities ?? read].flat();
    const given = all.flatMap(({ permissions = [], remote }) =>
      [...permissions, ...(remote ? [{ remote }] : [])].map((one) =>
        typeof one === "string" ? one : JSON.stringify(one),
      ),
    );
    if (given.join() !== (listed[file] ?? []).join())
      problems.push(
        `${file} permits ${given.join(", ")}; the record says ${listed[file] ?? "nothing"}`,
      );
  }
  return problems;
}

/** The page is the built files in ../dist, and the bundle starts no extra program. */
function distProblems(files) {
  const problems = [];
  const check = (file, config, required) => {
    const dist = config?.build?.frontendDist;
    if ((required || dist !== undefined) && dist !== "../dist") {
      problems.push(`${file} frontendDist is ${dist ?? "missing"}, not ../dist`);
    }
    if (config?.bundle && Object.hasOwn(config.bundle, "externalBin")) {
      problems.push(`${file} sets bundle.externalBin`);
    }
  };
  const main = "src-tauri/tauri.conf.json";
  check(main, JSON.parse(files[main]), true);
  for (const [file, text] of Object.entries(files)) {
    const [, name] = file.match(/^src-tauri\/([^/]+)$/) ?? [];
    if (file === main || !name || !TAURI_CONFIG.test(name) || !name.endsWith(".json")) continue;
    check(file, JSON.parse(text), false);
  }
  return problems;
}

/** One plain sentence for each place that does not match the record. */
export function findUndeclared({ outbound, files, dependencies, cargoToml = "" }) {
  const { audit } = outbound;
  const problems = [
    ...policyProblems(files),
    ...distProblems(files),
    ...permissionProblems(files, audit.permissions),
  ];
  const hosts = new Set(outbound.destinations.map((d) => d.host.toLowerCase()));
  const source = Object.entries(files).filter(([file]) => file !== "src/lib/outbound.json");
  const seen = new Set();

  for (const [file, text] of source) {
    if (LOADS_TEST.test(text))
      problems.push(`${file} loads a test file, which this check does not read`);

    for (const [shown, rest] of ADDRESSES.flatMap((pattern) => [...text.matchAll(pattern)])) {
      const plain = shown.replace(/^["'`(=]/, "");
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
      let found = patterns.reduce((n, pattern) => n + countIn(file, text, pattern), 0);
      if (kind === "networkCalls") found += fetchIdentifiers(file, text);
      const listed = audit[kind][file] ?? 0;
      if (found !== listed)
        problems.push(`${file}: ${found} in "${kind}", the record says ${listed}`);
    }

    // A request goes to exactly the address on record, not to one that can be configured.
    const sends = /\breqwest\b|\bclient\s*\(|\.send\s*\(\s*\)/.test(text);
    const requests = [...text.matchAll(/\.(get|post|put|patch|delete|head|request|execute)\s*\(/g)]
      .filter(() => sends)
      .map((m) => [m[1], argument(text, m.index + m[0].length)])
      // .get("name") reads something out of a list or a map.
      .filter(([verb, to]) => !(/^(get|delete|head)$/.test(verb) && /^("[\w-]*"|\d+)$/.test(to)))
      .map(([, to]) => to);
    const listed = audit.requests[file] ?? [];
    if (requests.join() !== listed.join()) {
      problems.push(
        `${file} sends to ${requests.join(" and ") || "nothing"}, the record says ${listed.join(" and ") || "nothing"}`,
      );
    }
    const clients = count(text, /\bClient(Builder)?::(new|builder|default)\b/g);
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
      const uses = count(text, new RegExp(`\\b(?:${name})\\b${ONLY_ASKS}`, "g"));
      if (uses !== (listed[file] ?? 0)) {
        problems.push(
          `${file} mentions ${name}, which leads to a request or a test run, ${uses} time(s); the record says ${listed[file] ?? 0}`,
        );
      }
    }
  }

  for (const [file, lines] of Object.entries(audit.limits)) {
    const raw = files[file] ?? (file === "src-tauri/Cargo.toml" ? cargoToml : "");
    const text = raw.replace(/\s+/g, "");
    for (const line of lines) {
      if (!text.includes(line.replace(/\s+/g, "")))
        problems.push(`${file} no longer has the limit ${line}`);
    }
  }

  for (const host of hosts) {
    if (!seen.has(host))
      problems.push(`the text for people names ${host}, but the source does not`);
  }
  const lists = [
    ...Object.keys(WAYS_OUT).map((kind) => audit[kind]),
    audit.requests,
    audit.permissions,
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
