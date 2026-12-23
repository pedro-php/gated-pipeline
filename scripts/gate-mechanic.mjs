#!/usr/bin/env node
// Gate mechanic (feature pipeline-pl-1-33, PL-19). The deterministic half of
// the validation gate, as a script instead of an agent: an agent can misreport
// an exit code, a script cannot. It runs lint, build, typecheck and tests at
// the resolved scope, the convention greps, the repository DB tests when they
// apply, gate-diff `weakened`, gate-mutate (from round 1) and the spec-rows
// check, and routes the judge lenses. Output: FACTS as JSON (`--json`) or as the text block the
// judges read. It never opens a round or moves a stage — only the main agent
// does that.
//
// OKF (feature pipeline-writes-okf): every round checks the structure of the
// docs/ bundle (okf-check.mjs › okfStatus, mode structure — frontmatter,
// types, links, personal data) and fails mechanically on a problem. The
// indexes, the stamp and the description are left to `wf.mjs finish`: the
// round never runs the migration script.
//
//   node .claude/hooks/gate-mechanic.mjs [--json|--full] [--scope all|specific]
//
// Token diet (feature token-diet): every run writes the round's FACTS file
// (`.claude/state/out/facts-round-<n>.md` — header, the whole FACTS, `## Diff`,
// `<!-- end of facts -->`; no spec, secrets masked) that the judges and the
// vote read. Since agent-split-token-cut AC-9 `## Diff` is an index, one line
// per package; each package's diff is its own file next to it
// (`facts-round-<n>.diff-<package>.md`, factsDiffPath), with the same end
// marker, omissions and masks. Without a flag the print is lean (renderFactsCapped: at most
// CHANGED_FILES_SHOWN changed files, a key line cut at FACTS_LINE_MAX code
// points, `FACTS file: <n> lines` then `Full output: <file>` last — one Read
// returns at most 2000 lines, so the judges page the file by that count);
// `--full` prints renderFacts as before
// and `--json` is unchanged. The lens fold is read from `gate.fold` (decided
// by `wf.mjs round start`), never decided here.
//
// Each package's lint is the registry's (packages.mjs): `lint:ci` where it
// exists — never a plain `lint` that is `eslint --fix` and rewrites the tree
// under review. Mechanical failures of gate-mutate are reported by quoting
// every errors[].reason it printed. Every command runs by argv, never through
// a shell (fix hooks-package-contracts): `npm` is the login shell's, `node` is
// the Node running this script.
//
// test:db (fix gate-followups, Defeito 1) runs whenever the item's diff holds
// a repository, a db-spec of the server, its Prisma folder or its DB test
// setup — never skipped for want of a database: a DATABASE_URL_TEST that
// answers is used, otherwise a throwaway Postgres (gate-testdb.mjs) inside the
// `mechanic` slot; when that cannot come up, the mechanic fails. The DB URLs
// and passwords are masked (`***`) in everything the FACTS carry.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { engineScript, engineCommand, nodeCommand, VENDORED, scriptPath, agentType, bareAgent, PROTOCOL_DIR } from "./plugin-root.mjs";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, readState, readPrefs, classifyPath, baseOf } from "./state.mjs";
import { loadConfig } from "./config.mjs";
import { designFiles, designSource } from "./design-system.mjs";
import { changedFiles, fileReader, forkGit, riskAxes, runGit, tierFor } from "./risk-paths.mjs";
import { goImage } from "./go-run.mjs";
import { specAcIds, itemTestFiles, withNodeOptions, withoutTestReporter } from "./red-check.mjs";
import { HEAVY_E2E_TIMEOUT_MS, HEAVY_MEM_KILLED_EXIT, HEAVY_PREEMPTED_EXIT, withHeavySlot } from "./heavy-slot.mjs";
import * as specRows from "./spec-rows.mjs";
import { commandProgram, entryOf, goPackagesOf, hookRegistry, loadPackages, packagesTouched, registryFact } from "./packages.mjs";
import { okfStatus } from "./okf-check.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { carryMode, LINE_CAP_MARK } from "./gate-mutate.mjs";
import { dbUrlReachable, redact, urlSecrets, withThrowawayPostgres } from "./gate-testdb.mjs";
import { FOLDABLE_LENSES, LENS_WINDOW } from "./gate-stats.mjs";
import { globRe, harnessHits, mutantNameHits } from "./test-weight.mjs";
import { baseTestFiles, existingTestFiles, foldHits, itemIdsIn, justifiedTestFiles } from "./test-fold.mjs";
import { nameMatches, testNames, uniqueKills, uniqueKillLine } from "./unique-kills.mjs";
import { bareHunkHeaders, forkBase } from "./gate-diff.mjs";
import { retireDeps, retireProblems } from "./retire.mjs";
import { llmMutantsLine, recoverBackup } from "./llm-mutants.mjs";
import { locale } from "./locale.mjs";

// ---------------------------------------------------------------- planning

// `files`: every changed path. `registry`: the entries of packages.mjs, in
// registry order (default: this hook's own repo). Beyond the changed packages:
//   - every consumer of a changed package of packages/ (a `file:` dependency,
//     direct or not) is planned whole — lint, build, typecheck, whole suite —
//     after the package, and the changed package runs its whole suite too,
//     in `specific` as well (fix hooks-package-contracts);
//   - the hook suites (`node --test`), which no package script covers — the
//     pipeline's own tests went unrun while the gate reviewed the pipeline;
//   - the specs of the packages that read the knowledge cards
//     (`readsKnowledge`) when docs/knowledge/** changed: they break when a
//     card moves, even though no package file changed;
//   - in `specific`, a package's companion tests (`companionTests`) whose
//     `when` matches one of its changed files, appended last to its test
//     list, once — wherever the item's tests already had them.
// No entry is planned twice.
// run.mjs waits in the heavy queue (ceiling up to 72 h, heavy-slot.mjs) before it
// runs: the e2e step's timeout covers that wait plus 15 minutes of run — the
// budget merge-approved gives its post-merge e2e check too.
const E2E_TIMEOUT_MS = HEAVY_E2E_TIMEOUT_MS;
// The exits of a run.mjs the queue ended — preempted by a /hotfix incident,
// killed for memory: the e2e did not fail, it did not run.
const QUEUE_EXITS = new Set([HEAVY_PREEMPTED_EXIT, HEAVY_MEM_KILLED_EXIT]);

// Fix gate-runs-go-submodule (AC-6, R-4, R-5): what must hold before a Go step
// runs (and after it). Short reasons, never a host path or raw output.
// The Go module's directory is its registry id (packages.mjs names it, no other module does).
// A project without a Go module has none: nothing of Go to check.
const GO_DIR = hookRegistry().find((e) => e.runner === "go")?.id ?? null;
// Written by `worktree-env.mjs` at the root of a materialized submodule copy (its gitlink sha).
const COPY_MARKER = ".worktree-gitlink";

/**
 * goPreconditions(options) → string[] of short reasons (empty = ok).
 * options: {
 *   root        parent repo root (the item's worktree)
 *   base        base branch name (default 'development')
 *   touchesGo   boolean — the item touches the Go module (docker is only required then)
 *   phase       'before' (default) | 'after' (after a Go step: the tree must be clean)
 *   mainGitDir  common repository dir of the main checkout (holds modules/<submodule>)
 *   git         injectable (args: string[], { cwd, env }) → { status, stdout }; every call
 *               inside the submodule carries `-c core.fsmonitor=false -c core.hooksPath=/dev/null`
 *   docker      injectable (args: string[]) → { status } — `docker info`
 * }
 * No submodule directory at all → nothing to check (an item that never meets Go).
 */
export function goPreconditions(options) {
  const { root, base = baseOf(root), touchesGo = false, phase = "before" } = options;
  const run = options.git ?? runGit;
  const docker = options.docker ?? ((args) => spawnSync("docker", args, { encoding: "utf8" }));
  if (!GO_DIR) return [];
  const sub = join(root, GO_DIR);
  if (!existsSync(sub)) return [];
  const inSub = forkGit(sub, { run });
  const inRoot = (args) => run(args, { cwd: root });
  const out = (r) => (r.status === 0 ? String(r.stdout ?? "") : null);
  const hasGit = existsSync(join(sub, ".git"));
  const dirty = () => {
    const tracked = out(inSub(["diff", "--no-renames", "--name-only", "-z", "HEAD"]));
    const loose = out(inSub(["ls-files", "-z", "--others", "--exclude-standard"]));
    return tracked === null || loose === null || tracked !== "" || loose !== "";
  };
  if (phase === "after") return hasGit && dirty() ? [`Go step changed ${GO_DIR}`] : [];
  if (!hasGit && readdirSync(sub).length === 0) return [`${GO_DIR} empty — initialize the submodule`];
  const gitlinkAt = (rev) => /^160000 commit ([0-9a-f]+)\t/.exec(out(inRoot(["ls-tree", rev, "--", GO_DIR])) ?? "")?.[1];
  // The item gitlink is the commit in the parent's index (stage 0): a pointer
  // staged and not yet committed is the item's.
  const itemSha = /^160000 ([0-9a-f]+) 0\t/.exec(out(inRoot(["ls-files", "-s", "-z", "--", GO_DIR])) ?? "")?.[1];
  const reasons = [];
  if (hasGit) {
    if (!touchesGo) return [];
    // The base gitlink: the submodule commit at the item's merge-base only.
    const baseShas = [out(inRoot(["merge-base", "HEAD", base]))?.trim()].filter(Boolean).map(gitlinkAt).filter(Boolean);
    const known = (sha) => Boolean(sha) && inSub(["cat-file", "-e", `${sha}^{commit}`]).status === 0;
    if (![itemSha, ...baseShas].every(known)) reasons.push(`gitlink commit missing in ${GO_DIR}`);
    else if (out(inSub(["rev-parse", "HEAD"]))?.trim() !== itemSha) reasons.push(`${GO_DIR} pointer not added in the parent repository`);
    if (dirty()) reasons.push(`uncommitted edits in ${GO_DIR}`);
  } else {
    const copy = copyReasons({ root, sub, itemSha, mainGitDir: options.mainGitDir ?? commonGitDir(root), run });
    reasons.push(...copy);
    // A copy without git hides what the item changed in Go: nothing of it
    // can be listed, tested or mutated.
    if (touchesGo && copy.length === 0) reasons.push(`${GO_DIR} is a copy without git and the item changes Go — initialize the real submodule`);
  }
  if (touchesGo) {
    if ((docker(["info"]).status ?? 1) !== 0) reasons.push("docker unavailable for Go");
    try {
      goImage(readFileSync(join(sub, "Dockerfile"), "utf8"));
    } catch (e) {
      reasons.push(e.code === "ENOENT" ? `Dockerfile missing in ${GO_DIR}` : e.message);
    }
  }
  return reasons;
}

function commonGitDir(root) {
  const r = runGit(["rev-parse", "--git-common-dir"], { cwd: root });
  return r.status === 0 ? resolve(root, r.stdout.trim()) : "";
}

