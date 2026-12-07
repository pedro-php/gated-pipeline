// Fix: gate-mutate-survivor-zero-testes — a Stryker mutant reported as
// `Survived` with `testsCompleted: 0` ran against no test at all: it is a
// runner failure (exit 2, named in `errors[]` and `phantoms`), never a survivor.
// Run: node --test .claude/hooks/gate-mutate-phantom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS, mutationRepo, strykerEnv, mutantAt, wf, write, read, featureDoc, FIXTURE_WAIVER } from './test-kit.mjs';
import { legacyItem } from './heavy-kit.mjs';

const mutateLib = () => import(join(HOOKS, 'gate-mutate.mjs'));
const stateLib = () => import(join(HOOKS, 'state.mjs'));

const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const reports = (byPkg) => JSON.stringify(byPkg);
const at = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);
const cleanup = (root) => rmSync(root, { recursive: true, force: true });

// A replacement text no error message may ever carry (AC-1).
const GHOST_REPL = 'GHOST_REPLACEMENT_TEXT_42';

// One `Survived` mutant against which no test completed (the phantom), with
// the `coveredBy` list the vitest runner still fills in.
function ghost(line, { column = 7, id = null, mutatorName = 'ConditionalExpression' } = {}) {
  return {
    ...mutantAt(line, 'Survived', mutatorName, GHOST_REPL),
    id: id ?? `ghost-${line}-${column}`,
    location: { start: { line, column }, end: { line, column: column + 4 } },
    testsCompleted: 0,
    coveredBy: ['t1', 't2', 't3'],
  };
}

// A mutant with the given status and `testsCompleted` (omitted when `undefined`).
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

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// start → specs → tests → implementation, with a doc that passes the checks.
// pipeline-exemplos-autonomia: the fixture only needs to reach a later stage,
// so the item is one from before flow 2 (no published and approved spec asked).
function toImplementation(root, docExtra = '') {
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  legacyItem(root);
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, featureDoc({ extra: `**Spec mutants:** no\n\n${docExtra}` }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture', '--no-spec-mutants', 'fixture']), 'stage implementation');
  return doc;
}

// implementation → validation → round 1.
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

// A repo at `implementation` whose fix window holds lines 1–8 of server/src/a.ts.
const A_BASE = { 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': "it('a', () => {});\n" };
// pipeline-exemplos-autonomia AC-41: a survivor only fails the run in a file
// with a risk axis, so line 1 names `contaId` (axis `perms`).
const A_CHANGED = Array.from({ length: 8 }, (_, i) => `export const v${i + 1} = ${i + 1};${i === 0 ? ' // contaId' : ''}`).join('\n') + '\n';
function pendingRepo(docExtra = '') {
  const root = mutationRepo(A_BASE);
  const doc = toImplementation(root, docExtra);
  write(root, 'server/src/a.ts', A_CHANGED);
  return { root, doc };
}
const serverReport = (mutants) => reports({ server: { files: { 'src/a.ts': { mutants } } } });
const serverErrors = (json) => (json?.errors ?? []).filter((e) => e?.pkg === 'server');

function assertNowhereButPhantoms(json, pathLine) {
  for (const key of ['survivors', 'unjustified', 'justified', 'arid', 'deferred']) {
    assert.ok(!at(json?.[key]).includes(pathLine), `${pathLine} must not be in \`${key}\`: ${JSON.stringify(json?.[key])}`);
  }
}

// ---------------------------------------------------------------------- AC-1

test('AC-1: a Survived mutant with testsCompleted 0 exits 2, is one error per package and a phantom, never a survivor', () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([ghost(2)]) });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const errs = serverErrors(res.json);
  assert.equal(errs.length, 1, `one error entry for server: ${JSON.stringify(res.json?.errors)}`);
  assert.equal(typeof errs[0].reason, 'string');
  assert.ok(errs[0].reason.includes('testsCompleted 0'), errs[0].reason);
  assert.ok(errs[0].reason.includes('server/src/a.ts:2'), errs[0].reason);
  assert.ok(!errs[0].reason.includes(GHOST_REPL), 'the reason never carries replacement text');
  assert.ok(Array.isArray(res.json?.phantoms), `phantoms key: ${res.stdout}`);
  assert.deepEqual(res.json.phantoms, [
    { path: 'server/src/a.ts', line: 2, column: 7, status: 'Survived', mutator: 'ConditionalExpression', replacement: GHOST_REPL },
  ]);
  assertNowhereButPhantoms(res.json, 'server/src/a.ts:2');
  cleanup(root);
});

