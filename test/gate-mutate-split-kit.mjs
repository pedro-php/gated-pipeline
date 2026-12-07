// Shared harness of the stryker-split-chunks tests (fix stryker-split-chunks):
// a package whose Stryker run dies out of memory is re-run in halves of its
// mutated files. Not a test file itself: `node --test` only picks up
// `*.test.mjs`.
//
// The fake Stryker here (SPLIT_STRYKER) decides each call from the set of
// files in its `--mutate` ranges — the only thing that tells the whole-package
// run from a chunk. FAKE_PLAN (JSON) drives it:
//   by:    { '<sorted files, comma-joined>': behaviour }  first-run calls
//   retry: { '<sorted files>': behaviour }                `--disableBail` calls
//   oomSeed / oomPct: any first-run set not in `by` runs out of memory when
//          fnv1a(`${oomSeed}|${key}`) % 100 < oomPct (R-1's generated overflows)
// behaviour: { oom: 'stdout'|'stderr', exit, signal, stdout, stderr,
//              raw (verbatim mutation.json), mutants: { file: [mutant] },
//              instrument (append `stryMutAct_` to its targets),
//              noReport (write no mutation.json) }
// A call that runs out of memory or dies by a signal writes no report; any
// other writes one whose `files` are exactly its targets (default: one Killed
// mutant at the first line of each range).
// Each call is logged to FAKE_LOG: { cwd, args, ranges, files, retry, tests,
// dirty (package src files holding `stryMutAct_` when the call started),
// backup (gate-backup.json present), oom }.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, walkTo, write, read, strykerEnv, strykerCalls } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp, writeConfig } from './heavy-kit.mjs';

scrubEnv();
delete process.env.GATE_MUTATE_SAMPLE;

export const PKG = 'server';
// The line Stryker prints when a worker dies of memory (log of the
// knowledge-base item's premutate, quoted in the spec's questions).
export const OOM_LINE = 'Child process [4242] ran out of memory';