// A copy without git is compared with the gitlink of the item through the
// submodule's repository in the main checkout (`<dir>/modules/<name>`), with a
// throwaway index so no repository is written.
function copyReasons({ root, sub, itemSha, mainGitDir, run }) {
  const unverifiable = [`cannot check the copy of ${GO_DIR}`];
  if (!itemSha || !mainGitDir) return unverifiable;
  const repoDir = join(mainGitDir, "modules", GO_DIR);
  const tmp = mkdtempSync(join(tmpdir(), "go-copy-"));
  try {
    const env = { GIT_INDEX_FILE: join(tmp, "index") };
    const inRepo = forkGit(root, { run, pre: ["--git-dir", repoDir, "--work-tree", sub], env });
    if (inRepo(["cat-file", "-e", `${itemSha}^{commit}`]).status !== 0) return unverifiable;
    if (inRepo(["read-tree", itemSha]).status !== 0) return unverifiable;
    const changed = inRepo(["diff", "--no-renames", "--name-only", "-z"]);
    const loose = inRepo(["ls-files", "-z", "--others", "--exclude-standard"]);
    if (changed.status !== 0 || loose.status !== 0) return unverifiable;
    // The `.worktree-gitlink` marker the prepare writes at the copy's root is not an edit.
    const looseFiles = String(loose.stdout ?? "").split("\0").filter((f) => f !== "" && f !== COPY_MARKER);
    return changed.stdout || looseFiles.length > 0 ? [`${GO_DIR} is a copy without git with edits — initialize the real submodule`] : [];
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Past this many packages the `go test` argv gives way to the whole module.
const GO_PACKAGE_CAP = 50;
const GO_WHOLE_MODULE = /^(go\.mod|go\.sum|Dockerfile)$/;

// The Go `test` command of the fork for the item's files (fix
// gate-runs-go-submodule AC-5), or null when none is due.
function goTestCommand({ entry, scope, files, root }) {
  if (scope === "none") return null;
  const run = entry.commands.test;
  if (scope === "all") return run;
  const inner = files.filter((f) => f.startsWith(`${entry.dir}/`)).map((f) => f.slice(entry.dir.length + 1));
  const nested = entry.nestedModules ?? [];
  if (inner.some((f) => GO_WHOLE_MODULE.test(f) || nested.some((d) => f === d || f.startsWith(`${d}/`)))) return run;
  const pkgs = goPackagesOf(files, { root });
  if (pkgs.length > GO_PACKAGE_CAP) return run;
  return pkgs.length ? `${run} -- ${pkgs.join(" ")}` : null;
}

// fix deploy-followups AC-1: the `*.test.mjs` under scripts/ that the scope
// asks for, listed from disk (no glob reaches the command), sorted, once each.
// `all`: every one at any depth outside node_modules. `specific`: the item's own
// scripts tests plus, for a changed non-test file, the sibling tests whose name
// starts with its name without extension.
function scriptsTestFiles({ scope, tests, files, root }) {
  if (scope === "none") return [];
  const isTest = (f) => /^scripts\/(.+\/)?[^/]+\.test\.mjs$/.test(f);
  const out = new Set();
  // folders-without-spaces AC-6: the path guard runs in every scope that runs tests.
  const guard = "scripts/path-names.test.mjs";
  if (existsSync(join(root, guard))) out.add(guard);
  if (scope === "all") {
    const walk = (rel) => {
      let entries = [];
      try {
        entries = readdirSync(join(root, rel), { withFileTypes: true });
      } catch {
        return;
      }
      for (const d of entries) {
        if (d.name === "node_modules") continue;
        const child = `${rel}/${d.name}`;
        if (d.isDirectory()) walk(child);
        else if (d.isFile() && isTest(child)) out.add(child);
      }
    };
    walk("scripts");
    return [...out].sort();
  }
  for (const f of [...tests, ...files]) {
    if (!f.startsWith("scripts/")) continue;
    if (isTest(f)) {
      if (existsSync(join(root, f))) out.add(f);
      continue;
    }
    const dir = dirname(f);
    const stem = basename(f).replace(/\.[^.]*$/, "");
    let names = [];
    try {
      names = readdirSync(join(root, dir));
    } catch {
      continue;
    }
    for (const n of names) if (n.startsWith(stem) && n.endsWith(".test.mjs")) out.add(`${dir}/${n}`);
  }
  return [...out].sort();
}

export function planCommands({ packages, scope, tests, files = [], registry = hookRegistry(), root = process.cwd() }) {
  const cmds = [];
  const cardsChanged = files.some((f) => f.startsWith("docs/knowledge/"));
  const planned = new Set(packages);
  // Whole suite even in `specific`: a changed package of packages/ and every
  // consumer of one.
  const whole = new Set();
  for (const e of registry) {
    if (e.kind !== "package" || !packages.includes(e.id)) continue;
    whole.add(e.id);
    for (const c of e.consumers) {
      planned.add(c);
      whole.add(c);
    }
  }
  // Scope `none` (gone, still accepted here) runs no test at all.
  const fullTests = new Set(scope === "none" ? [] : scope === "all" ? planned : whole);
  const readers = registry.filter((e) => e.readsKnowledge).map((e) => e.id);
  if (scope !== "none" && cardsChanged) for (const p of readers) fullTests.add(p);
  const inPkg = (pkg) => tests.filter((t) => t.startsWith(`${pkg}/`)).map((t) => t.slice(pkg.length + 1));
  const changedIn = (dir) => files.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1));
  for (const entry of registry.filter((e) => planned.has(e.id))) {
    const { id: pkg, dir, commands, companionTests = [] } = entry;
    if (entry.runner === "go") {
      cmds.push({ pkg, kind: "lint", cmd: commands.lint }, { pkg, kind: "build", cmd: commands.build });
      const test = goTestCommand({ entry, scope, files, root });
      if (test) cmds.push({ pkg, kind: "test", cmd: test });
      continue;
    }
    // A manifest or lockfile in the diff: `npm ci --dry-run` resolves the tree
    // without writing it (a peer conflict fails here, not in CI).
    if (
      entry.kind !== "submodule" &&
      (files.includes(`${dir}/package.json`) || files.includes(`${dir}/package-lock.json`)) &&
      existsSync(join(root, dir, "package.json"))
    )
      cmds.push({ pkg, kind: "install", cmd: `npm --prefix ${dir} ci --ignore-scripts --dry-run` });
    if (commands.lint) cmds.push({ pkg, kind: "lint", cmd: commands.lint });
    if (commands.build) cmds.push({ pkg, kind: "build", cmd: commands.build });
    // @swc/jest only transpiles and the build tsconfigs exclude specs: only tsc
    // over a tsconfig that includes them sees every spec that stopped typing.
    if (commands.typecheck) cmds.push({ pkg, kind: "typecheck", cmd: commands.typecheck });
    if (fullTests.has(pkg)) cmds.push({ pkg, kind: "test", cmd: commands.test });
    else if (scope === "specific") {
      const mine = inPkg(pkg).filter((t) => !/\.db-spec\.ts$/.test(t));
      const changed = changedIn(dir ?? pkg);
      for (const { when, test } of companionTests)
        if (!mine.includes(test) && changed.some((f) => when.test(f))) mine.push(test);
      if (mine.length) cmds.push({ pkg, kind: "test", cmd: `${commands.test} -- ${mine.join(" ")}` });
    }
  }
  // A card move with no package change still runs those packages' specs.
  for (const e of registry.filter((x) => readers.includes(x.id) && fullTests.has(x.id) && !planned.has(x.id)))
    cmds.push({ pkg: e.id, kind: "test", cmd: e.commands.test });
  let hooksTested = false;
  // The project's own hook tests: always for a vendored engine; under the
  // plugin only when the project keeps .claude/hooks/*.test.mjs of its own.
  const ownHookTests = () => {
    try {
      return readdirSync(join(root, ".claude", "hooks")).some((f) => f.endsWith(".test.mjs"));
    } catch {
      return false;
    }
  };
  // Under the plugin they run through hook-tests.mjs: the layout they were
  // written for (engine beside them), rebuilt over the project.
  if (scope === "all" && (VENDORED || ownHookTests())) {
    cmds.push({ pkg: "hooks", kind: "test", cmd: VENDORED ? "node --test .claude/hooks/*.test.mjs" : nodeCommand("hook-tests") });
    hooksTested = true;
  }
  if (scope === "specific") {
    const hookTests = tests.filter((t) => /^\.claude\/hooks\/[^/]+\.test\.mjs$/.test(t));
    if (hookTests.length) {
      cmds.push({ pkg: "hooks", kind: "test", cmd: VENDORED ? `node --test ${hookTests.join(" ")}` : `${nodeCommand("hook-tests")} ${hookTests.join(" ")}` });
      hooksTested = true;
    }
  }
  // The node 24 comparison of the pinned option list, once, right after the hooks tests.
  if (hooksTested) cmds.push({ pkg: "hooks", kind: "test", cmd: `${gcli("node-options")} gate` });
  const scriptTests = scriptsTestFiles({ scope, tests, files, root });
  if (scriptTests.length) cmds.push({ pkg: "scripts", kind: "test", cmd: `node --test ${scriptTests.join(" ")}` });
  if (scope === "all") cmds.push({ pkg: "e2e", kind: "e2e", cmd: "node scripts/e2e/run.mjs", timeout: E2E_TIMEOUT_MS });
  return cmds;
}

// A path relative to its registry entry: [entry, rel], or [null, null].
function located(file, registry) {
  const entry = entryOf(file, registry);
  return entry ? [entry, file.slice(entry.dir.length + 1)] : [null, null];
}

// A contract surface of a package: its socket and schema paths (the frames,
// the gateway, the Prisma schema — packages.mjs › riskAxes), and all the
// source of a package of packages/, which exists to be shared between apps.
function onContractPath(file, registry) {
  const [entry, rel] = located(file, registry);
  if (!entry) return false;
  if (entry.kind === "package" && rel.startsWith("src/")) return true;
  return entry.riskAxes.some(([axis, re]) => (axis === "socket" || axis === "schema") && re.test(rel));
}

// The files of a package that call the tenancy lens by themselves
// (packages.mjs › tenancySource: the server's controllers, repositories and
// services).
function onTenancyPath(file, registry) {
  const [entry, rel] = located(file, registry);
  return Boolean(entry?.tenancySource?.test(rel));
}

