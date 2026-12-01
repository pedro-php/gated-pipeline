// The one registry of packages (fix hooks-pacote-contracts). Every hook that
// decides by package — the stage guard and the test lock (path class), the
// gate mechanic, gate-mutate, the red check, the risk axes, the page facts,
// the Interface search and the post-merge checks — reads it from here, so a
// new package under `packages/<nome>/` is seen by all of them at once, and a
// package the registry cannot read fails loud instead of vanishing.
//
// The apps are DECLARED below — server, socket and frontend with the exact
// commands the gate ran before this registry existed, the landing (fix
// landing-no-registro) with the frontend's kit — the same even with no
// directory on disk.
// Every `packages/<nome>/` that is a real directory holding a package.json is
// DISCOVERED, with commands derived from its `scripts`.
//
//   loadPackages(root) → { entries: PackageEntry[], problems: string[] }
//
// This is the only hook module allowed to name the apps and the packages/
// directory (R-1): the others ask the registry.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGES_DIR = "packages";
const NAME = /^[a-z0-9-]+$/;
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies"];

// What an entry says beyond the Interface's fields, for the rules that once
// named an app inline — a package of packages/ gets these defaults:
//   kind              "app" (declared here) | "package" (discovered)
//   readsKnowledge    its specs read docs/knowledge cards: a card change runs
//                     its whole suite even when no file of it changed
//   emitsEvents       its src/ emits the socket events the AsyncAPI grep checks
//   permsByContent    `@RequirePerm(`, `@Public(`, `contaId` in its src/ are
//                     the perms axis (a shared type that carries `contaId` is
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
//                     (merge-approved-checa-antes AC-2), e.g. a code generator the
//                     typecheck needs; [] = none
//   companionTests    tests of its own that a change of some of its files needs
//                     even when the item's tests do not name them (fix
//                     usuario-css-gate-swal-teardown): `{ when, test }` — `when`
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
const APPS = [
  {
    id: "server",
    // Never plain `lint`: it is `eslint --fix` and rewrites the tree under review.
    commands: {
      lint: "npm --prefix server run lint:ci",
      build: "npm --prefix server run build",
      typecheck: "npm --prefix server run typecheck",
      test: "npm --prefix server test",
    },
    runner: "jest",
    testFile: /\.(spec|e2e-spec)\.ts$/,
    riskAxes: [
      ["schema", /^prisma\//],
      ["socket", /^src\/realtime\//],
      ["ingestion", /^src\/chat\/ingestion[^/]*$/],
      ["ingestion", /^src\/chat\/receipt[^/]*$/],
    ],
    postMerge: ["npm --prefix server run typecheck"],
    // `run`, never `exec`: the pre-merge phase runs from the root of the merge tree, and `npm exec` runs its
    // program in the caller's directory (no prisma/schema.prisma there); `npm run` runs it in server/.
    prepareMerge: ["npm --prefix server run prisma:generate"],
    readsKnowledge: true,
    emitsEvents: true,
    permsByContent: true,
    tenancySource: /^src\/.*\.(controller|repository|service)\.ts$/,
    repositoriesOnly: true,
    dbTests: {
      command: "npm --prefix server run test:db",
      paths: [/\.db-spec\.ts$/, /^prisma\//, /^test\/db\//],
      // test/db/global-setup.ts, when DATABASE_URL_TEST is unset or refuses it.
      skippedMark: /\*\.db-spec\.ts suites are skipped/,
    },
    searchDirs: ["src", "test", "prisma"],
    searchHtml: false,
    sourceDirs: ["src"],
    visualProof: false,
    worktreeLocal: {
      copy: [".prisma", "@prisma/client"],
      after: "npm --prefix server run prisma:generate",
    },
    foldsTests: true,
    companionTests: [],
  },
  {
    id: "socket",
    commands: {
      lint: "npm --prefix socket run lint",
      build: "npm --prefix socket run build",
      typecheck: "npm --prefix socket run typecheck",
      test: "npm --prefix socket test",
    },
    // ESM: its Jest runs only under --experimental-vm-modules.
    runner: "jest-esm",
    testFile: /\.spec\.ts$/,
    riskAxes: [["socket", /^src\//]],
    postMerge: ["npm --prefix socket run build"],
    readsKnowledge: true,
    emitsEvents: true,
    permsByContent: false,
    tenancySource: null,
    repositoriesOnly: false,
    searchDirs: ["src"],
    searchHtml: false,
    sourceDirs: ["src"],
    visualProof: false,
    worktreeLocal: null,
    foldsTests: true,
    companionTests: [],
  },
  {
    id: "frontend",
    commands: {
      lint: "npm --prefix frontend run lint",
      build: "npm --prefix frontend run build",
      typecheck: null,
      test: "npm --prefix frontend test",
    },
    runner: "vitest",
    testFile: /\.test\.tsx?$/,
    riskAxes: [],
    // The frontend's `tsc` alone has passed while `build` failed: build is the check.
    postMerge: ["npm --prefix frontend run build"],
    readsKnowledge: false,
    emitsEvents: false,
    permsByContent: false,
    tenancySource: null,
    repositoriesOnly: false,
    searchDirs: ["src"],
    searchHtml: false,
    sourceDirs: ["src"],
    visualProof: true,
    worktreeLocal: null,
    foldsTests: true,
    // usuario-css-split.test.ts checks the /home CSS split against its frozen
    // snapshot, the check that stops the deploy: a changed `.css` under
    // src/usuario/ (any depth, lowercase) runs it in `specific` too.
    companionTests: [{ when: /^src\/usuario\/.*\.css$/, test: "src/usuario-css-split.test.ts" }],
  },
  {
    // The marketing site (modules/landing.md), deployed on its own: React +
    // Vite like the frontend, and the same kit. Its `build` is `tsc -b && vite
    // build`, so it needs no typecheck of its own.
    id: "landing",
    commands: {
      lint: "npm --prefix landing run lint",
      build: "npm --prefix landing run build",
      typecheck: null,
      test: "npm --prefix landing test",
    },
    runner: "vitest",
    testFile: /\.test\.tsx?$/,
    riskAxes: [],
    postMerge: ["npm --prefix landing run build"],
    readsKnowledge: false,
    emitsEvents: false,
    permsByContent: false,
    tenancySource: null,
    repositoriesOnly: false,
    // public/ holds the legal pages (termos, política de privacidade), served
    // as written: product text, looked up and gated like src/.
    searchDirs: ["src", "public"],
    searchHtml: true,
    sourceDirs: ["src", "public"],
    visualProof: true,
    worktreeLocal: null,
    foldsTests: false,
    companionTests: [],
  },
  {
    // The native app (Expo, React Native; Android first), deployed apart. Its
    // `build` is the Expo export check and its tests run in Jest (preset
    // jest-expo). `native` is the risk axis of everything that changes what
    // the installed app can do: its manifest, build config, plugins, the
    // native projects and the lockfile — and, by content, the modules and
    // calls that touch the device (secure storage, push, files, camera…).
    id: "mobile",
    commands: {
      lint: "npm --prefix mobile run lint",
      build: "npm --prefix mobile run build",
      typecheck: "npm --prefix mobile run typecheck",
      test: "npm --prefix mobile test",
    },
    runner: "jest",
    testFile: /\.test\.tsx?$/,
    riskAxes: [
      ["native", /^(app\.json|app\.config\.[cm]?[jt]s|eas\.json|package\.json|package-lock\.json)$/],
      ["native", /^(plugins|android|ios)\//],
    ],
    // Trigger = the module name between quotes (import, require or import()),
    // bare or with a subpath (`expo-file-system/legacy`) — never a longer name
    // (`expo-file-system-extra`); a comment quoting the name is an accepted
    // false positive (raises the tier only).
    contentAxes: [
      ...[
        "expo-secure-store",
        "expo-notifications",
        "expo-linking",
        "expo-task-manager",
        "@react-native-async-storage/async-storage",
        "expo-file-system",
        "expo-sharing",
        "expo-contacts",
        "expo-clipboard",
        "expo-camera",
        "expo-image-picker",
        "expo-location",
      ].map((m) => ["native", new RegExp(`["']${m.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?:/[^"'\\n]*)?["']`)]),
      ["native", /PermissionsAndroid\.request\(/],
      ["native", /requestPermissionsAsync\(/],
      ["native", /Linking\.openURL\(/],
    ],
    platformLens: "mobile-platform",
    webApisBanned: true,
    webAppDirs: ["frontend"],
    postMerge: ["npm --prefix mobile run typecheck", "npm --prefix mobile run build"],
    readsKnowledge: false,
    emitsEvents: false,
    permsByContent: false,
    tenancySource: null,
    repositoriesOnly: false,
    dbTests: null,
    searchDirs: ["src"],
    searchHtml: false,
    sourceDirs: ["src"],
    visualProof: true,
    worktreeLocal: null,
    foldsTests: true,
    companionTests: [],
    specFilesAreTests: false,
  },
  {
    // The Go fork in the `gateway-go/` submodule (fix gate-roda-go-submodulo):
    // static, so it does not depend on the submodule being on disk. Its Go runs
    // through go-run.mjs; the mechanic plans those commands itself (runner "go"),
    // so `commands` only names the whole-module test. Every file of cmd/ and
    // pkg/ — test included, on purpose — is the concurrency axis.
    id: "gateway-go",
    kind: "submodule",
    stryker: false,
    commands: {
      lint: "node .claude/hooks/go-run.mjs vet",
      build: "node .claude/hooks/go-run.mjs build",
      typecheck: null,
      test: "node .claude/hooks/go-run.mjs test",
    },
    runner: "go",
    testFile: /_test\.go$/,
    riskAxes: [["concurrency", /^(cmd|pkg)\//]],
    postMerge: [],
    readsKnowledge: false,
    emitsEvents: false,
    permsByContent: false,
    tenancySource: null,
    repositoriesOnly: false,
    searchDirs: ["cmd", "pkg"],
    searchHtml: false,
    sourceDirs: ["cmd", "pkg"],
    visualProof: false,
    worktreeLocal: null,
    foldsTests: false,
    companionTests: [],
  },
];
const APP_IDS = APPS.map((a) => a.id);

// ------------------------------------------------------------------ paths

// The package a path belongs to, by the path alone (no disk): an app, any
// `packages/<x>` (registered or not — fail closed), or null.
export function packageDirOf(relPath) {
  const p = posix.normalize(String(relPath ?? "").split(sep).join("/"));
  if (!p || p === "." || p.startsWith("../") || p.startsWith("/")) return null;
  const [first, second] = p.split("/");
  if (APP_IDS.includes(first)) return first;
  if (first === PACKAGES_DIR && second) return `${PACKAGES_DIR}/${second}`;
  return null;
}

// The dirs of a package whose files are its implementation source (its
// `sourceDirs`, relative to it), by the package dir alone like packageDirOf:
// a declared app's own list, `src` for any packages/<x> — registered or not,
// fail closed — and none for what is no package dir.
export function sourceDirsOf(pkgDir) {
  const app = APPS.find((a) => a.id === pkgDir);
  if (app) return [...app.sourceDirs];
  return pkgDir && packageDirOf(pkgDir) === pkgDir ? [...PACKAGE_FACTS.sourceDirs] : [];
}

// Whether `*.spec.*` files of the package are tests (see specFilesAreTests);
// true for anything unregistered — fail closed.
export function specFilesAreTests(pkgDir) {
  const app = APPS.find((a) => a.id === pkgDir);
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

function packageEntry(root, name, json) {
  const dir = `${PACKAGES_DIR}/${name}`;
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
    // Anchored at the root of src/: a frame of the socket contract.
    riskAxes: [["socket", /^src\/live-events\//]],
    postMerge: build ? [build] : [],
    ...PACKAGE_FACTS,
  };
}

// Every packages/<x> the directory holds: entries (name order) and problems.
function discover(root, problems) {
  let dirents;
  try {
    dirents = readdirSync(join(root, PACKAGES_DIR), { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const d of dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const dir = `${PACKAGES_DIR}/${d.name}`;
    if (d.isSymbolicLink()) {
      problems.push(`não é diretório real: ${dir}`);
      continue;
    }
    if (!d.isDirectory() || !existsSync(join(root, dir, "package.json"))) continue;
    if (!NAME.test(d.name)) {
      problems.push(`nome de pacote inválido: ${dir}`);
      continue;
    }
    const json = readPackageJson(join(root, dir, "package.json"));
    if (!json) {
      problems.push(`package.json ilegível: ${dir}/package.json`);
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
  for (const c of comps) if (c.length > 1) problems.push(`ciclo de dependência file: ${c.join(", ")}`);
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
  const apps = APPS.map((a) => {
    const file = join(base, a.id, "package.json");
    let json = null;
    if (existsSync(file)) {
      json = readPackageJson(file);
      if (!json) problems.push(`package.json ilegível: ${a.id}/package.json`);
    }
    return { entry: { dir: a.id, kind: "app", stryker: true, prepareMerge: [], consumers: [], platformLens: null, webApisBanned: false, webAppDirs: [], contentAxes: [], specFilesAreTests: true, ...a }, json };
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

// The registry of the repo this hook lives in: the default of every planner
// that takes an optional `registry`.
const HOOK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export function hookRegistry() {
  return loadPackages(HOOK_ROOT).entries;
}

// Every problem of the registry, plus `pacote não registrado` for each
// packages/<x> with a file of the diff present on disk under its src/ and no
// package.json — in code order.
export function registryProblems(root, files) {
  const out = new Set(loadPackages(root).problems);
  for (const f of files) {
    const parts = String(f).split("/");
    if (parts[0] !== PACKAGES_DIR || !parts[1] || parts[2] !== "src" || parts.length < 4) continue;
    const dir = `${PACKAGES_DIR}/${parts[1]}`;
    if (existsSync(join(root, f)) && !existsSync(join(root, dir, "package.json"))) out.add(`pacote não registrado: ${dir}`);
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
export const COMMAND_REFUSED = "comando recusado";
export const NPM_NOT_FOUND = "npm não encontrado pelo shell de login";

// The argv of a planned command: its tokens, split on one space. Anything a
// shell would read differently — an empty token, a metacharacter, another
// program — is refused; nothing ever goes through a shell.
export function commandArgv(cmd) {
  const text = typeof cmd === "string" ? cmd : "";
  const argv = text.split(" ");
  if (!text || !argv.every((t) => TOKEN.test(t)) || !PROGRAMS.has(argv[0])) {
    throw new Error(`${COMMAND_REFUSED}: ${JSON.stringify(cmd)}`);
  }
  return argv;
}

// The Go packages (dirs relative to gateway-go/, sorted, unique) of the
// changed .go files of class src/test whose directory still holds a .go. A .go
// under testdata/ counts as the directory above the testdata/.
export function goPackagesOf(files, { root }) {
  const out = new Set();
  for (const f of files) {
    const m = /^gateway-go\/((?:cmd|pkg)\/.*\.go)$/.exec(String(f));
    if (!m || /^gateway-lib\//.test(m[1])) continue;
    const parts = m[1].split("/");
    parts.pop();
    const t = parts.indexOf("testdata");
    const dirParts = t === -1 ? parts : parts.slice(0, t);
    if (!dirParts.length) continue;
    const dir = dirParts.join("/");
    try {
      if (readdirSync(join(root, "gateway-go", dir)).some((n) => n.endsWith(".go"))) out.add(dir);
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
// `npm não encontrado pelo shell de login`.
export function commandProgram(cmd) {
  const [first, ...args] = commandArgv(cmd);
  return { program: first === "npm" ? resolveNpm() : process.execPath, args };
}
