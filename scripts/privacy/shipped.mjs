// Reads the source that ends up in the app: without comments, without the tests in Rust files.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const SHIPPED = [
  "src",
  "src-tauri/src",
  "src-tauri/capabilities",
  "src-tauri/permissions",
  "public",
];
const SHIPPED_FILES = ["index.html", "src-tauri/build.rs", "src-tauri/Info.plist"];
export const TAURI_CONFIG = /^(tauri(\.[\w-]+)?\.conf\.json5?|Tauri(\.[\w-]+)?\.toml)$/;
const TEXT_FILE = /\.(rs|[cm]?[jt]sx?|json5?|html?|s?css|svg|plist|toml|txt|md)$/i;
const PICTURE_OR_FONT = /\.(png|jpe?g|gif|webp|ico|icns|woff2?)$|\/\.DS_Store$/i;

/** The files to read. It stops at a kind it does not know, rather than pass over it. */
function walk(root, path) {
  const stat = statSync(join(root, path), { throwIfNoEntry: false });
  if (!stat) return [];
  if (stat.isDirectory()) {
    return readdirSync(join(root, path)).flatMap((name) => walk(root, `${path}/${name}`));
  }
  if (PICTURE_OR_FONT.test(path)) return [];
  if (!TEXT_FILE.test(path)) throw new Error(`${path}: this check cannot read this kind of file`);
  return [path];
}

/** TypeScript's own reader decides, so an expression such as /\/\// is not taken for a comment. */
function scriptWithoutComments(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const comments = new Map();
  const visit = (node) => {
    // A doc comment is a comment as a whole, whatever TypeScript reads in it.
    const isDoc = ({ kind }) =>
      kind >= ts.SyntaxKind.FirstJSDocNode && kind <= ts.SyntaxKind.LastJSDocNode;
    const parts = node.getChildren(source).filter((part) => !isDoc(part));
    if (parts.length > 0) return parts.forEach(visit);
    if (node.kind === ts.SyntaxKind.JsxText) return;
    const from = node.getFullStart();
    for (const found of [
      ts.getLeadingCommentRanges(text, from),
      ts.getTrailingCommentRanges(text, from),
    ]) {
      for (const { pos, end } of found ?? []) comments.set(pos, end);
    }
  };
  visit(source);
  let code = "";
  let at = 0;
  for (const [pos, end] of [...comments].sort((a, b) => a[0] - b[0])) {
    code += `${text.slice(at, pos)} `;
    at = end;
  }
  return code + text.slice(at);
}

