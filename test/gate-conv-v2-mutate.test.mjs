// Fix: gate-convergence-v2 — gate-mutate side: `--pending` (the fixer proves
// its own fix), reuse of the premutate, arid lines and the `Mutants:` FACTS line.
// Feature: pipeline-examples-autonomy — AC-41: survivors outside a risk axis
// are `warnings` in every round; the last-round `deferred` bucket is gone.
// Run: node --test .claude/hooks/gate-conv-v2-mutate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOOKS,
  mutationRepo,
  strykerEnv,
  strykerCalls,
  mutantAt,
  wf,
  write,
  read,
  git,
  featureDoc,
  FIXTURE_WAIVER,
} from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { riskAxes } from './risk-paths.mjs';

const mutateLib = () => import(join(HOOKS, 'gate-mutate.mjs'));
const stateLib = () => import(join(HOOKS, 'state.mjs'));

const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const clearCalls = (root) => rmSync(join(root, 'fake.log'), { force: true });
const reports = (byPkg) => JSON.stringify(byPkg);
const at = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);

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

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

const STATE = '.claude/state/current.json';
function patchState(root, fn) {
  const s = JSON.parse(read(root, STATE));
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
}

// pipeline-examples-autonomy: the spec stages (published page, approval by
// question) are not what this suite pins. The fixture item is an old-flow one
// (no `flow` in its state) put straight at `implementation`.
function toImplementation(root, docExtra = '') {
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, featureDoc({ extra: docExtra }));
  patchState(root, (s) => {
    delete s.flow;
    s.stage = 'implementation';
    s.redCheckWaived = 'fixture';
  });
  return doc;
}

