// The one registry of packages (fix hooks-package-contracts). Every hook that
// decides by package — the stage guard and the test lock (path class), the
// gate mechanic, gate-mutate, the red check, the risk axes, the page facts,
// the Interface search and the post-merge checks — reads it from here, so a
// new package under `packages/<nome>/` is seen by all of them at once, and a
// package the registry cannot read fails loud instead of vanishing.
//
// The apps are DECLARED below — server, socket and frontend with the exact
// commands the gate ran before this registry existed, the landing (fix
// landing-in-registry) with the frontend's kit — the same even with no
// directory on disk.
// Every `packages/<nome>/` that is a real directory holding a package.json is
// DISCOVERED, with commands derived from its `scripts`.
//
//   loadPackages(root) → { entries: PackageEntry[], problems: string[] }
//
// This is the only hook module allowed to name the apps and the packages/
// directory (R-1): the others ask the registry.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { engineProject, scriptPath, VENDORED } from "./plugin-root.mjs";
import { loadConfig } from "./config.mjs";

const PACKAGES_DIR_DEFAULT = "packages";
const PACKAGES_DIR_NOW = () => packagesDir(engineProject());
const NAME = /^[a-z0-9-]+$/;
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies"];

// What an entry says beyond the Interface's fields, for the rules that once
// named an app inline — a package of packages/ gets these defaults:
//   kind              "app" (declared here) | "package" (discovered)
//   readsKnowledge    its specs read docs/knowledge cards: a card change runs
//                     its whole suite even when no file of it changed
//   emitsEvents       its src/ emits the socket events the AsyncAPI grep checks
//   permsByContent    `@RequirePerm(`, `@Public(`, `accountId` in its src/ are
//                     the perms axis (a shared type that carries `accountId` is
//                     the tenancy filter of every app using it)
//   tenancySource     its files (relative) that call the tenancy-perms lens
//                     even with no perms axis
//   repositoriesOnly  its DB access lives in `*.repository.ts` only (grep)
//   dbTests           its repository specs against a real Postgres (fix
//                     gate-followups): the `command` the gate mechanic runs,
//                     and the `paths` (relative to it) whose change runs it —
//                     besides any `*.repository.ts` of the diff; null = none.
//                     `skippedMark`: the line its harness prints when it
//                     skipped every suite for want of a database — that run
//                     exits 0 having proved nothing, so the mechanic fails it
//   searchDirs        where interface-check looks names up, relative to it
//   searchHtml        its searchDirs hold product HTML (static pages served as
//                     written): interface-check reads `.html` there — and
//                     nowhere else, since HTML elsewhere is generated output
//                     (a test report) whose text would approve an invented name
//   sourceDirs        its implementation source, relative to it: the dirs the
//                     stage guard and the test lock gate (state.mjs ›
//                     classifyPath → "src"); the test-support names (fixtures,
//                     mocks, setup files) stay a rule of src/ alone
//   visualProof       a change here needs the page's `## Prova visual`
//   worktreeLocal     what a worktree must hold of its own and not share with
//                     the main checkout (fix gateway-go-worktree-precondition):
//                     `copy` = paths under its dir copied, never symlinked, and
//                     `after` = the command that regenerates them; null = none
//   foldsTests        the new-test-file fold (test-fold.mjs) applies to its tests;
//                     the three product apps only (fix test-redundancy-reduce AC-8)
//   platformLens      the extra gate lens a change to its src-class files routes
//                     (gate-mechanic.mjs › lensesFor); null = none
//   webApisBanned     its src/ may not use browser-only APIs (the webApis grep)
//   webAppDirs        sibling web apps whose source its src/ may not import
//                     (a path segment `<dir>/` or `@acme/<dir>`); [] = none
//   contentAxes       `[axis, RegExp]` pairs read over the text of its src-class
//                     files (risk-paths.mjs › riskAxes); [] = none
//   specFilesAreTests `*.spec.*` files under its src/ are tests (state.mjs >
//                     classifyPath); false where its tests are `*.test.*` alone
//                     and a `.spec` file is source
//   prepareMerge      commands the pre-merge check runs on the temporary merge tree
//                     after its `ci --ignore-scripts` and before its `postMerge`
//                     (merge-approved-checks-first AC-2), e.g. a code generator the
//                     typecheck needs; [] = none
//   nestedModules     a Go submodule package (`kind: "submodule"`, `runner:
//                     "go"`) only: dirs under it holding a module of their own
//                     that the fork vendors — never the fork's source or tests,
//                     and a change there runs the whole module; [] = none
//   mounts            the Go submodule package only: `{ specRows?, shared? }`,
//                     the container paths go-run mounts the root's spec-rows/
//                     and shared/ at (default /gated/spec-rows, /gated/shared)
//   companionTests    tests of its own that a change of some of its files needs
//                     even when the item's tests do not name them (fix
//                     user-css-gate-swal-teardown): `{ when, test }` — `when`
//                     a RegExp over the changed path relative to it, `test` the
//                     file relative to it that the gate mechanic appends, last
//                     and once, to its test command in `specific` scope; [] = none
const PACKAGE_FACTS = {
  prepareMerge: [],
  worktreeLocal: null,
  readsKnowledge: false,
  emitsEvents: false,
  permsByContent: true,
  tenancySource: null,
  repositoriesOnly: false,
  dbTests: null,
  searchDirs: ["."],
  searchHtml: false,
  sourceDirs: ["src"],
  visualProof: false,
  foldsTests: false,
  companionTests: [],
  platformLens: null,
  webApisBanned: false,
  webAppDirs: [],
  contentAxes: [],
  specFilesAreTests: true,
};
// The apps are DECLARED in the project's gated.config.json (`packages`), each
// with the facts above; config.mjs loads and checks the file. A project
// without one declares no app: its packages/<x> are still discovered.
const APP_BASE = { kind: "app", stryker: true, prepareMerge: [], platformLens: null, webApisBanned: false, webAppDirs: [], contentAxes: [], specFilesAreTests: true };
function appsOf(root) {
  return loadConfig(root).packages.map((a) => ({ ...APP_BASE, ...a }));
}
// The apps of the project this process serves (path-only helpers have no root).
let ownApps = null;
const APPS_NOW = () => (ownApps ??= appsOf(engineProject()));
const APP_IDS_NOW = () => APPS_NOW().map((a) => a.id);
const packagesDir = (root) => loadConfig(root).discover?.packagesDir ?? "packages";

