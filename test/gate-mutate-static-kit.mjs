// Shared harness of the premutate-server-rapido tests (static mutants judged in 3 passes, progress
// per mutant). Not a test file itself: `node --test` only picks up `*.test.mjs`. Built on
// gate-mutate-split-kit.mjs (fixture repo, runner, report helpers); runs ENV, RES, OUT and LCK import
// it and do not edit it — extra helpers go in their own `gate-mutate-<run>-kit.mjs`.
//
// THE FAKE STRYKER (STATIC_STRYKER) tells the three passes of one package apart by what a call carries:
//   pass 1   env GATE_MUTATE_STATIC=ignore (any call with it, `--disableBail` retry included)
//   0        no `ignore` and a line-range (or no) `--mutate`: a run the gate did not restrict (legacy pass 1)
//   later    no `ignore` and `--mutate` of column ranges: the first call that sees a mutant is its pass 2, a later
//            call that sees an already-judged mutant again is pass 3 (state: fake-seen.json in the repo state dir)
//   retry    `--disableBail` (the phantom retry)
// Each call is logged to FAKE_LOG as { n, cwd, args, ranges, files, retry, tests, pass, staticEnv,
// progress (GATE_MUTATE_PROGRESS set), env: { GATE_MUTATE_STATIC, GATE_MUTATE_PROGRESS }, oom }.
// `tests` is JSON.parse(GATE_MUTATE_TESTS) (null when absent: no restriction).
//
// FAKE_PLAN (JSON; build with `plan({...})`):
//   mutants: { '<file rel to the package>': [spec] }  the universe the fake "instruments"; a call reports
//            the mutants whose position falls in its `--mutate` ranges (`f:L1-L2` lines, or
//            `f:L1:C1-L2:C2` 0-based columns, a mutant being in when nested in the range; no range = all)
//   tests:   { 'src/a.spec.ts': ['tag', 'neg'] }   test names of the report's `testFiles`; ids are
//            renumbered per call (rotated by the call number), so a verdict must map names, never ids
//   pass:    { 1|2|3|retry: behaviour }             what a whole call of that pass does (below)
//   raw:     { 1|2|3|retry: '<verbatim mutation.json>' }
// mutant spec: { line, col, endLine, endCol, mutatorName, replacement, static, hybrid, kills, coveredBy,
//                p1, p2, p3, retry, id }   `col`/`endCol` are the 1-based columns of Stryker's `location`
//   static+hybrid  pass 1 `Survived` (a covered static) with `testsCompleted` 1 and `coveredBy`
//   static         pass 1 with ignore: `Ignored` + STATIC_REASON, `testsCompleted` 0
//   kills          names `file › test` that kill it: with no explicit verdict the call decides from
//                  GATE_MUTATE_TESTS — `Killed` (killedBy = the killers whose FILE runs) or `Survived`
//                  (testsCompleted = number of tests that ran, at least 1). A monotone kill function,
//                  so R-1 can generate `kills`.
//   p1|p2|p3|retry explicit verdict { status, statusReason, testsCompleted, killedBy: [names],
//                  coveredBy: [names], duration } — wins over every default of that phase
// behaviour (a whole call): { exit, oom: 'stdout'|'stderr', signal, stdout, stderr, noReport,
//   after: k, killAfter }  `after: k` stops the call after k mutants were judged and written to the progress
//   (no report; exit/oom/signal as given, default exit 1); without `after` the report is written and
//   then the exit/signal applies. `oom` prints the Stryker out-of-memory line and writes no report.
// PROGRESS: with GATE_MUTATE_PROGRESS set the fake writes one entry per judged mutant, as the
//   `gate-progress` reporter does: the file is JSON { format: 1, entries: [...] } rewritten whole
//   (temp + rename), created `{ format: 1, entries: [] }` when absent, an entry per (key, pass) replaced
//   on a repeat. entry = { key, pkg, file, location, mutatorName, replacement, status, statusReason,
//   static, testsCompleted, killedBy (names), coveredBy (names), duration, pass }.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { tmp, childEnv, writeConfig } from './heavy-kit.mjs';
import { strykerEnv, strykerCalls, write } from './test-kit.mjs';
import { OOM_LINE, PKG, splitRepo, runSplit, show, mutationJson, cleanupAll, src, repoPath, specOf, stem } from './gate-mutate-split-kit.mjs';