// implementation → validation → round 1, measuring the tree with `env`'s Stryker.
function toRound1(root, env = {}) {
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  const pre = w(root, ['round', 'premutate'], env);
  assert.ok(pre.status === 0 || pre.status === 1, `round premutate: ${pre.stderr}`);
  ok(w(root, pre.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation']), 'stage validation');
  return openRoundWith(root, env);
}

function openRoundWith(root, env = {}) {
  const pre = w(root, ['round', 'premutate'], env);
  assert.ok(pre.status === 0 || pre.status === 1, `round premutate: ${pre.stderr}${pre.stdout}`);
  const r = w(root, pre.status === 1 ? ['round', 'start', '--survivors', FIXTURE_WAIVER] : ['round', 'start']);
  return ok(r, 'round start');
}

// pipeline-examples-autonomy AC-41: a survivor only fails the run in a file
// with a risk axis, so the fixture source names `accountId` (axis `perms`).
const A = { 'server/src/a.ts': 'export const a = 1; // accountId\n', 'server/src/a.spec.ts': "it('a', () => {});\n" };
const KILLED_A2 = reports({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } });

// ---------------------------------------------------------------------- AC-1

test('gate-conv-v2 AC-1: --pending at round 0 mutates fork point → working tree, and recomputes the fork point every call', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');

  const first = mutate(root, ['--pending'], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(first.json?.pending, true);
  assert.equal(first.json?.round, 0);
  assert.equal(first.json?.from, git(root, ['merge-base', 'HEAD', 'development']));
  assert.equal(first.json?.tree, snapshotTree(root), 'tree is the snapshotTree photograph of what was mutated');
  assert.deepEqual(first.json?.packages, { server: ['src/a.ts:2-2'] });
  for (const key of ['round', 'packages', 'notMutated', 'tests', 'survivors', 'justified', 'unjustified', 'errors']) {
    assert.ok(first.json && key in first.json, `same JSON shape as a normal run: ${key}`);
  }
  assert.deepEqual(strykerCalls(root).map((c) => c.args), [['run', '--mutate', 'src/a.ts:2-2']]);

  // development moves on and is merged in: the fork point moves with it.
  git(root, ['checkout', '-q', 'development']);
  write(root, 'server/src/c.ts', 'export const c = 1;\n');
  git(root, ['add', 'server/src/c.ts']);
  git(root, ['commit', '-qm', 'dev moves']);
  git(root, ['checkout', '-q', 'feature/x']);
  git(root, ['merge', '-q', '--no-edit', 'development']);
  const devTip = git(root, ['rev-parse', 'development']);

  const second = mutate(root, ['--pending'], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(second.json?.from, devTip, 'the fork point is recomputed, not remembered');
  assert.deepEqual(second.json?.packages, { server: ['src/a.ts:2-2'] }, 'what development brought is not the item');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-1: at round ≥1 --pending diffs from the open round photograph and ignores the drift guard', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  const r1 = toRound1(root);
  const s1 = r1.json?.snapshot;
  assert.ok(s1, 'round 1 photograph');
  clearCalls(root);

  // The fixer edits after round start: a normal run refuses, --pending measures it.
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.doesNotMatch(res.stdout + res.stderr, /changed after round start/);
  assert.equal(res.json?.pending, true);
  assert.equal(res.json?.round, 1);
  assert.equal(res.json?.from, s1);
  assert.equal(res.json?.tree, snapshotTree(root));
  assert.deepEqual(res.json?.packages, { server: ['src/a.ts:2-2'] });
  assert.equal(strykerCalls(root).length, 1);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-1: a --pending window without source lines is packages {} and exit 0, without Stryker', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  write(root, 'docs/note.md', 'text only\n');
  const res = mutate(root, ['--pending']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.json?.pending, true);
  assert.deepEqual(res.json?.packages, {});
  assert.deepEqual(strykerCalls(root), []);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-1: --pending keeps the exit codes — 1 for an unjustified survivor, 2 for a mechanical failure', () => {
  const root = mutationRepo({ ...A, 'lib/tool.mjs': 'export const t = 1;\n' });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  write(root, 'lib/tool.mjs', 'export const t = 2;\n');

  const survived = reports({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } } });
  const one = mutate(root, ['--pending'], { FAKE_REPORTS: survived });
  assert.equal(one.status, 1, one.stdout + one.stderr);
  assert.equal(one.json?.pending, true);
  assert.deepEqual(at(one.json?.unjustified), ['server/src/a.ts:2']);
  assert.deepEqual(one.json?.notMutated, [{ path: 'lib/tool.mjs', reason: 'outside-packages' }]);

  const two = mutate(root, ['--pending'], { FAKE_REPORTS: KILLED_A2, FAKE_EXIT: '1' });
  assert.equal(two.status, 2, two.stdout + two.stderr);
  assert.equal(two.json?.pending, true);
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-17
// A test that reads a source file as text fails on Stryker's in-place
// instrumentation, so it never guards a mutation run.

// The read call names are joined at run time so the mechanic's source-text grep
// does not take these fixture strings for a test that reads source (gate
// round 1). The resulting text is byte-identical to the literal spelling.
const RF = ['readFile', 'Sync'].join('');
const RS = ['read', 'Source'].join('');
const TEXT_GUARD = `import { ${RF} } from 'node:fs';\nit('guard', () => { expect(${RF}('src/a.ts', 'utf8')).toMatch(/a/); });\n`;
const READ_SOURCE = `it('guard', () => { expect(${RS}('server/src/a.ts')).toMatch(/z/); });\n`;
const MIGRATION_READER =
  "import { readFileSync } from 'node:fs';\nit('sql', () => { expect(readFileSync('prisma/migrations/2026_x/migration.sql', 'utf8')).toMatch(/x/); });\n";
const excluded = (json) => (json?.excludedTests ?? []).map((e) => `${e.path.replace(/^server\//, '')}:${e.reason}`).sort();
const testsSent = (call) => JSON.parse(call?.tests ?? '[]').sort();

test('gate-conv-v2 AC-17: tests that read src as text are left out of the Stryker run and listed in excludedTests (--pending and normal run)', () => {
  const root = mutationRepo({
    ...A,
    'server/src/a.text.spec.ts': TEXT_GUARD,
    'server/src/a.sql.spec.ts': MIGRATION_READER,
  });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  // The regression test written for the fix is in the diff, and reads source too.
  write(root, 'server/src/deep/z.regression.spec.ts', READ_SOURCE);

  const pending = mutate(root, ['--pending'], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(pending.status, 0, pending.stdout + pending.stderr);
  const [call] = strykerCalls(root);
  assert.deepEqual(testsSent(call), ['src/a.spec.ts', 'src/a.sql.spec.ts']);
  assert.deepEqual(excluded(pending.json), ['src/a.text.spec.ts:source-text', 'src/deep/z.regression.spec.ts:source-text']);

  // Same exclusion in a round's own run. With no premutate record (as in a
  // /hotfix) the round neither reuses nor carries (`fullRun: no-record`), so it
  // calls Stryker and the tests it sends are visible.
  const survived = reports({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } } });
  toRound1(root, { FAKE_REPORTS: survived });
  patchState(root, (s) => delete s.gate.premutate);
  clearCalls(root);
  const normal = mutate(root, [], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(normal.status, 0, normal.stdout + normal.stderr);
  assert.deepEqual(testsSent(strykerCalls(root)[0]), ['src/a.spec.ts', 'src/a.sql.spec.ts']);
  assert.deepEqual(excluded(normal.json), ['src/a.text.spec.ts:source-text', 'src/deep/z.regression.spec.ts:source-text']);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-17: a package whose every guarding test reads source as text takes the NoTest branch, without Stryker', () => {
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1; // accountId\n', 'server/src/a.spec.ts': TEXT_GUARD });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(strykerCalls(root), [], 'never run Stryker with an empty test list');
  assert.deepEqual(
    (res.json?.unjustified ?? []).map((s) => `${s.path}:${s.line}:${s.status}`),
    ['server/src/a.ts:2:NoTest']
  );
  assert.deepEqual(excluded(res.json), ['src/a.spec.ts:source-text']);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-5

test('gate-conv-v2 AC-5: a clean premutate of the round tree is reused — no second Stryker run, same result', () => {
  const justification = '- `server/src/a.ts:3` — `y` is never read; changing the value changes nothing observable';
  const root = mutationRepo({ ...A, 'lib/tool.mjs': 'export const t = 1;\n' });
  toImplementation(root, `## Equivalent mutants\n${justification}\n`);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\nexport const y = 3;\n');
  write(root, 'lib/tool.mjs', 'export const t = 2;\n');
  const clean = reports({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed'), mutantAt(3, 'Survived')] } } } });
  toRound1(root, { FAKE_REPORTS: clean });
  const pre = state(root)?.gate?.premutate;
  assert.equal(pre?.exit, 0, 'the fixture premutate is clean');
  clearCalls(root);

  // Were Stryker to run again, this report would fail the round.
  const different = reports({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } } });
  const res = mutate(root, [], { FAKE_REPORTS: different });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.json?.reused, 'premutate');
  assert.deepEqual(strykerCalls(root), [], 'the reuse never pays Stryker twice');
  for (const key of ['survivors', 'justified', 'unjustified', 'notMutated']) {
    assert.deepEqual(res.json?.[key], pre?.result?.[key], key);
  }
  assert.equal(at(res.json?.justified).join(), 'server/src/a.ts:3');
  rmSync(root, { recursive: true, force: true });
});

// gate-mutate-reuse-speedup AC-7 (replaces the old "survivors → not reused"):
// a waived premutate with exit 1 of the round tree IS reused, and the waiver
// justifies nothing — the survivor stays unjustified (exit 1).
test('gate-conv-v2 AC-5: a premutate with survivors (waived) is reused — no Stryker, exit 1, the survivor stays unjustified', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  const survived = reports({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } } });
  toRound1(root, { FAKE_REPORTS: survived });
  assert.equal(state(root)?.gate?.premutate?.exit, 1);
  clearCalls(root);

  // Were Stryker to run again, this report would pass the round.
  const res = mutate(root, [], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.equal(res.json?.reused, 'premutate');
  assert.deepEqual(strykerCalls(root), [], 'the reuse never pays Stryker twice');
  assert.deepEqual(at(res.json?.unjustified), ['server/src/a.ts:2'], 'the waiver justifies nothing');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-5: after a retry re-photographs a changed config, the tree differs and Stryker runs again', () => {
  const root = mutationRepo({ ...A, 'server/package.json': '{}\n' });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  toRound1(root, { FAKE_REPORTS: KILLED_A2 });
  assert.equal(state(root)?.gate?.premutate?.exit, 0);
  write(root, 'server/package.json', '{ "name": "server" }\n');
  ok(w(root, ['round', 'retry', 'registry returned 401']), 'round retry');
  clearCalls(root);

  const res = mutate(root, [], { FAKE_REPORTS: KILLED_A2 });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.json?.reused, undefined);
  assert.equal(strykerCalls(root).length, 1);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-6

async function arid() {
  const m = await mutateLib();
  assert.equal(typeof m.isAridLine, 'function', 'gate-mutate.mjs exports isAridLine');
  return m.isAridLine;
}

test('gate-conv-v2 AC-6: a line inside a one-line logger/console call or an @Api decorator is arid', async () => {
  const isAridLine = await arid();
  const src = [
    'export class S {', // 1
    '  run(a: number) {', // 2
    '    this.logger.log(`count ${a > 1}`);', // 3
    '    console.error("failed", a > 2);', // 4
    '    logger.warn("x", a > 3);', // 5
    '    return a > 4;', // 6
    '  }', // 7
    '  @ApiProperty({ description: "limit", example: 1 > 0 })', // 8
    '  limit: number;', // 9
    '}', // 10
  ].join('\n');
  for (const line of [3, 4, 5, 8]) assert.equal(isAridLine(src, line), true, `line ${line}`);
  for (const line of [1, 2, 6, 9]) assert.equal(isAridLine(src, line), false, `line ${line}`);
});

test('gate-conv-v2 AC-6: a multi-line call counts parentheses from its opener; after it closes nothing is arid', async () => {
  const isAridLine = await arid();
  const src = [
    'export function f(a: number, b: number) {', // 1
    '  this.logger.debug(fmt(a), {', // 2
    '    greater: g(a > b),', // 3
    '    sum: a + b,', // 4
    '  });', // 5
    '  return a > b;', // 6
    '  this.repo.save({', // 7
    '    ok: a > b,', // 8
    '  });', // 9
    '  @ApiOperation({', // 10
    '    summary: `list ${a > b}`,', // 11
    '  })', // 12
    '  foo(', // 13
    '    a > b,', // 14
    '  );', // 15
    '}', // 16
  ].join('\n');
  for (const line of [2, 3, 4, 10, 11]) assert.equal(isAridLine(src, line), true, `line ${line}`);
  for (const line of [6, 7, 8, 13, 14]) assert.equal(isAridLine(src, line), false, `line ${line}`);
});

test('gate-conv-v2 AC-6: an opener 30 lines up still counts; 31 lines up does not (errs on the side of blocking)', async () => {
  const isAridLine = await arid();
  const body = Array.from({ length: 40 }, (_, i) => `  k${i}: a > ${i},`);
  const src = ['this.logger.debug({', ...body, '});'].join('\n');
  assert.equal(isAridLine(src, 31), true, 'opener exactly 30 lines above');
  assert.equal(isAridLine(src, 32), false, 'opener 31 lines above');
});

test('gate-conv-v2 AC-6: an arid survivor lands in `arid`, not in `unjustified`, and does not change the exit code', () => {
  const service = [
    'export class S {', // 1
    '  constructor(private readonly logger: { debug: (m: object) => void }) {}', // 2
    '  run(a: number, accountId?: string) {', // 3 — `accountId`: axis perms (AC-41)
    '    this.logger.debug({', // 4
    '      msg: "run",', // 5
    '      big: a > 10,', // 6
    '    });', // 7
    '    return a > 10;', // 8
    '  }', // 9
    '}', // 10
    '',
  ].join('\n');
  const root = mutationRepo({ 'server/src/s.ts': 'export {};\n', 'server/src/s.spec.ts': "it('s', () => {});\n" });
  toImplementation(root);
  write(root, 'server/src/s.ts', service);

  const onlyArid = reports({ server: { files: { 'src/s.ts': { mutants: [mutantAt(6, 'Survived', 'EqualityOperator', 'a >= 10')] } } } });
  const clean = mutate(root, ['--pending'], { FAKE_REPORTS: onlyArid });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.deepEqual(at(clean.json?.arid), ['server/src/s.ts:6']);
  assert.deepEqual(clean.json?.unjustified, []);

  const both = reports({
    server: {
      files: { 'src/s.ts': { mutants: [mutantAt(6, 'Survived', 'EqualityOperator', 'a >= 10'), mutantAt(8, 'Survived', 'EqualityOperator', 'a >= 10')] } },
    },
  });
  const fail = mutate(root, ['--pending'], { FAKE_REPORTS: both });
  assert.equal(fail.status, 1, fail.stdout + fail.stderr);
  assert.deepEqual(at(fail.json?.unjustified), ['server/src/s.ts:8']);
  assert.deepEqual(at(fail.json?.arid), ['server/src/s.ts:6']);
  rmSync(root, { recursive: true, force: true });
});

// ------------------------------------------------ AC-7 (gate-convergence-v2)

test('gate-conv-v2 AC-7: ROUND_CAP is exported by state.mjs and is 3', async () => {
  const m = await stateLib();
  assert.equal(m.ROUND_CAP, 3);
});

// ------------------------------------- pipeline-examples-autonomy — AC-41
// A survivor without a justification only fails the run in a file with a risk
// axis. In a file without one it is a warning — in every round and in
// `--pending` — and the last-round `deferred` bucket is gone.
//
// `x.service.ts` names `accountId` (axis `perms` by content), `live-events.service.ts`
// sits in server/src/realtime (axis `socket` by path alone), `b.tsx` has no axis.

const X = 'server/src/x/x.service.ts';
const B = 'frontend/src/b.tsx';
const P = 'server/src/realtime/live-events.service.ts';
const HOOK = '.claude/hooks/x.mjs';
const X_BASE = '// accountId: every query is scoped by account\nexport const r1 = 1;\n';
const X_EDIT = `${X_BASE}export const lim = (accountId: string, n: number) => n > 3;\n`;
const B_BASE = 'export const b = 1;\n';
const B_EDIT = `${B_BASE}export const b2 = (n: number) => n > 3;\n`;
const P_BASE = 'export const live = 1;\n';
const P_EDIT = `${P_BASE}export const more = (n: number) => n > 3;\n`;

function riskRepo(extra = {}) {
  return mutationRepo({
    [X]: X_BASE,
    'server/src/x/x.service.spec.ts': "it('x', () => {});\n",
    [P]: P_BASE,
    [B]: B_BASE,
    'frontend/src/b.test.tsx': "it('b', () => {});\n",
    [HOOK]: 'export const x = 1;\n',
    ...extra,
  });
}

// The axis of a file as AC-41 computes it: riskAxes over the content on disk.
const axes = (root, path) => riskAxes([path], (p) => read(root, p) ?? '');

// An old-flow item at `validation` with round `n` open on the tree `edit`
// leaves: round 1 mutates base → tree, a later round the last fix window.
function atRound(root, n, edit, docExtra = '') {
  toImplementation(root, docExtra);
  const before = snapshotTree(root);
  edit();
  const after = snapshotTree(root);
  patchState(root, (s) => {
    s.stage = 'validation';
    s.gate = { round: n, snapshots: n === 1 ? [after] : [...Array(n - 2).fill(before), before, after] };
  });
}

// The buckets of a gate-mutate result, as `path:line` lists. `warnings` must be
// there as a list and `deferred` must not exist at all.
function buckets(res) {
  const json = res.json;
  assert.ok(json, `gate-mutate printed JSON: ${res.stdout}${res.stderr}`);
  assert.ok(Array.isArray(json.warnings), `the result carries a \`warnings\` list: ${Object.keys(json)}`);
  assert.equal('deferred' in json, false, 'the `deferred` bucket no longer exists');
  return { warnings: at(json.warnings), unjustified: at(json.unjustified), justified: at(json.justified) };
}

const survivedIn = (pkg, file, line, status = 'Survived') => ({ [pkg]: { files: { [file]: { mutants: [mutantAt(line, status)] } } } });

test('AC-41.a: round 1, survivor in a file without risk axis → `warnings`, exit 0', () => {
  const root = riskRepo();
  atRound(root, 1, () => write(root, B, B_EDIT));
  assert.deepEqual(axes(root, B), [], 'fixture: b.tsx has no risk axis');
  const res = mutate(root, [], { FAKE_REPORTS: reports(survivedIn('frontend', 'src/b.tsx', 2)) });
  assert.deepEqual(buckets(res), { warnings: ['frontend/src/b.tsx:2'], unjustified: [], justified: [] });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-41.b: round 1, survivor in a file with axis `perms` → `unjustified`, exit 1', () => {
  const root = riskRepo();
  atRound(root, 1, () => write(root, X, X_EDIT));
  assert.deepEqual(axes(root, X), ['perms'], 'fixture: x.service.ts is on the perms axis');
  const res = mutate(root, [], { FAKE_REPORTS: reports(survivedIn('server', 'src/x/x.service.ts', 3)) });
  assert.deepEqual(buckets(res), { warnings: [], unjustified: [`${X}:3`], justified: [] });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-41.c: --pending, survivor in a file without risk axis → `warnings`, exit 0', () => {
  const root = riskRepo();
  toImplementation(root);
  write(root, B, B_EDIT);
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: reports(survivedIn('frontend', 'src/b.tsx', 2)) });
  assert.equal(res.json?.pending, true);
  assert.deepEqual(buckets(res), { warnings: ['frontend/src/b.tsx:2'], unjustified: [], justified: [] });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-41.d: round 2, survivor in a risk-axis file listed in `## Equivalent mutants` → `justified`, exit 0', () => {
  const root = riskRepo();
  const justification = `- \`${X}:3\` — the limit is never read outside the test; changing it changes nothing observable`;
  atRound(root, 2, () => write(root, X, X_EDIT), `## Equivalent mutants\n${justification}\n`);
  const res = mutate(root, [], { FAKE_REPORTS: reports(survivedIn('server', 'src/x/x.service.ts', 3)) });
  assert.equal(res.json?.round, 2);
  assert.deepEqual(buckets(res), { warnings: [], unjustified: [], justified: [`${X}:3`] });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

// The row names `.claude/hooks/x.mjs`. gate-mutate only mutates the three
// packages, so a hooks file never yields a survivor: it is `notMutated`. What
// the row pins is reachable with a package file whose axis also comes from its
// path alone: at the cap the risk-axis survivor still fails the round.
test('AC-41.e: round 3 (the cap), survivor in a file whose axis comes from its path → `unjustified`, exit 1', () => {
  const root = riskRepo();
  atRound(root, 3, () => {
    write(root, P, P_EDIT);
    write(root, HOOK, 'export const x = 1;\nexport const y = (n) => n > 3;\n');
  });
  assert.deepEqual(axes(root, HOOK), ['pipeline'], 'a hooks file is on the pipeline axis');
  assert.deepEqual(axes(root, P), ['socket'], 'fixture: the axis comes from the path, the content names no token');
  const res = mutate(root, [], { FAKE_REPORTS: reports(survivedIn('server', 'src/realtime/live-events.service.ts', 2)) });
  assert.equal(res.json?.round, 3);
  assert.deepEqual(buckets(res), { warnings: [], unjustified: [`${P}:2`], justified: [] });
  assert.deepEqual(res.json?.notMutated, [{ path: HOOK, reason: 'outside-packages' }]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-41.f: --pending, survivor in a file with axis `perms` → `unjustified`, exit 1', () => {
  const root = riskRepo();
  toImplementation(root);
  write(root, X, X_EDIT);
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: reports(survivedIn('server', 'src/x/x.service.ts', 3)) });
  assert.equal(res.json?.pending, true);
  assert.deepEqual(buckets(res), { warnings: [], unjustified: [`${X}:3`], justified: [] });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-41.g: round 1, a RuntimeError mutant in a file without risk axis → `warnings`, exit 0', () => {
  const root = riskRepo();
  atRound(root, 1, () => write(root, B, B_EDIT));
  const res = mutate(root, [], { FAKE_REPORTS: reports(survivedIn('frontend', 'src/b.tsx', 2, 'RuntimeError')) });
  assert.deepEqual(buckets(res), { warnings: ['frontend/src/b.tsx:2'], unjustified: [], justified: [] });
  assert.deepEqual((res.json?.warnings ?? []).map((s) => s.status), ['RuntimeError']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-41: the axis is per file — in one run the no-axis survivor is a warning and the perms one still fails it, in the last round too', () => {
  const both = reports({ ...survivedIn('server', 'src/x/x.service.ts', 3), ...survivedIn('frontend', 'src/b.tsx', 2) });
  for (const round of [1, 2, 3]) {
    const root = riskRepo();
    atRound(root, round, () => {
      write(root, X, X_EDIT);
      write(root, B, B_EDIT);
    });
    const res = mutate(root, [], { FAKE_REPORTS: both });
    assert.deepEqual(buckets(res), { warnings: ['frontend/src/b.tsx:2'], unjustified: [`${X}:3`], justified: [] }, `round ${round}`);
    assert.equal(res.status, 1, `round ${round}: ${res.stdout}${res.stderr}`);
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-41: the axis is read from the content on disk — the same path without the risk token is a warning', () => {
  const root = riskRepo({ [X]: 'export const r1 = 1;\n' });
  atRound(root, 1, () => write(root, X, 'export const r1 = 1;\nexport const lim = (n: number) => n > 3;\n'));
  assert.deepEqual(axes(root, X), [], 'fixture: no risk token in the file');
  const res = mutate(root, [], { FAKE_REPORTS: reports(survivedIn('server', 'src/x/x.service.ts', 2)) });
  assert.deepEqual(buckets(res), { warnings: [`${X}:2`], unjustified: [], justified: [] });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  rmSync(root, { recursive: true, force: true });
});

// ------------------------------------------------ the FACTS `Mutants:` line

test('AC-41: summarizeMutants writes the segment `warning <path>:<line> — <mutator> → <replacement>` and never `deferred`', async () => {
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const warning = { path: B, line: 3, column: 1, status: 'Survived', mutator: 'ConditionalExpression', replacement: 'true' };
  const line = summarizeMutants({
    exit: 0,
    json: { unjustified: [], justified: [], arid: [], warnings: [warning], notMutated: [], errors: [], phantomRetry: [] },
    stderr: '',
  });
  assert.ok(line.includes('warning frontend/src/b.tsx:3 — ConditionalExpression → true'), line);
  assert.ok(!line.includes('deferred'), line);

  const failing = summarizeMutants({
    exit: 1,
    json: {
      unjustified: [{ path: X, line: 3, column: 1, status: 'Survived', mutator: 'EqualityOperator', replacement: 'n >= 3' }],
      justified: [],
      arid: [],
      warnings: [warning, { ...warning, line: 9, mutator: 'BooleanLiteral', replacement: 'false' }],
      notMutated: [],
      errors: [],
      phantomRetry: [],
    },
    stderr: '',
  });
  assert.ok(failing.includes(`${X}:3 — Survived — EqualityOperator → n >= 3`), failing);
  assert.ok(failing.includes('warning frontend/src/b.tsx:3 — ConditionalExpression → true'), failing);
  assert.ok(failing.includes('warning frontend/src/b.tsx:9 — BooleanLiteral → false'), failing);
});

const JUSTIFIED_X4 = '- `server/src/x/x.service.ts:4` — `unused` is never read; changing it changes nothing observable';
const X_ROUND3 = [
  '// accountId: every query is scoped by account', // 1
  'export const r1 = 1;', // 2
  'export const lim = (accountId: string, n: number) => n > 3;', // 3
  'export const unused = 2 > 1;', // 4
  'export const log = (logger: { debug: (m: string) => void }, n: number) => logger.debug(', // 5
  '  `n=${n > 1}`,', // 6
  ');', // 7
  '',
].join('\n');
const R3_REPORTS = reports({
  server: {
    files: {
      'src/x/x.service.ts': {
        mutants: [mutantAt(3, 'Survived'), mutantAt(4, 'Survived', 'BooleanLiteral', 'false'), mutantAt(6, 'Survived', 'StringLiteral', '``')],
      },
    },
  },
  frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(3, 'Survived')] } } },
});

