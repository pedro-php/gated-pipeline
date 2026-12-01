// Fix: gate-convergencia-v2 — wf side: `round premutate`, the premutate and
// preflight checks on `stage validation` / `round start`, and `round retry`.
// Run: node --test .claude/hooks/gate-conv-v2-wf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, strykerEnv, strykerCalls, mutantAt, wf, write, read, featureDoc, approveSpec, recordLots } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';

const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const rawState = (root) => read(root, '.claude/state/current.json');
const clearCalls = (root) => rmSync(join(root, 'fake.log'), { force: true });
const at = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));

function mutate(root, args, env = {}) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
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

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

function startWithDoc(root, type = 'fix') {
  const started = ok(w(root, ['start', 'x', type, 'auto']), 'start');
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, featureDoc());
  // pipeline-exemplos-autonomia: the spec is approved by the user's answer.
  approveSpec(root, (args) => w(root, args));
  return doc;
}

function toImplementation(root, type = 'fix') {
  const doc = startWithDoc(root, type);
  ok(w(root, ['stage', 'tests']), 'stage tests');
  // agent-split-token-cut AC-7: each move needs the role's run-split plan.
  recordLots((args) => w(root, args), 'test-writer', featureDoc());
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  recordLots((args) => w(root, args), 'implementer', featureDoc());
  return doc;
}

// A clean tree (only the doc changed): premutate exits 0.
function toValidation(root) {
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(w(root, ['round', 'premutate']), 'round premutate');
  ok(w(root, ['stage', 'validation']), 'stage validation');
}

function openRound(root, env = {}) {
  ok(w(root, ['round', 'premutate'], env), 'round premutate');
  return ok(w(root, ['round', 'start']), 'round start');
}

// pipeline-exemplos-autonomia AC-41: a survivor only fails the gate in a file
// with a risk axis, so the fixture source names `contaId` (axis `perms`).
const A = {
  'server/src/a.ts': 'export const a = 1; // contaId\n',
  'server/src/a.spec.ts': "it('a', () => {});\n",
  'server/package.json': '{}\n',
  'notes.txt': 'one\n',
};
const NO_TEST = { 'server/src/a.ts': 'export const a = 1; // contaId\n', 'notes.txt': 'one\n' };
const A2 = 'export const a = 1; // contaId\nexport const z = 2;\n';
const SURVIVED_A2 = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } } });
const KILLED_A2 = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } });
const noRound = (root) => assert.ok(!state(root)?.gate?.round, `no round counted: ${JSON.stringify(state(root)?.gate)}`);

// ---------------------------------------------------------------------- AC-2

