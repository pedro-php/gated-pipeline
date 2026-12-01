// Fix: gate-mutate-phantom-rerun — a phantom (`Survived` with
// `testsCompleted: 0`) no longer sends the whole package back to the lottery:
// gate-mutate re-runs Stryker once, only on the phantoms' ranges, with
// `--disableBail`, and uses the retry's verdict per mutant.
// Run: node --test .claude/hooks/gate-mutate-phantom-retry.test.mjs
//
// Real Stryker never runs here: the temp repo carries its own fake (the
// gitignored `fake-stryker.mjs` of test-kit, replaced by one that tells the
// retry call — args with `--disableBail` — apart from the first one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS, mutationRepo, strykerEnv, mutantAt, wf, write, read, featureDoc, FIXTURE_WAIVER } from './test-kit.mjs';
import { legacyItem } from './heavy-kit.mjs';

const mutateLib = () => import(join(HOOKS, 'gate-mutate.mjs'));

// The fake Stryker. First call: FAKE_REPORTS[pkg] → mutation.json, exit
// FAKE_EXIT. Retry call (`--disableBail` in args): FAKE_RETRY_NOISE on stderr,
// FAKE_RETRY_MUTATE (path relative to the package) overwritten with garbage,
// FAKE_RETRY_RAW (verbatim) or FAKE_RETRY_REPORTS[pkg] → mutation.json,
// then FAKE_RETRY_SIGNAL (self-kill) or exit FAKE_RETRY_EXIT.
const RETRY_STRYKER = [
  "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
  'const args = process.argv.slice(2);',
  "const retry = args.includes('--disableBail');",
  'const env = process.env;',
  'if (env.FAKE_LOG) {',
  '  const call = { cwd: process.cwd(), args, tests: env.GATE_MUTATE_TESTS };',
  "  appendFileSync(env.FAKE_LOG, JSON.stringify(call) + '\\n');",
  '}',
  "const pkg = process.cwd().split('/').pop();",
  'const put = (text) => {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', text);",
  '};',
  'if (!retry) {',
  "  const reports = JSON.parse(env.FAKE_REPORTS || '{}');",
  '  if (reports[pkg]) put(JSON.stringify(reports[pkg]));',
  '  process.exit(Number(env.FAKE_EXIT || 0));',
  '}',
  "if (env.FAKE_RETRY_NOISE) process.stderr.write(env.FAKE_RETRY_NOISE + '\\n');",
  "if (env.FAKE_RETRY_MUTATE) writeFileSync(env.FAKE_RETRY_MUTATE, 'export const mutated = -1; // left behind\\n');",
  'if (env.FAKE_RETRY_RAW !== undefined) put(env.FAKE_RETRY_RAW);',
  'else {',
  "  const reports = JSON.parse(env.FAKE_RETRY_REPORTS || '{}');",
  '  if (reports[pkg]) put(JSON.stringify(reports[pkg]));',
  '}',
  'if (env.FAKE_RETRY_SIGNAL) process.kill(process.pid, env.FAKE_RETRY_SIGNAL);',
  'process.exit(Number(env.FAKE_RETRY_EXIT || 0));',
  '',
].join('\n');

const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const reports = (byPkg) => JSON.stringify(byPkg);
const at = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);
const cleanup = (root) => rmSync(root, { recursive: true, force: true });
const clone = (x) => JSON.parse(JSON.stringify(x));

// Text no error message may ever carry.
const GHOST_REPL = 'GHOST_REPLACEMENT_TEXT_42';
const NOISE = 'STRYKER_STDERR_SOURCE_LEAK_99';

// A phantom: `Survived` against which no test completed.
function ghost(line, { column = 7, id = null, mutatorName = 'ConditionalExpression', replacement = GHOST_REPL } = {}) {
  return {
    ...mutantAt(line, 'Survived', mutatorName, replacement),
    id: id ?? `ghost-${line}-${column}-${mutatorName}-${replacement}`,
    location: { start: { line, column }, end: { line, column: column + 4 } },
    testsCompleted: 0,
    coveredBy: ['t1', 't2', 't3'],
  };
}

// The same mutant (location, mutator, replacement) with another verdict, as
// the retry report shows it. `testsCompleted` omitted when `undefined`.
function verdict(m, status, testsCompleted, extra = {}) {
  const out = { ...clone(m), id: `retry-${m.id}`, status, ...extra };
  delete out.testsCompleted;
  if (testsCompleted !== undefined) out.testsCompleted = testsCompleted;
  return out;
}

function withTests(line, status, testsCompleted, id = null) {
  const m = { ...mutantAt(line, status), id: id ?? `${line}-${status}-${String(testsCompleted)}` };
  if (testsCompleted !== undefined) m.testsCompleted = testsCompleted;
  return m;
}

function run(root, script, args, env = {}) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root), ...env },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON output */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const mutate = (root, args, env) => run(root, 'gate-mutate.mjs', args, env);
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));