test('AC-1: every phantom path:line is named once in the reason, even with several phantoms on one line', () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([ghost(3, { column: 1 }), ghost(3, { column: 9 }), ghost(5)]),
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const errs = serverErrors(res.json);
  assert.equal(errs.length, 1, `one error entry for server: ${JSON.stringify(res.json?.errors)}`);
  const reason = errs[0].reason ?? '';
  assert.equal(reason.split('server/src/a.ts:3').length - 1, 1, `a.ts:3 named exactly once: ${reason}`);
  assert.equal(reason.split('server/src/a.ts:5').length - 1, 1, `a.ts:5 named exactly once: ${reason}`);
  assert.ok(!reason.includes(GHOST_REPL), 'the reason never carries replacement text');
  assert.deepEqual(at(res.json?.phantoms).sort(), ['server/src/a.ts:3', 'server/src/a.ts:3', 'server/src/a.ts:5']);
  assertNowhereButPhantoms(res.json, 'server/src/a.ts:3');
  assertNowhereButPhantoms(res.json, 'server/src/a.ts:5');
  cleanup(root);
});

test('AC-1: a phantom on an arid line (inside a logger call) still exits 2 and stays out of `arid`', () => {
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
  const root = mutationRepo({ 'server/src/s.ts': 'export {};\n', 'server/src/s.spec.ts': "it('s', () => {});\n" });
  toImplementation(root);
  write(root, 'server/src/s.ts', service);
  const onlyGhost = reports({ server: { files: { 'src/s.ts': { mutants: [ghost(6, { mutatorName: 'EqualityOperator' })] } } } });
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: onlyGhost });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.ok((serverErrors(res.json)[0]?.reason ?? '').includes('server/src/s.ts:6'), JSON.stringify(res.json?.errors));
  assert.deepEqual(at(res.json?.phantoms), ['server/src/s.ts:6']);
  assertNowhereButPhantoms(res.json, 'server/src/s.ts:6');
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-2

test('AC-2: Survived with testsCompleted ≥1, absent, null, "0" or -1 stays a real survivor (exit 1, unjustified)', () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([
      withTests(2, 'Survived', 1),
      withTests(3, 'Survived', 17),
      withTests(4, 'Survived', undefined),
      withTests(5, 'Survived', null),
      withTests(6, 'Survived', '0'),
      withTests(7, 'Survived', -1),
    ]),
  });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.unjustified).sort(), [2, 3, 4, 5, 6, 7].map((l) => `server/src/a.ts:${l}`));
  assert.deepEqual(res.json?.phantoms ?? [], []);
  cleanup(root);
});

test('AC-2: phantomSurvivors leaves testsCompleted ≥1, absent, null, "0" and -1 to survivors()', async () => {
  const mod = await mutateLib();
  assert.equal(typeof mod.phantomSurvivors, 'function', 'gate-mutate.mjs exports phantomSurvivors');
  const report = {
    files: {
      'src/a.ts': {
        mutants: [
          withTests(2, 'Survived', 1),
          withTests(4, 'Survived', undefined),
          withTests(5, 'Survived', null),
          withTests(6, 'Survived', '0'),
          withTests(7, 'Survived', -1),
        ],
      },
    },
  };
  assert.deepEqual(mod.phantomSurvivors(report, 'server'), []);
  assert.deepEqual(at(mod.survivors(report, 'server')), [2, 4, 5, 6, 7].map((l) => `server/src/a.ts:${l}`));
});

// ---------------------------------------------------------------------- AC-3
// One test per status: only `Survived` can be a phantom.

async function lib3() {
  const mod = await mutateLib();
  assert.equal(typeof mod.phantomSurvivors, 'function', 'gate-mutate.mjs exports phantomSurvivors');
  return mod;
}
const oneMutant = (m) => ({ files: { 'src/a.ts': { mutants: [m] } } });

test('AC-3: NoCoverage with testsCompleted 0 is still a survivor, not a phantom (exit 1)', async () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([withTests(2, 'NoCoverage', 0)]) });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.unjustified), ['server/src/a.ts:2']);
  assert.deepEqual(res.json?.phantoms ?? [], []);
  cleanup(root);
  const mod = await lib3();
  const report = oneMutant(withTests(2, 'NoCoverage', 0));
  assert.deepEqual(mod.phantomSurvivors(report, 'server'), []);
  assert.deepEqual(at(mod.survivors(report, 'server')), ['server/src/a.ts:2']);
});

