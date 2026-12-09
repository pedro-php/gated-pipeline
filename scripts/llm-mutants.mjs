#!/usr/bin/env node
// LLM mutants of the gate (hotfix stryker-one-per-line-and-llm-mutant): on the
// risk-axis sources of the item's diff, a few mutants written by an agent that
// read the guarding tests (`mutant-writer`) are run against those tests. With
// Stryker capped to one mutant a line, these are the mutants that aim at what
// the existing suite lets through.
//
//   llm-mutants.mjs plan            what the agent gets: the risk-axis sources of the
//                                   diff, their changed lines and guarding tests
//   llm-mutants.mjs pending         { needed, pending, targets }: the targets the stored
//                                   answer does not cover yet (nothing runs)
//   llm-mutants.mjs submit <file>   stores the agent's answer:
//                                   { "mutants": [{ "file", "function", "original",
//                                     "replacement", "why" }], "skip": [{ "file", "reason" }] }
//                                   — the survivors of the last run stay in it (`carried`)
//   llm-mutants.mjs run             applies each mutant in place, runs the file's guarding
//                                   tests, puts the source back; one JSON document
//
// `run` exits 0 (ok, not-needed, off), 1 (a risk-axis file with no valid mutant,
// or an unjustified survivor) or 2 (it could not run). A survivor is justified
// by a line under `## Equivalent mutants` of the item doc that lists
// `path:line` AND names the mutant's id (`llm:<8 hex>`): the path:line alone is
// a Stryker justification. GATE_LLM_MUTANTS=off runs nothing and says so.
//
// The mutant is located by its text (`original`, exactly once in the file), so
// it survives the lines moving; at most MAX_PER_FUNCTION per function.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { findRoot, readState, stateDir } from './state.mjs';
import { diffLines, forkBase, readItemDoc, sectionTokens, snapshotTree } from './gate-diff.mjs';
import { EQUIVALENT_SECTION, takeWorktreeLock, testsByFile } from './gate-mutate.mjs';
import { fileReader, forkGit, riskAxes } from './risk-paths.mjs';
import { entryOf, loadPackages } from './packages.mjs';
import { pidAlive, pidStartOf, withHeavySlot } from './heavy-slot.mjs';
import { RUNNER_ARGS, RUNNER_NODE_FLAGS, withNodeOptions } from './red-check.mjs';
import { exitAfterFlush } from './exit-after-flush.mjs';
import { runAsMain } from './run-as-main.mjs';

export const MAX_PER_FUNCTION = 3;
const STORE = 'llm-mutants.json';
const BACKUP = 'llm-mutants-backup.json';
const MUTABLE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(spec|test|db-spec|e2e-spec)\.[cm]?[jt]sx?$/;
const BASELINE_TIMEOUT_MS = 600_000;
const MUTANT_TIMEOUT_MIN_MS = 60_000;