export { OOM_LINE, PKG, splitRepo, show, mutationJson, cleanupAll, src, repoPath, specOf, stem, strykerCalls };
export const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
export const SLUG = 'premutate-server-rapido';
export const STATIC_REASON = 'Static mutant (and "ignoreStatic" was enabled)';
export const COMMENT_REASON = 'Ignored using a comment';
export const RUNTIME_REASON = 'worker morto por memória/erro de runtime';
export const PROGRESS_REL = '.claude/state/mutate-progress.json';
export const LOCK_REL = '.claude/state/mutate-lock.json';

export const STATIC_STRYKER = String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
const env = process.env;
const args = process.argv.slice(2);
const retry = args.includes('--disableBail');
const at = args.indexOf('--mutate');
const ranges = at >= 0 ? String(args[at + 1]).split(',').filter(Boolean) : [];
const files = [...new Set(ranges.map((r) => r.slice(0, r.indexOf(':'))))].sort();
const plan = JSON.parse(env.FAKE_PLAN || '{}');
const pkg = basename(process.cwd());
const ignoring = env.GATE_MUTATE_STATIC === 'ignore';
let tests = null;
try { tests = JSON.parse(env.GATE_MUTATE_TESTS); } catch { tests = null; }
const universe = plan.mutants || {};
const startOf = (m) => [m.line, (m.col ?? 1)];
const endOf = (m) => [m.endLine ?? m.line, m.endCol ?? ((m.col ?? 1) + 4)];
const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]);
const rangeOf = (r) => {
  let m = /^(.+):(\d+):(\d+)-(\d+):(\d+)$/.exec(r);
  if (m) return { file: m[1], from: [Number(m[2]), Number(m[3]) + 1], to: [Number(m[4]), Number(m[5]) + 1], cols: true };
  m = /^(.+):(\d+)-(\d+)$/.exec(r);
  if (m) return { file: m[1], from: [Number(m[2]), 0], to: [Number(m[3]), 1e9], cols: false };
  return { file: r, from: [0, 0], to: [1e9, 1e9], cols: false };
};
const parsed = ranges.map(rangeOf);
const inRange = (file, m) => parsed.length === 0 || parsed.some((r) => r.file === file && cmp(startOf(m), r.from) >= 0 && cmp(endOf(m), r.to) <= 0);
const keyOf = (file, m) => pkg + '/' + file + ':' + m.line + ':' + (m.col ?? 1) + ':' + (m.mutatorName ?? 'ConditionalExpression') + ':' + (m.replacement ?? 'true');
const picked = [];
for (const [file, list] of Object.entries(universe)) {
  list.forEach((m, i) => { if (inRange(file, m)) picked.push({ file, m, i }); });
}
let n = 1;
let seen = {};
const seenFile = env.FAKE_LOG ? env.FAKE_LOG.replace(/[^/]*$/, '') + '.claude/state/fake-seen.json' : null;
if (env.FAKE_LOG && existsSync(env.FAKE_LOG)) n = readFileSync(env.FAKE_LOG, 'utf8').split('\n').filter(Boolean).length + 1;
if (seenFile && existsSync(seenFile)) seen = JSON.parse(readFileSync(seenFile, 'utf8'));
const colForm = ranges.length > 0 && parsed.every((r) => r.cols);
let pass = retry ? 'retry' : ignoring ? 1 : picked.some((p) => seen[keyOf(p.file, p.m)]) ? 3 : colForm ? 2 : 0;
const phase = retry ? 'retry' : pass === 2 ? 'p2' : pass === 3 ? 'p3' : 'p1';
const progressPass = retry ? (ignoring ? 1 : 2) : pass === 0 ? 1 : pass;
const b = (plan.pass || {})[String(pass)] || {};
const oomLine = ${JSON.stringify(OOM_LINE)};
const stdout = b.stdout ?? (b.oom === 'stdout' ? oomLine : '');
const stderr = b.stderr ?? (b.oom === 'stderr' ? oomLine : '');
const exit = b.exit ?? (b.oom || b.after !== undefined ? 1 : 0);
if (env.FAKE_LOG) {
  const call = { n, cwd: process.cwd(), args, ranges, files, retry, tests, pass, staticEnv: env.GATE_MUTATE_STATIC ?? null, progress: Boolean(env.GATE_MUTATE_PROGRESS), env: { GATE_MUTATE_STATIC: env.GATE_MUTATE_STATIC ?? null, GATE_MUTATE_PROGRESS: env.GATE_MUTATE_PROGRESS ?? null }, oom: Boolean(b.oom) };
  appendFileSync(env.FAKE_LOG, JSON.stringify(call) + '\n');
}
const names = [];
for (const [f, list] of Object.entries(plan.tests || {})) for (const t of list) names.push(f + ' › ' + t);
const idOfName = (name) => { const i = names.indexOf(name); return i < 0 ? String(1000 + names.length) : String((i + n) % Math.max(names.length, 1)); };
const ran = (name) => {
  if (tests === null) return true;
  const f = name.split(' › ')[0];
  return tests.includes(f);
};
const derive = (m) => {
  const killers = (m.kills || []).filter(ran);
  if (killers.length) return { status: 'Killed', killedBy: killers, testsCompleted: killers.length, coveredBy: killers };
  const count = Math.max(1, names.filter(ran).length);
  return { status: 'Survived', killedBy: [], testsCompleted: count, coveredBy: (m.kills || []).filter(ran) };
};
const verdictOf = (m) => {
  const own = m[phase];
  if (own) return { statusReason: undefined, killedBy: [], coveredBy: [], testsCompleted: 1, ...own };
  if (m.static && ignoring && !m.hybrid) return { status: 'Ignored', statusReason: ${JSON.stringify(STATIC_REASON)}, testsCompleted: 0, killedBy: [], coveredBy: [] };
  if (m.static && ignoring && m.hybrid && phase === 'p1') return { status: 'Survived', testsCompleted: 1, killedBy: [], coveredBy: m.coveredBy || [] };
  return derive(m);
};
const progressFile = env.GATE_MUTATE_PROGRESS;
const record = (file, m, v) => {
  if (!progressFile) return;
  let doc = { format: 1, entries: [] };
  try { doc = JSON.parse(readFileSync(progressFile, 'utf8')); } catch { /* new file */ }
  if (!Array.isArray(doc.entries)) doc.entries = [];
  const entry = { key: keyOf(file, m), pkg, file, location: { start: { line: m.line, column: m.col ?? 1 }, end: { line: endOf(m)[0], column: endOf(m)[1] } }, mutatorName: m.mutatorName ?? 'ConditionalExpression', replacement: m.replacement ?? 'true', status: v.status, statusReason: v.statusReason ?? null, static: Boolean(m.static), testsCompleted: v.testsCompleted ?? 0, killedBy: v.killedBy || [], coveredBy: v.coveredBy || [], duration: v.duration ?? 1, pass: progressPass };
  doc.entries = doc.entries.filter((e) => !(e.key === entry.key && e.pass === entry.pass));
  doc.entries.push(entry);
  writeFileSync(progressFile + '.tmp', JSON.stringify(doc));
  renameSync(progressFile + '.tmp', progressFile);
};
const finish = () => {
  if (stdout) writeSync(1, stdout + '\n');
  if (stderr) writeSync(2, stderr + '\n');
  if (b.signal) process.kill(process.pid, b.signal);
  process.exit(exit);
};
const judged = [];
const limit = b.after === undefined ? Infinity : b.after;
for (const p of picked) {
  if (judged.length >= limit) break;
  const v = verdictOf(p.m);
  judged.push({ ...p, v });
  record(p.file, p.m, v);
}
const mark = (p) => { seen[keyOf(p.file, p.m)] = (seen[keyOf(p.file, p.m)] || 0) + 1; };
if (!retry && (pass === 2 || pass === 3)) for (const p of judged) mark(p);
if (seenFile) writeFileSync(seenFile, JSON.stringify(seen));
const put = (text) => {
  mkdirSync('reports/mutation', { recursive: true });
  writeFileSync('reports/mutation/mutation.json', text);
};
const rawAll = plan.raw || {};
if (b.oom || b.noReport || b.after !== undefined) finish();
if (rawAll[String(pass)] !== undefined) put(rawAll[String(pass)]);
else {
  const report = { schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, files: {}, testFiles: {} };
  for (const [f, list] of Object.entries(plan.tests || {})) report.testFiles[f] = { source: '', tests: list.map((t) => ({ id: idOfName(f + ' › ' + t), name: t })) };
  for (const f of new Set(judged.map((p) => p.file))) report.files[f] = { language: 'typescript', source: '', mutants: [] };
  for (const p of judged) {
    const v = p.v;
    const out = { id: n + '-' + p.file + '#' + p.i, mutatorName: p.m.mutatorName ?? 'ConditionalExpression', replacement: p.m.replacement ?? 'true', status: v.status, testsCompleted: v.testsCompleted, location: { start: { line: p.m.line, column: p.m.col ?? 1 }, end: { line: endOf(p.m)[0], column: endOf(p.m)[1] } }, killedBy: (v.killedBy || []).map(idOfName), coveredBy: (v.coveredBy || []).map(idOfName) };
    if (p.m.static) out.static = true;
    if (v.statusReason) out.statusReason = v.statusReason;
    report.files[p.file].mutants.push(out);
  }
  put(JSON.stringify(report));
}
finish();
`;

// ------------------------------------------------------------------ plans
// A mutant spec with the usual defaults.
export const mut = (spec) => ({ mutatorName: 'ConditionalExpression', replacement: 'true', col: 1, ...spec });
// A plan: `mutants` by file, `tests` by test file, `pass` behaviours by pass number.
export const plan = ({ mutants = {}, tests = {}, pass = {}, raw = {} } = {}) => ({ mutants, tests, pass, raw });

// ---------------------------------------------------------------- fixture
// splitRepo (committed `export {};` sources + `<stem>.spec.ts` guards, a diff rewriting every file) with
// the static fake Stryker in place of the split one. `files`: [{ rel, lines, spec }] — `spec: false`
// leaves the file with no guard of its own. Returns { root, before }.
export function staticRepo(files, opts = {}) {
  const made = splitRepo(files, opts);
  write(made.root, 'fake-stryker.mjs', STATIC_STRYKER);
  return made;
}

// gate-mutate over the repo with `plan` (FAKE_PLAN). `env` extends the child env; `args` default `--pending`.
export function runStatic(root, planObj = {}, opts = {}) {
  rmSync(join(root, '.claude', 'state', 'fake-seen.json'), { force: true });
  return runSplit(root, planObj, opts);
}

// The fake's logged calls, with `pass` as the fake classified it.
export const callsOf = (root) => strykerCalls(root);
export const passCalls = (calls, pass) => calls.filter((c) => c.pass === pass);
// `--mutate` ranges of a call whose column form is `file:L:C-L:C`.
export const colRanges = (call) => call.ranges.filter((r) => /:\d+:\d+-\d+:\d+$/.test(r));

// The progress file of the item's state dir (null when absent).
export function progressOf(root) {
  const abs = join(root, PROGRESS_REL);
  if (!existsSync(abs)) return null;
  try {
    return JSON.parse(readFileSync(abs, 'utf8'));
  } catch {
    return null;
  }
}
export const entriesOf = (root, pass) => (progressOf(root)?.entries ?? []).filter((e) => pass === undefined || e.pass === pass);

// The merged package report's mutants, flat: [{ file, ...mutant, killers: [names] }].
export function reportMutants(root) {
  const rep = mutationJson(root);
  if (!rep) return [];
  const name = new Map();
  for (const [f, d] of Object.entries(rep.testFiles ?? {})) for (const t of d.tests ?? []) name.set(t.id, `${f} › ${t.name}`);
  return Object.entries(rep.files ?? {}).flatMap(([file, d]) =>
    (d.mutants ?? []).map((m) => ({ file, ...m, killers: (m.killedBy ?? []).map((id) => name.get(id) ?? `?${id}`) }))
  );
}

// ---------------------------------------------------------------- cells
export const clean = (cell) => String(cell).replace(/`/g, '').trim();
// `src/a.spec.ts › tag` out of a row cell (null when there is none).
export const nameIn = (cell) => /`([^`]+ › [^`]+)`/.exec(String(cell))?.[1] ?? null;
export { childEnv, tmp, writeConfig, strykerEnv, write };
