#!/usr/bin/env node
// RED for the right reason (feature pipeline-pl-1-33, PL-8). Before any code
// is written, every AC's test must fail — and fail because the behaviour is
// missing (an assertion, or a stub's NotImplemented), not because the test
// cannot even load (missing module, syntax error, a type error in the test).
// A test that is red for the wrong reason proves nothing, and it is exactly the
// test the implementer later "fixes" by rewriting it.
//
//   node .claude/hooks/red-check.mjs   → JSON evaluation for the active item

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { classifyPath, docSection, findRoot, readState } from "./state.mjs";
import { changedFiles } from "./risk-paths.mjs";
import { commandArgv, entryOf, goPackagesOf, hookRegistry, loadPackages } from "./packages.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { forkBase } from "./gate-diff.mjs";
import { HEAVY_MEM_KILLED_EXIT, HEAVY_PREEMPTED_EXIT } from "./heavy-slot.mjs";
import { itemIdsIn, existingTestFiles } from "./test-fold.mjs";
import { L } from "./locale.mjs";

const WRONG = [
  /Test suite failed to run/i,
  /Cannot find (module|package)/i,
  /ERR_MODULE_NOT_FOUND/,
  /SyntaxError/,
  /\berror TS\d+/i,
  /ReferenceError/,
  /TypeError/,
];
const RIGHT = [/AssertionError/, /ERR_ASSERTION/, /\bExpected\b/, /\bReceived\b/, /expect\(/, /\bexpected\b.*\bto\b/i];

// Error classes that mean "the test could not even exercise the behaviour".
const WRONG_TYPES = /^(TypeError|ReferenceError|SyntaxError|RangeError)$/;
// How an assertion failure STARTS: Jest/Vitest print `expect(received)…`
// (sometimes behind `Error: `), node:assert an AssertionError / ERR_ASSERTION.
const ASSERT_HEAD = /^(Error:\s*)?(expect\(|AssertionError|Expected\b)|ERR_ASSERTION/;

// The error's own class: node:test's YAML carries it as `name:`; Jest and
// Vitest put it at the head of the first line (`TypeError: …`).
function errorType(m, lead) {
  const yaml = m.match(/^\s*name:\s*'?([A-Za-z]+)'?\s*$/m)?.[1];
  if (yaml) return yaml;
  return lead.match(/^([A-Z][A-Za-z]*Error)\b:/)?.[1] ?? null;
}

// 'right' | 'wrong' for one failure message.
//
// Decided by what the error IS — its type, or how its first line starts —
// before any word found further down. An assertion ABOUT an error type
// (`expect(fn).toThrow(TypeError)` failing prints "Expected constructor:
// TypeError") is still an assertion; a `TypeError: x is not a function` on the
// first line is still a broken test even if "Expected" appears later on.
export function classifyFailure(message) {
  const m = String(message ?? "");
  if (/NotImplemented/.test(m)) return "right";
  const lead = (m.split("\n").find((l) => l.trim()) ?? "").trim().replace(/^●\s*/, "");
  const type = errorType(m, lead);
  if (type === "AssertionError") return "right";
  if (type && WRONG_TYPES.test(type)) return "wrong";
  if (ASSERT_HEAD.test(lead)) return "right";
  if (WRONG.some((p) => p.test(m))) return "wrong";
  if (RIGHT.some((p) => p.test(m))) return "right";
  return "wrong";
}

// Ids a test title can name: an `AC-n`, or a rule `R-n` of `## Rules`
// (pipeline-examples-autonomy AC-4). Only ids the spec lists are ever matched.
const acIdsIn = (text) => [...new Set([...String(text).matchAll(/\b(AC|R)-(\d+)\b/g)].map((m) => `${m[1]}-${m[2]}`))];
const ruleIdsIn = (text) => [...new Set([...String(text).matchAll(/\*\*(R-\d+)\*\*/g)].map((m) => m[1]))];

// results: [{ name, title?, ancestors?, status: passed|failed|skipped, message, kind: unit|e2e|db, acs? }]
// A result names its ACs in its title, or carries `acs` (a file that failed to
// load is attributed to every AC its source names).
export function evaluateRed(acIds, results) {
  const byAc = new Map(acIds.map((id) => [id, []]));
  for (const r of results) {
    for (const id of r.acs ?? acIdsIn(r.name)) if (byAc.has(id)) byAc.get(id).push(r);
  }
  const okAcs = [];
  const wrongReason = [];
  const notRed = [];
  const e2eOnly = [];
  const dbOnly = [];
  const missing = [];
  for (const [ac, rs] of byAc) {
    if (!rs.length) {
      missing.push(ac);
      continue;
    }
    const runnable = rs.filter((r) => r.kind === "unit");
    if (!runnable.length) {
      (rs.some((r) => r.kind === "e2e") ? e2eOnly : dbOnly).push(ac);
      continue;
    }
    const wrong = runnable.filter((r) => r.status === "failed" && classifyFailure(r.message) === "wrong");
    if (wrong.length) {
      wrongReason.push({ ac, tests: wrong.map((r) => r.name), message: String(wrong[0].message).slice(0, 300) });
      continue;
    }
    if (runnable.some((r) => r.status === "failed")) okAcs.push(ac);
    else notRed.push(ac);
  }
  return {
    ok: !wrongReason.length && !notRed.length && !missing.length,
    okAcs,
    wrongReason,
    notRed,
    missing,
    e2eOnly,
    dbOnly,
  };
}

// ------------------------------------------------------------------ runners

// node:test TAP: `ok N - name` / `not ok N - name`, each followed by an
// indented YAML block that carries the error. `# Subtest: <name>` lines open
// each level, so a leaf's name is prefixed with its describe titles — an
// `AC-n` in the describe belongs to every test inside it. Suite rows
// (`type: 'suite'`, or a test failing only because a subtest did) are not
// results: their "N subtests failed" reads as a wrong-reason failure and
// would hide the real assertion below them.
export function parseTap(out) {
  const lines = out.split("\n");
  const results = [];
  const open = []; // [{ indent, name }] of the enclosing `# Subtest:` lines
  for (let i = 0; i < lines.length; i++) {
    const sub = lines[i].match(/^(\s*)# Subtest: (.*)$/);
    if (sub) {
      while (open.length && open.at(-1).indent >= sub[1].length) open.pop();
      open.push({ indent: sub[1].length, name: sub[2] });
      continue;
    }
    const m = lines[i].match(/^(\s*)(not ok|ok) \d+ - (.*?)(\s+#\s*(SKIP|TODO).*)?$/);
    if (!m) continue;
    const indent = m[1].length;
    const yaml = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*(not ok|ok) \d+ - /.test(lines[j]) && lines[j].search(/\S/) <= indent + 2) break;
      if (/^\s*# Subtest:/.test(lines[j])) break;
      yaml.push(lines[j]);
    }
    const message = yaml.join("\n");
    if (/^\s*type:\s*'suite'/m.test(message) || /^\s*failureType:\s*'subtestsFailed'/m.test(message)) continue;
    const ancestors = open.filter((o) => o.indent < indent).map((o) => o.name);
    const skipped = Boolean(m[5]);
    results.push({
      name: [...ancestors, m[3]].join(" › "),
      title: m[3],
      ancestors,
      status: skipped ? "skipped" : m[2] === "ok" ? "passed" : "failed",
      message,
      indent,
    });
  }
  return results;
}

// Jest and Vitest share the `--json` shape: testResults[].assertionResults[].
export function parseJestJson(json, fileAcs, titleAcs = null) {
  const results = [];
  for (const file of json.testResults ?? []) {
    const asserts = file.assertionResults ?? [];
    if (!asserts.length && (file.status === "failed" || file.message)) {
      results.push({
        name: file.name,
        status: "failed",
        message: file.message || file.failureMessage || "Test suite failed to run",
        kind: "unit",
        acs: fileAcs(file.name),
      });
      continue;
    }
    for (const a of asserts) {
      const ancestors = Array.isArray(a.ancestorTitles) ? a.ancestorTitles.map(String) : [];
      const name = a.fullName || [...ancestors, a.title].join(" ");
      results.push({
        name,
        // The leaf title and its describe titles, apart: the full name joins them with a plain
        // space, which no reader can split back (resultsNamed).
        ...(typeof a.title === "string" ? { title: a.title, ancestors } : {}),
        status: a.status === "passed" ? "passed" : a.status === "failed" ? "failed" : "skipped",
        message: (a.failureMessages ?? []).join("\n"),
        kind: "unit",
        ...(titleAcs ? { acs: titleAcs(file.name, name) } : {}),
      });
    }
  }
  return results;
}

// The results of `runItemTests` a test name designates (cascade-cheap-model-first AC-6,
// `wf.mjs cascade refute --name`), whatever runner reported them: the result's full name as
// reported here (node:test joins the describe titles with " › ", Jest and Vitest with a space), or
// its own title, alone or after some or all of its describe titles joined by " › " (how node:test
// and Jest print a failure). Whole titles only: the tail of a longer title designates nothing.
export function resultsNamed(results, name) {
  const want = String(name);
  return results.filter((r) => {
    if (String(r.name) === want) return true;
    if (typeof r.title !== "string") return false;
    const path = [...(Array.isArray(r.ancestors) ? r.ancestors : []), r.title];
    return path.some((_, i) => path.slice(i).join(" › ") === want);
  });
}

// Test-redundancy-reduce AC-14: ids come from `itemIdsIn`. In a file that
// existed at the merge-base only `<slug> AC-n` counts (a bare id there is an
// older item's); `ctx` = { slug, base: Set of test files at the merge-base }.
// Without a ctx the legacy reading (any `AC-n`/`R-n` in the text) stays.
function idsReader(root, ctx) {
  const relOf = (file) => (file.startsWith("/") ? relative(root, file) : file);
  return (file, text) => {
    if (!ctx) return acIdsIn(text);
    return itemIdsIn(text, { slug: ctx.slug, existing: ctx.base.has(relOf(file)) });
  };
}

function fileAcsReader(root, ids = (_f, t) => acIdsIn(t)) {
  return (file) => {
    const abs = file.startsWith("/") ? file : join(root, file);
    return existsSync(abs) ? ids(file, readFileSync(abs, "utf8")) : [];
  };
}

function runNodeTests(root, files, fileAcs, titleAcs = null) {
  const results = [];
  for (const f of files) {
    // A parent node:test run exports NODE_TEST_CONTEXT; a child `node --test`
    // that inherits it reports to that parent instead of printing TAP. Its
    // reporter is the `--test-reporter=tap` below, never an inherited one.
    const env = withoutTestReporter(process.env);
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", f], {
      cwd: root,
      encoding: "utf8",
      timeout: 300000,
      env,
    });
    const parsed = parseTap(r.stdout ?? "");
    const leaves = parsed.filter((t) => t.name !== f && !t.name.endsWith(f));
    if (!leaves.length || (r.status !== 0 && !leaves.some((t) => t.status === "failed"))) {
      // The file did not load, or failed outside any test: attribute it.
      results.push({
        name: f,
        status: r.status === 0 ? "passed" : "failed",
        // Load errors are printed as `#` diagnostics, not inside a test's YAML.
        message: `${(r.stdout ?? "").split("\n").filter((l) => l.startsWith("#")).join("\n")}\n${parsed
          .map((t) => t.message)
          .join("\n")}\n${r.stderr ?? ""}`,
        kind: "unit",
        acs: fileAcs(f),
      });
    }
    for (const t of leaves) results.push({ ...t, kind: "unit", ...(titleAcs ? { acs: titleAcs(f, t.name) } : {}) });
  }
  return results;
}

// Fix socket-hardening-leftovers (AC-11): NODE_OPTIONS with `flags` appended,
// keeping whatever the environment already had there.
export function withNodeOptions(env, flags) {
  const current = (env.NODE_OPTIONS ?? "").trim();
  const missing = flags.filter((f) => !current.split(/\s+/).includes(f));
  return { ...env, NODE_OPTIONS: [current, ...missing].filter(Boolean).join(" ") };
}

// Fix cascade-follow-up: `env` with no `--test-reporter` nor
// `--test-reporter-destination` option (`=` or space form) in NODE_OPTIONS,
// which is dropped when nothing else is left. The gate runs the hooks and
// scripts steps with `--test-reporter=tap` there (gate-mechanic.mjs ›
// nodeTestEnv); a nested `node --test` that names its own reporter and
// inherits that one gets two, which Node refuses (ERR_INVALID_ARG_VALUE), and
// its run reads as a file that did not load.
export function withoutTestReporter(env) {
  const out = { ...env };
  const kept = String(env.NODE_OPTIONS ?? "")
    .replace(/(?<!\S)--test-reporter(?:-destination)?(?:=\S*|\s+\S+)/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
  if (kept) out.NODE_OPTIONS = kept;
  else delete out.NODE_OPTIONS;
  return out;
}

function runJsonRunner(root, pkg, files, cmd, fileAcs, nodeFlags = [], titleAcs = null) {
  const dir = mkdtempSync(join(tmpdir(), "red-"));
  const out = join(dir, "out.json");
  const rel = files.map((f) => relative(pkg, f));
  const env = nodeFlags.length ? withNodeOptions(process.env, nodeFlags) : process.env;
  const r = spawnSync("npx", [...cmd(out), ...rel], { cwd: join(root, pkg), encoding: "utf8", timeout: 600000, env });
  let results;
  try {
    results = parseJestJson(JSON.parse(readFileSync(out, "utf8")), (name) => fileAcs(name), titleAcs);
  } catch {
    results = files.map((f) => ({
      name: f,
      status: "failed",
      message: `runner produced no report: ${(r.stderr ?? "").slice(-500)}`,
      kind: "unit",
      acs: fileAcs(f),
    }));
  }
  rmSync(dir, { recursive: true, force: true });
  return results;
}

// Test files of the item, grouped by the runner that executes them: `node`,
// `e2e`, `db`, and the id of each registry entry whose test pattern
// (packages.mjs › testFile, relative to the package) the file matches — a key
// only when it holds a file. `registry`: default, this hook's own repo.
export function planRuns(files, registry = hookRegistry()) {
  const plan = { node: [], e2e: [], db: [] };
  for (const f of files) {
    const entry = entryOf(f, registry);
    if (f.startsWith("e2e/")) plan.e2e.push(f);
    else if (/\.db-spec\.ts$/.test(f)) plan.db.push(f);
    else if (entry && entry.testFile.test(f.slice(entry.dir.length + 1))) (plan[entry.id] ||= []).push(f);
    else if (/\.test\.m?js$/.test(f)) plan.node.push(f);
  }
  return plan;
}

// The command of each runner, before the files (`o`: where the JSON goes).
// Exported for llm-mutants.mjs, which runs the guarding tests the same way.
export const RUNNER_ARGS = {
  jest: (o) => ["jest", "--json", `--outputFile=${o}`],
  "jest-esm": (o) => ["jest", "--json", `--outputFile=${o}`],
  vitest: (o) => ["vitest", "run", "--reporter=json", `--outputFile=${o}`],
};
// An ESM Jest (`jest-esm`) runs only under --experimental-vm-modules (the flag
// its package `test` script passes), given to that runner alone.
export const RUNNER_NODE_FLAGS = { "jest-esm": ["--experimental-vm-modules"] };

export function runItemTests(root, files, registry = loadPackages(root).entries, ctx = null) {
  const ids = idsReader(root, ctx);
  const fileAcs = fileAcsReader(root, ids);
  const titleAcs = ctx ? ids : null;
  const plan = planRuns(files, registry);
  const results = [];
  if (plan.node.length) results.push(...runNodeTests(root, plan.node, fileAcs, titleAcs));
  for (const e of registry) {
    if (!plan[e.id]?.length) continue;
    if (e.runner === "go") {
      results.push(...runGoTests(root, e.dir, plan[e.id], ctx));
      continue;
    }
    results.push(
      ...runJsonRunner(root, e.dir, plan[e.id], RUNNER_ARGS[e.runner], fileAcs, RUNNER_NODE_FLAGS[e.runner] ?? [], titleAcs),
    );
  }
  for (const f of plan.e2e) results.push({ name: f, status: "skipped", message: "", kind: "e2e", acs: fileAcs(f) });
  for (const f of plan.db) results.push({ name: f, status: "skipped", message: "", kind: "db", acs: fileAcs(f) });
  return results;
}

// ------------------------------------------------------------------ Go (fix gate-runs-go-submodule)

const GO_COMPILE = [
  /\[(setup|build) failed\]/,
  /:\d+:\d+: (undefined|cannot|syntax|missing|expected|declared|imported|invalid|too many|not enough)/,
  /\bundefined: /,
  /cannot find (package|module)/,
  /no required module/,
];
const GO_RIGHT_FIRST = [/NotImplemented/, /WARNING: DATA RACE/, /race detected during execution/, /fatal error: concurrent map/];
const GO_WRONG = [/panic: /, /fatal error: /, /timed out/, /deadlock/];
const GO_ASSERT = [/_test\.go:\d+:/, /Error Trace:/, /\bgot\b.*\bwant\b/, /\bwant\b.*\bgot\b/, /\bexpected\b.*\b(got|actual)\b/i];

// 'right' | 'wrong' for the raw output of a failing Go test or package: the
// behaviour is missing (an assertion, a stub's NotImplemented, a data race, a
// concurrent map crash) or the test could not exercise it (compile error, other
// panic, deadlock, timeout, no output).
export function classifyGoFailure(output) {
  const m = String(output ?? "");
  if (GO_COMPILE.some((p) => p.test(m))) return "wrong";
  if (GO_RIGHT_FIRST.some((p) => p.test(m))) return "right";
  if (GO_WRONG.some((p) => p.test(m))) return "wrong";
  return GO_ASSERT.some((p) => p.test(m)) ? "right" : "wrong";
}

const GO_NOISE = /^(=== (RUN|PAUSE|CONT|NAME)|--- (FAIL|PASS|SKIP)|FAIL\b|PASS\b|exit status|goroutine \d+)/;
const ABS_PATH = /(?<![\w.@+-])\/(?:[\w.@+-]+\/)+([\w.@+-]+)/g;

// One short line, no absolute host path (R-5), prefixed so that the generic
// classifyFailure of evaluateRed reads the same verdict as classifyGoFailure.
function goMessage(output, verdict) {
  const lines = String(output)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !GO_NOISE.test(l));
  const pick =
    verdict === "right"
      ? /NotImplemented|DATA RACE|race detected|concurrent map|_test\.go:\d+:|Error Trace|\bgot\b.*\bwant\b/
      : /panic: |fatal error: |undefined: |\[setup failed\]|\[build failed\]|timed out/;
  const line = lines.find((l) => pick.test(l)) ?? lines[0] ?? "no output from go test";
  const reason = line.replace(ABS_PATH, "$1").replace(/\s+/g, " ").slice(0, 200);
  return verdict === "right" ? `AssertionError: ${reason}` : `Test suite failed to run (Go): ${reason}`;
}

const goIds = (text) => acIdsIn(String(text).replaceAll("_", " "));

// The ids a text credits in a file of the item: any id in a new file, only
// `<slug> AC-n` in a file that existed at the base (read after go test's `_` -> space).
const goFileIds = (text, f, slug) =>
  f.existing ? itemIdsIn(String(text).replaceAll("_", " "), { slug, existing: true }) : goIds(text);

const declRe = (name) => new RegExp(`^func\\s+${name.replace(/\W/g, "\\$&")}\\s*\\(`);

// The ids of a top-level test from the `// AC-n` comment lines within 5 lines
// above (inclusive) its `func TestX(` in file `f`.
function commentIds(f, name, slug) {
  const re = declRe(name);
  const lines = String(f.text).split("\n");
  const at = lines.findIndex((l) => re.test(l));
  const ids = [];
  if (at < 0) return ids;
  for (let i = Math.max(0, at - 5); i < at; i++) if (/^\s*\/\//.test(lines[i])) ids.push(...goFileIds(lines[i], f, slug));
  return ids;
}

/**
 * parseGoTestJson(ndjson, reader) → [{ name, status, message, kind: 'unit', acs }]
 * @param {string} ndjson stdout of `go test -json` (non-JSON lines are ignored)
 * @param {{ packages: string[], slug?: string, testFilesOf: (pkg: string) => { path: string, text: string, existing?: boolean }[] }} reader
 *   packages: the packages asked for (used when the output is empty);
 *   testFilesOf(pkg): the item's `*_test.go` of the package named by an event's `Package`
 *   (suffix-matching is the reader's job), as { path, text }.
 */
export function parseGoTestJson(ndjson, reader) {
  const tests = new Map();
  const pkgs = new Map();
  const buildOut = [];
  const stray = [];
  const pkgOf = (p) => {
    if (!pkgs.has(p)) pkgs.set(p, { out: [], status: null, failedBuild: false });
    return pkgs.get(p);
  };
  for (const raw of String(ndjson ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      stray.push(line);
      continue;
    }
    if (!ev || typeof ev !== "object" || typeof ev.Action !== "string") {
      stray.push(line);
      continue;
    }
    if (ev.Action === "build-output") {
      buildOut.push(String(ev.Output ?? ""));
      continue;
    }
    if (typeof ev.Package !== "string") continue;
    const pkg = pkgOf(ev.Package);
    let t = null;
    if (typeof ev.Test === "string") {
      const key = `${ev.Package}\0${ev.Test}`;
      if (!tests.has(key)) tests.set(key, { pkg: ev.Package, name: ev.Test, status: null, out: [] });
      t = tests.get(key);
    }
    if (ev.Action === "output") (t ?? pkg).out.push(String(ev.Output ?? ""));
    else if (ev.Action === "pass" || ev.Action === "fail" || ev.Action === "skip") {
      (t ?? pkg).status = ev.Action;
      if (!t && ev.FailedBuild) pkg.failedBuild = true;
    }
  }
  const filesOf = (p) => reader.testFilesOf(p) ?? [];
  const results = [];
  const slug = String(reader.slug ?? "");
  // Only a test whose top-level `func TestX(` is declared in a test file of the item credits ids.
  const idsOfTest = (t) => {
    const re = declRe(t.name.split("/")[0]);
    return filesOf(t.pkg)
      .filter((f) => String(f.text).split("\n").some((l) => re.test(l)))
      .flatMap((f) => [...goFileIds(t.name, f, slug), ...(t.name.includes("/") ? [] : commentIds(f, t.name, slug))]);
  };
  const failing = new Set();
  for (const t of tests.values()) {
    const p = pkgs.get(t.pkg);
    let status = { pass: "passed", fail: "failed", skip: "skipped" }[t.status] ?? null;
    if (status === "failed" || (status === null && p.status !== "pass")) failing.add(t.pkg);
    const ids = [...new Set(idsOfTest(t))].sort();
    if (!ids.length) continue;
    if (status === null) {
      if (p.status === "pass") continue;
      status = "failed";
    }
    let message = "";
    if (status === "failed") {
      const below = [...tests.values()].filter((o) => o.pkg === t.pkg && o.name.startsWith(`${t.name}/`));
      const out = [...t.out, ...below.flatMap((o) => o.out), ...(t.status === null ? p.out : [])].join("");
      message = goMessage(out, classifyGoFailure(out));
    }
    results.push({ name: `${t.pkg} ${t.name}`, status, message, kind: "unit", acs: ids });
  }
  // A package that failed with no failing or running test: build, setup, empty output.
  const pkgFailure = (p, out, forceWrong) => {
    const ids = [...new Set(filesOf(p).flatMap((f) => goFileIds(f.text, f, slug)))].sort();
    if (!ids.length) return;
    const verdict = forceWrong ? "wrong" : classifyGoFailure(out);
    results.push({ name: `${p} (package)`, status: "failed", message: goMessage(out, verdict), kind: "unit", acs: ids });
  };
  if (!pkgs.size) {
    for (const p of reader.packages ?? []) pkgFailure(p, stray.join("\n"), true);
  }
  for (const [p, info] of pkgs) {
    if (info.status !== "fail" || failing.has(p)) continue;
    const out = [...info.out, ...(info.failedBuild ? buildOut : [])].join("");
    pkgFailure(p, out, info.failedBuild || !out.trim());
  }
  return results;
}

/**
 * QueueExit: go-run.mjs ended in the heavy queue — preempted by a hotfix (75)
 * or killed for memory (76). The Go tests did not fail, they did not run: no
 * verdict is read from it. `exit` is that code; the message holds the queue's
 * lines (fix gate-runs-go-submodule round 2, AC-3).
 */
export class QueueExit extends Error {
  constructor(exit, lines) {
    super(lines || `heavy: Go tests ended in the queue (exit ${exit})`);
    this.name = "QueueExit";
    this.exit = exit;
  }
}

// Read at call time: heavy-slot.mjs and this module import each other through
// a chain, and a module-level Set would read the codes before heavy-slot ran.
const isQueueExit = (code) => code === HEAVY_PREEMPTED_EXIT || code === HEAVY_MEM_KILLED_EXIT;

// Runs the item's Go tests through go-run.mjs (the only door to Go and docker)
// and reads its `go test -json`. `files`: the item's test files, relative to the
// repo root; `dir`: the registry dir of the Go entry. A queue exit of go-run
// throws QueueExit (go-run maps a container's own 75/76 to 1).
function runGoTests(root, dir, files, ctx = null) {
  const packages = goPackagesOf(files, { root });
  if (!packages.length) return [];
  const argv = commandArgv(`${gcli("go-run")} test-json -- ${packages.join(" ")}`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, argv.slice(1), {
    cwd: root,
    encoding: "utf8",
    timeout: 1_800_000,
    maxBuffer: 256 * 1024 * 1024,
    env,
  });
  if (isQueueExit(r.status)) {
    const lines = String(r.stderr ?? "")
      .split("\n")
      .filter((l) => l.startsWith("heavy:"))
      .join("\n");
    throw new QueueExit(r.status, lines);
  }
  const reader = {
    packages,
    slug: String(ctx?.slug ?? ""),
    testFilesOf: (p) =>
      files
        .filter((f) => packages.some((d) => (p === d || p.endsWith(`/${d}`)) && dirname(f) === `${dir}/${d}`))
        .map((f) => ({
          path: f,
          text: existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : "",
          existing: Boolean(ctx?.base?.has(f)),
        })),
  };
  return parseGoTestJson(r.stdout ?? "", reader);
}

// Ids the item's tests must prove RED: the ACs of the spec section, then the
// rules declared as `- **R-n** — …` under `## Rules`.
export function specAcIds(doc) {
  const acs = acIdsIn(docSection(doc, L("heading.specs")) ?? doc ?? "").filter((id) => id.startsWith("AC-"));
  return [...acs, ...ruleIdsIn(docSection(doc, L("heading.rules")) ?? "")];
}

// The item's test files: test-class files the item changed.
export function itemTestFiles(root) {
  return changedFiles(root).filter((f) => classifyPath(root, f) === "test" && existsSync(join(root, f)));
}

export function redCheck(root, doc) {
  const files = itemTestFiles(root);
  // AC-14: the ids of a test come through itemIdsIn, by whether its file existed at the merge-base.
  const ctx = { slug: String(readState(root)?.slug ?? ""), base: existingTestFiles({ root, base: forkBase(root) }) };
  const results = runItemTests(root, files, undefined, ctx);
  const acs = specAcIds(doc);
  if (acs.length) return { files, ...evaluateRed(acs, results) };
  // A hotfix has no ACs: its regression test(s) stand in for them — at least
  // one must fail for the right reason, and none for a wrong one.
  const tagged = results.map((r) => ({ ...r, acs: ["regression"] }));
  const r = evaluateRed(["regression"], tagged);
  return { files, ...r };
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const root = findRoot(process.cwd());
  const state = readState(root);
  const docPath = state?.artifacts?.doc ? join(root, state.artifacts.doc) : null;
  const doc = docPath && existsSync(docPath) ? readFileSync(docPath, "utf8") : "";
  let res;
  try {
    res = redCheck(root, doc);
  } catch (e) {
    if (!(e instanceof QueueExit)) throw e;
    process.stderr.write(`${e.message}\n`);
    await exitAfterFlush(e.exit);
  }
  process.stdout.write(JSON.stringify(res, null, 2) + "\n");
  exitAfterFlush(res.ok ? 0 : 1);
}
