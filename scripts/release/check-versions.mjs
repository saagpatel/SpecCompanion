// The app version must read the same everywhere it is written, and the changelog must have
// exactly one "Unreleased" heading. The Living Spec crate has its own version and is not checked.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function readVersions(read) {
  const found = {};
  found["package.json"] = JSON.parse(read("package.json")).version;
  found["src-tauri/tauri.conf.json"] = JSON.parse(read("src-tauri/tauri.conf.json")).version;
  const cargo = read("src-tauri/Cargo.toml");
  found["src-tauri/Cargo.toml"] = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/ms.exec(cargo)?.[1];
  const lock = read("src-tauri/Cargo.lock");
  found["src-tauri/Cargo.lock"] =
    /\[\[package\]\]\nname = "spec-companion"\nversion = "([^"]+)"/.exec(lock)?.[1];
  found["src/components/layout/Sidebar.tsx"] = /\bv(\d+\.\d+\.\d+)\b/.exec(
    read("src/components/layout/Sidebar.tsx"),
  )?.[1];
  const changelog = read("CHANGELOG.md");
  found["CHANGELOG.md"] = /^## \[(\d+\.\d+\.\d+)\]/m.exec(changelog)?.[1];
  return { found, changelog };
}

export function problems(read) {
  const { found, changelog } = readVersions(read);
  const out = [];
  const expected = found["package.json"];
  for (const [file, version] of Object.entries(found)) {
    if (version === undefined) out.push(`${file}: no version found`);
    else if (version !== expected)
      out.push(`${file} says ${version}, package.json says ${expected}`);
  }
  const unreleased = changelog.match(/^## \[Unreleased\]/gim)?.length ?? 0;
  if (unreleased !== 1) out.push(`CHANGELOG.md has ${unreleased} "Unreleased" headings, not 1`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = problems((file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
  if (found.length > 0) {
    console.error(found.join("\n"));
    process.exit(1);
  }
  console.log("All app versions agree and the changelog has one Unreleased heading.");
}