// ------------------------------------------------------------------ paths

// The package a path belongs to, by the path alone (no disk): an app, any
// `packages/<x>` (registered or not — fail closed), or null.
export function packageDirOf(relPath) {
  const p = posix.normalize(String(relPath ?? "").split(sep).join("/"));
  if (!p || p === "." || p.startsWith("../") || p.startsWith("/")) return null;
  const [first, second] = p.split("/");
  if (APP_IDS_NOW().includes(first)) return first;
  const pd = PACKAGES_DIR_NOW();
  if (first === pd && second) return `${pd}/${second}`;
  return null;
}

// The dirs of a package whose files are its implementation source (its
// `sourceDirs`, relative to it), by the package dir alone like packageDirOf:
// a declared app's own list, `src` for any packages/<x> — registered or not,
// fail closed — and none for what is no package dir.
export function sourceDirsOf(pkgDir) {
  const app = APPS_NOW().find((a) => a.id === pkgDir);
  if (app) return [...app.sourceDirs];
  return pkgDir && packageDirOf(pkgDir) === pkgDir ? [...PACKAGE_FACTS.sourceDirs] : [];
}

// Whether `*.spec.*` files of the package are tests (see specFilesAreTests);
// true for anything unregistered — fail closed.
export function specFilesAreTests(pkgDir) {
  const app = APPS_NOW().find((a) => a.id === pkgDir);
  return app ? app.specFilesAreTests ?? true : true;
}