function calls(root) {
  const abs = join(root, 'fake.log');
  if (!existsSync(abs)) return [];
  return readFileSync(abs, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}
const clearCalls = (root) => writeFileSync(join(root, 'fake.log'), '');
const callsIn = (root, pkg) => calls(root).filter((c) => c.cwd.split('/').pop() === pkg);

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// A mutation repo whose fake Stryker is the retry-aware one above.
const retryRepo = (files) => mutationRepo({ 'fake-stryker.mjs': RETRY_STRYKER, ...files });

// start → specs → tests → implementation, with a doc that passes the checks.
// pipeline-exemplos-autonomia: the fixture only needs to reach a later stage,
// so the item is one from before flow 2 (no published and approved spec asked).
function toImplementation(root, docExtra = '') {
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  legacyItem(root);
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, featureDoc({ extra: `**Mutantes de spec:** não\n\n${docExtra}` }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture', '--no-spec-mutants', 'fixture']), 'stage implementation');
  return doc;
}

function openRoundWith(root, env = {}) {
  const pre = w(root, ['round', 'premutate'], env);
  assert.ok(pre.status === 0 || pre.status === 1, `round premutate: ${pre.stderr}${pre.stdout}`);
  const r = w(root, pre.status === 1 ? ['round', 'start', '--survivors', FIXTURE_WAIVER] : ['round', 'start']);
  return ok(r, 'round start');
}

function toRound1(root) {
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  const pre = w(root, ['round', 'premutate']);
  assert.ok(pre.status === 0 || pre.status === 1, `round premutate: ${pre.stderr}`);
  ok(w(root, pre.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation']), 'stage validation');
  return openRoundWith(root);
}

// A repo at `implementation` whose fix window holds lines 1–8 of server/src/a.ts.
const A_BASE = { 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': "it('a', () => {});\n" };
// pipeline-exemplos-autonomia AC-41: a survivor only fails the run in a file
// with a risk axis, so line 1 names `contaId` (axis `perms`).
const A_CHANGED = Array.from({ length: 8 }, (_, i) => `export const v${i + 1} = ${i + 1};${i === 0 ? ' // contaId' : ''}`).join('\n') + '\n';
function pendingRepo(docExtra = '') {
  const root = retryRepo(A_BASE);
  const doc = toImplementation(root, docExtra);
  write(root, 'server/src/a.ts', A_CHANGED);
  return { root, doc };
}
const fileReport = (mutants, file = 'src/a.ts') => ({ files: { [file]: { mutants } } });
const serverReport = (mutants) => reports({ server: fileReport(mutants) });
const serverErrors = (json) => (json?.errors ?? []).filter((e) => e?.pkg === 'server');
const retryOf = (json, pkg = 'server') => (json?.phantomRetry ?? []).find((e) => e?.pkg === pkg);
const count = (text, needle) => text.split(needle).length - 1;
const REPORT = 'server/reports/mutation/mutation.json';
const RETRY_REPORT = 'server/reports/mutation/mutation-phantom-retry.json';
const readJson = (root, rel) => JSON.parse(read(root, rel) ?? 'null');

function assertNowhere(json, pathLine, keys) {
  for (const key of keys) {
    assert.ok(!at(json?.[key]).includes(pathLine), `${pathLine} must not be in \`${key}\`: ${JSON.stringify(json?.[key])}`);
  }
}
const VERDICT_LISTS = ['survivors', 'unjustified', 'justified', 'arid', 'deferred'];
const assertNowhereButPhantoms = (json, pathLine) => assertNowhere(json, pathLine, VERDICT_LISTS);
const assertGone = (json, pathLine) => assertNowhere(json, pathLine, ['phantoms', ...VERDICT_LISTS]);

// ---------------------------------------------------------------------- AC-1

test('AC-1: a phantom in --pending triggers exactly one retry, same cwd and tests, args run --mutate <ranges> --disableBail', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 3)]),
  });
  const invoked = callsIn(root, 'server');
  assert.equal(invoked.length, 2, `two Stryker calls for server: ${JSON.stringify(invoked)}`);
  const [first, retry] = invoked;
  assert.ok(!first.args.includes('--disableBail'), `the first call keeps the bail: ${JSON.stringify(first.args)}`);
  assert.deepEqual(retry.args, ['run', '--mutate', 'src/a.ts:2:6-2:10', '--disableBail']);
  assert.equal(retry.cwd, first.cwd, 'same package cwd');
  assert.equal(retry.tests, first.tests, 'same GATE_MUTATE_TESTS');
  assert.ok(first.tests, 'GATE_MUTATE_TESTS is set on the first call');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  cleanup(root);
});

test('AC-1: a retry that returns the phantom again is not retried a second time (never a loop)', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([clone(g)]),
  });
  const invoked = callsIn(root, 'server');
  assert.equal(invoked.length, 2, `exactly one retry: ${JSON.stringify(invoked)}`);
  assert.equal(invoked.filter((c) => c.args.includes('--disableBail')).length, 1);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  cleanup(root);
});

test('AC-1: a package without phantom is called once, without --disableBail', () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([withTests(2, 'Killed', 2), withTests(3, 'Survived', 4)]),
    FAKE_RETRY_REPORTS: serverReport([withTests(3, 'Killed', 4)]),
  });
  const invoked = callsIn(root, 'server');
  assert.equal(invoked.length, 1, `one Stryker call: ${JSON.stringify(invoked)}`);
  assert.deepEqual(invoked[0].args.slice(0, 2), ['run', '--mutate']);
  assert.equal(invoked[0].args.length, 3, `args as today: ${JSON.stringify(invoked[0].args)}`);
  assert.ok(!invoked[0].args.includes('--disableBail'));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.unjustified), ['server/src/a.ts:3']);
  assert.deepEqual(res.json?.phantomRetry, [], 'no retry recorded for a package without phantom');
  cleanup(root);
});