// PL-22: only the lenses whose area the diff touches run. input-validation is
// the default lens; the two Opus passes are full-tier only.
export function lensesFor({ axes, files, tier, registry = hookRegistry(), design = null }) {
  const lenses = new Set(["input-validation"]);
  const any = (re) => files.some((f) => re.test(f));
  if (axes.some((a) => ["perms", "money", "schema"].includes(a)) || files.some((f) => onTenancyPath(f, registry)))
    lenses.add("tenancy-perms");
  if (axes.some((a) => ["concurrency", "socket", "ingestion"].includes(a))) lenses.add("concurrency");
  if (any(/\.controller\.ts$|(^|\/)dto\/|^shared\/|^docs\/knowledge\/contracts\//) || files.some((f) => onContractPath(f, registry)))
    lenses.add("contract");
  // The platform lens of a package (packages.mjs › platformLens): a src-class
  // file of it in the diff, or the native axis.
  if (axes.includes("native")) lenses.add("mobile-platform");
  for (const f of files) {
    const entry = entryOf(f, registry);
    if (entry?.platformLens && classifyPath("/", f) === "src") lenses.add(entry.platformLens);
  }
  // The design system the item works with (design-system.mjs): UI source changed.
  if (designFiles(files, design).some((f) => classifyPath("/", f) === "src")) lenses.add("design-system");
  if (tier === "full") {
    lenses.add("depth");
    lenses.add("spec-blind");
  }
  const order = ["tenancy-perms", "concurrency", "input-validation", "contract", "mobile-platform", "design-system", "depth", "spec-blind"];
  return order.filter((l) => lenses.has(l));
}

// feature token-diet AC-19: the routed lenses minus the ones `wf.mjs round
// start` folded at round 1 (`gate.fold`). Only a routed, foldable lens is
// taken out, in FOLDABLE_LENSES order; a diff whose risk axes are not empty
// now ignores the fold — a lens folded on a clean diff comes back when the
// diff grew into a risk area. `{ lenses, foldedLenses }`.
export function applyFold(routed, fold, axes) {
  const listed = Array.isArray(fold?.folded) ? fold.folded : [];
  if (!Array.isArray(axes) || axes.length || !listed.length) return { lenses: [...routed], foldedLenses: [] };
  const foldedLenses = FOLDABLE_LENSES.filter((lens) => routed.includes(lens))
    .map((lens) => listed.find((f) => f?.lens === lens))
    .filter(Boolean)
    .map((f) => ({ lens: f.lens, runs: f.runs, soloConfirmed: f.soloConfirmed }));
  return { lenses: routed.filter((l) => !foldedLenses.some((f) => f.lens === l)), foldedLenses };
}

// PL-12, fix gate-followups AC-1: the repository specs hit a real Postgres, so
// test:db runs when the item's diff (deleted files included) holds a
// `*.repository.ts`, or a path of the package that declares the DB tests
// (packages.mjs › dbTests: its `*.db-spec.ts`, its `prisma/`, its `test/db/`).
// A database that does not answer no longer decides anything (`dbReachable`
// is still accepted): without one the mechanic brings up a throwaway
// Postgres, or fails (AC-2, AC-3).
export function dbTestDecision({ files, registry = hookRegistry() }) {
  const owners = registry.filter((e) => e.dbTests);
  const triggers = (f) =>
    /\.repository\.ts$/.test(f) ||
    owners.some((e) => f.startsWith(`${e.dir}/`) && e.dbTests.paths.some((re) => re.test(f.slice(e.dir.length + 1))));
  if (!files.some(triggers)) return { run: false, reason: "no repository changed" };
  return { run: true, reason: null };
}

// PL-11: a new test line that reads source code as text pins how the code is
// written, not what it does. Migration SQL is still allowed.
export function sourceTextHits(addedLines) {
  const isTest = (f) => /\.(spec|test|e2e-spec|db-spec)\.[cm]?[jt]sx?$/.test(f);
  // The hook suites build throwaway fixture repos: the `src/` paths they read
  // belong to the fixture, not to the product.
  const isHookTest = (f) => /^\.claude\/hooks\/[^/]+\.test\.mjs$/.test(f);
  return addedLines.filter(
    (l) =>
      isTest(l.file) &&
      !isHookTest(l.file) &&
      /\b(readFileSync|readFile|readSource)\s*\(/.test(l.text) &&
      (/src\//.test(l.text) || /\.[cm]?[jt]sx?['"`]/.test(l.text)) &&
      !/prisma\/migrations/.test(l.text),
  );
}

// ---------------------------------------------------------------- greps

// The program and argv of a planned command, or why it cannot run
// (`command refused`, `npm not found by the login shell`): then nothing
// runs and the command fails.
function program(cmd) {
  try {
    return commandProgram(cmd);
  } catch (e) {
    return { error: e.message };
  }
}

// Fix gate-runs-go-submodule (R-5): no host path reaches the FACTS. The Go
// container mounts host paths as themselves (go-run.mjs › goArgv), so a Go
// step's tail may name the root (→ `.`), a go-run dir `…/gated-go-run-<id>`
// (→ `<go-run>`), the Go cache `…/gated-go` (→ `<go-cache>`), the parent's
// git dir `…/.git` (→ `<git>`) or anything else under a home dir (→ `~`).
// A path starts at the text's start or after a blank, a quote, `=`, `:`, a
// bracket or a separator; its segments hold none of them.
const HOST_PATHS = [
  [/(?<=^|[\s'"`=:([<>,;])(?:\/[^\s/'"`:()<>,;]+)*?\/gated-go-run-[^\s/'"`:()<>,;]*/g, "<go-run>"],
  [/(?<=^|[\s'"`=:([<>,;])(?:\/[^\s/'"`:()<>,;]+)*?\/gated-go(?=$|[/\s'"`:()<>,;])/g, "<go-cache>"],
  [/(?<=^|[\s'"`=:([<>,;])(?:\/[^\s/'"`:()<>,;]+)*?\/\.git(?=$|[/\s'"`:()<>,;])/g, "<git>"],
  [/(?<=^|[\s'"`=:([<>,;])(?:\/(?:home|Users)\/[^\s/'"`:()<>,;]+|\/root(?=$|[/\s'"`:()<>,;]))/g, "~"],
];
export function scrubRoot(text, root) {
  let scrubbed = root ? String(text).split(root).join(".") : String(text);
  for (const [path, mark] of HOST_PATHS) scrubbed = scrubbed.replace(path, mark);
  return scrubbed;
}

const tailOf = (r) =>
  `${r.stdout ?? ""}\n${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`.trim().split("\n").slice(-25).join("\n");

// The runner of one planned command line through `spawn` (a spawnSync): its
// result plus the whole `output` (stdout then stderr; on a timeout kill, the
// partial one) — the e2e step keeps it as evidence; the caller drops it before FACTS.
const shellThrough = (spawn) =>
  function sh(root, cmd, timeout = 900000) {
    const run = program(cmd);
    if (run.error) return { cmd, exit: 1, tail: run.error, output: run.error };
    const r = spawn(run.program, run.args, { cwd: root, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
    const output = `${r.stdout ?? ""}\n${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
    return { cmd, exit: r.status ?? 1, tail: tailOf(r), output };
  };

// `file` as it is now — its bytes and times, or absent — and the function
// that puts it back that way: rewritten only when its bytes changed, its
// times reset only when they moved, removed when it was absent.
function keepFile(file) {
  const before = statSync(file, { throwIfNoEntry: false });
  const bytes = before ? readFileSync(file) : null;
  return () => {
    if (bytes === null) {
      rmSync(file, { force: true });
      return;
    }
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes);
    if (statSync(file).mtimeMs !== before.mtimeMs) utimesSync(file, before.atimeMs / 1000, before.mtimeMs / 1000);
  };
}

// One planned command of the mechanic's first loop (every kind but `test`),
// by argv. The `install` step (AC-2) must leave its package as it found it,
// but npm 10 still writes its hidden lockfile on `ci --dry-run`:
// `<dir>/node_modules/.package-lock.json` becomes the lockfile's ideal tree,
// and a stale node_modules then reads as current to `npm ls` and to a later
// `npm install` — the rest of the gate would run on stale packages. That file
// is put back as it was (same bytes and times, or absent) whatever the
// command did: a failure, a timeout kill. The command itself is the planned
// one, unchanged. `<dir>` is the registry entry's that planned the step;
// `spawn`: the spawnSync the command runs through.
export function runPlannedCommand(root, c, { registry = hookRegistry(), spawn = spawnSync } = {}) {
  const sh = shellThrough(spawn);
  if (c.kind !== "install") return sh(root, c.cmd, c.timeout);
  const { dir } = registry.find((e) => e.id === c.pkg);
  const restore = keepFile(join(root, dir, "node_modules", ".package-lock.json"));
  try {
    return sh(root, c.cmd, c.timeout);
  } finally {
    restore();
  }
}

// Item logout-dead-client-e2e AC-3: names of the failed tests in a
// Playwright `list` reporter output — `✘` lines and the numbered `N failed`
// summary, no repeats; flaky and skipped never count. Names only, no error text.
export function failedE2eTests(output) {
  const names = new Set();
  const clean = (n) =>
    n
      .replace(/\s+\((?:retry #\d+|\d[\d.]*(?:ms|s|m))\)/g, "")
      .replace(/\s*─+\s*$/, "")
      .trim();
  const isName = (line) => line.includes(" › ") && !/^\s*at\s/.test(line);
  let inFailed = false;
  for (const line of String(output).split("\n")) {
    const mark = line.match(/^\s*✘\s+\d+\s+(.+)$/);
    if (mark) {
      names.add(clean(mark[1]));
      inFailed = false;
      continue;
    }
    const pass = line.match(/^\s*[✓✔]\s+\d+\s+(.+)$/);
    if (pass) {
      names.delete(clean(pass[1]));
      inFailed = false;
      continue;
    }
    const header = line.match(/^\s*\d+ (failed|flaky|skipped|passed|did not run|interrupted)\s*(?:\(.*\))?\s*$/);
    if (header) {
      inFailed = header[1] === "failed";
      continue;
    }
    if (inFailed && isName(line)) names.add(clean(line));
    else inFailed = false;
  }
  return [...names];
}

const E2E_KEEP = 5;
// The newest mtime in a tree: a file rewritten inside an old dir does not move the dir's.
function newestMtime(path) {
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return readdirSync(path).reduce((m, f) => Math.max(m, newestMtime(join(path, f))), st.mtimeMs);
}
// AC-3: the scrubbed whole output and, when it is of this execution, a copy of
// e2e/test-results, in `<state out>/e2e-evidence/r<round>-<n>/`. Prunes to the
// newest E2E_KEEP only after writing. Never throws. `dir` is set exactly when the
// log is on disk; a copy or a prune that fails after that keeps it, named in `error`.
export function saveE2eEvidence({ root, round, output, startedAt }) {
  const reason = (e) => scrubRoot(e.message, root);
  let base, dir, entries, next;
  try {
    base = join(dirname(factsFilePath(root, round)), "e2e-evidence");
    mkdirSync(base, { recursive: true });
    entries = readdirSync(base)
      .map((name) => name.match(/^r(\d+)-(\d+)$/))
      .filter(Boolean)
      .map((m) => [Number(m[1]), Number(m[2]), m[0]]);
    next = Math.max(0, ...entries.filter(([r]) => r === Number(round)).map(([, n]) => n)) + 1;
    dir = join(base, `r${round}-${next}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "output.log"), scrubRoot(output, root));
  } catch (e) {
    return { dir: null, copied: false, error: reason(e) };
  }
  const failures = [];
  let copied = false;
  try {
    const results = join(root, "e2e", "test-results");
    if (existsSync(results) && newestMtime(results) >= startedAt) {
      cpSync(results, join(dir, "test-results"), { recursive: true });
      copied = true;
    }
  } catch (e) {
    failures.push(`test-results copy: ${reason(e)}`);
  }
  try {
    entries.push([Number(round), next, `r${round}-${next}`]);
    entries.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [, , name] of entries.slice(0, Math.max(0, entries.length - E2E_KEEP))) rmSync(join(base, name), { recursive: true, force: true });
  } catch (e) {
    failures.push(`pruning: ${reason(e)}`);
  }
  return { dir, copied, error: failures.length ? failures.join("; ") : null };
}

const E2E_NAMES_SHOWN = 20;
// The FACTS lines of a failed e2e step: names and path, never the error text
// (R-6). The tail of the step is that text, so it is not carried on any branch.
function e2eEvidenceTail({ root, round, output, startedAt }) {
  const saved = saveE2eEvidence({ root, round, output, startedAt });
  const names = failedE2eTests(scrubRoot(output, root));
  const lines = names.length
    ? [`e2e: failed tests (${names.length}):`, ...names.slice(0, E2E_NAMES_SHOWN).map((n) => `  - ${n}`), ...(names.length > E2E_NAMES_SHOWN ? [`  +${names.length - E2E_NAMES_SHOWN}`] : [])]
    : ["e2e: no test named"];
  if (!saved.dir) return [...lines, `evidence not saved: ${saved.error}`].join("\n");
  const where = relative(root, saved.dir).split("\\").join("/");
  lines.push(`e2e: evidence in ${where}/output.log${saved.copied ? " and test-results/" : ""}`);
  if (saved.error) lines.push(`e2e: incomplete evidence: ${saved.error}`);
  return lines.join("\n");
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : "";
}

// Lines the item added, file by file (committed since the fork + working tree).
export function addedLines(root, base = `refs/heads/${baseOf(root)}`) {
  const mb = git(root, ["merge-base", "HEAD", base]).trim();
  const diff = git(root, ["diff", "-U0", mb || "HEAD"]);
  const out = [];
  let file = null;
  let line = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++ ")) file = l.replace(/^\+\+\+ (b\/)?/, "");
    else if (l.startsWith("@@")) line = Number(l.match(/\+(\d+)/)?.[1] ?? 0);
    else if (l.startsWith("+") && file) out.push({ file, line: line++, text: l.slice(1) });
  }
  for (const f of git(root, ["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean)) {
    const abs = join(root, f);
    if (!existsSync(abs) || statSync(abs).size > 2_000_000) continue;
    readFileSync(abs, "utf8")
      .split("\n")
      .forEach((text, i) => out.push({ file: f, line: i + 1, text }));
  }
  return out;
}

function walkMd(abs, acc = []) {
  if (!existsSync(abs)) return acc;
  if (statSync(abs).isDirectory()) for (const f of readdirSync(abs)) walkMd(join(abs, f), acc);
  else if (abs.endsWith(".md")) acc.push(abs);
  return acc;
}

// Fix a1-a2-follow-ups (AC-2): a line without its module specifiers — the
// string literal right after `from`, or the string that opens `import(` /
// `require(` — so `from '../prisma/prisma.module'` is not read as DB access.
// The line is scanned left to right: a quote inside another string is
// content, the `from` / `import(` / `require(` must be code (what precedes the
// string), and a template with `${` keeps its text (its interpolation is
// code). Everything else stays as written and is tested as before.
function withoutSpecifiers(line) {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const q = line[i];
    if (q !== "'" && q !== '"' && q !== "`") {
      out += q;
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < line.length && line[j] !== q) j += line[j] === "\\" ? 2 : 1;
    const end = Math.min(j + 1, line.length);
    const literal = line.slice(i, end);
    const before = out.slice(-64);
    const afterFrom = q !== "`" && /\bfrom\s*$/.test(before);
    const inCall = /\b(?:import|require)\s*\(\s*$/.test(before) && !(q === "`" && literal.includes("${"));
    out += afterFrom || inCall ? q + q : literal;
    i = end;
  }
  return out;
}

// mobile-expo-foundation AC-13: the code of a line — strings blanked and a `//`
// comment cut — plus the module specifiers (`from`, `require(`, `import(`).
// A line that starts a comment (`//`, `/*`, `*`) has neither.
function codeAndSpecifiers(line) {
  const specifiers = [];
  if (/^\s*(\/\/|\/\*|\*)/.test(line)) return { code: "", specifiers };
  let code = "";
  let i = 0;
  while (i < line.length) {
    const q = line[i];
    if (q === "/" && line[i + 1] === "/") break;
    if (q !== "'" && q !== '"' && q !== "`") {
      code += q;
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < line.length && line[j] !== q) j += line[j] === "\\" ? 2 : 1;
    const end = Math.min(j + 1, line.length);
    if (q !== "`" && /\b(?:from|import|require\s*\(|import\s*\()\s*$/.test(code.slice(-24))) specifiers.push(line.slice(i + 1, j));
    code += q + q;
    i = end;
  }
  return { code, specifiers };
}

const WEB_TOKEN = /\b(?:window|document|navigator)\s*\.|\b(?:localStorage|sessionStorage)\b/;
const webSpecifier = (s, webAppDirs = []) =>
  /^(?:react-dom|react-router-dom)(?:\/|$)/.test(s) || webAppDirs.some((d) => s.startsWith(`@acme/${d}`) || s.split("/").includes(d));

// A line ADDED to a src-class file of a package with `webApisBanned` that uses
// a DOM/browser API or imports web code; `// web-ok: <why>` on the same line escapes.
function webApiHits(root, added, registry) {
  return added
    .filter((l) => {
      const [entry] = located(l.file, registry);
      return Boolean(entry?.webApisBanned) && classifyPath(root, l.file) === "src";
    })
    .filter((l) => !/\/\/\s*web-ok\b/.test(l.text))
    .filter((l) => {
      const { code, specifiers } = codeAndSpecifiers(l.text);
      const [entry] = located(l.file, registry);
      return WEB_TOKEN.test(code) || specifiers.some((s) => webSpecifier(s, entry.webAppDirs));
    })
    .map((l) => `${l.file}:${l.line}`);
}

// mobile-api-client-session AC-19: a line ADDED to a `src`-class file of the
// session client's app (tests and mocks are another class) that breaks the
// session rules. Comments never count; string text counts only for the token
// and header-literal rules; there is no escape. The rule is the project's:
// gated.config.json `sessionClient` names the app dir, the one client file
// allowed to fetch and send the auth headers, the session dirs that must not
// log, and the client header. No `sessionClient`, no rule (null).
function mobileSessionHits(root, added) {
  let sc;
  try {
    sc = loadConfig(root).sessionClient;
  } catch {
    sc = null;
  }
  if (!sc) return null;
  const under = (f, d) => f.startsWith(`${d.replace(/\/$/, "")}/`);
  return added
    .filter((l) => under(l.file, sc.dir) && classifyPath(root, l.file) === "src")
    .filter((l) => {
      const { code, specifiers } = codeAndSpecifiers(l.text);
      let live = l.text;
      if (/^\s*(\/\/|\/\*|\*)/.test(live)) live = "";
      else {
        let i = 0;
        while (i < live.length) {
          const q = live[i];
          if (q === "/" && live[i + 1] === "/") {
            live = live.slice(0, i);
            break;
          }
          if (q !== "'" && q !== '"' && q !== "`") {
            i += 1;
            continue;
          }
          let j = i + 1;
          while (j < live.length && live[j] !== q) j += live[j] === "\\" ? 2 : 1;
          i = j + 1;
        }
      }
      const isClient = l.file === sc.client;
      const inDir = (sc.sessionDirs ?? []).some((d) => under(l.file, d));
      return (
        /\b(?:AsyncStorage|localStorage)\b/.test(code) ||
        specifiers.some((s) => s.includes("@react-native-async-storage/async-storage")) ||
        (!isClient && /\bfetch\s*\(/.test(code)) ||
        (/\b(?:console|logger)\s*\./.test(code) && /token|Authorization|refreshToken/.test(live)) ||
        (inDir && /\bconsole\s*\./.test(code)) ||
        (!isClient && (/authorization/i.test(live) || (sc.header ? new RegExp(sc.header.source, sc.header.flags.includes("i") ? sc.header.flags : `${sc.header.flags}i`).test(live) : false)))
      );
    })
    .map((l) => `${l.file}:${l.line}`);
}

// The line numbers of `lines` ([{ line, text }], in order) inside a fenced
// code block, the fences included: an opening ``` or ~~~ run of 3+ (indented
// or not, as in a list item; a backtick fence's info string has no backtick)
// up to a closing run of the same character, at least as long, with nothing
// after it. A fence never closed runs to the end.
function fencedLines(lines) {
  const inside = new Set();
  let fence = null;
  for (const { line, text } of lines) {
    const m = text.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      inside.add(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null;
    } else if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      fence = m[1];
      inside.add(line);
    }
  }
  return inside;
}

// CommonMark code spans, per line: a run of N backticks opens a span that closes at the
// next run of exactly N; an unclosed run is text. A backslash-escaped backtick is text.
function stripCodeSpans(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && text[i + 1] === "`") {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (text[i] !== "`") {
      out += text[i++];
      continue;
    }
    let n = 0;
    while (text[i + n] === "`") n++;
    let j = i + n;
    let close = -1;
    while (j < text.length) {
      if (text[j] !== "`") {
        j++;
        continue;
      }
      let m = 0;
      while (text[j + m] === "`") m++;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      out += text.slice(i, i + n);
      i += n;
    } else i = close + n;
  }
  return out;
}

export function conventionGreps({ root, files, doc, tests, added, registry = hookRegistry() }) {
  const read = fileReader(root);
  const out = {};
  // 1. AC coverage
  const acs = specAcIds(doc ?? "");
  // retire-r1-proof-by-clean AC-4: a retire's `AC-n` mentions are other items' ids, not its own.
  if (readState(root)?.type === "retire") out.acCoverage = "skipped (retire)";
  else if (!acs.length) out.acCoverage = "skipped (no AC IDs)";
  else {
    // Test-redundancy-reduce AC-14: ids come through itemIdsIn — in a test file
    // that existed at the merge-base only `<slug> AC-n` credits an id.
    const slug = String(readState(root)?.slug ?? "");
    const base = existingTestFiles({ root, base: forkBase(root) });
    const credited = new Set(tests.flatMap((t) => itemIdsIn(read(t) ?? "", { slug, existing: base.has(t) })));
    const covered = acs.filter((a) => credited.has(a));
    out.acCoverage = { covered, uncovered: acs.filter((a) => !covered.includes(a)) };
  }
  // 2. Repositories only — in the packages whose DB access lives in
  // `*.repository.ts` (packages.mjs › repositoriesOnly).
  const dbOwner = (f) => {
    const [entry, rel] = located(f, registry);
    return Boolean(entry?.repositoriesOnly) && /^src\/.*\.ts$/.test(rel);
  };
  out.repositories = files
    .filter((f) => dbOwner(f) && !/\.repository\.ts$/.test(f) && classifyPath(root, f) === "src")
    .flatMap((f) =>
      (read(f) ?? "")
        .split("\n")
        .map((t, i) => ({ f, i, t }))
        .filter(({ t }) => /\bprisma\.|\$queryRaw|\$executeRaw/.test(withoutSpecifiers(t)) && !/^\s*(\/\/|\*)/.test(t))
        .map(({ f, i }) => `${f}:${i + 1}`),
    );
  // 3. Swagger
  out.swagger = files
    .filter((f) => /\.controller\.ts$/.test(f))
    .filter((f) => {
      const t = read(f) ?? "";
      return /@(Get|Post|Put|Patch|Delete)\(/.test(t) && !/@Api\w*\(/.test(t);
    });
  // 4. AsyncAPI — every event name emitted in the diff appears in the contract
  const contract = walkMd(join(root, "docs/knowledge/contracts/socket-events"))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  const events = new Set();
  const emitters = registry.filter((e) => e.emitsEvents);
  for (const l of added) {
    if (!emitters.some((e) => l.file.startsWith(`${e.dir}/src/`)) || classifyPath(root, l.file) !== "src") continue;
    for (const m of l.text.matchAll(/\b(?:emit|publish|type)\s*[:(]\s*['"`]([a-z][\w-]*\.[\w.-]+)['"`]/g)) events.add(m[1]);
  }
  out.asyncApi = [...events].filter((e) => !contract.includes(e));
  // 5. Pinned versions
  out.pinned = added
    .filter((l) => /(^|\/)package\.json$/.test(l.file) && /"[~^][0-9]/.test(l.text))
    .map((l) => `${l.file}:${l.line}`)
    .concat(
      added
        .filter((l) => /(Dockerfile|compose[^/]*\.ya?ml)$/.test(l.file) && /\b(image|FROM)\b[^#]*:(latest|\d+)\s*$/.test(l.text))
        .map((l) => `${l.file}:${l.line}`),
    );
  // 6. Docs language — Portuguese prose in changed docs (heuristic: ≥ 4
  // Portuguese function words on a line outside code). Code stays verbatim in docs: a line
  // inside a fenced block is never prose. The fence state is the whole file's
  // (an added line may sit in a fence the hunk does not show); a file that
  // cannot be read is judged by its added lines alone.
  const PT = /(?<!\p{L})(que|não|com|para|uma|um|os|dos|das|pelo|pela|são|está|em|da|na|ao|de)(?!\p{L})/giu;
  const docLines = added.filter((l) => /^docs\/.*\.md$/.test(l.file));
  const fenced = new Map();
  const inFence = (l) => {
    if (!fenced.has(l.file)) {
      const text = read(l.file);
      const lines = text === null ? docLines.filter((d) => d.file === l.file) : text.split("\n").map((t, i) => ({ line: i + 1, text: t }));
      fenced.set(l.file, fencedLines(lines));
    }
    return fenced.get(l.file).has(l.line);
  };
  // The docs match the locale: a pt-BR project writes Portuguese docs (an
  // English line there is common — code, identifiers), so nothing is flagged
  // and the FACTS say why.
  if (locale() === "en")
    out.docsLanguage = docLines
      .filter((l) => !/^\s*(```|\||<!--)/.test(l.text) && !inFence(l))
      .filter((l) => (stripCodeSpans(l.text).match(PT) ?? []).length >= 4)
      .map((l) => `${l.file}:${l.line}`);
  else {
    out.docsLanguage = [];
    out.docsLocale = locale();
  }
  out.webApis = webApiHits(root, added, registry);
  const session = mobileSessionHits(root, added);
  if (session) out.mobileSession = session;
  // PL-11
  out.sourceText = sourceTextHits(added).map((h) => `${h.file}:${h.line}`);
  // Fix test-weight-reduce (AC-7): every tracked test of a module with a
  // registered harness imports it, and no test file the item added is a
  // `*.mutants.*` / `*.mutantes.*` file.
  out.harness = harnessGrep(root);
  out.mutantNames = mutantNameHits(addedFilesOf(root, added));
  // Test-redundancy-reduce AC-11: a new test file in a module that already has
  // tests is a hit, unless the doc justifies it in `## New test files`.
  Object.assign(out, foldGrep(root, added, doc));
  return out;
}

// `fold`: the hits (they fail the mechanic); `foldJustified`: the files the doc
// justifies that would otherwise have been hits (shown in the FACTS).
function foldGrep(root, added, doc) {
  const justified = justifiedTestFiles(doc ?? "");
  const regPath = join(root, ".claude", "test-harness.json");
  let registry = [];
  try {
    const parsed = existsSync(regPath) ? JSON.parse(readFileSync(regPath, "utf8")) : [];
    registry = Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.files === "string") : [];
  } catch {
    /* harnessHits reports the broken registry */
  }
  // The merge-base, like the other readers; a base that cannot be read is a
  // failure, never an empty "before" that lets every new file through.
  const base = forkBase(root);
  if (!base) return { fold: ["merge base unreadable: could not read the tests of development (merge-base)"], foldJustified: [] };
  const newFiles = addedFilesOf(root, added, base);
  const before = [...baseTestFiles({ root, base })];
  const exists = (rel) => existsSync(join(root, rel));
  const all = foldHits({ added: newFiles, before, exists, registry });
  const fold = foldHits({ added: newFiles, before, exists, registry, justified: justified.map((j) => j.file) });
  const skipped = new Set(all.filter((h) => !fold.includes(h)));
  const foldJustified = justified.filter((j) => [...skipped].some((h) => h.includes(`: ${j.file} → `)));
  return { fold, foldJustified };
}

// harnessHits over the working-tree files — tracked plus untracked and not
// ignored (`git ls-files --cached --others --exclude-standard`), the same list
// the test-weight CLI reads, so a new test file not yet added is checked too —
// with the registry `<root>/.claude/test-harness.json`; no registry, nothing
// to check.
function harnessGrep(root) {
  const regPath = join(root, ".claude", "test-harness.json");
  if (!existsSync(regPath)) return [];
  const registry = readFileSync(regPath, "utf8");
  let entries = [];
  try {
    entries = JSON.parse(registry);
  } catch {
    /* harnessHits reports the broken registry */
  }
  const valid = Array.isArray(entries) ? entries.filter((e) => e && typeof e.files === "string" && typeof e.harness === "string") : [];
  const globs = valid.map((e) => globRe(e.files));
  const files = {};
  const readIfFile = (rel) => {
    const abs = join(root, rel);
    return existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, "utf8") : null;
  };
  for (const f of git(root, ["ls-files", "--cached", "--others", "--exclude-standard"]).split("\n").filter(Boolean)) {
    if (!globs.some((re) => re.test(f))) continue;
    const text = readIfFile(f);
    if (text !== null) files[f] = text;
  }
  for (const e of valid) {
    const text = readIfFile(e.harness);
    if (text !== null) files[e.harness] = text;
  }
  return harnessHits(files, registry);
}

// Test-redundancy-reduce AC-9 / AC-12: the files the item added — status A, R
// or C (the new path) in the diff of the merge-base with development against
// the working tree, so committed, staged or only on disk; the untracked files;
// and the files of `added` — minus every path of the merge-base tree. A pure
// rename has no added line: only the name status sees it.
export function addedFilesOf(root, added = [], base = forkBase(root)) {
  const files = new Set(added.map((l) => l.file));
  if (base) {
    const parts = git(root, ["diff", "--name-status", "-M", "-z", base]).split("\0");
    for (let i = 0; i < parts.length; ) {
      const status = parts[i];
      if (!status) i += 1;
      else if (/^[RC]/.test(status)) {
        files.add(parts[i + 2]);
        i += 3;
      } else {
        if (status === "A") files.add(parts[i + 1]);
        i += 2;
      }
    }
  }
  for (const f of git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0")) if (f) files.add(f);
  const onBase = new Set(base ? git(root, ["ls-tree", "-r", "-z", "--name-only", base]).split("\0").filter(Boolean) : []);
  return [...files].filter((f) => f && !onBase.has(f));
}

// ---------------------------------------------------------------- FACTS

const list = (a) => (Array.isArray(a) && a.length ? a.join(" · ") : "clean");

// The `- DB tests:` line (gate-followups AC-2, AC-3): the result and which
// database — `ran → exit <n>` against DATABASE_URL_TEST, `ran → exit <n>
// (throwaway container)` against the throwaway one, `fail — <reason>` when
// that did not come up, `fail — test:db skipped the db-specs → exit <n>[ (throwaway
// container)]` when test:db ran but its harness skipped every suite, or why
// it did not run. Never a URL, port or password.
export function dbFact(db) {
  if (!db?.run) return db?.reason ?? "not run";
  // test:db ran when there is an exit: then say it, and against which database.
  const ran = Number.isInteger(db.exit) ? ` → exit ${db.exit}${db.via === "container" ? " (throwaway container)" : ""}` : "";
  if (db.failure) return `fail — ${db.failure}${ran}`;
  return `ran${ran}`;
}

// How many problems the OKF line shows before the count of the rest.
const OKF_SHOWN = 10;

// The OKF line of the FACTS from an okfStatus result (AC-15):
// `skipped (<why>)` without a bundle, `clean`, or `fail — ` + the first 10
// problems joined by ` · ` and then ` · +<n>` for the rest.
export function okfFact(status) {
  if (status?.skipped) return `skipped (${status.skipped})`;
  const problems = Array.isArray(status?.problems) ? status.problems : [];
  if (status?.ok && !problems.length) return "clean";
  const shown = problems.slice(0, OKF_SHOWN);
  const rest = problems.length - shown.length;
  return `fail — ${[...shown, ...(rest > 0 ? [`+${rest}`] : [])].join(" · ")}`;
}

// The text block the judges read. Line formats are the contract the protocol
// documents:
// - OKF (structure): clean | skipped (docs/index.md missing) | fail — <problem · …, at most 10> · +<n>
// - Spec rows: clean | drift — <problem ...>
// - Weakened tests: clean | skipped | <path — kind — line — text ...> · justified <path — kind — line — doc line> (mark each "new this round")
// - Mutants: clean | skipped | FAIL — no gremlins verdict: <pkg ...> | exit 2 <reason> [· <unjustified ...>] | <path:line — status [(worker killed by memory/runtime error)] — mutator → replacement ...> · justified <path:line — mutator → replacement — doc line> (mark each "new this round"; a `NoTest` survivor has no mutator: justified <path:line — doc line>) · arid <path:line — mutator ...> · warning <path:line — mutator → replacement> (one per survivor outside a risk axis) · sample <pkg>: <sampled>/<population> lines, <mutants> mutants, score <n>% ±<m> (only when lines were drawn) · notMutated <path — reason ...> · gremlins <path> — <k> killed[, <s> survived][, <n> not run] (one per Go file gremlins judged) · phantom retry <pkg>: <n> retried → <k> killed, <s> survived, <p> phantom[ — failed: <error>] · reused premutate · incremental: <r> remutated, <c> carried, base <8 of tree>[, reset <pkg>=<reason>] | full run: <reason> (last; never on exit 2)
// - LLM mutants (only with a risk-axis source in the diff): ok — <n> mutants on <f> risk-axis files: <k> killed | off (GATE_LLM_MUTANTS=off) — <f> risk-axis files without LLM mutants | MISSING — no valid mutant for <path, …> | FAIL — <n> unjustified survivors: <path:line — llm:<id> → replacement [(no-test)] …> | FAIL — error: <reason>; then · justified <path:line — llm:<id> — doc line> · rejected <path — reason> · skipped <path — reason> · notCovered <path — no-runner>
export function renderFacts(f) {
  const lines = ["FACTS", `Scope: ${f.scope} · Round: ${f.round} · Tier: ${f.tier} (${f.axes.join(", ") || "no risk axis"})`, "Commands:"];
  for (const c of f.commands) lines.push(`- ${c.cmd} → exit ${c.exit}${c.exit ? `\n  ${c.tail.split("\n").join("\n  ")}` : ""}`);
  // Fix gate-runs-go-submodule (AC-6): one FAIL line per precondition reason.
  if (Array.isArray(f.go)) for (const reason of f.go) lines.push(`Go: FAIL ${reason}`);
  const g = f.greps;
  lines.push("Convention greps:");
  lines.push(
    `- AC coverage: ${typeof g.acCoverage === "string" ? g.acCoverage : `covered ${g.acCoverage.covered.join(",") || "—"} · uncovered ${g.acCoverage.uncovered.join(",") || "—"}`}`,
  );
  lines.push(`- Repositories: ${list(g.repositories)}`);
  lines.push(`- Swagger: ${list(g.swagger)}`);
  lines.push(`- AsyncAPI: ${list(g.asyncApi)}`);
  lines.push(`- Pinned versions: ${list(g.pinned)}`);
  lines.push(`- Docs language: ${g.docsLocale ? `off (locale ${g.docsLocale})` : list(g.docsLanguage)}`);
  // Fix test-weight-reduce: facts of an older round have neither key.
  if (Array.isArray(g.harness)) lines.push(`- Harness: ${list(g.harness)}`);
  if (Array.isArray(g.mutantNames)) lines.push(`- Mutant names: ${list(g.mutantNames)}`);
  // Test-redundancy-reduce AC-11: new test files in a module that has tests.
  if (Array.isArray(g.fold)) lines.push(`- Fold: ${list(g.fold)}`);
  for (const j of Array.isArray(g.foldJustified) ? g.foldJustified : []) lines.push(`- fold justified: ${j.file}${j.reason ? ` — ${j.reason}` : ""}`);
  // mobile-expo-foundation AC-13: a non-empty webApis fails the mechanic, so the
  // FACTS name each hit; facts of an older round have no key and no line.
  if (Array.isArray(g.webApis)) lines.push(`- Web APIs: ${list(g.webApis)}`);
  if (Array.isArray(g.mobileSession)) lines.push(`- Mobile session: ${list(g.mobileSession)}`);
  lines.push(`- Source-text tests: ${list(g.sourceText)}`);
  // Facts without the key (an older round, a fixture) print no OKF line.
  if (f.okfBundle != null) lines.push(`- OKF (structure): ${f.okfBundle}`);
  lines.push(`- DB tests: ${dbFact(f.db)}`);
  // A test:db that failed or skipped its suites carries the end of its output,
  // like a failed command (a container that never came up has none).
  if (f.db?.run && (f.db.failure || f.db.exit) && f.db.tail) lines.push(`  ${f.db.tail.split("\n").join("\n  ")}`);
  lines.push(`- Weakened tests: ${f.weakened}`);
  lines.push(`- Mutants: ${f.mutants}`);
  // Only an item with a risk-axis source has the line (llm-mutants.mjs).
  if (f.llmMutants) lines.push(`- LLM mutants: ${f.llmMutants}`);
  // Unique-kill signal (test-redundancy-reduce AC-28): one line per new test that needs a mention.
  if (Array.isArray(f.uniqueKills)) for (const l of f.uniqueKills) lines.push(`- ${l}`);
  // retire-lane AC-19: one line per problem of the retire, or `clean`.
  if (Array.isArray(f.retire)) for (const p of f.retire.length ? f.retire : ["clean"]) lines.push(`- retire: ${p}`);
  if (f.specRows) lines.push(`- Spec rows: ${f.specRows}`);
  // Only when the registry is not clean: a clean round's FACTS stay as before.
  if (f.registry && f.registry !== "clean") lines.push(`- Registry: ${f.registry}`);
  // token-diet AC-19: a panel the fold emptied says so; a folded lens says why.
  lines.push(`Lenses: ${f.lenses.length ? f.lenses.join(", ") : "none"}`);
  if (Array.isArray(f.foldedLenses) && f.foldedLenses.length)
    lines.push(
      `Folded: ${f.foldedLenses
        .map((x) => `${x.lens} — ${x.soloConfirmed} solo-confirmed in ${x.runs} runs (last ${LENS_WINDOW} reduced items)`)
        .join(" · ")}`,
    );
  lines.push("Changed files:");
  for (const file of f.files) lines.push(`- ${file}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- lean print + FACTS file

// feature token-diet AC-22: the print without a flag. At most this many
// changed files, and a key line (not indented) cut at this many code points.
export const CHANGED_FILES_SHOWN = 10;
export const FACTS_LINE_MAX = 1500;
// AC-24: the end marker a judge checks before trusting the file, and the
// largest untracked file whose content goes into the diff.
export const FACTS_END = "<!-- end of facts -->";
const UNTRACKED_MAX = 262144;

const capLine = (l) => {
  const cps = [...l];
  return cps.length <= FACTS_LINE_MAX ? l : `${cps.slice(0, FACTS_LINE_MAX).join("")}… (+${cps.length - FACTS_LINE_MAX} chars — Full output)`;
};

// renderFacts, lean: `Changed files` shows CHANGED_FILES_SHOWN entries and then
// `- … +<N> (Full output: <path>)`; a key line over FACTS_LINE_MAX code points
// ends in `… (+<N> chars — Full output)`; indented lines (failure output) stay
// whole; the last line names the FACTS file — `factsPath` (relative), or
// `not written — <writeError>`. The vote reads the file, never this.
// A written file with a known `factsLines` gets `FACTS file: <n> lines` right
// before that last line: one Read returns at most 2000 lines, so the judge
// prompt carries the count and the judge pages the file to its end marker.
export function renderFactsCapped(f, { factsPath = null, factsLines = null, writeError = null } = {}) {
  const where = factsPath ?? `not written — ${writeError ?? "no FACTS file path"}`;
  const out = [];
  let inFiles = false;
  let shown = 0;
  let hidden = 0;
  const closeFiles = () => {
    if (hidden) out.push(`- … +${hidden} (Full output: ${where})`);
    inFiles = false;
  };
  for (const l of renderFacts(f).split("\n")) {
    if (inFiles && l.startsWith("- ")) {
      if (shown < CHANGED_FILES_SHOWN) {
        out.push(capLine(l));
        shown += 1;
      } else hidden += 1;
      continue;
    }
    if (inFiles) closeFiles();
    if (l === "Changed files:") {
      inFiles = true;
      shown = 0;
      hidden = 0;
    }
    out.push(/^\s/.test(l) ? l : capLine(l));
  }
  if (inFiles) closeFiles();
  if (factsPath && Number.isInteger(factsLines)) out.push(`FACTS file: ${factsLines} lines`);
  out.push(`Full output: ${where}`);
  return out.join("\n");
}

// Lines of `text` as the Read tool numbers them: a final newline ends the last
// line, it does not open a new one.
export function lineCount(text) {
  const t = String(text);
  return t === "" ? 0 : t.split("\n").length - (t.endsWith("\n") ? 1 : 0);
}

// `<root>/.claude/state/out/facts-round-<n>.md`: output, not state — ignored by
// git, outside every photograph, deleted by `wf.mjs finish` / `abandon`.
export function factsFilePath(root, round) {
  return join(root, ".claude", "state", "out", `facts-round-${round}.md`);
}

const SPEC_MARK = "<omitted: spec>";
// The paths that carry the spec (an item doc, the approved rows): never in the
// file, whatever part of it names them.
const SPEC_PATHS = /(?:docs\/(?:features|fixes|hotfixes)|spec-rows)\/[^\s`'"()<>[\]{},;|]*/g;
const ITEM_DOC_NAMES = /(?<![\w/-])(?:features|fixes|hotfixes)\/\d{4}-\d{2}-\d{2}-[^\s`'"()<>[\]{},;|]*/g;
const isSpecPath = (path, doc) => path === doc || /^docs\/(?:features|fixes|hotfixes)\//.test(path) || path.startsWith("spec-rows/");

// The item doc (path and name) and every spec path out of `text`.
function scrubSpec(text, doc) {
  let t = String(text);
  if (doc) {
    t = t.split(doc).join(SPEC_MARK);
    const name = basename(doc);
    if (name) t = t.split(name).join(SPEC_MARK);
  }
  return t.replace(SPEC_PATHS, SPEC_MARK).replace(ITEM_DOC_NAMES, SPEC_MARK);
}

import { maskSecrets } from "./secret-mask.mjs";
export { maskSecrets };

// The FACTS file: a header (item, round, tier, scope, changed packages, item
// tests), the whole FACTS, `## Diff` with `diff` under it (writeFactsFile
// passes the index of the package diff files), then FACTS_END as the last
// line. The
// item doc (`header.doc`, path and name), every `docs/{features,fixes,
// hotfixes}/**` and `spec-rows/**` path leave the whole file; secrets are
// masked in all of it.
export function renderFactsFile(facts, { header = {}, diff = "", secrets = urlSecrets(process.env.DATABASE_URL_TEST) } = {}) {
  const list = (a) => (Array.isArray(a) && a.length ? a.join(" · ") : "none");
  const round = header.round ?? facts.round;
  const axes = header.axes ?? facts.axes ?? [];
  const body = [
    `# FACTS — round ${round}`,
    "",
    `- Item: ${header.slug ?? "—"}`,
    `- Round: ${round}`,
    `- Tier: ${header.tier ?? facts.tier} (${axes.join(", ") || "no risk axis"})`,
    `- Scope: ${header.scope ?? facts.scope}`,
    `- Changed packages: ${list(header.packages)}`,
    `- Item tests: ${list(header.tests)}`,
    "",
    renderFacts(facts),
    "",
    "## Diff",
    "",
    String(diff ?? "").trim() || "(empty)",
  ].join("\n");
  return `${maskSecrets(scrubSpec(body, header.doc), secrets)}\n\n${FACTS_END}\n`;
}

// feature agent-split-token-cut AC-9: the package a diff path belongs to — the
// registry's (an app by its id, `packages/<name>` by `<name>`), else
// `.claude`, `docs`, `e2e` or `root`.
const OUTSIDE_PACKAGES = [".claude", "docs", "e2e"];
function diffPackageOf(path, registry) {
  const entry = entryOf(path, registry);
  if (entry) return entry.kind === "package" ? basename(entry.dir) : entry.id;
  const top = String(path).split("/")[0];
  return String(path).includes("/") && OUTSIDE_PACKAGES.includes(top) ? top : "root";
}

// Items grouped by the package of `pathOf(item)`, each group in input order.
function byPackage(items, pathOf, registry) {
  const groups = new Map();
  for (const item of items) {
    const pkg = diffPackageOf(pathOf(item), registry);
    if (!groups.has(pkg)) groups.set(pkg, []);
    groups.get(pkg).push(item);
  }
  return groups;
}

// Rounds ≥ 2: the fix diff, as `gate-diff.mjs lines` prints it, split by
// package — each package holds the JSON with its own `files` entries, a blank
// line and its `diff --git` blocks (one `gate-diff.mjs hunks` call, 20 lines of
// context; a failed call leaves a note line instead of the blocks). `{
// packages }` (a Map package → text; empty when the fix diff shows no line) or
// `{ note }` when gate-diff could not give it.
function fixDiff(root, registry, doc) {
  const r = spawnSync(process.execPath, [engineScript(root, "gate-diff.mjs"), "lines"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return { note: `(gate-diff.mjs lines exit ${r.status ?? "signal"}: ${(r.stderr ?? "").trim().split("\n")[0]})` };
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    const first = (r.stdout ?? "").trim().split("\n")[0];
    return first ? { note: `(gate-diff.mjs lines: output is not JSON — ${first})` } : { packages: new Map() };
  }
  const files = Array.isArray(json?.files) ? json.files : [];
  const shown = files.reduce((n, f) => n + (f?.ranges ?? []).reduce((m, [from, to]) => m + Math.max(0, to - from + 1), 0), 0);
  if (shown <= 0) return { packages: new Map() };
  const h = spawnSync(process.execPath, [engineScript(root, "gate-diff.mjs"), "hunks"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const blocks = h.status === 0 ? diffBlocks(h.stdout ?? "").map((b) => ({ path: b.path, text: omittedBlock(b.path, doc) ?? b.text })) : [];
  const note = h.status === 0 ? null : `(gate-diff.mjs hunks exit ${h.status ?? "signal"})`;
  const blocksOf = new Map(byPackage(blocks, (b) => b.path, registry));
  const packages = new Map();
  for (const [pkg, mine] of byPackage(files, (f) => f?.path ?? "", registry)) {
    const tail = note ?? (blocksOf.get(pkg) ?? []).map((b) => b.text).join("\n");
    packages.set(pkg, `${JSON.stringify({ ...json, files: mine }, null, 2)}\n\n${tail}`);
  }
  return { packages };
}

// One `diff --git` block per path, from a whole `git diff`: [{ path, text }].
function diffBlocks(raw) {
  const blocks = [];
  for (const text of raw.split(/^(?=diff --git )/m).filter((b) => b.startsWith("diff --git "))) {
    const head = text.slice("diff --git ".length, text.indexOf("\n") === -1 ? undefined : text.indexOf("\n"));
    const plus = /^\+\+\+ b\/(.+)$/m.exec(text)?.[1];
    const minus = /^--- a\/(.+)$/m.exec(text)?.[1];
    // `a/<p> b/<p>` (no renames): the two halves are the same path.
    const half = head.startsWith("a/") ? head.slice(2, 2 + (head.length - 5) / 2) : null;
    blocks.push({ path: plus ?? minus ?? half ?? head, text: text.replace(/\n$/, "") });
  }
  return blocks;
}

const isEnvFile = (path) => basename(path).startsWith(".env");

// What replaces the block of a path the judges never see: the spec marker (an
// item doc, the approved rows) or the `.env` note; null for any other path.
function omittedBlock(path, doc) {
  if (isSpecPath(path, doc)) return SPEC_MARK;
  if (isEnvFile(path)) return `diff --git a/${path} b/${path}\n(omitted: .env)`;
  return null;
}

// An untracked file as a diff block, or the marker that replaces its content.
function untrackedBlock(root, path) {
  const head = `diff --git a/${path} b/${path}\nnew file (untracked)`;
  const abs = join(root, path);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return `${head}\n(omitted: unreadable)`;
  }
  if (!st.isFile()) return `${head}\n(omitted: not a regular file)`;
  if (st.size > UNTRACKED_MAX) return `${head}\n(omitted: large, ${st.size} bytes)`;
  let buf;
  try {
    buf = readFileSync(abs);
  } catch {
    return `${head}\n(omitted: unreadable)`;
  }
  if (buf.subarray(0, 8000).includes(0)) return `${head}\n(omitted: binary, ${st.size} bytes)`;
  const lines = buf.toString("utf8").replace(/\n$/, "").split("\n");
  return [head, "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
}

// Rounds 0 and 1: the whole change against the merge-base with `development`
// (the working tree, so uncommitted edits too) plus the untracked files, split
// by package (AC-9): `{ packages }` (a Map package → its blocks, in diff
// order; `--no-renames`, so a move between packages is a removal in one and a
// creation in the other) or `{ note }` when git could not give the diff.
function changeDiff(root, doc, registry) {
  const base = git(root, ["merge-base", "HEAD", baseOf(root)]).trim() || "HEAD";
  const d = spawnSync("git", ["-c", "core.quotePath=false", "diff", "--no-renames", "--no-color", "--no-ext-diff", "-U20", base], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  // A diff git could not give is said, never shown as an empty change.
  if (d.status !== 0) return { note: `(git diff ${base} failed: ${d.error?.code ?? (d.stderr ?? "").trim().split("\n")[0]})` };
  const raw = bareHunkHeaders(d.stdout ?? "");
  const out = [];
  const omitted = (path) => omittedBlock(path, doc);
  for (const b of diffBlocks(raw)) out.push({ path: b.path, text: omitted(b.path) ?? b.text });
  const untracked = git(root, ["-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"])
    .split("\n")
    .filter((f) => f && !f.startsWith(".claude/state/"));
  for (const f of untracked) out.push({ path: f, text: omitted(f) ?? untrackedBlock(root, f) });
  const packages = new Map();
  for (const [pkg, blocks] of byPackage(out, (b) => b.path, registry)) packages.set(pkg, blocks.map((b) => b.text).join("\n"));
  return { packages };
}

// AC-9: `<dir of the FACTS file>/facts-round-<n>.diff-<package>.md` — the diff
// of one package of the round.
export function factsDiffPath(root, round, pkg) {
  return join(dirname(factsFilePath(root, round)), `facts-round-${round}.diff-${pkg}.md`);
}

// A package's diff file: a header, its part of the diff, FACTS_END last — the
// spec scrubbed and the secrets masked as in the FACTS file.
function renderFactsDiffFile(round, pkg, diff, { doc = null, secrets = urlSecrets(process.env.DATABASE_URL_TEST) } = {}) {
  const body = [`# FACTS — round ${round} — diff ${pkg}`, "", String(diff ?? "").trim()].join("\n");
  return `${maskSecrets(scrubSpec(body, doc), secrets)}\n\n${FACTS_END}\n`;
}

// `text` at `abs` atomically: a temporary in the same directory, then a rename.
function writeAtomic(abs, text) {
  const tmp = join(dirname(abs), `.${basename(abs)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, abs);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// AC-24, AC-9 (agent-split-token-cut): write the round's files atomically — one
// diff file per package of the diff (factsDiffPath), then the FACTS file, whose
// `## Diff` is the index `- <package>: <file> (<n> lines)` in alphabetical
// order of the packages (`(empty)` with no package, or the note of a diff that
// could not be read). A diff file of this round left from an earlier write is
// removed. `{ path, lines, diffs }` (`lines`: the FACTS file's line count, for
// the lean print; `diffs`: `[{ pkg, path, lines }]`) or `{ error }` — never
// throws: the print says the file was not written.
export function writeFactsFile(root, facts) {
  const abs = factsFilePath(root, facts.round);
  try {
    const state = readState(root) ?? {};
    const doc = state.artifacts?.doc ?? null;
    const registry = loadPackages(root).entries;
    const header = {
      slug: state.slug ?? state.item ?? null,
      round: facts.round,
      tier: facts.tier,
      axes: facts.axes,
      scope: facts.scope,
      packages: packagesTouched(facts.files, registry),
      tests: itemTestFiles(root),
      doc,
    };
    const split = facts.round >= 2 ? fixDiff(root, registry, doc) : changeDiff(root, doc, registry);
    const dir = dirname(abs);
    mkdirSync(dir, { recursive: true });
    const diffs = [];
    for (const pkg of [...(split.packages ?? new Map()).keys()].sort()) {
      const path = factsDiffPath(root, facts.round, pkg);
      const text = renderFactsDiffFile(facts.round, pkg, split.packages.get(pkg), { doc });
      writeAtomic(path, text);
      diffs.push({ pkg, path, lines: lineCount(text) });
    }
    const prefix = `facts-round-${facts.round}.diff-`;
    const kept = new Set(diffs.map((d) => basename(d.path)));
    for (const f of readdirSync(dir)) if (f.startsWith(prefix) && f.endsWith(".md") && !kept.has(f)) rmSync(join(dir, f), { force: true });
    const index = split.note ?? (diffs.length ? diffs.map((d) => `- ${d.pkg}: ${basename(d.path)} (${d.lines} lines)`).join("\n") : "(empty)");
    const text = renderFactsFile(facts, { header, diff: index });
    writeAtomic(abs, text);
    return { path: abs, lines: lineCount(text), diffs };
  } catch (e) {
    return { error: e?.message ?? String(e) };
  }
}

function runJsonTool(root, script, args = []) {
  const r = spawnSync(process.execPath, [engineScript(root, script), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 3_600_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* reported through exit + stderr */
  }
  return { exit: r.status ?? 1, json, stderr: (r.stderr ?? "").trim().split("\n").slice(-15).join("\n") };
}

function summarizeWeakened(res) {
  if (res.exit === 2) return `exit 2 ${res.json?.drift?.join(", ") ?? res.stderr}`;
  const j = res.json ?? {};
  if (j.note) return `skipped (${j.note})`;
  const hits = (j.unjustified ?? []).map((h) => `${h.path} — ${h.kind} — ${h.line} — ${h.text}`);
  const just = (j.justified ?? []).map(
    (h) => `${h.path} — ${h.kind} — ${h.line} — ${h.justification}${h.newThisRound ? " (new this round)" : ""}`,
  );
  if (!hits.length && !just.length) return "clean";
  return [hits.join(" · "), just.length ? `justified ${just.join(" · ")}` : ""].filter(Boolean).join(" · ");
}

// feature mutate-only-what-changed AC-11: whether the premutate proof was of the
// whole window or carried — `incremental: …` or `full run: <reason>`. A
// malformed field (gate-mutate › carryMode) adds nothing.
function carrySegment(j) {
  const c = carryMode(j);
  if (!c) return "";
  if (c.mode === "full") return `full run: ${c.reason}`;
  const resets = Object.keys(c.reset)
    .sort()
    .map((pkg) => `, reset ${pkg}=${c.reset[pkg]}`)
    .join("");
  return `incremental: ${c.remutated} remutated, ${c.carried} carried, base ${c.baseTree.slice(0, 8)}${resets}`;
}

// Segment order (gate-convergence-v2 AC-8): unjustified · justified · arid ·
// warning · sample · notMutated · gremlins · phantom retry · reused premutate, then the
// carry segment (mutate-only-what-changed AC-11), never on exit 2.
export function summarizeMutants(res) {
  const line = mutantsLine(res);
  const progress = progressSegment(res?.json?.progress);
  if (!gaveVerdict(res)) return progress ? `${line} · ${progress}` : line;
  const segs = [carrySegment(res?.json), ...staticSegments(res?.json?.static), progress, ...lineCapSegments(res?.json?.lineCap)].filter(Boolean);
  return [line, ...segs].join(" · ");
}

// Fix go-full-run-coverage: `gremlins <path> — <k> killed[, <s> survived][, <n> not run]`
// per Go file gremlins judged — a file whose mutants all died is named, never
// left out of the line.
function goVerdictSegments(m) {
  if (!m || typeof m !== "object") return [];
  return Object.keys(m)
    .sort()
    .map((path) => {
      const v = m[path] && typeof m[path] === "object" ? m[path] : {};
      const bits = [`${Number(v.killed) || 0} killed`];
      if (Number(v.survived) > 0) bits.push(`${Number(v.survived)} survived`);
      if (Number(v.notRun) > 0) bits.push(`${Number(v.notRun)} not run`);
      return `gremlins ${path} — ${bits.join(", ")}`;
    });
}

// Hotfix stryker-one-per-line-and-llm-mutant: `line cap <pkg>: <kept>/<candidates> mutants` per package whose
// Stryker counted (one mutant per line), or `line cap off (GATE_MUTATE_PER_LINE=off)` for a run of every mutant.
function lineCapSegments(c) {
  if (!c || typeof c !== "object") return [];
  if (c.mode === "off") return ["line cap off (GATE_MUTATE_PER_LINE=off)"];
  const packages = c.packages && typeof c.packages === "object" ? c.packages : {};
  return Object.keys(packages)
    .sort()
    .filter((pkg) => Number.isInteger(packages[pkg]?.kept) && Number.isInteger(packages[pkg]?.candidates))
    .map((pkg) => `line cap ${pkg}: ${packages[pkg].kept}/${packages[pkg].candidates} mutants`);
}

// premutate-server-fast AC-7: `static <pkg>: R restricted, S full guard, K killed in full guard`.
function staticSegments(s) {
  if (!s || typeof s !== "object") return [];
  return Object.keys(s)
    .sort()
    .map((pkg) => `static ${pkg}: ${s[pkg]?.restricted ?? 0} restricted, ${s[pkg]?.fullGuard ?? 0} full guard, ${s[pkg]?.killedInFullGuard ?? 0} killed in full guard`);
}

// premutate-server-fast AC-7: what a resume reused and what it threw away.
function progressSegment(p) {
  if (!p || typeof p !== "object") return "";
  const resumed = Number(p.resumed) > 0 ? Number(p.resumed) : 0;
  const discarded = Number(p.discarded) > 0 ? Number(p.discarded) : 0;
  const bits = [];
  if (resumed) bits.push(`resumed: ${resumed}`);
  if (discarded) bits.push(`discarded: ${discarded}`);
  if (!bits.length && typeof p.discardedReason === "string" && p.discardedReason) bits.push(`discarded: ${p.discardedReason}`);
  return bits.length ? `progress ${bits.join(", ")}` : "";
}

// A gate-mutate run gave a verdict when it printed its JSON and exited 0
// (clean) or 1 (survivors); exit 2, 76 or no JSON is a step that never finished.
const gaveVerdict = (res) => (res?.exit === 0 || res?.exit === 1) && res.json !== null && typeof res.json === "object";

// The packages of a run's plan whose ranges are Go files and that have neither
// a `gremlins` verdict nor an error of their own.
function silentGoPackages(j) {
  const packages = j.packages && typeof j.packages === "object" ? j.packages : {};
  const judged = j.gremlins && typeof j.gremlins === "object" ? j.gremlins : {};
  const failed = new Set((Array.isArray(j.errors) ? j.errors : []).map((e) => e?.pkg));
  return Object.keys(packages)
    .sort()
    .filter((pkg) => Array.isArray(packages[pkg]) && packages[pkg].some((r) => /\.go(:|$)/.test(String(r))))
    .filter((pkg) => !(judged[pkg] && typeof judged[pkg] === "object") && !failed.has(pkg));
}

function mutantsLine(res) {
  const j = res?.json ?? {};
  // heavy-step-queue AC-30: a RuntimeError survivor carries its reason.
  const sv = (j.unjustified ?? []).map(
    (s) => `${s.path}:${s.line} — ${s.status}${s.reason ? ` (${s.reason})` : ""} — ${s.mutator} → ${s.replacement}`,
  );
  // fix gate-mutate-phantom-rerun AC-9: a verdict that came from the
  // --disableBail phantom retry says so, on every exit.
  const retry = (j.phantomRetry ?? []).map((r) => {
    const [k, s, p] = [r.killed, r.survived, r.phantoms].map((l) => (l ?? []).length);
    return `phantom retry ${r.pkg}: ${k + s + p} retried → ${k} killed, ${s} survived, ${p} phantom${r.error ? ` — failed: ${r.error}` : ""}`;
  });
  // Exit 2 may still carry real survivors next to the error (a phantom in the
  // same report — fix gate-mutate-survivor-zero-tests AC-4): keep them.
  // Any other run with no verdict (exit 76 out of memory, a crash, no JSON) reads
  // the same way: `exit <n> <reason>`, never clean.
  if (!gaveVerdict(res)) {
    const reason = (j.errors ?? []).map((e) => e.reason).join(" | ") || res?.stderr || (res?.exit === 2 ? "" : "no verdict");
    return [`exit ${res?.exit ?? "?"} ${reason}`, ...sv, ...retry].join(" · ");
  }
  const reused = j.reused === "premutate" ? "reused premutate" : "";
  // Fix gate-mutate-repeat-skips-gremlins: a Go module in the plan with no
  // gremlins verdict and no error was never judged — never clean by silence.
  const blind = silentGoPackages(j);
  if (blind.length) return [`FAIL — no gremlins verdict: ${blind.join(", ")}`, ...sv, reused].filter(Boolean).join(" · ");
  if (j.note) return [`skipped (${j.note})`, reused].filter(Boolean).join(" · ");
  const just = (j.justified ?? []).map(
    (s) => `${s.path}:${s.line} — ${s.mutator ?? "NoTest"} → ${s.replacement ?? ""} — ${s.justification}${s.newThisRound ? " (new this round)" : ""}`,
  );
  const arid = (j.arid ?? []).map((s) => `${s.path}:${s.line} — ${s.mutator}`);
  const warnings = (j.warnings ?? []).map((s) => `warning ${s.path}:${s.line} — ${s.mutator} → ${s.replacement}`);
  // AC-58: a sampled run says so — the score is an estimate.
  const one = (n) => Number(n ?? 0).toFixed(1);
  const sample = (j.sampling ?? []).map(
    (s) => `sample ${s.pkg}: ${s.sampled}/${s.population} lines, ${s.mutants} mutants, score ${one(s.score)}% ±${one(s.margin)}`,
  );
  const nm = (j.notMutated ?? []).map((n) => `${n.path} — ${n.reason}`);
  const parts = [
    sv.join(" · "),
    just.length ? `justified ${just.join(" · ")}` : "",
    arid.length ? `arid ${arid.join(" · ")}` : "",
    warnings.join(" · "),
    ...sample,
    nm.length ? `notMutated ${nm.join(" · ")}` : "",
    ...goVerdictSegments(j.mutated),
    ...retry,
  ].filter(Boolean);
  if (!parts.length) return reused || "clean";
  return [...parts, reused].filter(Boolean).join(" · ");
}

// pipeline-examples-autonomy AC-23: the rows file the tests read must be what
// the approved spec generates. A doc without tables needs no file; a check
// that cannot run is drift, never clean.
export function specRowsFact(root, state) {
  let res;
  try {
    res = specRows.checkRows(root, state);
  } catch (e) {
    return `drift — ${e.message}`;
  }
  if (res?.ok) return "clean";
  const problems = (res?.problems ?? []).map((p) => (typeof p === "string" ? p : JSON.stringify(p)));
  return ["drift", ...problems].join(" — ");
}

// Node's TAP reporter escapes a title (`tapEscape`): `\` → `\\`, `#` → `\#`,
// and newline, tab, CR, VT, FF, BS → `\n`, `\t`, `\r`, `\v`, `\f`, `\b`.
// Undone here, so a title comes out as it was written (R-1).
const TAP_ESCAPES = { n: "\n", t: "\t", r: "\r", v: "\v", f: "\f", b: "\b", "\\": "\\", "#": "#" };
function tapUnescape(raw) {
  return raw.replace(/\\([\s\S])/g, (all, c) => TAP_ESCAPES[c] ?? all);
}

// A TODO/SKIP directive after the title of a `not ok N - ` line: a `#` right
// after whitespace. A `#` of the title is always escaped (`\#`) — a `\`
// precedes it — so it is never read as a directive.
const TAP_DIRECTIVE = /\s#\s*(SKIP|TODO)/;

// A YAML scalar as Node's reporter prints it: util.inspect's quoted string
// ('…', "…" or `…`, JS escapes inside) or a bare word / number.
const JS_ESCAPES = { n: "\n", t: "\t", r: "\r", v: "\v", f: "\f", b: "\b", 0: "\0" };
function yamlScalar(raw) {
  const v = raw.trim();
  if (v.length < 2 || !`'"\``.includes(v[0]) || v.at(-1) !== v[0]) return v;
  return v.slice(1, -1).replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e) => {
    if (e.length > 1) return String.fromCodePoint(parseInt(e.replace(/^[ux]\{?|\}$/g, ""), 16));
    return JS_ESCAPES[e] ?? e;
  });
}

// The index of the line that closes the YAML block opened at `at` (`...` at the
// same indentation), or the end of the output when it never closes.
function yamlEnd(lines, at, pad) {
  for (let j = at + 1; j < lines.length; j++) if (lines[j].trimEnd() === `${pad}...`) return j;
  return lines.length;
}

// The OWN keys of the YAML block of the test point at line `at`: the lines at
// exactly the block's indentation (the point's + 2). A deeper line — the text of
// an `error: |-`, an `actual:` object's fields — is a value, never a key, so an
// error that quotes `failureType: 'subtestsFailed'` decides nothing.
// `end`: the last line of the block (`at` when the point has none).
function ownKeys(lines, at, indent) {
  const pad = " ".repeat(indent + 2);
  const keys = {};
  if (lines[at + 1]?.trimEnd() !== `${pad}---`) return { keys, end: at };
  const end = yamlEnd(lines, at + 1, pad);
  for (let j = at + 2; j < end; j++) {
    if (!lines[j].startsWith(pad) || /^\s/.test(lines[j].slice(pad.length))) continue;
    const kv = lines[j].slice(pad.length).match(/^([^\s:]+):(?:\s+(.*))?$/);
    if (kv && !(kv[1] in keys)) keys[kv[1]] = yamlScalar(kv[2] ?? "");
  }
  return { keys, end };
}

// `<file>:<line> › ` of a `location:` value, the path relative to `root` when
// inside it (a lexical check: `<root>/..x/` is inside), absolute otherwise.
function failureWhere(location, root) {
  if (!location) return "";
  const at = location.match(/^(.*?)(?::(\d+))?(?::\d+)?$/);
  let path = at[1];
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      path = path.slice(7);
    }
  }
  const rel = relative(root, path);
  if (rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) path = rel.split(sep).join("/");
  return `${path}${at[2] ? `:${at[2]}` : ""} › `;
}

// Fix cascade-follow-up (AC-5): the failed tests of a `node --test` TAP output,
// as `<file>:<line> › <name>`. Every `not ok` counts but a parent that only
// failed through its subtests (`failureType: 'subtestsFailed'`, a suite or a
// test with `t.test` children), a test cancelled by its parent and TODO/SKIP —
// decided by the entry's own YAML keys only. Names only: the error text never
// enters, and titles come out unescaped (R-1).
export function failedNodeTests(output, root) {
  const lines = String(output ?? "").split("\n");
  const open = [];
  const items = new Set();
  for (let i = 0; i < lines.length; i++) {
    // A diagnostic block not read below (an `ok` point's): its text is never TAP.
    const dash = lines[i].match(/^(\s*)---\s*$/);
    if (dash) {
      i = yamlEnd(lines, i, dash[1]);
      continue;
    }
    const sub = lines[i].match(/^(\s*)# Subtest: (.*)$/);
    if (sub) {
      while (open.length && open.at(-1).indent >= sub[1].length) open.pop();
      open.push({ indent: sub[1].length, name: tapUnescape(sub[2]) });
      continue;
    }
    const m = lines[i].match(/^(\s*)not ok \d+ - (.*)$/);
    if (!m) continue;
    const indent = m[1].length;
    const { keys, end } = ownKeys(lines, i, indent);
    i = end;
    if (TAP_DIRECTIVE.test(m[2]) || keys.failureType === "subtestsFailed" || keys.failureType === "cancelledByParent") continue;
    const name = [...open.filter((o) => o.indent < indent).map((o) => o.name), tapUnescape(m[2])].join(" › ");
    items.add(`${failureWhere(keys.location, root)}${name}`);
  }
  return [...items];
}

// AC-6: the tail of a failing `hooks`/`scripts` step; null for anything else.
export function nodeTestsTail({ pkg, exit, output, root }) {
  if (exit === 0 || (pkg !== "hooks" && pkg !== "scripts")) return null;
  const items = failedNodeTests(output, root);
  if (!items.length) return `${pkg}: no test named`;
  const lines = [`${pkg}: failed tests (${items.length}):`, ...items.slice(0, 20).map((x) => `  - ${x}`)];
  if (items.length > 20) lines.push(`  +${items.length - 20}`);
  return lines.join("\n");
}

// AC-7: the env of the `hooks` and `scripts` steps — TAP forced, any other
// reporter option of NODE_OPTIONS dropped. A nested `node --test` of the hooks
// drops this one in turn (red-check.mjs › withoutTestReporter).
export function nodeTestEnv(env) {
  return withNodeOptions(withoutTestReporter(env), ["--test-reporter=tap"]);
}

// A command run inside the heavy slot: sh()'s shape plus its whole `output`
// (stdout then stderr), which the caller drops before the FACTS.
async function slotExec(slot, root, cmd, timeout = 900000, env = undefined) {
  const run = program(cmd);
  if (run.error) return { cmd, exit: 1, tail: run.error, output: run.error };
  const r = await slot.run(run.program, run.args, { cwd: root, timeout, ...(env ? { env } : {}) });
  return { cmd, exit: r.status ?? 1, tail: tailOf(r), output: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

// A command run inside the heavy slot: same result shape as sh().
async function slotSh(slot, root, cmd, timeout = 900000, env = undefined) {
  const r = await slotExec(slot, root, cmd, timeout, env);
  return { cmd: r.cmd, exit: r.exit, tail: r.tail };
}

// One test:db run → `{ exit, tail }`, plus `failure` when its output holds the
// registry's `skippedMark`: the harness found no database it could use and
// skipped every db-spec, so the exit (0, as a rule) proved nothing. The mark
// is printed first and Jest's report after it, so the WHOLE output is read,
// and the tail is led by the mark when it fell out of the last lines.
async function dbRun(slot, root, dbTests, env) {
  const r = await slotExec(slot, root, dbTests.command, 900000, env);
  const mark = dbTests.skippedMark
    ? r.output
        .split("\n")
        .map((l) => l.trim())
        .find((l) => dbTests.skippedMark.test(l))
    : undefined;
  if (!mark) return { exit: r.exit, tail: r.tail };
  return { exit: r.exit, tail: r.tail.includes(mark) ? r.tail : `${mark}\n…\n${r.tail}`, failure: "test:db skipped the db-specs" };
}

// gate-followups AC-2/AC-3: test:db (the registry's `dbTests.command`)
// against the DATABASE_URL_TEST of the environment when it answers, else
// against a throwaway Postgres; `{ via, exit, tail[, failure] }` once test:db
// ran (`failure` when it skipped every db-spec), or `{ via, failure }` when the
// container did not come up (then test:db did not run). Called with the
// `mechanic` slot held.
async function runDbTests(slot, root, registry) {
  const dbTests = registry.find((e) => e.dbTests)?.dbTests;
  if (!dbTests?.command) return { via: null, failure: "no package of the registry declares test:db" };
  const envUrl = process.env.DATABASE_URL_TEST;
  if (envUrl && (await dbUrlReachable(envUrl))) return { via: "env", ...(await dbRun(slot, root, dbTests)) };
  const res = await withThrowawayPostgres(root, (url) => dbRun(slot, root, dbTests, { ...process.env, DATABASE_URL_TEST: url }));
  return { via: "container", ...res };
}

// R-5 (gate-followups): every string of the FACTS with the environment's
// DATABASE_URL_TEST (and its password) masked, and any postgres credentials.
// A password that may be a word (`postgres`) is masked only where it stands
// alone (gate-testdb › redact): the changed paths and URL schemes stay whole.
function masked(value, secrets) {
  if (typeof value === "string") return redact(value, secrets);
  if (Array.isArray(value)) return value.map((v) => masked(v, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, masked(v, secrets)]));
  return value;
}

// Test-redundancy-reduce AC-27/AC-28: the unique-kill lines of the FACTS, one
// package at a time from the Stryker report gate-mutate left in
// `<pkg>/reports/mutation/mutation.json`. The names in the report are expanded
// (`it.each` rows, template literals) and whole (the describe titles and the
// test title, joined by a space), so each name is matched against the whole
// title paths of one file (`testNames`, gate round 2):
//   - a static path of a test file of the package at the merge-base → old;
//   - else a static path of the file in the tree → new, judged;
//   - else a path that a merge-base template (`%s`, `$name`, `${…}`, a title
//     read from a variable: one of the strings of its file) produces → old;
//   - else (a tree template, or no title at all) → new with a dynamic title:
//     "not comparable", a note, never a FAIL.
// The same title under another describe is another path: a new test.
// A package without a readable report gets the "no report" line.

// The unique-kill entries of one package, or null when its mutation report is missing or empty.
function packageKillEntries(root, pkg, slug, base, readFile) {
  let report = null;
  try {
    report = JSON.parse(readFileSync(join(root, pkg, "reports", "mutation", "mutation.json"), "utf8"));
  } catch {
    /* no report: the caller says so */
  }
  const testFiles = report?.testFiles && typeof report.testFiles === "object" ? Object.entries(report.testFiles) : [];
  if (!report || !testFiles.length) return null;
  const existing = [];
  const baseNames = [];
  const dynamicNames = [];
  // Test names of every test file of the package at the merge-base, file by
  // file, so a test moved by the fold from a file that no longer exists is
  // still an old test.
  const atBase = [];
  if (base) {
    for (const rel of baseTestFiles({ root, base })) {
      if (rel.startsWith(`${pkg}/`)) atBase.push(testNames(git(root, ["show", `${base}:${rel}`]), rel));
    }
  }
  const fromBase = (name, templates) => atBase.some((titles) => nameMatches(name, titles, { templates }));
  for (const [file, data] of testFiles) {
    if (base && git(root, ["show", `${base}:${pkg}/${file}`])) existing.push(file);
    const inTree = testNames(readFile(`${pkg}/${file}`) ?? "", `${pkg}/${file}`);
    for (const t of data?.tests ?? []) {
      if (typeof t?.name !== "string") continue;
      if (fromBase(t.name, false)) baseNames.push(t.name);
      else if (nameMatches(t.name, inTree, { templates: false })) continue;
      else if (fromBase(t.name, true)) baseNames.push(t.name);
      else dynamicNames.push(t.name);
    }
  }
  return uniqueKills(report, { baseNames, slug, existing, dir: pkg, dynamicNames });
}

const TEST_GLOBS = {
  server: ["src/**/*.spec.ts", "src/**/*.db-spec.ts"],
  frontend: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  socket: ["src/**/*.spec.ts"],
  mobile: ["src/**/*.test.ts", "src/**/*.test.tsx"],
};
const globToRe = (g) =>
  new RegExp(
    `^${g
      .split("**/")
      .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"))
      .join("(?:.*/)?")}$`,
  );

// Packages with at least one test file in the diff (added, changed or deleted).
function testPackages(files) {
  const out = [];
  for (const [pkg, globs] of Object.entries(TEST_GLOBS)) {
    const res = globs.map(globToRe);
    const prefix = `${pkg}/`;
    if (files.some((f) => f.startsWith(prefix) && res.some((re) => re.test(f.slice(prefix.length))))) out.push(pkg);
  }
  return out;
}

export function uniqueKillFacts(root, files, slug, base = forkBase(root)) {
  const readFile = fileReader(root);
  const lines = [];
  for (const pkg of testPackages(files)) {
    const entries = packageKillEntries(root, pkg, slug, base, readFile);
    if (!entries) {
      lines.push(`${uniqueKillLine(null, readFile)} — ${pkg}`);
      continue;
    }
    const capped = cappedReport(root, pkg);
    for (const entry of entries) {
      const line = uniqueKillLine(entry, readFile, { capped });
      if (line) lines.push(line);
    }
  }
  return lines;
}

// gate-mutate's side file: the package's report holds one mutant a line, so its kill sets are partial.
const cappedReport = (root, pkg) => existsSync(join(root, pkg, LINE_CAP_MARK));

// AC-22 (retire-lane): the tests the last mutation report calls `redundant`, as `{ file, name }`
// with the file relative to the repository root, for the packages of the diff.
export function redundantTests(root, files, slug, base = forkBase(root)) {
  const readFile = fileReader(root);
  const out = [];
  for (const pkg of testPackages(files)) {
    // A capped report cannot call a test redundant: nothing is nominated from it.
    if (cappedReport(root, pkg)) continue;
    for (const entry of packageKillEntries(root, pkg, slug, base, readFile) ?? []) {
      if (entry.class === "redundant") out.push({ file: `${pkg}/${entry.file}`, name: entry.name });
    }
  }
  return out;
}

async function slotJsonTool(slot, root, script, args = []) {
  const r = await slot.run(process.execPath, [engineScript(root, script), ...args], { cwd: root, timeout: 3_600_000 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* reported through exit + stderr */
  }
  return { exit: r.status ?? 1, json, stderr: (r.stderr ?? "").trim().split("\n").slice(-15).join("\n") };
}

// fix heavy-step-queue: everything that is not a test (lint, build, typecheck,
// e2e) and gate-diff `weakened` run first, outside the queue. Then ONE
// `mechanic` slot holds the heavy phase: the test commands (packages and the
// hook suite), test:db and gate-mutate, which reenters that slot. FACTS keep
// the planCommands order whatever the execution order was.
export async function collectMechanicFacts(root, { scope: scopeFlag } = {}) {
  // A source an LLM mutant run left mutated (a run that died) goes back before
  // any step reads the tree.
  const leftMutated = recoverBackup(root).restored;
  if (leftMutated) process.stderr.write(`gate-mechanic: ${leftMutated} was left mutated by a dead llm-mutants run — restored\n`);
  const item = readState(root);
  const state = item ?? {};
  // AC-33: scope `none` is gone — one still stored (or passed) runs as `specific`.
  const asked = scopeFlag || state.testScope || readPrefs(root).testScope || "specific";
  const scope = asked === "none" ? "specific" : asked;
  const round = state.gate?.round ?? 0;
  const docPath = state.artifacts?.doc ? join(root, state.artifacts.doc) : null;
  const doc = docPath && existsSync(docPath) ? readFileSync(docPath, "utf8") : "";
  const files = changedFiles(root);
  const registry = loadPackages(root).entries;
  const axes = riskAxes(files, fileReader(root), registry);
  const tier = state.gate?.tier ?? tierFor(axes);
  const tests = itemTestFiles(root);
  const packages = packagesTouched(files, registry);
  const plan = planCommands({ packages, scope, tests, files, registry, root });
  // A registry that does not close (a package without package.json, an
  // unreadable one, a bad name, a cycle) fails the mechanic: its packages
  // would otherwise pass without anything of them running.
  const registryProblems = registryFact(root, files);
  // Fix gate-runs-go-submodule (AC-6): the Go preconditions hold before any
  // step; one that fails keeps every Go step from running, and a Go step that
  // rewrites the fork is caught right after it.
  const touchesGo = files.some((f) => f === GO_DIR || f.startsWith(`${GO_DIR}/`));
  const goFacts = goPreconditions({ root, touchesGo, phase: "before" });
  const isGoStep = (c) => c.cmd.includes("go-run.mjs");
  const afterStep = (c) => {
    if (isGoStep(c)) for (const r of goPreconditions({ root, touchesGo, phase: "after" })) if (!goFacts.includes(r)) goFacts.push(r);
  };
  const skipped = (c) => ({ ...c, exit: 1, tail: "not run: Go preconditions failed" });
  // The e2e step and every Go step (go-run.mjs, kind run) wait in the same
  // heavy queue: ended there by a preemption (75) or a memory kill (76), they
  // did not fail — they did not run. The mechanic stops at the first one and
  // ends as its own preempted or memory-killed slot does: that exit, the
  // queue's lines on stderr, no FACTS, no state (fix gate-runs-go-submodule
  // round 2, AC-6). go-run.mjs maps a container's own 75/76 to 1, so its 75/76
  // is always the queue's.
  const queuedStep = (c) => c.kind === "e2e" || isGoStep(c);
  const results = [];
  for (const c of plan) {
    if (c.kind === "test") {
      results.push(null);
      continue;
    }
    if (goFacts.length && isGoStep(c)) {
      results.push(skipped(c));
      continue;
    }
    const startedAt = Date.now();
    const { output, ...ran } = runPlannedCommand(root, c, { registry });
    const r = { ...c, ...ran };
    if (queuedStep(c) && QUEUE_EXITS.has(r.exit)) {
      process.stderr.write(`${r.tail}\n`);
      await exitAfterFlush(r.exit);
    }
    if (c.kind === "e2e" && r.exit !== 0) r.tail = e2eEvidenceTail({ root, round, output, startedAt });
    afterStep(c);
    results.push(r);
  }
  const added = addedLines(root);
  const greps = conventionGreps({ root, files, doc, tests, added, registry });
  const db = dbTestDecision({ files, registry });
  // Weakened tests run before mutation and never alongside it: Stryker mutates
  // source in place, and a reader of source text would see instrumented code.
  const weakened = summarizeWeakened(runJsonTool(root, "gate-diff.mjs", ["weakened"]));
  const rows = specRowsFact(root, item);
  // retire-lane AC-19: the gate of a retire is this mechanic, with the proof of the lane as a fact.
  const retire = item?.type === "retire" ? retireProblems(root, item, retireDeps) : undefined;
  // pipeline-writes-okf AC-15: the bundle's structure, every round.
  const okfBundle = okfFact(okfStatus(root, { mode: "structure" }));
  let mutants = "not run";
  let mutateRun = null;
  let llmMutants = null;
  // Preempted by a hotfix (fix heavy-queue-hotfix-priority-preempt AC-17), the
  // slot never returns here: heavy-slot ends the commands, puts the tree back
  // and exits 75 — no FACTS are printed and no state is written. A command
  // that exits 75 by itself is just its own exit, a failure like any other —
  // all but the e2e step, whose run.mjs waits in this same queue: its 75 or 76
  // is the queue's, and ended the mechanic above, before this slot.
  // Killed for memory inside the slot (fix heavy-step-oom-auto-resume AC-10),
  // it ends the same way with HEAVY_MEM_KILLED_EXIT (76): no FACTS, no state.
  await withHeavySlot(
    "mechanic",
    async (slot) => {
      for (const [i, c] of plan.entries()) {
        if (c.kind !== "test") continue;
        if (goFacts.length && isGoStep(c)) {
          results[i] = skipped(c);
          continue;
        }
        if (c.pkg === "hooks" || c.pkg === "scripts") {
          const { output, ...ran } = await slotExec(slot, root, c.cmd, 900000, nodeTestEnv(process.env));
          results[i] = { ...c, ...ran };
          const named = nodeTestsTail({ pkg: c.pkg, exit: ran.exit, output, root });
          if (named !== null) results[i].tail = named;
        } else results[i] = { ...c, ...(await slotSh(slot, root, c.cmd)) };
        afterStep(c);
      }
      if (db.run) Object.assign(db, await runDbTests(slot, root, registry));
      // gate-mutate runs last and alone; it waits for Stryker to exit.
      mutateRun = await slotJsonTool(slot, root, "gate-mutate.mjs");
      mutants = summarizeMutants(mutateRun);
      // The LLM mutants of the risk-axis sources (llm-mutants.mjs), after
      // Stryker left the tree: each one mutates a source in place, like it.
      if (mutateRun.exit !== HEAVY_MEM_KILLED_EXIT) {
        const llmRun = await slotJsonTool(slot, root, "llm-mutants.mjs", ["run"]);
        llmMutants = llmRun.json
          ? llmMutantsLine(llmRun.json)
          : `FAIL — error: llm-mutants.mjs exit ${llmRun.exit}${llmRun.stderr ? `: ${String(llmRun.stderr).trim().split("\n").slice(-3).join(" | ")}` : ""}`;
      }
    },
    { root },
  );
  // A gate-mutate out of memory with a single mutated file (exit 76,
  // premutate-server-fast AC-9) did not finish: the mechanic ends as on a
  // queue exit — that exit, its stderr, no FACTS, no state. The same command,
  // after `heavy-slot.mjs wait-mem`, resumes from the progress file.
  if (mutateRun?.exit === HEAVY_MEM_KILLED_EXIT) {
    process.stderr.write(
      `${mutateRun.stderr}\ngate-mechanic: gate-mutate ran out of memory (exit ${HEAVY_MEM_KILLED_EXIT}) — no FACTS written; run heavy-slot.mjs wait-mem --step mechanic, then gate-mechanic.mjs again (no round is spent)\n`,
    );
    await exitAfterFlush(HEAVY_MEM_KILLED_EXIT);
  }
  // Unique-kill signal (AC-28), from the reports the mutation step just wrote.
  const uniqueKillsFacts = uniqueKillFacts(root, files, String(state.slug ?? ""));
  const commands = results
    .map((r, i) => r ?? { ...plan[i], exit: 1, tail: "not run" })
    .map((c) => (isGoStep(c) || c.kind === "install" ? { ...c, tail: scrubRoot(c.tail, root) } : c));
  // token-diet AC-19: the fold `wf.mjs round start` recorded, read — never decided here.
  // Without the files on disk the lens would have nothing to compare with.
  const ds = loadConfig(root).designSystem;
  const design = designSource(root, state, ds) ? ds : null;
  const { lenses, foldedLenses } = applyFold(lensesFor({ axes, files, tier, registry, design }), state.gate?.fold, axes);
  return masked({
    scope,
    round,
    tier,
    axes,
    files,
    commands,
    go: goFacts,
    greps,
    db,
    weakened,
    mutants,
    // Only an item with a risk-axis source has the key (and the FACTS line).
    ...(llmMutants ? { llmMutants } : {}),
    uniqueKills: uniqueKillsFacts,
    ...(retire ? { retire } : {}),
    specRows: rows,
    registry: registryProblems,
    okfBundle,
    lenses,
    foldedLenses,
  }, urlSecrets(process.env.DATABASE_URL_TEST));
}

// The mechanic fails on a command that did not exit 0, a failed test:db run
// or a test:db whose database could not come up, spec rows that drifted, a
// registry that is not clean, or an OKF bundle whose structure fails (no vote:
// AC-15 of pipeline-writes-okf), a test that skips its module's harness or a
// new `*.mutants.*` test file (fix test-weight-reduce, AC-7).
export function mechanicFailed(facts) {
  const hits = (key) => Array.isArray(facts.greps?.[key]) && facts.greps[key].length > 0;
  return (
    facts.commands.some((c) => c.exit !== 0) ||
    (Array.isArray(facts.go) && facts.go.length > 0) ||
    hits("harness") ||
    hits("mutantNames") ||
    hits("fold") ||
    hits("webApis") ||
    hits("mobileSession") ||
    (Array.isArray(facts.uniqueKills) && facts.uniqueKills.some((l) => String(l).includes(" — FAIL ("))) ||
    // A risk-axis file with no valid LLM mutant, an unjustified survivor, or a run that could not happen.
    /^(FAIL|MISSING)/.test(String(facts.llmMutants ?? "")) ||
    // A Go module of the plan that gremlins never judged (FAIL — no gremlins verdict).
    /^FAIL/.test(String(facts.mutants ?? "")) ||
    Boolean(facts.db?.run && (facts.db.failure || facts.db.exit !== 0)) ||
    (Array.isArray(facts.retire) && facts.retire.length > 0) ||
    String(facts.specRows ?? "").startsWith("drift") ||
    Boolean(facts.registry && facts.registry !== "clean") ||
    String(facts.okfBundle ?? "").startsWith("fail")
  );
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--scope");
  const root = findRoot(process.cwd());
  const facts = await collectMechanicFacts(root, { scope: i === -1 ? null : argv[i + 1] });
  // token-diet AC-24: every mode writes the FACTS file first.
  const file = writeFactsFile(root, facts);
  if (argv.includes("--json")) {
    if (file.error) process.stderr.write(`gate-mechanic: FACTS file not written — ${file.error}\n`);
    process.stdout.write(JSON.stringify(facts, null, 2) + "\n");
  } else if (argv.includes("--full")) {
    if (file.error) process.stderr.write(`gate-mechanic: FACTS file not written — ${file.error}\n`);
    process.stdout.write(renderFacts(facts) + "\n");
  } else {
    const factsPath = file.path ? relative(root, file.path).split("\\").join("/") : null;
    process.stdout.write(renderFactsCapped(facts, { factsPath, factsLines: file.lines, writeError: file.error }) + "\n");
  }
  await exitAfterFlush(mechanicFailed(facts) ? 1 : 0);
}