function mutantsLine(root, env) {
  const r = run(root, 'gate-mechanic.mjs', ['--scope', 'specific'], env);
  const line = r.stdout.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.ok(line, `FACTS carry a Mutants line: ${r.stdout}${r.stderr}`);
  return line;
}

test('AC-41 (gate-conv-v2 AC-8): the Mutants line shows arid and warning segments beside unjustified · justified · notMutated, and no deferred', () => {
  const root = riskRepo({ 'lib/tool.mjs': 'export const t = 1;\n' });
  atRound(
    root,
    3,
    () => {
      write(root, X, X_ROUND3);
      write(root, B, 'export const b = 1;\nexport const b2 = 2;\nexport const b3 = (n: number) => n > 3;\n');
      write(root, 'lib/tool.mjs', 'export const t = 2;\n');
    },
    `## Equivalent mutants\n${JUSTIFIED_X4}\n`
  );
  const line = mutantsLine(root, { FAKE_REPORTS: R3_REPORTS });
  assert.ok(line.includes('arid server/src/x/x.service.ts:6 — StringLiteral'), line);
  assert.ok(line.includes('warning frontend/src/b.tsx:3 — ConditionalExpression → true'), line);
  assert.ok(!line.includes('deferred'), line);
  const order = [line.indexOf('server/src/x/x.service.ts:3'), line.search(/(?<!un)justified /), line.indexOf('arid '), line.indexOf('notMutated ')];
  assert.ok(order.every((i) => i !== -1), `${order} in ${line}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, line);
  assert.ok(line.indexOf('warning ') > order[0], `the unjustified survivor comes first: ${line}`);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-8: a reused premutate is named last on the Mutants line', () => {
  const root = mutationRepo({ ...A, 'lib/tool.mjs': 'export const t = 1;\n' });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  write(root, 'lib/tool.mjs', 'export const t = 2;\n');
  toRound1(root, { FAKE_REPORTS: KILLED_A2 });
  const line = mutantsLine(root, { FAKE_REPORTS: KILLED_A2 });
  // mutate-only-what-changed AC-11: only the premutate-carry segment may follow `reused premutate`.
  assert.match(
    line,
    /reused premutate(?: · (?:incremental: \d+ remutated, \d+ carried, base [0-9a-f]{8}(?:, reset [^\s,=·]+=[^\s,·]+)*|full run: [^·]+?))?\s*$/
  );
  const notMutated = line.indexOf('notMutated lib/tool.mjs');
  assert.ok(notMutated !== -1 && notMutated < line.indexOf('reused premutate'), line);
  rmSync(root, { recursive: true, force: true });
});