test('AC-1: packages are independent — the retry of one never re-runs nor changes the verdict of another', () => {
  const root = retryRepo({
    ...A_BASE,
    'frontend/src/b.tsx': 'export const b = 1;\n',
    'frontend/src/b.test.tsx': "it('b', () => {});\n",
  });
  toImplementation(root);
  write(root, 'server/src/a.ts', A_CHANGED);
  // AC-41: `setInterval(` gives the frontend file a risk axis (`concurrency`), so its survivor is still unjustified.
  write(root, 'frontend/src/b.tsx', 'export const b = 1; // setInterval(\nexport const b2 = (n: number) => n > 2;\n');
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({
      server: fileReport([g]),
      frontend: fileReport([withTests(2, 'Survived', 3, 'front-real')], 'src/b.tsx'),
    }),
    // A retry report for frontend exists: it must never be read, frontend has no phantom.
    FAKE_RETRY_REPORTS: reports({
      server: fileReport([verdict(g, 'Killed', 2)]),
      frontend: fileReport([withTests(2, 'Killed', 3, 'front-real')], 'src/b.tsx'),
    }),
  });
  assert.equal(callsIn(root, 'server').length, 2, JSON.stringify(calls(root)));
  const front = callsIn(root, 'frontend');
  assert.equal(front.length, 1, `frontend is not re-run: ${JSON.stringify(front)}`);
  assert.ok(!front[0].args.includes('--disableBail'));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.unjustified), ['frontend/src/b.tsx:2']);
  assert.deepEqual((res.json?.phantomRetry ?? []).map((e) => e.pkg), ['server']);
  cleanup(root);
});

test('AC-1: a phantom in a round run (without --pending) is retried once too', () => {
  const root = retryRepo(A_BASE);
  toImplementation(root);
  toRound1(root);
  write(root, 'server/src/a.ts', A_CHANGED);
  // Its premutate holds a real survivor (waived). Its mutation.json is then
  // rewritten (AC-7.s: `report-mismatch`), so the round's own run neither
  // reuses nor carries it and calls Stryker on the whole server window again.
  openRoundWith(root, { FAKE_REPORTS: serverReport([withTests(3, 'Survived', 2)]) });
  assert.equal(state(root)?.gate?.round, 2);
  write(root, REPORT, JSON.stringify(fileReport([withTests(4, 'Killed', 1)])));
  clearCalls(root);
  const g = ghost(2);
  const res = mutate(root, [], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 3)]),
  });
  const invoked = callsIn(root, 'server');
  assert.equal(invoked.length, 2, `first run + one retry: ${JSON.stringify(invoked)}`);
  assert.deepEqual(invoked[1].args, ['run', '--mutate', 'src/a.ts:2:6-2:10', '--disableBail']);
  assert.equal(invoked[1].cwd, invoked[0].cwd);
  assert.equal(invoked[1].tests, invoked[0].tests);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(retryOf(res.json)?.killed?.length, 1, JSON.stringify(res.json?.phantomRetry));
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-2

function killedOnRetry(status) {
  const { root } = pendingRepo();
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g, withTests(3, 'Killed', 2)]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, status, 1)]),
  });
  assert.equal(res.status, 0, `a phantom ${status} on retry is dead: ${res.stdout}${res.stderr}`);
  assertGone(res.json, 'server/src/a.ts:2');
  assert.deepEqual(res.json?.phantoms, []);
  assert.deepEqual(serverErrors(res.json), [], JSON.stringify(res.json?.errors));
  cleanup(root);
}

test('AC-2: a phantom Killed on retry is gone from every list and from errors (exit 0)', () => killedOnRetry('Killed'));
test('AC-2: a phantom Timeout on retry is gone from every list and from errors (exit 0)', () => killedOnRetry('Timeout'));
test('AC-2: a phantom CompileError on retry is gone from every list and from errors (exit 0)', () => killedOnRetry('CompileError'));

// ---------------------------------------------------------------------- AC-3

function realOnRetry(status, testsCompleted) {
  const { root } = pendingRepo();
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, status, testsCompleted)]),
  });
  assert.equal(res.status, 1, `a ${status} on retry is a real, unjustified survivor: ${res.stdout}${res.stderr}`);
  assert.deepEqual(at(res.json?.survivors), ['server/src/a.ts:2']);
  assert.deepEqual(at(res.json?.unjustified), ['server/src/a.ts:2']);
  assert.deepEqual(res.json?.phantoms, []);
  assert.deepEqual(serverErrors(res.json), [], JSON.stringify(res.json?.errors));
  cleanup(root);
}

test('AC-3: a phantom Survived with testsCompleted ≥1 on retry is a real unjustified survivor (exit 1)', () => realOnRetry('Survived', 3));
test('AC-3: a phantom Survived without testsCompleted on retry is a real unjustified survivor (exit 1)', () =>
  realOnRetry('Survived', undefined));
test('AC-3: a phantom NoCoverage on retry is a real unjustified survivor (exit 1)', () => realOnRetry('NoCoverage', 0));
test('AC-3: a phantom Ignored on retry is a real unjustified survivor (exit 1)', () => realOnRetry('Ignored', 0));
test('AC-3: a phantom RuntimeError on retry is a real unjustified survivor (exit 1)', () => realOnRetry('RuntimeError', 0));

test('AC-3: a phantom that survives the retry and is listed under ## Mutantes equivalentes is justified (exit 0)', () => {
  const equivalents = [
    '## Mutantes equivalentes',
    '- `server/src/a.ts:2` — `v2` nunca é lido; trocar o valor não muda nada observável',
    '',
  ].join('\n');
  const { root } = pendingRepo(equivalents);
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Survived', 4)]),
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.justified), ['server/src/a.ts:2']);
  assert.deepEqual(res.json?.unjustified, []);
  assert.deepEqual(res.json?.phantoms, []);
  assert.deepEqual(serverErrors(res.json), []);
  cleanup(root);
});