// The entry holding a repo-relative path, or null.
export function entryOf(path, registry) {
  return registry.find((e) => String(path).startsWith(`${e.dir}/`)) ?? null;
}

// Ids of the entries with a changed file under `<dir>/`, in registry order —
// the one rule of "package changed" for the mechanic, the page and the merge.
export function packagesTouched(files, registry) {
  return registry.filter((e) => files.some((f) => String(f).startsWith(`${e.dir}/`))).map((e) => e.id);
}

// ------------------------------------------------------------------ discovery

function readPackageJson(file) {
  try {
    const json = JSON.parse(readFileSync(file, "utf8"));
    return json && typeof json === "object" && !Array.isArray(json) ? json : null;
  } catch {
    return null;
  }
}

// What a discovered package gets beyond its scripts: the project's
// `discover.defaults` over the generic ones.
const discoverDefaults = (root) => loadConfig(root).discover?.defaults ?? {};
function packageEntry(root, name, json) {
  const dir = `${packagesDir(root)}/${name}`;
  const scripts = json.scripts && typeof json.scripts === "object" ? json.scripts : {};
  const has = (s) => Object.hasOwn(scripts, s);
  const run = (s) => `npm --prefix ${dir} run ${s}`;
  const build = has("build") ? run("build") : null;
  return {
    id: dir,
    dir,
    kind: "package",
    commands: {
      // `lint:ci` first: a plain `lint` may be the rewriting one.
      lint: has("lint:ci") ? run("lint:ci") : has("lint") ? run("lint") : null,
      build,
      typecheck: has("typecheck") ? run("typecheck") : null,
      test: `npm --prefix ${dir} test`,
    },
    runner: "jest",
    testFile: /\.spec\.ts$/,
    stryker: existsSync(join(root, dir, "stryker.config.mjs")),
    consumers: [],
    riskAxes: [],
    postMerge: build ? [build] : [],
    ...PACKAGE_FACTS,
    ...discoverDefaults(root),
  };
}