test('AC-3: Ignored with testsCompleted 0 is still a survivor, not a phantom (exit 1)', async () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([withTests(2, 'Ignored', 0)]) });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.unjustified), ['server/src/a.ts:2']);
  assert.deepEqual(res.json?.phantoms ?? [], []);
  cleanup(root);
  const mod = await lib3();
  const report = oneMutant(withTests(2, 'Ignored', 0));
  assert.deepEqual(mod.phantomSurvivors(report, 'server'), []);
  assert.deepEqual(at(mod.survivors(report, 'server')), ['server/src/a.ts:2']);
});

test('AC-3: Timeout with testsCompleted 0 is still killed, not a phantom (exit 0)', async () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([withTests(2, 'Timeout', 0)]) });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json?.unjustified, []);
  assert.deepEqual(res.json?.phantoms ?? [], []);
  cleanup(root);
  const mod = await lib3();
  const report = oneMutant(withTests(2, 'Timeout', 0));
  assert.deepEqual(mod.phantomSurvivors(report, 'server'), []);
  assert.deepEqual(mod.survivors(report, 'server'), []);
});

test('AC-3: Killed with testsCompleted 0 is still killed, not a phantom (exit 0)', async () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([withTests(2, 'Killed', 0)]) });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json?.unjustified, []);
  assert.deepEqual(res.json?.phantoms ?? [], []);
  cleanup(root);
  const mod = await lib3();
  const report = oneMutant(withTests(2, 'Killed', 0));
  assert.deepEqual(mod.phantomSurvivors(report, 'server'), []);
  assert.deepEqual(mod.survivors(report, 'server'), []);
});

// ---------------------------------------------------------------------- AC-4