test('AC-3: a phantom that survives the retry on an arid line (inside a logger call) is arid, not a phantom', () => {
  const service = [
    'export class S {', // 1
    '  constructor(private readonly logger: { debug: (m: object) => void }) {}', // 2
    '  run(a: number) {', // 3
    '    this.logger.debug({', // 4
    '      msg: "run",', // 5
    '      big: a > 10,', // 6
    '    });', // 7
    '    return a > 10;', // 8
    '  }', // 9
    '}', // 10
    '',
  ].join('\n');
  const root = retryRepo({ 'server/src/s.ts': 'export {};\n', 'server/src/s.spec.ts': "it('s', () => {});\n" });
  toImplementation(root);
  write(root, 'server/src/s.ts', service);
  const g = ghost(6, { mutatorName: 'EqualityOperator' });
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: fileReport([g], 'src/s.ts') }),
    FAKE_RETRY_REPORTS: reports({ server: fileReport([verdict(g, 'Survived', 2)], 'src/s.ts') }),
  });
  assert.deepEqual(at(res.json?.arid), ['server/src/s.ts:6'], res.stdout + res.stderr);
  assert.deepEqual(res.json?.phantoms, []);
  assert.deepEqual(res.json?.unjustified, []);
  assert.deepEqual(serverErrors(res.json), []);
  assert.notEqual(res.status, 2, 'no mechanical failure');
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-4

function assertPhantomReason(res, persistent, gone = []) {
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const errs = serverErrors(res.json);
  assert.equal(errs.length, 1, `one error entry for server: ${JSON.stringify(res.json?.errors)}`);
  const reason = errs[0].reason ?? '';
  assert.ok(reason.includes('testsCompleted 0'), reason);
  assert.ok(reason.includes('disableBail'), `the reader knows the retry already ran: ${reason}`);
  assert.ok(!reason.includes(GHOST_REPL), 'the reason never carries replacement text');
  for (const pl of new Set(persistent)) assert.equal(count(reason, pl), 1, `${pl} named exactly once: ${reason}`);
  for (const pl of gone) assert.equal(count(reason, pl), 0, `${pl} was resolved by the retry: ${reason}`);
  assert.deepEqual(at(res.json?.phantoms).sort(), [...persistent].sort());
  for (const pl of persistent) assertNowhereButPhantoms(res.json, pl);
}

test('AC-4: phantoms still Survived + testsCompleted 0 on retry exit 2, one error naming each path:line once and disableBail', () => {
  const { root } = pendingRepo();
  const ghosts = [ghost(3, { column: 1 }), ghost(3, { column: 9 }), ghost(5)];
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport(ghosts),
    FAKE_RETRY_REPORTS: serverReport(ghosts.map((g) => verdict(g, 'Survived', 0))),
  });
  assertPhantomReason(res, ['server/src/a.ts:3', 'server/src/a.ts:3', 'server/src/a.ts:5']);
  cleanup(root);
});

test('AC-4: a phantom without a correspondent in the retry report stays a phantom (exit 2)', () => {
  const { root } = pendingRepo();
  const g = ghost(4);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    // The retry ran, but nothing matches the phantom (another mutant only).
    FAKE_RETRY_REPORTS: serverReport([withTests(7, 'Killed', 2)]),
  });
  assertPhantomReason(res, ['server/src/a.ts:4']);
  cleanup(root);
});

test('AC-4: only the phantoms that persist are named; the ones the retry killed are not', () => {
  const { root } = pendingRepo();
  const dead = ghost(2);
  const stuck = ghost(6);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([dead, stuck]),
    FAKE_RETRY_REPORTS: serverReport([verdict(dead, 'Killed', 1), verdict(stuck, 'Survived', 0)]),
  });
  assertPhantomReason(res, ['server/src/a.ts:6'], ['server/src/a.ts:2']);
  assertGone(res.json, 'server/src/a.ts:2');
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-5

// The retry breaks; everything about the first run must be as it was.
function assertRetryFailed(root, res, firstReport, failure, phantoms = ['server/src/a.ts:2']) {
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const errs = serverErrors(res.json);
  assert.equal(errs.length, 1, `one error entry for server: ${JSON.stringify(res.json?.errors)}`);
  const reason = errs[0].reason ?? '';
  for (const pl of new Set(phantoms)) assert.ok(reason.includes(pl), `${pl} named: ${reason}`);
  assert.match(reason, failure);
  assert.ok(!reason.includes(GHOST_REPL), 'the reason never carries replacement text');
  assert.ok(!JSON.stringify(res.json ?? {}).includes(NOISE), 'Stryker stdout/stderr never reaches the JSON');
  assert.deepEqual(at(res.json?.phantoms).sort(), [...phantoms].sort());
  for (const pl of phantoms) assertNowhereButPhantoms(res.json, pl);
  assert.equal(read(root, 'server/src/a.ts'), A_CHANGED, 'the target file ends byte for byte as before');
  assert.deepEqual(readJson(root, REPORT), firstReport, 'mutation.json is the first run report again');
  assert.equal(existsSync(join(root, RETRY_REPORT)), false, 'no mutation-phantom-retry.json after a failed retry');
}

test('AC-5: a retry that exits non-zero fails mechanically as `stryker exited …`, the phantom kept', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const first = fileReport([g]);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 3)]),
    FAKE_RETRY_EXIT: '3',
    FAKE_RETRY_NOISE: NOISE,
  });
  assertRetryFailed(root, res, first, /stryker exited/);
  cleanup(root);
});