const RUST_PART =
  /[bc]?r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\u\{[^}]*\}|\\x..|\\.|[^'\\])'|\/\/[^\n]*|\/\*|\w+|[\s\S]/guy;

/** The code, and the same with its texts blanked out so that brackets can be counted. */
function readRust(text) {
  let code = "";
  let shape = "";
  RUST_PART.lastIndex = 0;
  for (let part = RUST_PART.exec(text); part; part = RUST_PART.exec(text)) {
    if (part[0].startsWith("//")) continue;
    if (part[0] === "/*") {
      // Rust comments can stand inside each other.
      const edge = /\/\*|\*\//g;
      edge.lastIndex = RUST_PART.lastIndex;
      for (let depth = 1, next; depth > 0 && (next = edge.exec(text)); ) {
        depth += next[0] === "/*" ? 1 : -1;
        RUST_PART.lastIndex = edge.lastIndex;
      }
      code += " ";
      shape += " ";
      continue;
    }
    code += part[0];
    shape += /^([bc]?r#*"|"|'.)/u.test(part[0]) ? "_".repeat(part[0].length) : part[0];
  }
  return { code, shape };
}

/** Leaves out what stands in brackets behind #[cfg(test)]: a module, a function, an import. */
function rustWithoutTests(text) {
  let { code, shape } = readRust(text);
  // Only in front of an item. A marked enum variant or field has no brackets of its own, and an
  // `fn` without a name is a type.
  const marked =
    /#\[cfg\(test\)\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|unsafe|const)\s+)*(?:(?:mod|fn|struct|enum|trait)\s+\w|(?:use|impl)\b)[^{;]*\{/g;
  for (let found = marked.exec(shape); found; found = marked.exec(shape)) {
    let end = marked.lastIndex;
    for (let depth = 1; depth > 0 && end < shape.length; end++) {
      depth += shape[end] === "{" ? 1 : shape[end] === "}" ? -1 : 0;
    }
    code = code.slice(0, found.index) + code.slice(end);
    shape = shape.slice(0, found.index) + shape.slice(end);
    marked.lastIndex = found.index;
  }
  return code;
}

const CSS_COMMENT =
  /("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|url\(\s*(?!["'\s)])(?:\\[\s\S]|[^)\\])*\))|\/\*[\s\S]*?\*\//gi;
// A script, a style, a raw part and a tag with its texts can contain what looks like a comment.
const PAGE_COMMENT =
  /(<(script|style|title|textarea|noscript|iframe|xmp|noembed|noframes)\b[\s\S]*?(?:<\/\2\s*>|$)|<!\[CDATA\[[\s\S]*?\]\]>|<\w(?:"[^"]*"|'[^']*'|[^"'>])*>)|<!--(?:-?>|[\s\S]*?--!?>)|<!DOCTYPE[^>[]*>/gi;

export function shippedCode(file, text) {
  if (/\.rs$/i.test(file)) return rustWithoutTests(text);
  if (/\.[cm]?[jt]sx?$/i.test(file)) return scriptWithoutComments(file, text);
  if (/\.css$/i.test(file)) return text.replace(CSS_COMMENT, (_, kept) => kept ?? " ");
  if (/\.(html?|svg|plist)$/i.test(file))
    return text.replace(PAGE_COMMENT, (_, kept) => kept ?? " ");
  return text;
}

// Each of these could put other code in place of a package.
const NOT_READ = ["Cargo.toml", ".cargo", "src-tauri/.cargo", ".pnpmfile.cjs", ".pnpmfile.mjs"];

/** The shipped source without comments and tests, by path. */
export function readShipped(root) {
  for (const path of NOT_READ) {
    if (existsSync(join(root, path))) throw new Error(`${path}: this check does not read this`);
  }
  const config = readdirSync(join(root, "src-tauri")).filter((name) => TAURI_CONFIG.test(name));
  const paths = [...SHIPPED, ...SHIPPED_FILES, ...config.map((name) => `src-tauri/${name}`)];
  const files = {};
  for (const path of paths.flatMap((p) => walk(root, p))) {
    files[path] = shippedCode(path, readFileSync(join(root, path), "utf8"));
  }
  for (const [file, text] of Object.entries(files)) {
    // Then the name of a module no longer says which file it is.
    if (file.endsWith(".rs") && /#\s*!?\s*\[[^\]]*\bpath\s*=/.test(text))
      throw new Error(`${file}: a module with its own path is not understood`);
    if (file.endsWith(".rs") && /\binclude!\s*[([{]/.test(text))
      throw new Error(`${file}: code taken in with include! is not understood`);
  }
  // The compiler leaves out a module when every line that declares it is marked as a test,
  // in main.rs and in lib.rs.
  const onlyTests = new Map();
  for (const [file, text] of Object.entries(files)) {
    if (!file.endsWith(".rs")) continue;
    const folder = file.replace(/(\/(lib|main|mod))?\.rs$/, "");
    for (const [, marks, name] of text.matchAll(
      /((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?\bmod\s+(\w+)\s*;/g,
    )) {
      const module = `${folder}/${name}`;
      onlyTests.set(module, marks.includes("#[cfg(test)]") && (onlyTests.get(module) ?? true));
    }
  }
  for (const [module, isTest] of onlyTests) {
    if (!isTest) continue;
    for (const path of Object.keys(files)) {
      if (path === `${module}.rs` || path.startsWith(`${module}/`)) delete files[path];
    }
  }
  return files;
}

/** What a script imports, in every way that names it: import, export, import() and require(). */
function importedBy(file, text) {
  const found = [];
  const visit = (node) => {
    const isCall =
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText() === "require");
    const from = isCall
      ? node.arguments[0]
      : (node.moduleSpecifier ?? node.moduleReference?.expression ?? node.argument?.literal);
    if (from && ts.isStringLiteralLike(from)) found.push(from.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** A version, not an address, a folder or another package. */
const PLAIN_VERSION = /^[\^~<>=]*\s*\d[\w.+-]*$/;

/** Direct dependencies that ship: declared ones, and any other the page imports. */
export function dependencyNames(packageJson, cargoToml, files = {}) {
  const names = [];
  const { dependencies, optionalDependencies } = JSON.parse(packageJson);
  for (const [name, version] of Object.entries({ ...dependencies, ...optionalDependencies })) {
    names.push(name);
    // What ships is the package behind a changed name.
    const real = String(version).match(/^npm:((?:@[\w.-]+\/)?[\w.-]+)/)?.[1];
    if (real) names.push(real);
    else if (!PLAIN_VERSION.test(version))
      throw new Error(`package.json: the source of ${name} is not understood: ${version}`);
  }
  for (const [file, text] of Object.entries(files)) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const from of importedBy(file, text)) {
      const name = from.match(/^(?:@[\w.-]+\/)?\w[\w.-]*/)?.[0];
      if (name) names.push(name);
    }
  }
  /** Where a line stands: in the list of dependencies, in the table of one, or elsewhere. */
  let place = "elsewhere";
  for (const typed of cargoToml.split("\n")) {
    const line = typed
      .replace(/("(?:\\.|[^"\\])*"|'[^']*')|#.*$/g, (_, text) => text ?? "")
      // A quoted name is the same as the name.
      .replace(/["']([\w-]+)["'](?=\s*[\].=])/g, "$1")
      .trim();
    const table = line.match(/^\[+\s*(.*?)\s*\]+$/)?.[1];
    if (/^(patch|replace)\b/.test(table ?? line))
      throw new Error(`Cargo.toml: a package put in place of another is not understood: ${typed}`);
    if (table !== undefined) {
      const found = table.match(/(?:^|\.)\s*dependencies(?:\s*\.\s*([\w-]+))?$/);
      place = !found ? "elsewhere" : found[1] ? "one" : "list";
      if (found?.[1]) names.push(found[1]);
      if (found || /(^|\.)\s*(dev|build)-dependencies\b/.test(table)) continue;
    } else if (place === "list") {
      const name = line.match(/^([\w-]+)\s*[=.]/)?.[1];
      if (name) names.push(name);
    }
    // What ships is the package behind a changed name.
    const renamed = line.match(/\bpackage\s*=\s*["']([\w-]+)["']/)?.[1];
    if (renamed && place !== "elsewhere") names.push(renamed);
    if (place !== "elsewhere" && /(^|[^\w-])(git|path|registry)\s*=/.test(line))
      throw new Error(`Cargo.toml: the source of a package is not understood: ${typed}`);
    // Better to stop than to miss something.
    if (
      place === "elsewhere" &&
      /(^|[^\w-])dependencies\b/.test(line.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, ""))
    )
      throw new Error(`Cargo.toml: this line about dependencies is not understood: ${typed}`);
  }
  return [...new Set(names)];
}

/** Stops where pnpm is told to take other code than the name of a package says. */
export function refuseReplacements(packageJson, workspace) {
  const stop = (where, what) => {
    throw new Error(`${where}: this may put one package in place of another: ${what}`);
  };
  const { pnpm, resolutions, overrides } = JSON.parse(packageJson);
  if (pnpm ?? resolutions ?? overrides) stop("package.json", "pnpm, resolutions or overrides");
  let part = "";
  for (const line of workspace.split("\n")) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^\S/.test(line)) {
      part = line.trim();
      if (part !== "overrides:" && part !== "allowBuilds:") stop("pnpm-workspace.yaml", part);
    } else if (part === "overrides:") {
      const version = line.match(/^\s+(?:"[^"]+"|[\w.-]+):\s+"?([^"#]+?)"?\s*(?:#.*)?$/)?.[1];
      if (!PLAIN_VERSION.test(version ?? "")) stop("pnpm-workspace.yaml", line.trim());
    }
  }
}