const sha = (text) => createHash('sha256').update(text).digest('hex');
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const filled = (v) => typeof v === 'string' && v.trim().length > 0;
const cleanPath = (p) => String(p).trim().replace(/^\.\//, '');

// ------------------------------------------------------------------ pure rules

export function mutantId(path, original, replacement) {
  return `llm:${sha(`${path}\u0000${original}\u0000${replacement}`).slice(0, 8)}`;
}

// The one occurrence of `original` swapped for `replacement`.
export function applyMutant(text, { original, replacement }) {
  const at = text.indexOf(original);
  return at === -1 ? text : text.slice(0, at) + replacement + text.slice(at + original.length);
}

// Where `original` differs from `replacement`: offsets [from, to) of `original` (empty for a pure insertion).
function editedSpan(original, replacement) {
  const max = Math.min(original.length, replacement.length);
  let from = 0;
  while (from < max && original[from] === replacement[from]) from += 1;
  let tail = 0;
  while (tail < max - from && original[original.length - 1 - tail] === replacement[replacement.length - 1 - tail]) tail += 1;
  return { from, to: original.length - tail };
}

// What of the agent's answer can be run. `targets`: [{ path, ranges }] (the
// risk-axis sources and their changed lines); `readFile(path)`: its text or null.
// `rejected` names the index in the answer and why.
export function validateMutants(input, targets, readFile) {
  const list = Array.isArray(input?.mutants) ? input.mutants : [];
  const byPath = new Map((targets ?? []).map((t) => [t.path, t]));
  const valid = [];
  const rejected = [];
  const seen = new Set();
  const perFunction = new Map();
  list.forEach((m, index) => {
    const path = isPlain(m) && typeof m.file === 'string' ? cleanPath(m.file) : null;
    const reject = (reason) => rejected.push({ index, ...(path ? { path } : {}), reason });
    if (!isPlain(m) || !filled(m.file) || !filled(m.function) || !filled(m.original) || typeof m.replacement !== 'string' || !filled(m.why)) return reject('malformed');
    const target = byPath.get(path);
    if (!target) return reject('not-a-target');
    if (m.original === m.replacement) return reject('no-change');
    const text = readFile(path);
    const at = typeof text === 'string' ? text.indexOf(m.original) : -1;
    if (at === -1) return reject('not-found');
    if (text.indexOf(m.original, at + 1) !== -1) return reject('ambiguous');
    // The lines the mutant EDITS — what is left of `original` once the text it shares with
    // `replacement` at both ends is set aside — must touch a changed line: a mutant whose text merely
    // overlaps the diff proves nothing about it.
    const { from, to } = editedSpan(m.original, m.replacement);
    const lineAt = (offset) => text.slice(0, at + offset).split('\n').length;
    const line = lineAt(from);
    const last = lineAt(Math.max(from, to - 1));
    if (!(target.ranges ?? []).some(([a, b]) => line <= b && last >= a)) return reject('outside-diff');
    const id = mutantId(path, m.original, m.replacement);
    if (seen.has(id)) return reject('duplicate');
    const fn = `${path}\u0000${m.function.trim()}`;
    if ((perFunction.get(fn) ?? 0) >= MAX_PER_FUNCTION) return reject('over-cap');
    seen.add(id);
    perFunction.set(fn, (perFunction.get(fn) ?? 0) + 1);
    valid.push({ id, path, line, function: m.function.trim(), original: m.original, replacement: m.replacement, why: m.why.trim() });
  });
  return { valid, rejected };
}

// The verdict of one run of the guarding tests over a mutated source. A suite
// that did not load (a mutant that does not compile) or ran nothing proves
// nothing; an endless loop is a kill, as in Stryker.
export function classifyRun({ report, timedOut }) {
  if (timedOut) return { status: 'killed', killedBy: 'timeout' };
  if (!isPlain(report)) return { status: 'error', reason: 'runner produced no report' };
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (n(report.numFailedTests) > 0) {
    const failed = (Array.isArray(report.testResults) ? report.testResults : [])
      .flatMap((s) => (Array.isArray(s?.assertionResults) ? s.assertionResults : []))
      .find((t) => t?.status === 'failed');
    return { status: 'killed', killedBy: String(failed?.fullName ?? failed?.title ?? 'a failing test') };
  }
  if (n(report.numFailedTestSuites) > 0) return { status: 'invalid', reason: 'suite-did-not-load' };
  if (n(report.numTotalTests) === 0) return { status: 'invalid', reason: 'no-test-ran' };
  return { status: 'survived' };
}

const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const oneLine = (text, max = 80) => {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// The `LLM mutants:` line of the FACTS (gate-mechanic.mjs), or null when the
// item has no risk-axis source. A line that starts with FAIL or MISSING fails
// the mechanic.
export function llmMutantsLine(j) {
  if (!isPlain(j) || j.status === 'not-needed') return null;
  const list = (v) => (Array.isArray(v) ? v : []);
  const files = count(Number(j.targets) || 0, 'risk-axis file');
  // The mutation itself goes with the id: the refute judge writes its test against it.
  const change = (x) => (typeof x.original === 'string' && typeof x.replacement === 'string' ? ` (${oneLine(x.original)} → ${oneLine(x.replacement)})` : '');
  const justified = list(j.justified).map((x) => `justified ${x.path}:${x.line} — ${x.id}${change(x)} — ${oneLine(x.justification, 200)}`);
  const rejected = list(j.rejected).map((r) => `rejected ${r.path ?? `#${r.index}`} — ${r.reason}`);
  const notes = [...list(j.skipped).map((s) => `skipped ${s.path} — ${oneLine(s.reason, 120)}`), ...list(j.notCovered).map((s) => `notCovered ${s.path} — ${s.reason}`)];
  const missing = list(j.missing).length ? `no valid mutant for ${list(j.missing).join(', ')}` : '';
  const join = (head, ...rest) => [head, ...rest.flat()].filter(Boolean).join(' · ');
  if (j.status === 'off') return join(`off (GATE_LLM_MUTANTS=off) — ${files} without LLM mutants`, notes);
  if (j.status === 'error') return `FAIL — error: ${list(j.errors).map((e) => e.reason).join(' · ') || 'unknown'}`;
  if (j.status === 'fail') {
    const hits = list(j.unjustified).map((u) => `${u.path}:${u.line} — ${u.id} → ${oneLine(u.replacement)}${u.reason ? ` (${u.reason})` : ''}`);
    return join(`FAIL — ${count(hits.length, 'unjustified survivor')}: ${hits.join(' · ')}`, justified, missing ? `MISSING ${missing}` : '', rejected, notes);
  }
  if (j.status === 'missing') return join(`MISSING — ${missing}`, rejected, justified, notes);
  return join(`ok — ${count(Number(j.mutants) || 0, 'mutant')} on ${files}: ${Number(j.killed) || 0} killed`, justified, rejected, notes);
}

// ------------------------------------------------------------------ the source left mutated

const backupFile = (root) => join(stateDir(root), BACKUP);
const insideRoot = (root, rel) => typeof rel === 'string' && rel.length > 0 && !isAbsolute(rel) && resolve(root, rel).startsWith(resolve(root) + sep);

// A run that died between "mutate" and "restore" left one source mutated and its
// original in the backup. Put back unless the run that wrote it is still alive,
// or the file is no longer what that run wrote (someone edited it since).
// Called first by every command here, by gate-mechanic before any step, and by
// the heavy queue after a preemption.
export function recoverBackup(root, { force = false } = {}) {
  const file = backupFile(root);
  if (!existsSync(file)) return { restored: null };
  let saved = null;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    saved = null;
  }
  // `force`: the caller ended the owner itself (the heavy queue, after a preemption).
  if (!force && isPlain(saved) && Number.isInteger(saved.pid) && saved.pid !== process.pid && pidAlive(saved.pid, saved.pidStart)) return { restored: null, live: saved.pid };
  let restored = null;
  if (isPlain(saved) && insideRoot(root, saved.path) && typeof saved.content === 'string') {
    const target = join(root, saved.path);
    const now = existsSync(target) ? readFileSync(target, 'utf8') : null;
    if (now !== null && now !== saved.content && (typeof saved.mutated !== 'string' || sha(now) === saved.mutated)) {
      writeFileSync(target, saved.content);
      restored = saved.path;
    }
  }
  rmSync(file, { force: true });
  return { restored };
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, file);
}

// ------------------------------------------------------------------ the plan

// The state of one path of the diff. A submodule (a gitlink: a directory on
// disk) stands for its checked-out commit, read through the fork's disarmed
// git — its content changes exactly when that commit does.
function pathState(root, p) {
  const abs = join(root, p);
  if (!existsSync(abs)) return null;
  if (statSync(abs).isDirectory()) {
    const r = forkGit(abs)(['rev-parse', 'HEAD']);
    return r.status === 0 ? `gitlink:${r.stdout.trim()}` : null;
  }
  return sha(readFileSync(abs));
}

// The risk-axis sources of the item's diff (fork point with development → the
// tree as it is now). `targets`: what a package runner can test; `notCovered`:
// risk-axis code no package runner tests (the pipeline's own hooks), named so it
// is never silently left out.
export function buildPlan(root) {
  const registry = loadPackages(root).entries;
  const base = forkBase(root);
  const empty = { needed: false, cap: MAX_PER_FUNCTION, targets: [], notCovered: [] };
  if (!base) return { ...empty, entries: new Map(), context: new Map() };
  const files = diffLines(root, base, snapshotTree(root));
  const read = fileReader(root);
  const picked = [];
  const notCovered = [];
  for (const f of files) {
    if (f.status === 'deleted' || !MUTABLE.test(f.path) || /\.d\.[cm]?ts$/.test(f.path) || f.class === 'test' || TEST_FILE.test(f.path)) continue;
    const axes = riskAxes([f.path], read, registry);
    if (!axes.length) continue;
    const entry = entryOf(f.path, registry);
    if (f.class !== 'src' || !entry || !RUNNER_ARGS[entry.runner]) {
      notCovered.push({ path: f.path, reason: 'no-runner' });
      continue;
    }
    const ranges = Array.isArray(f.ranges) ? f.ranges : [];
    // A change that only deletes lines (a check taken out) has no line to mutate: said, not dropped.
    if (ranges.length) picked.push({ f, axes, entry, ranges });
    else notCovered.push({ path: f.path, reason: 'no-changed-line' });
  }
  // What a verdict was judged against: the base and every file of the diff, whatever its package —
  // a guarding test reads files outside its own (shared/perms.json). The docs are left out: the
  // item doc changes at every justification, and no test reads it.
  const diffState = files
    .filter((f) => !f.path.startsWith('docs/'))
    .map((f) => [f.path, pathState(root, f.path)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const judgedAgainst = sha(JSON.stringify([base, diffState]));
  const entries = new Map();
  const context = new Map();
  const targets = [];
  for (const dir of [...new Set(picked.map((p) => p.entry.dir))]) {
    const mine = picked.filter((p) => p.entry.dir === dir);
    const rel = (p) => p.slice(dir.length + 1);
    const byFile = testsByFile(root, dir, files, mine.flatMap((p) => p.ranges.map(([a, b]) => `${rel(p.f.path)}:${a}-${b}`)));
    context.set(dir, judgedAgainst);
    for (const p of mine) {
      entries.set(p.f.path, p.entry);
      targets.push({ path: p.f.path, axes: p.axes, ranges: p.ranges, tests: (byFile[rel(p.f.path)] ?? []).map((t) => `${dir}/${t}`) });
    }
  }
  targets.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { needed: targets.length > 0, cap: MAX_PER_FUNCTION, targets, notCovered, entries, context };
}

// ------------------------------------------------------------------ the store

const storeFile = (root) => join(stateDir(root), STORE);

// The submitted answer and the verdicts already judged, of this item only.
function readStore(root, slug) {
  const fresh = { slug, submitted: { mutants: [], skip: [] }, verdicts: {}, baselines: {}, survivors: [] };
  try {
    const s = JSON.parse(readFileSync(storeFile(root), 'utf8'));
    if (!isPlain(s) || s.slug !== slug) return fresh;
    return {
      slug,
      submitted: { mutants: Array.isArray(s.submitted?.mutants) ? s.submitted.mutants : [], skip: Array.isArray(s.submitted?.skip) ? s.submitted.skip : [] },
      verdicts: isPlain(s.verdicts) ? s.verdicts : {},
      baselines: isPlain(s.baselines) ? s.baselines : {},
      survivors: Array.isArray(s.survivors) ? s.survivors : [],
    };
  } catch {
    return fresh;
  }
}

// ------------------------------------------------------------------ the run

async function runTests(slot, root, entry, tests, timeout) {
  const dir = mkdtempSync(join(tmpdir(), 'llm-mutant-'));
  const out = join(dir, 'out.json');
  const pkgTests = tests.map((t) => t.slice(entry.dir.length + 1));
  // Jest reads a positional argument as a pattern: the guarding tests are run by their exact path.
  const exact = entry.runner === 'vitest' ? [] : ['--runTestsByPath'];
  const args = [...RUNNER_ARGS[entry.runner](out), ...exact, ...pkgTests];
  const flags = RUNNER_NODE_FLAGS[entry.runner] ?? [];
  const opts = { cwd: join(root, entry.dir), env: flags.length ? withNodeOptions(process.env, flags) : process.env, timeout };
  const fake = process.env.GATE_LLM_RUNNER_CMD;
  const started = Date.now();
  const r = fake ? await slot.run(process.execPath, [fake, ...args], opts) : await slot.run('npx', args, opts);
  const ms = Date.now() - started;
  let report = null;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    report = null;
  }
  rmSync(dir, { recursive: true, force: true });
  return { report, timedOut: ms >= timeout, ms, tail: String(r?.stderr ?? '').trim().split('\n').slice(-5).join(' | ') };
}

const EMPTY = { targets: 0, mutants: 0, killed: 0, survived: 0, unjustified: [], justified: [], missing: [], rejected: [], skipped: [], notCovered: [], errors: [], ran: 0 };

async function run(root, state) {
  const plan = buildPlan(root);
  const base = { ...EMPTY, targets: plan.targets.length, notCovered: plan.notCovered };
  if (!plan.targets.length && !plan.notCovered.length) return { ...base, status: 'not-needed' };
  if (process.env.GATE_LLM_MUTANTS === 'off') return { ...base, status: 'off' };

  const store = readStore(root, state.slug);
  const save = () => writeJson(storeFile(root), store);
  const read = (p) => {
    try {
      return readFileSync(join(root, p), 'utf8');
    } catch {
      return null;
    }
  };
  const { valid, rejected } = validateMutants(store.submitted, plan.targets, read);
  const targetOf = new Map(plan.targets.map((t) => [t.path, t]));

  // A file the agent left out on purpose says why; a skip with no reason is no skip.
  const skipped = [];
  for (const s of store.submitted.skip) {
    const path = isPlain(s) && typeof s.file === 'string' ? cleanPath(s.file) : null;
    if (!path || !targetOf.has(path)) continue;
    if (!filled(s.reason)) rejected.push({ path, reason: 'skip-without-reason' });
    else if (!skipped.some((x) => x.path === path)) skipped.push({ path, reason: s.reason.trim() });
  }

  const keyOf = (m) => {
    const t = targetOf.get(m.path);
    return sha(JSON.stringify([plan.context.get(plan.entries.get(m.path).dir), m.path, m.original, m.replacement, t.tests]));
  };
  const baselineKey = (m) => sha(JSON.stringify([plan.context.get(plan.entries.get(m.path).dir), targetOf.get(m.path).tests]));
  const verdicts = new Map(); // mutant id → { status, killedBy?, reason? }
  const errors = [];
  let ran = 0;
  for (const m of valid) {
    if (!targetOf.get(m.path).tests.length) verdicts.set(m.id, { status: 'survived', reason: 'no-test' });
    else if (store.verdicts[keyOf(m)]) verdicts.set(m.id, store.verdicts[keyOf(m)]);
  }
  const todo = valid.filter((m) => !verdicts.has(m.id));

  if (todo.length) {
    // One in-place mutation at a time in a worktree: the lock gate-mutate takes.
    const lock = takeWorktreeLock(root, { mode: 'llm-mutants' });
    if (!lock.ok) {
      return { ...base, status: 'error', rejected, skipped, errors: [{ reason: `another mutation run holds this worktree (pid ${lock.holder.pid}, ${lock.holder.mode})` }] };
    }
    let pending = null; // { path, content, mutated, at, m } while a source is mutated
    // Puts the source back. A file that is no longer what this run wrote was edited meanwhile: the
    // original is NOT written over it. The mutant is taken out where it still stands (the text before
    // it untouched), the edit stays, and the run is an error — its tests saw a tree nobody chose.
    const restore = () => {
      if (!pending) return;
      const { path, content, mutated, at, m } = pending;
      pending = null;
      try {
        const file = join(root, path);
        const now = existsSync(file) ? readFileSync(file, 'utf8') : null;
        if (now === mutated) writeFileSync(file, content);
        else {
          const stands = now !== null && now.slice(0, at) === content.slice(0, at) && now.startsWith(m.replacement, at);
          if (stands) writeFileSync(file, now.slice(0, at) + m.original + now.slice(at + m.replacement.length));
          errors.push({ reason: `${path} changed while ${m.id} was applied — ${stands ? 'the edit was kept and the mutant taken out' : `the mutant may still be in it: put \`${oneLine(m.original)}\` back by hand`}; run again` });
        }
        rmSync(backupFile(root), { force: true });
      } catch {
        /* the backup stays: the next command puts the source back */
      }
    };
    const onExit = () => {
      restore();
      try {
        lock.release();
      } catch {
        /* the process is ending */
      }
    };
    const onSignal = () => {
      onExit();
      void exitAfterFlush(143);
    };
    process.on('exit', onExit);
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, onSignal);
    try {
      await withHeavySlot(
        'mutate',
        async (slot) => {
          for (const m of todo) {
            const entry = plan.entries.get(m.path);
            const tests = targetOf.get(m.path).tests;
            // The guarding tests must be green on the untouched code before a mutant means anything.
            const bk = baselineKey(m);
            if (!store.baselines[bk]) {
              const b = await runTests(slot, root, entry, tests, BASELINE_TIMEOUT_MS);
              const verdict = classifyRun(b);
              if (verdict.status !== 'survived') {
                const why = b.timedOut ? 'timed out' : verdict.status === 'killed' ? 'red' : `did not run (${verdict.reason})`;
                errors.push({ reason: `baseline ${why}: ${tests.join(', ')}${verdict.status === 'killed' && !b.timedOut ? ` — ${verdict.killedBy}` : ''}` });
                return;
              }
              store.baselines[bk] = { ms: b.ms };
              save();
            }
            const original = read(m.path);
            const mutated = typeof original === 'string' ? applyMutant(original, m) : null;
            if (mutated === null || mutated === original) {
              errors.push({ reason: `${m.path}: the mutant ${m.id} no longer applies` });
              return;
            }
            pending = { path: m.path, content: original, mutated, at: original.indexOf(m.original), m };
            writeJson(backupFile(root), { path: m.path, content: original, mutated: sha(mutated), pid: process.pid, pidStart: pidStartOf(process.pid) });
            writeFileSync(join(root, m.path), mutated);
            let result;
            try {
              result = await runTests(slot, root, entry, tests, Math.max(MUTANT_TIMEOUT_MIN_MS, 4 * (Number(store.baselines[bk].ms) || 0)));
            } finally {
              restore();
            }
            ran += 1;
            // The source was edited under the mutant: no verdict (restore said why).
            if (errors.length) return;
            const verdict = classifyRun(result);
            if (verdict.status === 'error') {
              errors.push({ reason: `${m.path}: ${verdict.reason} for ${m.id}${result.tail ? ` — ${result.tail}` : ''}` });
              return;
            }
            verdicts.set(m.id, verdict);
            store.verdicts[keyOf(m)] = verdict;
            save();
          }
        },
        { root },
      );
    } catch (e) {
      errors.push({ reason: e.message });
    } finally {
      restore();
      process.removeListener('exit', onExit);
      for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.removeListener(s, onSignal);
      lock.release();
    }
  }

  if (errors.length) return { ...base, status: 'error', rejected, skipped, errors, ran };

  // A mutant that broke the suite proved nothing: it is rejected, like one that could not be placed.
  const judged = [];
  for (const m of valid) {
    const v = verdicts.get(m.id);
    if (v.status === 'invalid') rejected.push({ path: m.path, id: m.id, reason: v.reason });
    else judged.push({ m, v });
  }
  const tokens = sectionTokens(readItemDoc(root, state) ?? '', EQUIVALENT_SECTION);
  const unjustified = [];
  const justified = [];
  for (const { m, v } of judged.filter((x) => x.v.status === 'survived')) {
    const line = (tokens.get(`${m.path}:${m.line}`) ?? []).find((l) => l.includes(m.id));
    if (line) justified.push({ id: m.id, path: m.path, line: m.line, original: m.original, replacement: m.replacement, justification: line.replace(/^[-*]\s+/, '') });
    else unjustified.push({ id: m.id, path: m.path, line: m.line, function: m.function, replacement: m.replacement, why: m.why, ...(v.reason ? { reason: v.reason } : {}) });
  }
  const has = new Set([...judged.map((x) => x.m.path), ...skipped.map((s) => s.path)]);
  const missing = plan.targets.map((t) => t.path).filter((p) => !has.has(p));
  const killed = judged.filter((x) => x.v.status === 'killed').length;
  // Only the verdicts of this run's mutants are kept.
  const used = new Set(valid.filter((m) => targetOf.get(m.path).tests.length).map(keyOf));
  store.verdicts = Object.fromEntries(Object.entries(store.verdicts).filter(([k]) => used.has(k)));
  // Every survivor — justified or not — is carried into the next answer (`submit`): leaving a
  // mutant out of a new answer is no way to make it pass.
  store.survivors = judged.filter((x) => x.v.status === 'survived').map(({ m }) => ({ file: m.path, function: m.function, original: m.original, replacement: m.replacement, why: m.why }));
  save();
  return {
    ...base,
    status: unjustified.length ? 'fail' : missing.length ? 'missing' : 'ok',
    mutants: judged.length,
    killed,
    survived: judged.length - killed,
    unjustified,
    justified,
    missing,
    rejected,
    skipped: skipped.filter((s) => !judged.some((x) => x.m.path === s.path)),
    ran,
  };
}

// The targets the stored answer does not cover yet — no mutant that can be
// placed (or one a previous run already found broken) and no reasoned skip.
// Nothing runs: it is what tells the main agent to call `mutant-writer` before
// the mechanic, instead of spending a round on a MISSING.
function pending(root, state) {
  const plan = buildPlan(root);
  if (process.env.GATE_LLM_MUTANTS === 'off') return { needed: false, pending: [], targets: plan.targets.length };
  const store = readStore(root, state.slug);
  const read = (p) => {
    try {
      return readFileSync(join(root, p), 'utf8');
    } catch {
      return null;
    }
  };
  const { valid } = validateMutants(store.submitted, plan.targets, read);
  const targetOf = new Map(plan.targets.map((t) => [t.path, t]));
  const broken = (m) => {
    const key = sha(JSON.stringify([plan.context.get(plan.entries.get(m.path).dir), m.path, m.original, m.replacement, targetOf.get(m.path).tests]));
    return store.verdicts[key]?.status === 'invalid';
  };
  const covered = new Set(valid.filter((m) => !broken(m)).map((m) => m.path));
  for (const s of store.submitted.skip) if (isPlain(s) && typeof s.file === 'string' && filled(s.reason)) covered.add(cleanPath(s.file));
  const list = plan.targets.map((t) => t.path).filter((p) => !covered.has(p));
  return { needed: list.length > 0, pending: list, targets: plan.targets.length };
}

function submit(root, state, file) {
  let input;
  try {
    input = JSON.parse(readFileSync(resolve(process.cwd(), String(file ?? '')), 'utf8'));
  } catch (e) {
    return { error: `cannot read the answer as JSON (${e.message})` };
  }
  if (!isPlain(input) || !Array.isArray(input.mutants) || (input.skip !== undefined && !Array.isArray(input.skip))) {
    return { error: 'the answer must be { "mutants": [...], "skip": [...] }' };
  }
  const store = readStore(root, state.slug);
  // The survivors of the last run stay in the answer, first (they keep their place under the
  // per-function cap): a survivor ends with a killing test or a justification, never by omission.
  // One the code no longer holds is rejected by `run` as any mutant that cannot be placed.
  const idOf = (m) => (isPlain(m) && typeof m.file === 'string' && typeof m.original === 'string' && typeof m.replacement === 'string' ? mutantId(cleanPath(m.file), m.original, m.replacement) : null);
  const given = new Set(input.mutants.map(idOf));
  const carried = store.survivors.filter((s) => !given.has(idOf(s)));
  store.submitted = { mutants: [...carried, ...input.mutants], skip: input.skip ?? [] };
  writeJson(storeFile(root), store);
  return { submitted: input.mutants.length, ...(carried.length ? { carried: carried.length } : {}), skip: store.submitted.skip.length };
}

const EXIT = { ok: 0, 'not-needed': 0, off: 0, missing: 1, fail: 1, error: 2 };

async function main(argv) {
  const [cmd, arg] = argv;
  const root = findRoot(process.cwd());
  const out = (obj) => process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
  const back = recoverBackup(root);
  if (back.restored) process.stderr.write(`llm-mutants: ${back.restored} was left mutated by a dead run — restored\n`);
  const state = readState(root);
  if (!state) {
    out({ status: 'error', errors: [{ reason: 'no active item' }] });
    return exitAfterFlush(2);
  }
  try {
    if (cmd === 'plan') {
      const { needed, cap, targets, notCovered } = buildPlan(root);
      out({ needed, cap, targets, notCovered });
      return exitAfterFlush(0);
    }
    if (cmd === 'pending') {
      out(pending(root, state));
      return exitAfterFlush(0);
    }
    if (cmd === 'submit') {
      const r = submit(root, state, arg);
      if (r.error) {
        process.stderr.write(`llm-mutants: ${r.error}\n`);
        return exitAfterFlush(2);
      }
      out(r);
      return exitAfterFlush(0);
    }
    if (cmd === 'run') {
      const r = await run(root, state);
      out(r);
      return exitAfterFlush(EXIT[r.status] ?? 2);
    }
  } catch (e) {
    out({ ...EMPTY, status: 'error', errors: [{ reason: `llm-mutants: ${e.message}` }] });
    return exitAfterFlush(2);
  }
  process.stderr.write('usage: llm-mutants.mjs plan | pending | submit <file> | run\n');
  return exitAfterFlush(2);
}

if (runAsMain(process.argv[1], import.meta.url)) {
  await main(process.argv.slice(2));
}