test('gate-conv-v2 AC-2: round premutate prints the gate-mutate output, records {round, tree, exit, result} and exits with its code', () => {
  const root = mutationRepo(NO_TEST);
  toImplementation(root);
  write(root, 'server/src/a.ts', A2);
  const r = w(root, ['round', 'premutate']);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.equal(r.json?.pending, true, 'stdout is the gate-mutate --pending JSON');
  const pre = state(root)?.gate?.premutate;
  assert.equal(pre?.round, 0);
  assert.equal(pre?.exit, 1);
  assert.equal(pre?.tree, snapshotTree(root));
  assert.deepEqual(pre?.result, r.json);
  assert.deepEqual(
    (pre?.result?.unjustified ?? []).map((s) => `${s.path}:${s.line}:${s.status}`),
    ['server/src/a.ts:2:NoTest']
  );

  write(root, 'server/src/a.ts', 'export const a = 1; // contaId\n');
  const clean = w(root, ['round', 'premutate']);
  assert.equal(clean.status, 0, clean.stderr + clean.stdout);
  assert.equal(state(root)?.gate?.premutate?.exit, 0);
  assert.equal(state(root)?.gate?.premutate?.tree, snapshotTree(root), 'the record follows the latest premutate');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-2: round premutate is refused outside implementation/validation and writes nothing', () => {
  const root = mutationRepo(NO_TEST);
  startWithDoc(root);
  const inSpecs = w(root, ['round', 'premutate']);
  assert.notEqual(inSpecs.status, 0);
  assert.equal(state(root)?.gate?.premutate, undefined);
  ok(w(root, ['stage', 'tests']), 'stage tests');
  const inTests = w(root, ['round', 'premutate']);
  assert.notEqual(inTests.status, 0);
  assert.equal(state(root)?.gate?.premutate, undefined);
  // The same command in implementation runs and records.
  recordLots((args) => w(root, args), 'test-writer', featureDoc());
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  ok(w(root, ['round', 'premutate']), 'round premutate in implementation');
  assert.equal(state(root)?.gate?.premutate?.round, 0);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-2: in validation the premutate records the current round', () => {
  const root = mutationRepo(A);
  toValidation(root);
  openRound(root);
  write(root, 'notes.txt', 'two\n');
  const r = w(root, ['round', 'premutate']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(state(root)?.gate?.premutate?.round, 1);
  assert.equal(state(root)?.gate?.premutate?.exit, 0);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-3

test('gate-conv-v2 AC-3: stage validation needs a premutate of the current tree — missing or stale is refused naming round premutate', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');

  const none = w(root, ['stage', 'validation']);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /round premutate/);
  assert.equal(state(root)?.stage, 'implementation');

  ok(w(root, ['round', 'premutate']), 'round premutate');
  write(root, 'notes.txt', 'changed after the premutate\n');
  const stale = w(root, ['stage', 'validation']);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /round premutate/);
  assert.equal(state(root)?.stage, 'implementation');

  ok(w(root, ['round', 'premutate']), 'round premutate');
  ok(w(root, ['stage', 'validation']), 'stage validation on a fresh premutate');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-3: a premutate that failed mechanically (exit 2) is refused, even with --survivors', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  write(root, 'server/src/a.ts', A2);
  const pre = w(root, ['round', 'premutate'], { FAKE_REPORTS: KILLED_A2, FAKE_EXIT: '1' });
  assert.equal(pre.status, 2, pre.stderr + pre.stdout);
  const r = w(root, ['stage', 'validation', '--survivors', 'quero seguir']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /round premutate/);
  assert.equal(state(root)?.stage, 'implementation');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-3: survivors (exit 1) open validation only with --survivors, recorded against round 0 and the tree', () => {
  const root = mutationRepo(NO_TEST);
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  write(root, 'server/src/a.ts', A2);
  assert.equal(w(root, ['round', 'premutate']).status, 1);

  const refused = w(root, ['stage', 'validation']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /round premutate/);
  assert.equal(state(root)?.stage, 'implementation');

  const reason = 'teste de regressão vem na rodada 1';
  ok(w(root, ['stage', 'validation', '--survivors', reason]), 'stage validation --survivors');
  const tree = state(root)?.gate?.premutate?.tree;
  assert.ok(tree);
  assert.deepEqual(state(root)?.gate?.premutateWaivers, [{ round: 0, tree, reason }]);
  rmSync(root, { recursive: true, force: true });
});

// gate-mutate-reuse-speedup AC-7/AC-8 replace "round 1 runs Stryker again": the
// exit-1 premutate is reused, its survivor reclassified by the current
// `## Mutantes equivalentes` — the waiver is not a justification.
test('gate-conv-v2 AC-3: the waiver justifies nothing — round 1 reuses the exit-1 premutate and the survivor still fails', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  write(root, 'server/src/a.ts', A2);
  assert.equal(w(root, ['round', 'premutate'], { FAKE_REPORTS: SURVIVED_A2 }).status, 1);
  assert.equal(state(root)?.gate?.premutate?.exit, 1);
  ok(w(root, ['stage', 'validation', '--survivors', 'aceito na abertura']), 'stage validation --survivors');
  assert.equal(state(root)?.gate?.premutateWaivers?.length, 1);
  // The recorded waiver matches round 0 and this tree: round 1 opens.
  ok(w(root, ['round', 'start']), 'round start');
  clearCalls(root);

  const res = mutate(root, [], { FAKE_REPORTS: SURVIVED_A2 });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.equal(res.json?.reused, 'premutate');
  assert.equal(strykerCalls(root).length, 0);
  assert.deepEqual(at(res.json?.unjustified), ['server/src/a.ts:2']);
  assert.deepEqual(at(res.json?.justified), [], 'the waiver does not justify the survivor');
  rmSync(root, { recursive: true, force: true });
});