// A SIGKILL is read as "killed by memory, not failed" (exit 76, pipeline.md):
// no verdict JSON is printed, the run is to be repeated after wait-mem.
test('AC-5: a retry killed by SIGKILL exits 76 (killed by memory), the target file restored', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const first = fileReport([g]);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 3)]),
    FAKE_RETRY_SIGNAL: 'SIGKILL',
    FAKE_RETRY_NOISE: NOISE,
  });
  const out = res.stdout + res.stderr;
  assert.equal(res.status, 76, out);
  assert.match(res.stderr, /killed by memory/i);
  assert.equal(callsIn(root, 'server').filter((c) => c.args.includes('--disableBail')).length, 1, 'the retry ran once, never re-retried');
  assert.ok(!out.includes(NOISE), 'Stryker stdout/stderr never reaches the output');
  assert.ok(!out.includes(GHOST_REPL), 'the output never carries replacement text');
  assert.equal(read(root, 'server/src/a.ts'), A_CHANGED, 'the target file ends byte for byte as before');
  assert.equal(existsSync(join(root, RETRY_REPORT)), false, 'no mutation-phantom-retry.json after a killed retry');
  cleanup(root);
});

test('AC-5: a retry that writes no report fails as `no report at …` — the first report is not read as the retry', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const first = fileReport([g]);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_REPORTS: '{}',
    FAKE_RETRY_NOISE: NOISE,
  });
  assertRetryFailed(root, res, first, /no report at/);
  cleanup(root);
});

test('AC-5: a retry that writes an unreadable report fails as `unreadable report: …`', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const first = fileReport([g]);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_RAW: `{ "files": ${NOISE} not json`,
    FAKE_RETRY_NOISE: NOISE,
  });
  assertRetryFailed(root, res, first, /unreadable report: /);
  cleanup(root);
});

test('AC-5: a retry that leaves mutated source behind (column range) is restored and fails, even with a killing report', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const first = fileReport([g]);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 3)]),
    FAKE_RETRY_MUTATE: 'src/a.ts',
    FAKE_RETRY_NOISE: NOISE,
  });
  const retry = callsIn(root, 'server').find((c) => c.args.includes('--disableBail'));
  assert.ok(retry, 'the retry ran');
  assert.ok(retry.args.includes('src/a.ts:2:6-2:10'), `the retry mutated a column range: ${JSON.stringify(retry.args)}`);
  assertRetryFailed(root, res, first, /stryker left mutated source behind/);
  cleanup(root);
});

test('AC-5: a failed retry names every phantom path:line of the package in its one error', () => {
  const { root } = pendingRepo();
  const ghosts = [ghost(2), ghost(5, { column: 1 }), ghost(5, { column: 9 })];
  const first = fileReport(ghosts);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_REPORTS: serverReport(ghosts.map((g) => verdict(g, 'Killed', 1))),
    FAKE_RETRY_EXIT: '1',
  });
  assertRetryFailed(root, res, first, /stryker exited/, ['server/src/a.ts:2', 'server/src/a.ts:5', 'server/src/a.ts:5']);
  const reason = serverErrors(res.json)[0]?.reason ?? '';
  assert.equal(count(reason, 'server/src/a.ts:5'), 1, `a.ts:5 named once: ${reason}`);
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-6

test('AC-6: retry mutants without a phantom correspondent (nested or outside the range) never become survivors', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const nested = { ...withTests(2, 'Survived', 5, 'nested'), location: { start: { line: 2, column: 8 }, end: { line: 2, column: 9 } } };
  const outside = withTests(7, 'Survived', 5, 'outside');
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g, withTests(4, 'Killed', 2)]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 2), nested, outside]),
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json?.survivors, []);
  assert.deepEqual(res.json?.unjustified, []);
  assert.deepEqual(res.json?.phantoms, []);
  cleanup(root);
});

test('AC-6: a retry mutant identical to a first-run Killed (non-phantom) mutant does not change its verdict', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const killed = withTests(3, 'Killed', 2, 'first-killed');
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g, killed]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 2), verdict(killed, 'Survived', 4)]),
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json?.survivors, []);
  assert.deepEqual(res.json?.unjustified, []);
  cleanup(root);
});

test('AC-6: two phantoms at the same location with different replacement each get their own verdict (range passed once)', () => {
  const { root } = pendingRepo();
  const a = ghost(2, { replacement: 'false' });
  const b = ghost(2, { replacement: 'true' });
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([a, b]),
    FAKE_RETRY_REPORTS: serverReport([verdict(a, 'Killed', 2), verdict(b, 'Survived', 2)]),
  });
  const retry = callsIn(root, 'server').find((c) => c.args.includes('--disableBail'));
  assert.deepEqual(retry?.args, ['run', '--mutate', 'src/a.ts:2:6-2:10', '--disableBail']);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(
    (res.json?.unjustified ?? []).map((s) => `${s.path}:${s.line}:${s.replacement}`),
    ['server/src/a.ts:2:true']
  );
  assert.equal((res.json?.survivors ?? []).length, 1, JSON.stringify(res.json?.survivors));
  assert.deepEqual(res.json?.phantoms, []);
  cleanup(root);
});

test('AC-6: two phantoms at the same location with different mutatorName each get their own verdict', () => {
  const { root } = pendingRepo();
  const a = ghost(2, { mutatorName: 'ConditionalExpression', replacement: 'true' });
  const b = ghost(2, { mutatorName: 'BooleanLiteral', replacement: 'true' });
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([a, b]),
    FAKE_RETRY_REPORTS: serverReport([verdict(a, 'Survived', 0), verdict(b, 'Killed', 3)]),
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.deepEqual(
    (res.json?.phantoms ?? []).map((s) => `${s.path}:${s.line}:${s.mutator}`),
    ['server/src/a.ts:2:ConditionalExpression']
  );
  assert.deepEqual(res.json?.survivors, []);
  cleanup(root);
});