// Every packages/<x> the directory holds: entries (name order) and problems.
function discover(root, problems) {
  let dirents;
  try {
    dirents = readdirSync(join(root, packagesDir(root)), { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const d of dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const dir = `${packagesDir(root)}/${d.name}`;
    if (d.isSymbolicLink()) {
      problems.push(`not a real directory: ${dir}`);
      continue;
    }
    if (!d.isDirectory() || !existsSync(join(root, dir, "package.json"))) continue;
    if (!NAME.test(d.name)) {
      problems.push(`invalid package name: ${dir}`);
      continue;
    }
    const json = readPackageJson(join(root, dir, "package.json"));
    if (!json) {
      problems.push(`unreadable package.json: ${dir}/package.json`);
      continue;
    }
    found.push({ entry: packageEntry(root, d.name, json), json });
  }
  return found;
}

// The dir a `file:` spec of `fromDir` points at, repo-relative — or null when
// it is not a `file:` spec or leaves the repo.
function fileTarget(root, fromDir, spec) {
  if (typeof spec !== "string" || !spec.startsWith("file:")) return null;
  const p = spec.slice("file:".length);
  const abs = isAbsolute(p) ? resolve(p) : resolve(root, fromDir, p);
  const rel = relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

// Strongly connected components of `ids` under `edges` (id → provider ids).
function components(ids, edges) {
  let index = 0;
  const idx = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const out = [];
  const visit = (v) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      out.push(comp.sort());
    }
  };
  for (const v of ids) if (!idx.has(v)) visit(v);
  return out;
}

// Providers first (topological over the `file:` dependencies between the
// packages), ties broken by code order; a cycle keeps its members together in
// code order and is a problem.
function orderPackages(ids, edges, problems) {
  const comps = components(ids, edges);
  const compOf = new Map();
  comps.forEach((c, i) => c.forEach((id) => compOf.set(id, i)));
  for (const c of comps) if (c.length > 1) problems.push(`file-dependency cycle: ${c.join(", ")}`);
  const placed = new Set();
  const order = [];
  const ready = (i) => comps[i].every((id) => (edges.get(id) ?? []).every((p) => compOf.get(p) === i || placed.has(compOf.get(p))));
  while (placed.size < comps.length) {
    const candidates = comps.map((c, i) => i).filter((i) => !placed.has(i) && ready(i));
    const next = candidates.sort((a, b) => (comps[a][0] < comps[b][0] ? -1 : 1))[0];
    placed.add(next);
    order.push(...comps[next]);
  }
  return order;
}

// The registry of the repo at `root`. Synchronous: every hook reads it once.
export function loadPackages(root) {
  const base = resolve(root);
  const problems = [];
  const found = discover(base, problems);
  const apps = appsOf(base).map((a) => {
    const file = join(base, a.id, "package.json");
    let json = null;
    if (existsSync(file)) {
      json = readPackageJson(file);
      if (!json) problems.push(`unreadable package.json: ${a.id}/package.json`);
    }
    return { entry: { dir: a.id, consumers: [], ...a }, json };
  });
  const all = [...found, ...apps];
  const dirs = new Set(all.map((x) => x.entry.dir));
  // edges: entry id → the entries it declares a `file:` dependency on.
  const edges = new Map();
  for (const { entry, json } of all) {
    const to = new Set();
    for (const field of DEPENDENCY_FIELDS) {
      const deps = json?.[field];
      if (!deps || typeof deps !== "object") continue;
      for (const spec of Object.values(deps)) {
        const target = fileTarget(base, entry.dir, spec);
        if (target && target !== entry.dir && dirs.has(target)) to.add(target);
      }
    }
    edges.set(entry.id, [...to]);
  }
  const pkgIds = found.map((x) => x.entry.id);
  const pkgEdges = new Map(pkgIds.map((id) => [id, edges.get(id).filter((t) => pkgIds.includes(t))]));
  const byId = new Map(all.map((x) => [x.entry.id, x.entry]));
  const entries = [...orderPackages(pkgIds, pkgEdges, problems).map((id) => byId.get(id)), ...apps.map((x) => x.entry)];
  // consumers(p): every entry with a chain of `file:` dependencies to p.
  for (const p of entries) {
    const reach = new Set();
    const queue = [p.id];
    while (queue.length) {
      const cur = queue.shift();
      for (const [from, to] of edges) {
        if (to.includes(cur) && !reach.has(from)) {
          reach.add(from);
          queue.push(from);
        }
      }
    }
    reach.delete(p.id);
    p.consumers = entries.filter((e) => reach.has(e.id)).map((e) => e.id);
  }
  return { entries, problems: problems.sort() };
}

// The Go fork: the declared package with `kind: "submodule"` and `runner:
// "go"` — its `dir` (default its id), `nestedModules` and `mounts` (only when
// set). null = the project declares none, and no path is the fork's.
export function goForkOf(apps) {
  const e = apps.find((a) => a.kind === "submodule" && a.runner === "go");
  if (!e) return null;
  const fork = { dir: e.dir ?? e.id, nested: e.nestedModules ?? [] };
  if (e.mounts !== undefined) fork.mounts = e.mounts;
  return fork;
}
const forks = new Map();
export function goFork(root) {
  if (!forks.has(root)) forks.set(root, goForkOf(appsOf(root)));
  return forks.get(root);
}

// The registry of the repo this hook lives in: the default of every planner
// that takes an optional `registry`.
export function hookRegistry() {
  return loadPackages(engineProject()).entries;
}

// Every problem of the registry, plus `unregistered package` for each
// packages/<x> with a file of the diff present on disk under its src/ and no
// package.json — in code order.
export function registryProblems(root, files) {
  const out = new Set(loadPackages(root).problems);
  for (const f of files) {
    const parts = String(f).split("/");
    const pd = packagesDir(root);
    if (parts[0] !== pd || !parts[1] || parts[2] !== "src" || parts.length < 4) continue;
    const dir = `${pd}/${parts[1]}`;
    if (existsSync(join(root, f)) && !existsSync(join(root, dir, "package.json"))) out.add(`unregistered package: ${dir}`);
  }
  return [...out].sort();
}

// `clean`, or the problems joined by ` · ` — the mechanic's `Registry` fact.
export function registryFact(root, files) {
  const problems = registryProblems(root, files);
  return problems.length ? problems.join(" · ") : "clean";
}

// ------------------------------------------------------------------ running

const TOKEN = /^[A-Za-z0-9._/:=@*+,-]+$/;
const PROGRAMS = new Set(["npm", "node"]);
export const COMMAND_REFUSED = "command refused";
export const NPM_NOT_FOUND = "npm not found by the login shell";

// The argv of a planned command: its tokens, split on one space. Anything a
// shell would read differently — an empty token, a metacharacter, another
// program — is refused; nothing ever goes through a shell.
// `gated <tool> …` names an engine script: it runs as `node <script> …`, and so
// does the pre-plugin form `node .claude/hooks/<tool>.mjs …` when the engine is
// the plugin (the project holds no copy).
const ENGINE_TOOL = /^[a-z0-9-]+$/;
const VENDORED_SCRIPT = /^\.claude\/hooks\/([a-z0-9-]+\.mjs)$/;
export function commandArgv(cmd) {
  const text = typeof cmd === "string" ? cmd : "";
  let argv = text.split(" ");
  if (argv[0] === "gated" && ENGINE_TOOL.test(argv[1] ?? "")) argv = ["node", scriptPath(argv[1]), ...argv.slice(2)];
  else if (argv[0] === "node" && !VENDORED && VENDORED_SCRIPT.test(argv[1] ?? "")) argv = ["node", scriptPath(VENDORED_SCRIPT.exec(argv[1])[1]), ...argv.slice(2)];
  if (!text || !argv.every((t) => TOKEN.test(t)) || !PROGRAMS.has(argv[0])) {
    throw new Error(`${COMMAND_REFUSED}: ${JSON.stringify(cmd)}`);
  }
  return argv;
}

// The Go packages (dirs relative to the fork, sorted, unique) of the changed
// .go files of class src/test whose directory still holds a .go. A .go under
// testdata/ counts as the directory above the testdata/.
export function goPackagesOf(files, { root }) {
  const out = new Set();
  const fork = goFork(root);
  if (!fork) return [];
  for (const f of files) {
    const inner = String(f).startsWith(`${fork.dir}/`) ? String(f).slice(fork.dir.length + 1) : null;
    const m = inner === null ? null : /^((?:cmd|pkg)\/.*\.go)$/.exec(inner);
    if (!m) continue;
    const parts = m[1].split("/");
    parts.pop();
    const t = parts.indexOf("testdata");
    const dirParts = t === -1 ? parts : parts.slice(0, t);
    if (!dirParts.length) continue;
    const dir = dirParts.join("/");
    try {
      if (readdirSync(join(root, fork.dir, dir)).some((n) => n.endsWith(".go"))) out.add(dir);
    } catch {
      /* directory gone: not a package */
    }
  }
  return [...out].sort();
}

// The login shell's npm, probed once per process by a fixed command (no name
// or path interpolated): the same PATH the gate's commands had under `bash -lc`.
let npmProbe;
export function resolveNpm() {
  if (npmProbe === undefined) {
    const r = spawnSync("bash", ["-lc", "command -v npm"], { encoding: "utf8", timeout: 60_000 });
    // A login profile may print before the answer: the answer is the last line.
    const out = r.status === 0 ? String(r.stdout ?? "").trim().split("\n").pop().trim() : "";
    npmProbe = out && isAbsolute(out) ? out : null;
  }
  if (!npmProbe) throw new Error(NPM_NOT_FOUND);
  return npmProbe;
}

// What runs for a planned command: `npm` → the login shell's npm, `node` →
// the Node already running this hook. Throws `comando recusado` or
// `npm not found by the login shell`.
export function commandProgram(cmd) {
  const [first, ...args] = commandArgv(cmd);
  return { program: first === "npm" ? resolveNpm() : process.execPath, args };
}