// pipeline-exemplos-autonomia AC-33: the scope `none` is gone (auto-scope.test.mjs);
// what is left of this exemption is the /hotfix lane.
test('gate-conv-v2 AC-3: a /hotfix enters validation without a premutate; a fix does not', () => {
  const root = mutationRepo(NO_TEST);
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  write(root, 'server/src/a.ts', A2);
  const refused = w(root, ['stage', 'validation']);
  assert.notEqual(refused.status, 0, 'a fix needs the premutate');
  assert.match(refused.stderr, /round premutate/);
  rmSync(root, { recursive: true, force: true });

  const hot = mutationRepo({ 'frontend/src/a.tsx': 'export const a = 1;\n' });
  ok(w(hot, ['start', 'x', 'hotfix', 'small']), 'start hotfix');
  ok(w(hot, ['stage', 'implementation', '--no-red-check', 'no tests in fixture']), 'stage implementation');
  write(hot, 'frontend/src/a.tsx', 'export const a = 2;\n');
  ok(w(hot, ['stage', 'validation']), 'hotfix: no premutate, no preflight');
  rmSync(hot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-4

test('gate-conv-v2 AC-4: round 1 re-checks the round-0 premutate against the tree, and photographs the premutated tree', () => {
  const root = mutationRepo(A);
  toValidation(root);
  write(root, 'notes.txt', 'changed between stage validation and round start\n');
  const refused = w(root, ['round', 'start']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /round premutate/);
  noRound(root);

  ok(w(root, ['round', 'premutate']), 'round premutate');
  const r1 = ok(w(root, ['round', 'start']), 'round start');
  assert.equal(r1.json?.round, 1);
  assert.equal(r1.json?.snapshot, state(root)?.gate?.premutate?.tree);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-4: round N ≥ 2 needs the premutate of round N-1', () => {
  const root = mutationRepo(A);
  toValidation(root);
  openRound(root);
  write(root, 'notes.txt', 'fix of round 1\n');
  // The only premutate on record is round 0's.
  const refused = w(root, ['round', 'start']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /round premutate/);
  assert.equal(state(root)?.gate?.round, 1);

  ok(w(root, ['round', 'premutate']), 'round premutate');
  assert.equal(state(root)?.gate?.premutate?.round, 1);
  const r2 = ok(w(root, ['round', 'start']), 'round start');
  assert.equal(r2.json?.round, 2);
  assert.equal(r2.json?.snapshot, state(root)?.gate?.premutate?.tree);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-4: survivors of the fix window open round 2 only with --survivors, recorded for round 1 and its tree', () => {
  const root = mutationRepo(A);
  toValidation(root);
  openRound(root);
  write(root, 'server/src/a.ts', A2);
  assert.equal(w(root, ['round', 'premutate'], { FAKE_REPORTS: SURVIVED_A2 }).status, 1);
  const refused = w(root, ['round', 'start']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /round premutate/);
  assert.equal(state(root)?.gate?.round, 1);

  ok(w(root, ['round', 'start', '--survivors', 'motivo da rodada 2']), 'round start --survivors');
  const tree = state(root)?.gate?.premutate?.tree;
  assert.equal(state(root)?.gate?.round, 2);
  assert.ok((state(root)?.gate?.premutateWaivers ?? []).some((x) => x.round === 1 && x.tree === tree && x.reason === 'motivo da rodada 2'));
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-4: a premutate with exit 2 never opens a round, even with --survivors', () => {
  const root = mutationRepo(A);
  toValidation(root);
  openRound(root);
  write(root, 'server/src/a.ts', A2);
  assert.equal(w(root, ['round', 'premutate'], { FAKE_REPORTS: KILLED_A2, FAKE_EXIT: '1' }).status, 2);
  const r = w(root, ['round', 'start', '--survivors', 'quero seguir']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /round premutate/);
  assert.equal(state(root)?.gate?.round, 1);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-4: a waiver given for an earlier tree does not open the round', () => {
  const root = mutationRepo(NO_TEST);
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  write(root, 'server/src/a.ts', A2);
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  ok(w(root, ['stage', 'validation', '--survivors', 'dispensa da árvore antiga']), 'stage validation --survivors');

  // The code changes again: a new premutate of round 0, still with survivors.
  write(root, 'server/src/a.ts', `${A2}export const y = 3;\n`);
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  const refused = w(root, ['round', 'start']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /round premutate/);
  noRound(root);

  ok(w(root, ['round', 'start', '--survivors', 'dispensa desta árvore']), 'round start --survivors');
  assert.equal(state(root)?.gate?.round, 1);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-4: --survivors is the only argument round start accepts', () => {
  const root = mutationRepo(A);
  toValidation(root);
  for (const extra of [['--extend', 'usuário pediu'], ['4'], ['--force']]) {
    const r = w(root, ['round', 'start', ...extra]);
    assert.notEqual(r.status, 0, `round start ${extra.join(' ')} must be refused`);
  }
  noRound(root);
  const r = w(root, ['round', 'start', '--survivors', 'nenhum sobrevivente, dispensa inócua']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(state(root)?.gate?.round, 1);
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-10

test('gate-conv-v2 AC-10: round retry needs a reason and an open round', () => {
  const root = mutationRepo(A);
  toValidation(root);
  const before = rawState(root);
  const atZero = w(root, ['round', 'retry', 'timeout do Stryker']);
  assert.notEqual(atZero.status, 0, 'no round open yet');
  assert.equal(rawState(root), before);

  openRound(root);
  const opened = rawState(root);
  const noReason = w(root, ['round', 'retry']);
  assert.notEqual(noReason.status, 0);
  assert.equal(rawState(root), opened);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-10 · AC-48: a retry re-photographs the round in place — same round, same fixer (implementer-deep) and judges — once per round', () => {
  const root = mutationRepo(A);
  toValidation(root);
  const r1 = openRound(root);
  const reason = 'Stryker estourou o timeout';
  const retry = w(root, ['round', 'retry', reason]);
  assert.equal(retry.status, 0, retry.stderr);
  // every wf reply echoes `root` by protocol; AC-10's field list is the round payload
  const { root: _root, ...payload } = retry.json ?? {};
  assert.deepEqual(payload, {
    round: 1,
    cap: 3,
    snapshot: r1.json?.snapshot,
    previous: null,
    fixerIfFail: r1.json?.fixerIfFail,
    judges: r1.json?.judges,
    retry: true,
  });
  assert.equal(r1.json?.fixerIfFail, 'implementer-deep');
  assert.equal(state(root)?.gate?.round, 1, 'a retry is not a round');
  assert.deepEqual(state(root)?.gate?.snapshots, [r1.json?.snapshot]);
  assert.deepEqual(state(root)?.gate?.retries, [{ round: 1, reason }]);

  const before = rawState(root);
  const again = w(root, ['round', 'retry', 'de novo']);
  assert.notEqual(again.status, 0, 'one retry per round');
  assert.equal(rawState(root), before);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-10: only config or environment may change — src, test and hook edits are refused', () => {
  const root = mutationRepo(A);
  toValidation(root);
  const r1 = openRound(root);
  const opened = rawState(root);
  const edits = [
    ['server/src/a.ts', A2, 'export const a = 1; // contaId\n'],
    ['server/src/a.spec.ts', "it('a', () => { expect(1).toBe(1); });\n", "it('a', () => {});\n"],
    ['.claude/hooks/extra.mjs', 'export const x = 1;\n', null],
  ];
  for (const [rel, changed, original] of edits) {
    write(root, rel, changed);
    const r = w(root, ['round', 'retry', 'flake']);
    assert.notEqual(r.status, 0, `a change to ${rel} is a fix, not a retry`);
    assert.equal(rawState(root), opened, rel);
    if (original === null) rmSync(join(root, rel));
    else write(root, rel, original);
  }

  write(root, 'server/package.json', '{ "name": "server" }\n');
  const retry = w(root, ['round', 'retry', 'registry devolveu 401']);
  assert.equal(retry.status, 0, retry.stderr);
  assert.notEqual(retry.json?.snapshot, r1.json?.snapshot);
  assert.equal(retry.json?.snapshot, snapshotTree(root));
  assert.deepEqual(state(root)?.gate?.snapshots, [retry.json?.snapshot], 'the round photograph is replaced');
  assert.equal(state(root)?.gate?.round, 1);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-10 · AC-48: each round gets its own retry, and round 2 still hands its fix to implementer-deep', () => {
  const root = mutationRepo(A);
  toValidation(root);
  const r1 = openRound(root);
  ok(w(root, ['round', 'retry', 'timeout na rodada 1']), 'retry round 1');
  write(root, 'notes.txt', 'fix of round 1\n');
  const r2 = openRound(root);
  assert.equal(r2.json?.round, 2);
  const retry = w(root, ['round', 'retry', 'env ausente na rodada 2']);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.json?.round, 2);
  assert.equal(retry.json?.previous, r1.json?.snapshot);
  assert.equal(retry.json?.fixerIfFail, 'implementer-deep');
  assert.equal(retry.json?.judges, 'panel');
  assert.deepEqual(
    (state(root)?.gate?.retries ?? []).map((x) => x.round),
    [1, 2]
  );
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-13

test('gate-conv-v2 AC-13: stage validation refuses a fix or feature without the preflight judge, under any testScope', () => {
  for (const type of ['fix', 'feature']) {
    const root = mutationRepo(A);
    toImplementation(root, type);
    ok(w(root, ['round', 'premutate']), 'round premutate');
    const refused = w(root, ['stage', 'validation']);
    assert.notEqual(refused.status, 0, type);
    assert.match(refused.stderr, /preflight/, type);
    assert.equal(state(root)?.stage, 'implementation');

    ok(w(root, ['pref-set', 'testScope', 'all']), 'pref-set testScope all');
    const scopeAll = w(root, ['stage', 'validation']);
    assert.notEqual(scopeAll.status, 0, `${type}: another scope still needs the preflight`);
    assert.match(scopeAll.stderr, /preflight/);

    ok(w(root, ['model', 'preflight', 'claude-sonnet-5']), 'model preflight');
    ok(w(root, ['stage', 'validation']), `${type}: validation with the preflight recorded`);
    assert.equal(state(root)?.models?.preflight, 'claude-sonnet-5');
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate-conv-v2 AC-13: --no-preflight "<motivo>" opens validation, is recorded and becomes a page condition', () => {
  const root = mutationRepo(A);
  toImplementation(root);
  ok(w(root, ['round', 'premutate']), 'round premutate');
  assert.notEqual(w(root, ['stage', 'validation', '--no-preflight']).status, 0, 'the escape needs a reason');
  const reason = 'Sonnet fora do ar';
  ok(w(root, ['stage', 'validation', '--no-preflight', reason]), 'stage validation --no-preflight');
  assert.equal(state(root)?.gate?.preflightWaived, reason);

  const facts = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(facts.status, 0, facts.stderr);
  const conditions = JSON.parse(facts.stdout).decision?.conditions ?? [];
  assert.ok(conditions.includes(`preflight pulado: ${reason}`), JSON.stringify(conditions));
  rmSync(root, { recursive: true, force: true });
});