test('AC-6: a retry mutant at another column is not the correspondent — the phantom stays (exit 2)', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const shifted = verdict(g, 'Killed', 3, { location: { start: { line: 2, column: 8 }, end: { line: 2, column: 11 } } });
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([shifted]),
  });
  assert.equal(callsIn(root, 'server').length, 2, 'the retry ran');
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.ok((serverErrors(res.json)[0]?.reason ?? '').includes('disableBail'), JSON.stringify(res.json?.errors));
  assert.deepEqual(at(res.json?.phantoms), ['server/src/a.ts:2']);
  cleanup(root);
});

test('AC-6: a retry report keyed by the absolute file path still matches the phantom (file relativized by pkgDir)', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: reports({ server: fileReport([verdict(g, 'Killed', 2)], join(root, 'server', 'src', 'a.ts')) }),
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json?.phantoms, []);
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-7

test('AC-7: without a retry the JSON has phantomRetry [] and a stale mutation-phantom-retry.json is removed', () => {
  const { root } = pendingRepo();
  write(root, RETRY_REPORT, JSON.stringify(fileReport([ghost(2)])));
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([withTests(2, 'Killed', 1)]) });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(Array.isArray(res.json?.phantomRetry), `phantomRetry key: ${res.stdout}`);
  assert.deepEqual(res.json.phantomRetry, []);
  assert.equal(existsSync(join(root, RETRY_REPORT)), false, 'no retry file of an earlier run');
  cleanup(root);
});

test('AC-7: a retry adds one { pkg, mutate, killed, survived, phantoms } entry, no error key', () => {
  const { root } = pendingRepo();
  const killed = ghost(2);
  const s1 = ghost(3, { column: 1 });
  const s2 = ghost(3, { column: 9 });
  const stuck = ghost(5);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([killed, s1, s2, stuck]),
    FAKE_RETRY_REPORTS: serverReport([
      verdict(killed, 'Timeout', 1),
      verdict(s1, 'Survived', 2),
      verdict(s2, 'NoCoverage', 0),
      verdict(stuck, 'Survived', 0),
    ]),
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const list = res.json?.phantomRetry;
  assert.ok(Array.isArray(list) && list.length === 1, `one entry: ${JSON.stringify(list)}`);
  const entry = list[0];
  assert.deepEqual(Object.keys(entry).sort(), ['killed', 'mutate', 'phantoms', 'pkg', 'survived']);
  assert.equal(entry.pkg, 'server');
  assert.deepEqual(entry.mutate, ['src/a.ts:2:6-2:10', 'src/a.ts:3:0-3:4', 'src/a.ts:3:8-3:12', 'src/a.ts:5:6-5:10']);
  assert.deepEqual(entry.killed, ['server/src/a.ts:2']);
  assert.deepEqual([...entry.survived].sort(), ['server/src/a.ts:3', 'server/src/a.ts:3']);
  assert.deepEqual(entry.phantoms, ['server/src/a.ts:5']);
  cleanup(root);
});

test('AC-7: a retry that produced a readable report leaves the merged mutation.json and the raw mutation-phantom-retry.json', () => {
  const { root } = pendingRepo();
  const dead = ghost(2);
  const stuck = ghost(5);
  const real = withTests(6, 'Killed', 4, 'plain-killed');
  const first = fileReport([dead, stuck, real]);
  const retry = fileReport([verdict(dead, 'Killed', 3), verdict(stuck, 'Survived', 0), withTests(7, 'Survived', 9, 'extra')]);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({ server: first }),
    FAKE_RETRY_REPORTS: reports({ server: retry }),
  });
  assert.equal(res.status, 2, 'a phantom remains: ' + res.stdout + res.stderr);
  const merged = clone(first);
  merged.files['src/a.ts'].mutants[0].status = 'Killed';
  merged.files['src/a.ts'].mutants[0].testsCompleted = 3;
  assert.deepEqual(readJson(root, REPORT), merged, 'mutation.json is the merged report');
  assert.deepEqual(readJson(root, RETRY_REPORT), retry, 'the raw retry report sits beside it');
  cleanup(root);
});

test('AC-7: a failed retry entry carries every phantom in `phantoms` and `error` with the failure text of the reason', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 3)]),
    FAKE_RETRY_EXIT: '3',
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const entry = retryOf(res.json);
  assert.ok(entry, `phantomRetry entry: ${JSON.stringify(res.json?.phantomRetry)}`);
  assert.deepEqual(entry.killed, []);
  assert.deepEqual(entry.survived, []);
  assert.deepEqual(entry.phantoms, ['server/src/a.ts:2']);
  assert.equal(typeof entry.error, 'string');
  assert.match(entry.error, /stryker exited/);
  assert.ok((serverErrors(res.json)[0]?.reason ?? '').includes(entry.error), JSON.stringify(res.json?.errors));
  cleanup(root);
});

test('AC-7: entries follow the package order, one per package that re-ran', () => {
  const root = retryRepo({
    ...A_BASE,
    'socket/src/c.ts': 'export const c = 1;\n',
    'socket/src/c.spec.ts': "it('c', () => {});\n",
    'frontend/src/b.tsx': 'export const b = 1;\n',
    'frontend/src/b.test.tsx': "it('b', () => {});\n",
  });
  toImplementation(root);
  write(root, 'server/src/a.ts', A_CHANGED);
  write(root, 'socket/src/c.ts', 'export const c = 1;\nexport const c2 = (n: number) => n > 2;\n');
  write(root, 'frontend/src/b.tsx', 'export const b = 1;\nexport const b2 = (n: number) => n > 2;\n');
  const gs = ghost(2);
  const gf = ghost(2, { id: 'front-ghost' });
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: reports({
      server: fileReport([gs]),
      socket: fileReport([withTests(2, 'Killed', 1)], 'src/c.ts'),
      frontend: fileReport([gf], 'src/b.tsx'),
    }),
    FAKE_RETRY_REPORTS: reports({
      server: fileReport([verdict(gs, 'Killed', 1)]),
      frontend: fileReport([verdict(gf, 'Killed', 1)], 'src/b.tsx'),
    }),
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  // The package order gate-mutate itself reports; socket had no phantom.
  const order = Object.keys(res.json?.packages ?? {}).filter((p) => p !== 'socket');
  assert.deepEqual([...order].sort(), ['frontend', 'server']);
  assert.deepEqual((res.json?.phantomRetry ?? []).map((e) => e.pkg), order);
  assert.deepEqual((res.json?.phantomRetry ?? []).map((e) => e.killed), order.map((p) => [p === 'server' ? 'server/src/a.ts:2' : 'frontend/src/b.tsx:2']));
  cleanup(root);
});