export const SPLIT_STRYKER = [
  "import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, writeSync } from 'node:fs';",
  "import { join } from 'node:path';",
  'const env = process.env;',
  'const args = process.argv.slice(2);',
  "const retry = args.includes('--disableBail');",
  "const at = args.indexOf('--mutate');",
  "const ranges = at >= 0 ? String(args[at + 1]).split(',').filter(Boolean) : [];",
  "const files = [...new Set(ranges.map((r) => r.slice(0, r.indexOf(':'))))].sort();",
  "const key = files.join(',');",
  "const plan = JSON.parse(env.FAKE_PLAN || '{}');",
  'const walk = (dir) =>',
  '  existsSync(dir)',
  '    ? readdirSync(dir).flatMap((n) => {',
  '        const p = join(dir, n);',
  '        return statSync(p).isDirectory() ? walk(p) : [p];',
  '      })',
  '    : [];',
  "const dirty = walk('src').filter((p) => readFileSync(p, 'utf8').includes('stryMutAct_')).sort();",
  'const hash = (s) => {',
  '  let h = 2166136261;',
  '  for (const ch of s) {',
  '    h ^= ch.codePointAt(0);',
  '    h = Math.imul(h, 16777619) >>> 0;',
  '  }',
  '  return h;',
  '};',
  'const table = (retry ? plan.retry : plan.by) || {};',
  'let b = table[key];',
  "if (b === undefined && !retry && plan.oomSeed !== undefined && hash(plan.oomSeed + '|' + key) % 100 < (plan.oomPct ?? 50)) b = { oom: 'stdout' };",
  'b = b || {};',
  `const oomLine = ${JSON.stringify(OOM_LINE)};`,
  "const stdout = b.stdout ?? (b.oom === 'stdout' ? oomLine : '');",
  "const stderr = b.stderr ?? (b.oom === 'stderr' ? oomLine : '');",
  'const exit = b.exit ?? (b.oom ? 1 : 0);',
  'let tests = null;',
  'try {',
  '  tests = JSON.parse(env.GATE_MUTATE_TESTS);',
  '} catch {',
  '  tests = null;',
  '}',
  'if (env.FAKE_LOG) {',
  "  const backup = existsSync('.stryker-tmp/gate-backup.json');",
  '  const call = { cwd: process.cwd(), args, ranges, files, retry, tests, dirty, backup, oom: Boolean(b.oom) };',
  "  appendFileSync(env.FAKE_LOG, JSON.stringify(call) + '\\n');",
  '}',
  'if (b.instrument) {',
  "  for (const f of files) if (existsSync(f)) writeFileSync(f, readFileSync(f, 'utf8') + 'function stryMutAct_9fa48(id) { return id; }\\n');",
  '}',
  'const put = (text) => {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', text);",
  '};',
  "const lineOf = (r) => Number(r.slice(r.indexOf(':') + 1).split(/[-:]/)[0]);",
  'if (b.raw !== undefined) put(b.raw);',
  'else if (!b.oom && !b.signal && !b.noReport) {',
  '  const own = b.mutants || {};',
  "  const report = { schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, files: {} };",
  '  for (const f of files) {',
  "    const mine = ranges.filter((r) => r.startsWith(f + ':'));",
  '    const dead = mine.map((r, i) => ({',
  "      id: f + '#' + i + (retry ? '-retry' : ''),",
  "      mutatorName: 'ConditionalExpression',",
  "      replacement: 'true',",
  "      status: 'Killed',",
  '      testsCompleted: 1,',
  '      location: { start: { line: lineOf(r), column: 1 }, end: { line: lineOf(r), column: 5 } },',
  '    }));',
  "    report.files[f] = { language: 'typescript', source: '', mutants: own[f] ?? dead };",
  '  }',
  '  put(JSON.stringify(report));',
  '}',
  "if (stdout) writeSync(1, stdout + '\\n');",
  "if (stderr) writeSync(2, stderr + '\\n');",
  'if (b.signal) process.kill(process.pid, b.signal);',
  'process.exit(exit);',
  '',
].join('\n');

const temps = [];
export function cleanupAll() {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}

// A row's file name → its package-relative path. The rows write `a.ts` or
// `a`; every fixture source lives under the package's `src/` (the only
// directory gate-diff classifies as source).
export function src(name) {
  const n = String(name).trim();
  return `src/${/\.[A-Za-z]+$/.test(n) ? n : `${n}.ts`}`;
}
export const repoPath = (rel) => `${PKG}/${rel}`;
export const stem = (rel) => rel.replace(/\.[A-Za-z]+$/, '');
export const specOf = (rel) => `${stem(rel)}.spec.ts`;
export const keyOf = (files) => [...files].sort().join(',');

// The changed body of a fixture source: `lines` lines, the first naming
// `accountId` (risk axis `perms`) unless `axis` is false.
export function body(rel, { lines = 3, axis = true } = {}) {
  const id = stem(rel).replace(/\W/g, '_');
  return (
    Array.from({ length: lines }, (_, i) => `export const ${id}_${i + 1} = ${i + 1} + 1;${i === 0 && axis ? ' // accountId' : ''}`).join(
      '\n'
    ) + '\n'
  );
}

// An item at `implementation` whose uncommitted change rewrites every source of
// `files` ({ rel, lines, axis, spec }): each one is `export {};` on the base,
// and a sibling `<stem>.spec.ts` (unchanged) exists when `spec` is not false.
// `base` adds committed files and `change` working-tree files after the walk,
// both by repo-relative path.
// Returns { root, before } — `before` the changed sources' text by rel path.
export function splitRepo(files, { base = {}, change = {} } = {}) {
  const committed = {};
  for (const f of files) {
    committed[repoPath(f.rel)] = 'export {};\n';
    if (f.spec !== false) committed[repoPath(specOf(f.rel))] = `it('${stem(f.rel)}', () => {});\n`;
  }
  for (const [rel, text] of Object.entries(base)) committed[rel] = text;
  const root = mutationRepo({ ...committed, 'fake-stryker.mjs': SPLIT_STRYKER });
  temps.push(root);
  walkTo(root, 'implementation');
  const before = {};
  for (const f of files) {
    before[f.rel] = body(f.rel, f);
    write(root, repoPath(f.rel), before[f.rel]);
  }
  for (const [rel, text] of Object.entries(change)) write(root, rel, text);
  return { root, before };
}