test('AC-4: phantom + real survivor → exit 2, the real one stays in survivors/unjustified; per mutant, not per line', () => {
  const { root } = pendingRepo();
  const res = mutate(root, ['--pending'], {
    FAKE_REPORTS: serverReport([
      ghost(2), // phantom alone on its line
      withTests(3, 'Survived', 4), // real survivor alone on its line
      ghost(4, { column: 1 }), // phantom and real on the same line
      withTests(4, 'Survived', 2, 'real-4'),
    ]),
  });
  assert.equal(res.status, 2, 'the mechanical failure wins: ' + res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.unjustified).sort(), ['server/src/a.ts:3', 'server/src/a.ts:4']);
  assert.deepEqual(at(res.json?.survivors).sort(), ['server/src/a.ts:3', 'server/src/a.ts:4'], 'one survivor per real mutant');
  assert.equal(
    (res.json?.unjustified ?? []).find((s) => s.line === 4)?.replacement,
    'true',
    'line 4 is unjustified for the real mutant, not the phantom'
  );
  const reason = serverErrors(res.json)[0]?.reason ?? '';
  assert.ok(reason.includes('server/src/a.ts:2'), reason);
  assert.ok(reason.includes('server/src/a.ts:4'), reason);
  assert.ok(!reason.includes('server/src/a.ts:3'), `the real survivor is not a phantom: ${reason}`);
  assert.deepEqual(at(res.json?.phantoms).sort(), ['server/src/a.ts:2', 'server/src/a.ts:4']);
  assertNowhereButPhantoms(res.json, 'server/src/a.ts:2');
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-5

test('AC-5: a phantom listed under ## Equivalent mutants still exits 2 and is not justified', () => {
  const equivalents = [
    '## Equivalent mutants',
    '- `server/src/a.ts:2` — `v2` is never read; changing the value changes nothing observable',
    '- `server/src/a.ts:3` — `v3` is never read; changing the value changes nothing observable',
    '',
  ].join('\n');
  const { root } = pendingRepo(equivalents);
  // Control: the justification is read in this run — the real survivor on
  // line 3 is justified; the phantom on line 2 is not absolved by its line.
  const res = mutate(root, ['--pending'], { FAKE_REPORTS: serverReport([ghost(2), withTests(3, 'Survived', 5)]) });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.deepEqual(at(res.json?.justified), ['server/src/a.ts:3']);
  assert.ok((serverErrors(res.json)[0]?.reason ?? '').includes('server/src/a.ts:2'), JSON.stringify(res.json?.errors));
  assertNowhereButPhantoms(res.json, 'server/src/a.ts:2');
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-6

test('AC-6: a phantom-only premutate exits 2, wf records premutate.exit 2 and round start refuses even with --survivors', () => {
  const root = mutationRepo(A_BASE);
  toImplementation(root);
  toRound1(root);
  assert.equal(state(root)?.gate?.round, 1);
  // Round-1 fix window.
  write(root, 'server/src/a.ts', A_CHANGED);
  const pre = w(root, ['round', 'premutate'], { FAKE_REPORTS: serverReport([ghost(2)]) });
  assert.equal(pre.status, 2, `premutate: ${pre.stdout}${pre.stderr}`);
  assert.equal(state(root)?.gate?.premutate?.exit, 2);
  const start = w(root, ['round', 'start', '--survivors', 'x']);
  assert.notEqual(start.status, 0, 'a round never opens on a proof that ran no test');
  assert.match(start.stderr + start.stdout, /failed mechanically/);
  assert.equal(state(root)?.gate?.round, 1, 'the round did not advance');
  cleanup(root);
});

// ---------------------------------------------------------------------- AC-7

test('AC-7: phantomSurvivors returns the phantoms (path relativized by pkgDir) and survivors() drops them', async () => {
  const mod = await mutateLib();
  assert.equal(typeof mod.phantomSurvivors, 'function', 'gate-mutate.mjs exports phantomSurvivors');
  const pkgDir = '/abs/repo/server';
  const report = {
    files: {
      [`${pkgDir}/src/a.ts`]: {
        mutants: [ghost(2), withTests(3, 'Survived', 4), withTests(5, 'Killed', 3)],
      },
      'src/b.ts': { mutants: [ghost(8, { column: 3, mutatorName: 'StringLiteral' })] },
    },
  };
  assert.deepEqual(mod.phantomSurvivors(report, 'server', pkgDir), [
    { path: 'server/src/a.ts', line: 2, column: 7, status: 'Survived', mutator: 'ConditionalExpression', replacement: GHOST_REPL },
    { path: 'server/src/b.ts', line: 8, column: 3, status: 'Survived', mutator: 'StringLiteral', replacement: GHOST_REPL },
  ]);
  assert.deepEqual(mod.survivors(report, 'server', pkgDir), [
    { path: 'server/src/a.ts', line: 3, column: 1, status: 'Survived', mutator: 'ConditionalExpression', replacement: 'true' },
  ]);
});

// ---------------------------------------------------------------------- AC-8

test('AC-8: at the cap round a phantom in a file without risk axis still exits 2 and is not deferred', async () => {
  const { capFor } = await stateLib();
  const B = 'frontend/src/b.tsx';
  const root = mutationRepo({ [B]: 'export const b = 1;\n', 'frontend/src/b.test.tsx': "it('b', () => {});\n" });
  toImplementation(root);
  toRound1(root);
  // Round-1 fix window.
  write(root, B, 'export const b = 1;\nexport const b2 = 2;\n');
  openRoundWith(root, {
    FAKE_REPORTS: reports({ frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Killed')] } } } }),
  });
  assert.equal(state(root)?.gate?.round, 2);
  // Round-2 fix window; its premutate holds a real survivor (waived), so the
  // cap round's own run calls Stryker again instead of reusing it.
  write(root, B, 'export const b = 1;\nexport const b2 = 2;\nexport const b3 = (n: number) => n > 3;\n');
  openRoundWith(root, {
    FAKE_REPORTS: reports({ frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(3, 'Survived')] } } } }),
  });
  assert.equal(state(root)?.gate?.round, capFor('fix'), 'at the cap round');
  // pipeline-exemplos-autonomia AC-41: that survivor sits in a file without risk
  // axis, so it is only a warning and the premutate is clean — reusable. A
  // premutate taken mid-round proves another window (gate-conv-v2 AC-5), so the
  // cap round's own run still calls Stryker.
  const mid = w(root, ['round', 'premutate']);
  assert.ok(mid.status === 0 || mid.status === 1, `mid-round premutate: ${mid.stderr}${mid.stdout}`);

  const res = mutate(root, [], {
    FAKE_REPORTS: reports({ frontend: { files: { 'src/b.tsx': { mutants: [ghost(3)] } } } }),
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.ok(!at(res.json?.deferred).includes('frontend/src/b.tsx:3'), `not deferred: ${JSON.stringify(res.json?.deferred)}`);
  const reason = (res.json?.errors ?? []).find((e) => e?.pkg === 'frontend')?.reason ?? '';
  assert.ok(reason.includes('frontend/src/b.tsx:3'), JSON.stringify(res.json?.errors));
  assertNowhereButPhantoms(res.json, 'frontend/src/b.tsx:3');
  cleanup(root);
});
