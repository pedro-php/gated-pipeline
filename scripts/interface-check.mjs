#!/usr/bin/env node
// Interface check (feature pipeline-pl-1-33, PL-4). The spec's `## Interface`
// names what the change adds (`- new: \`X\``) and what it relies on
// (`- existing: \`X\``). Tests are written against those names, so a name
// that is wrong here is a test that gets rewritten later. Checked against the
// repo when the item leaves specs:
//   - a "new" name must not already exist (collision);
//   - an "existing" name must exist (a hallucinated API).
//
//   node .claude/hooks/interface-check.mjs <doc>   → JSON { ok, entries, problems }

import { readdirSync, readFileSync, statSync, lstatSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { docSection, findRoot } from "./state.mjs";
import { loadPackages } from "./packages.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { L, reEsc } from "./locale.mjs";

// Entries of the section; [] for an explicit placeholder; null when absent.
export function parseInterface(doc) {
  const body = docSection(doc, L("heading.interface"));
  if (body === null) return null;
  const entries = [];
  // The kind is the English word whatever the doc's language.
  const kinds = new Map([[L("iface.new").toLowerCase(), "new"], [L("iface.existing").toLowerCase(), "existing"]]);
  const re = new RegExp(`^\\s*[-*]\\s+(${[...kinds.keys()].map(reEsc).join("|")}):\\s*\`([^\`]+)\``, "i");
  for (const line of body.split("\n")) {
    const m = line.match(re);
    if (m) entries.push({ kind: kinds.get(m[1].toLowerCase()), name: m[2].trim() });
  }
  return entries;
}

// `search(name)` → whether the name occurs in the searched code.
//
// A dotted `existing` name (`Service.method`) is looked up by its last
// segment: that is the token that appears where it is defined.
// A dotted `new` name is NOT: a new `ReasonService.list` collides with
// nothing just because some other class already has a `list` — that refused
// every new method with a common name. It collides only when the whole
// dotted name occurs (a real duplicate).
export function checkInterface(entries, search) {
  const problems = [];
  for (const e of entries) {
    // `.html` too (fix landing-in-registry): a static page is a file, and read
    // as a dotted name `terms.html` was looked up by its token `html`.
    const isFile = /\.(m?[jt]sx?|cjs|json|md|sql|prisma|css|ya?ml|html)$/i.test(e.name);
    const dotted = e.name.includes(".") && !isFile;
    const token = dotted && e.kind === "existing" ? e.name.split(".").pop() : e.name;
    const found = search(token);
    if (e.kind === "new" && found)
      problems.push({ ...e, reason: `"${e.name}" already exists in the repository — pick another name or mark it as existing` });
    if (e.kind === "existing" && !found)
      problems.push({ ...e, reason: `"${e.name}" does not exist in the repository — made-up or wrong name` });
  }
  return { ok: problems.length === 0, problems };
}

// Where names are looked up: the search dirs of every app of the registry
// (packages.mjs › searchDirs), every package of packages/ whole, and these.
// `.claude/state` and `.claude/worktrees` are excluded: the first is scratch,
// the second holds whole copies of the repo.
const SEARCH_DIRS = ["shared", "e2e", ".claude"];
const SKIP = new Set(["node_modules", "state", "worktrees", "dist", "coverage", "reports", ".git"]);
// Inside a package of packages/ (fix hooks-package-contracts): its build,
// install and mutation output, at any depth — and no symlink is followed out.
const PACKAGE_SKIP = new Set(["node_modules", "dist", "coverage", "reports", ".stryker-tmp"]);
const TEXT = /\.(m?[jt]sx?|cjs|json|md|prisma|sql|ya?ml|css|go)$/;
// HTML is read only inside an entry whose searchDirs hold product pages
// (packages.mjs › searchHtml, fix landing-in-registry). Anywhere else it is
// generated output — a Playwright report copies every test's text — and would
// approve a name the code never had. Such an entry is walked like a package of
// packages/: its output dirs skipped and no symlink followed, so no HTML from
// outside it gets in through a link.
const HTML = /\.html$/;

export function repoSearch(root, registry = loadPackages(root).entries) {
  const files = [];
  const walk = (abs, { skip = SKIP, follow = true, html = false } = {}) => {
    let st;
    try {
      st = follow ? statSync(abs) : lstatSync(abs);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      for (const f of readdirSync(abs)) if (!skip.has(f)) walk(join(abs, f), { skip, follow, html });
    } else if ((follow || st.isFile()) && (TEXT.test(abs) || (html && HTML.test(abs)) || !/\.[a-z0-9]+$/i.test(abs)))
      files.push(abs);
  };
  for (const e of registry) {
    const opts = e.kind === "package" || e.searchHtml ? { skip: PACKAGE_SKIP, follow: false, html: Boolean(e.searchHtml) } : {};
    for (const d of e.searchDirs) if (existsSync(join(root, e.dir, d))) walk(join(root, e.dir, d), opts);
  }
  for (const d of SEARCH_DIRS) if (existsSync(join(root, d))) walk(join(root, d));
  // Skill and agent names live as directory/file names, not only as text.
  const names = new Set(files.map((f) => f.split("/").pop().replace(/\.[^.]+$/, "")));
  for (const f of files) {
    const parts = f.split("/");
    names.add(parts[parts.length - 2]);
  }
  let corpus = null;
  return (token) => {
    if (names.has(token)) return true;
    if (corpus === null) corpus = files.map((f) => readFileSync(f, "utf8")).join("\n");
    const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\w$-])${esc}($|[^\\w$-])`).test(corpus);
  };
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const root = findRoot(process.cwd());
  const doc = process.argv[2] ? readFileSync(process.argv[2], "utf8") : "";
  const entries = parseInterface(doc);
  const res = entries === null ? { ok: false, entries: null, problems: [{ reason: `## ${L("heading.interface")} missing` }] } : { entries, ...checkInterface(entries, repoSearch(root)) };
  process.stdout.write(JSON.stringify(res, null, 2) + "\n");
  exitAfterFlush(res.ok ? 0 : 1);
}