test('AC-7: the result recorded by `round premutate` carries phantomRetry', () => {
  const { root } = pendingRepo();
  const g = ghost(2);
  const pre = w(root, ['round', 'premutate'], {
    FAKE_REPORTS: serverReport([g]),
    FAKE_RETRY_REPORTS: serverReport([verdict(g, 'Killed', 2)]),
  });
  assert.equal(pre.status, 0, pre.stdout + pre.stderr);
  const result = state(root)?.gate?.premutate?.result;
  assert.ok(Array.isArray(result?.phantomRetry), `premutate result: ${JSON.stringify(result)}`);
  assert.deepEqual(result.phantomRetry.map((e) => [e.pkg, e.killed]), [['server', ['server/src/a.ts:2']]]);
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-8

async function lib() {
  const mod = await mutateLib();
  assert.equal(typeof mod.phantomRanges, 'function', 'gate-mutate.mjs exports phantomRanges');
  assert.equal(typeof mod.mergePhantomRetry, 'function', 'gate-mutate.mjs exports mergePhantomRetry');
  return mod;
}
const PKG = '/abs/repo/server';
const loc = (sl, sc, el, ec) => {
  const start = { line: sl };
  if (sc !== undefined) start.column = sc;
  if (el === undefined) return { start };
  const end = { line: el };
  if (ec !== undefined) end.column = ec;
  return { start, end };
};
const at8 = (location, extra = {}) => ({ ...ghost(1), ...extra, location });

test('AC-8: phantomRanges turns 1-based report columns into 0-based --mutate ranges, relative to the package', async () => {
  const { phantomRanges } = await lib();
  const report = {
    files: {
      [`${PKG}/src/a.ts`]: { mutants: [ghost(2)] },
      'src/b.ts': { mutants: [at8(loc(2, 20, 6, 4))] },
    },
  };
  assert.deepEqual(phantomRanges(report, PKG), ['src/a.ts:2:6-2:10', 'src/b.ts:2:19-6:3']);
});

test('AC-8: phantomRanges covers a multi-line BlockStatement phantom with its full column range', async () => {
  const { phantomRanges } = await lib();
  const block = at8(loc(3, 22, 9, 2), { mutatorName: 'BlockStatement', replacement: '{}' });
  assert.deepEqual(phantomRanges({ files: { 'src/a.ts': { mutants: [block] } } }, PKG), ['src/a.ts:3:21-9:1']);
});

test('AC-8: phantomRanges is sorted and without repetition', async () => {
  const { phantomRanges } = await lib();
  const report = {
    files: {
      'src/z.ts': { mutants: [ghost(4)] },
      'src/a.ts': { mutants: [ghost(5), ghost(2, { replacement: 'x' }), ghost(2, { replacement: 'y' }), ghost(2, { mutatorName: 'M' })] },
    },
  };
  assert.deepEqual(phantomRanges(report, PKG), ['src/a.ts:2:6-2:10', 'src/a.ts:5:6-5:10', 'src/z.ts:4:6-4:10']);
});

test('AC-8: phantomRanges falls back to the line form without end', async () => {
  const { phantomRanges } = await lib();
  assert.deepEqual(phantomRanges({ files: { 'src/a.ts': { mutants: [at8(loc(4, 3))] } } }, PKG), ['src/a.ts:4-4']);
});

test('AC-8: phantomRanges falls back to the line form with an absent end column', async () => {
  const { phantomRanges } = await lib();
  assert.deepEqual(phantomRanges({ files: { 'src/a.ts': { mutants: [at8(loc(4, 3, 7))] } } }, PKG), ['src/a.ts:4-7']);
});

test('AC-8: phantomRanges falls back to the line form with an absent start column', async () => {
  const { phantomRanges } = await lib();
  assert.deepEqual(phantomRanges({ files: { 'src/a.ts': { mutants: [at8(loc(4, undefined, 7, 3))] } } }, PKG), ['src/a.ts:4-7']);
});

test('AC-8: phantomRanges falls back to the line form with a column < 1', async () => {
  const { phantomRanges } = await lib();
  const report = {
    files: {
      'src/a.ts': { mutants: [at8(loc(4, 0, 7, 3))] },
      'src/b.ts': { mutants: [at8(loc(5, 2, 6, 0))] },
    },
  };
  assert.deepEqual(phantomRanges(report, PKG), ['src/a.ts:4-7', 'src/b.ts:5-6']);
});

test('AC-8: phantomRanges skips files outside the package (.. or absolute elsewhere)', async () => {
  const { phantomRanges } = await lib();
  const report = {
    files: {
      '../frontend/src/x.tsx': { mutants: [ghost(2)] },
      '/elsewhere/y.ts': { mutants: [ghost(3)] },
      'src/a.ts': { mutants: [ghost(4)] },
    },
  };
  assert.deepEqual(phantomRanges(report, PKG), ['src/a.ts:4:6-4:10']);
});

test('AC-8: phantomRanges ignores non-phantoms and returns [] for an empty report, no files or no phantom', async () => {
  const { phantomRanges } = await lib();
  assert.deepEqual(phantomRanges({}, PKG), []);
  assert.deepEqual(phantomRanges({ files: {} }, PKG), []);
  const none = {
    files: {
      'src/a.ts': {
        mutants: [withTests(2, 'Survived', 1), withTests(3, 'Survived', undefined), withTests(4, 'NoCoverage', 0), withTests(5, 'Killed', 0)],
      },
    },
  };
  assert.deepEqual(phantomRanges(none, PKG), []);
});

test('AC-8: mergePhantomRetry swaps status/testsCompleted of each phantom for its correspondent and leaves the rest', async () => {
  const { mergePhantomRetry } = await lib();
  const dead = ghost(2);
  const real = ghost(3);
  const stuck = ghost(5);
  const plain = withTests(6, 'Killed', 2, 'plain');
  const first = { files: { 'src/a.ts': { mutants: [dead, real, stuck, plain] } } };
  const retry = {
    files: {
      [`${PKG}/src/a.ts`]: {
        mutants: [verdict(dead, 'Killed', 4), verdict(real, 'Survived', 2), verdict(stuck, 'Survived', 0), verdict(plain, 'Survived', 7)],
      },
    },
  };
  const expected = clone(first);
  Object.assign(expected.files['src/a.ts'].mutants[0], { status: 'Killed', testsCompleted: 4 });
  Object.assign(expected.files['src/a.ts'].mutants[1], { status: 'Survived', testsCompleted: 2 });
  assert.deepEqual(mergePhantomRetry(first, retry, PKG), expected);
});

test('AC-8: mergePhantomRetry is pure — neither input is altered', async () => {
  const { mergePhantomRetry } = await lib();
  const g = ghost(2);
  const first = { files: { 'src/a.ts': { mutants: [g] } } };
  const retry = { files: { 'src/a.ts': { mutants: [verdict(g, 'Killed', 4)] } } };
  const firstBefore = clone(first);
  const retryBefore = clone(retry);
  const merged = mergePhantomRetry(first, retry, PKG);
  assert.equal(merged.files['src/a.ts'].mutants[0].status, 'Killed');
  assert.deepEqual(first, firstBefore);
  assert.deepEqual(retry, retryBefore);
});

test('AC-8: mergePhantomRetry returns a copy equal to first without phantom in first', async () => {
  const { mergePhantomRetry } = await lib();
  const k = withTests(2, 'Killed', 1, 'k');
  const first = { files: { 'src/a.ts': { mutants: [k, withTests(3, 'Survived', 2)] } } };
  const retry = { files: { 'src/a.ts': { mutants: [verdict(k, 'Survived', 0)] } } };
  const merged = mergePhantomRetry(first, retry, PKG);
  assert.deepEqual(merged, first);
  assert.notEqual(merged, first, 'a copy, not the same object');
});

test('AC-8: mergePhantomRetry returns a copy equal to first when retry has no files', async () => {
  const { mergePhantomRetry } = await lib();
  const first = { files: { 'src/a.ts': { mutants: [ghost(2)] } } };
  const merged = mergePhantomRetry(first, {}, PKG);
  assert.deepEqual(merged, first);
  assert.notEqual(merged, first, 'a copy, not the same object');
});

test('AC-8: mergePhantomRetry (AC-6 rule) matches on start/end line and column, mutatorName and replacement', async () => {
  const { mergePhantomRetry } = await lib();
  const g = ghost(2); // start 2:7, end 2:11
  const first = { files: { 'src/a.ts': { mutants: [g] } } };
  const misses = [
    verdict(g, 'Killed', 1, { location: { start: { line: 2, column: 8 }, end: { line: 2, column: 11 } } }),
    verdict(g, 'Killed', 1, { location: { start: { line: 2, column: 7 }, end: { line: 2, column: 12 } } }),
    verdict(g, 'Killed', 1, { location: { start: { line: 2, column: 7 }, end: { line: 3, column: 11 } } }),
    verdict(g, 'Killed', 1, { location: { start: { line: 1, column: 7 }, end: { line: 2, column: 11 } } }),
    verdict(g, 'Killed', 1, { mutatorName: 'OtherMutator' }),
    verdict(g, 'Killed', 1, { replacement: 'other' }),
  ];
  for (const miss of misses) {
    const merged = mergePhantomRetry(first, { files: { 'src/a.ts': { mutants: [miss] } } }, PKG);
    assert.deepEqual(merged, first, `not a correspondent: ${JSON.stringify(miss)}`);
  }
  const hit = mergePhantomRetry(first, { files: { 'src/a.ts': { mutants: [...misses, verdict(g, 'Killed', 1)] } } }, PKG);
  assert.equal(hit.files['src/a.ts'].mutants[0].status, 'Killed');
});

test('AC-8: mergePhantomRetry gives two phantoms of the same range each its own correspondent verdict', async () => {
  const { mergePhantomRetry } = await lib();
  const a = ghost(2, { replacement: 'false' });
  const b = ghost(2, { replacement: 'true' });
  const first = { files: { 'src/a.ts': { mutants: [a, b] } } };
  const retry = { files: { 'src/a.ts': { mutants: [verdict(b, 'Survived', 3), verdict(a, 'Killed', 2)] } } };
  const merged = mergePhantomRetry(first, retry, PKG);
  const [ma, mb] = merged.files['src/a.ts'].mutants;
  assert.deepEqual([ma.replacement, ma.status, ma.testsCompleted], ['false', 'Killed', 2]);
  assert.deepEqual([mb.replacement, mb.status, mb.testsCompleted], ['true', 'Survived', 3]);
});