// gate-mutate over the item, with the fake Stryker and FAKE_PLAN `plan`.
// `config` is the heavy-queue config of a throwaway queue directory.
export function runSplit(root, plan = {}, { env = {}, config, args = ['--pending'] } = {}) {
  rmSync(join(root, 'fake.log'), { force: true });
  const dir = tmp('split-slot-');
  temps.push(dir);
  if (config !== undefined) writeConfig(dir, config);
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: childEnv({
      HEAVY_SLOT_DIR: dir,
      GATE_MUTATE_SAMPLE: undefined,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(root),
      FAKE_PLAN: JSON.stringify(plan),
      ...env,
    }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr, calls: strykerCalls(root) };
}

// Context for assertion messages: exit, errors, split and the calls.
export const show = (res) =>
  JSON.stringify({
    status: res.status,
    errors: res.json?.errors,
    split: res.json?.split,
    calls: res.calls.map((c) => ({ files: c.files, retry: c.retry, tests: c.tests, oom: c.oom })),
  }).slice(0, 3000) + (res.json ? '' : `\nstdout: ${res.stdout.slice(0, 500)}\nstderr: ${res.stderr.slice(-800)}`);

export const firstRuns = (calls) => calls.filter((c) => !c.retry);
// Every first-run call after the whole-package one: the chunks, in order.
export const chunkRuns = (calls) => firstRuns(calls).slice(1);
export const retryRuns = (calls) => calls.filter((c) => c.retry);

// Every `file:line` a list of line ranges (`src/a.ts:3-5`) covers.
export function linesOf(ranges) {
  const out = [];
  for (const r of ranges) {
    const m = /^(.+):(\d+)-(\d+)$/.exec(r);
    assert.ok(m, `line range: ${r}`);
    for (let n = Number(m[2]); n <= Number(m[3]); n++) out.push(`${m[1]}:${n}`);
  }
  return out;
}

// Package files (outside node_modules, reports, .stryker-tmp) holding Stryker
// instrumentation.
export function instrumented(root) {
  const dir = join(root, PKG);
  const walk = (d) =>
    readdirSync(d).flatMap((n) => {
      if (['node_modules', 'reports', '.stryker-tmp'].includes(n)) return [];
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return walk(dir)
    .filter((p) => readFileSync(p, 'utf8').includes('stryMutAct_'))
    .map((p) => p.slice(dir.length + 1));
}

export const backupLeft = (root) => existsSync(join(root, PKG, '.stryker-tmp', 'gate-backup.json'));
export const mutationJson = (root) => JSON.parse(read(root, `${PKG}/reports/mutation/mutation.json`) ?? 'null');

// A `Survived` mutant no test completed against (a phantom), and the same
// mutant as a retry report shows it with another verdict.
export function ghost(line) {
  return {
    id: `ghost-${line}`,
    mutatorName: 'ConditionalExpression',
    replacement: 'true',
    status: 'Survived',
    testsCompleted: 0,
    coveredBy: ['t1'],
    location: { start: { line, column: 7 }, end: { line, column: 11 } },
  };
}
export const verdict = (m, status) => ({ ...m, id: `retry-${m.id}`, status, testsCompleted: 2 });
export function survivor(line, id = `alive-${line}`) {
  return {
    id,
    mutatorName: 'ConditionalExpression',
    replacement: 'true',
    status: 'Survived',
    testsCompleted: 2,
    location: { start: { line, column: 1 }, end: { line, column: 5 } },
  };
}
