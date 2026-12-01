// Hotfix stryker-um-por-linha-e-mutante-llm, part 2: on the risk-axis files of
// the diff, a few mutants written by an agent that read the guarding tests are
// run against those tests. A survivor fails the gate like a Stryker survivor on
// a risk path.
//
// The break: Stryker's mutants are blind to the tests — with one mutant a line,
// nothing aims at what the existing suite lets through on a risk-axis file.
//
// llm-mutants.mjs is driven over the split fixture repo (server/src/a.ts names
// `contaId`: axis `perms`) with a fake test runner (GATE_LLM_RUNNER_CMD) that
// fails when the source holds a `kill` needle.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/llm-mutants.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { staticRepo, plan as strykerPlan, strykerEnv, childEnv, tmp, cleanupAll } from './gate-mutate-static-kit.mjs';
import { write } from './test-kit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = join(HERE, 'llm-mutants.mjs');
const SWITCH = 'GATE_LLM_MUTANTS';
const A = 'server/src/a.ts';
const STATE = '.claude/state/llm-mutants.json';
const BACKUP = '.claude/state/llm-mutants-backup.json';
const DOC = 'docs/fixes/2026-11-23-x.md';

const temps = [];
after(() => {
  cleanupAll();
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function lib() {
  let mod;
  try {
    mod = await import(pathToFileURL(MODULE).href);
  } catch (e) {
    assert.fail(`NotImplemented: llm-mutants.mjs is not there yet (${e.code})`);
  }
  return mod;
}

// ------------------------------------------------------------------ the fake test runner
// Called as the package's runner would be: `<runner args> --outputFile=<o> <tests…>`, cwd = the package.
// FAKE_LLM = { kill: [needle], broken: [needle], baselineRed: bool }: a `kill` needle in a source under src/
// fails one test, a `broken` needle makes the suite fail to load, `baselineRed` fails even untouched code.
const FAKE_RUNNER = String.raw`
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const cfg = JSON.parse(process.env.FAKE_LLM || '{}');
const args = process.argv.slice(2);
const out = (args.find((a) => a.startsWith('--outputFile=')) ?? '').slice('--outputFile='.length);
const tests = args.filter((a) => /\.(spec|test)\.[cm]?[jt]sx?$/.test(a));
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)])) : []);
const text = walk('src').filter((p) => !/\.(spec|test)\./.test(p)).map((p) => readFileSync(p, 'utf8')).join('\n');
const hit = (list) => (list ?? []).find((n) => text.includes(n)) ?? null;
const killed = hit(cfg.kill);
const broken = hit(cfg.broken);
appendFileSync(process.env.FAKE_LLM_LOG, JSON.stringify({ runner: args[0], tests, killed, broken, nodeOptions: process.env.NODE_OPTIONS ?? '' }) + '\n');
const failed = cfg.baselineRed || killed ? 1 : 0;
const report = broken
  ? { numTotalTests: 0, numPassedTests: 0, numFailedTests: 0, numFailedTestSuites: 1, testResults: [{ name: join(process.cwd(), tests[0] ?? ''), status: 'failed', message: 'SyntaxError', assertionResults: [] }] }
  : { numTotalTests: 2, numPassedTests: 2 - failed, numFailedTests: failed, numFailedTestSuites: failed,
      testResults: [{ name: join(process.cwd(), tests[0] ?? ''), status: failed ? 'failed' : 'passed', message: '',
        assertionResults: [{ fullName: 'a refuses another conta', status: failed ? 'failed' : 'passed' }, { fullName: 'a other', status: 'passed' }] }] };
if (out) writeFileSync(out, JSON.stringify(report));
process.exit(failed || broken ? 1 : 0);
`;

// The fixture: server/src/a.ts (3 changed lines, axis perms, guarded by src/a.spec.ts) plus `more` files.
function repo(more = [], opts = {}) {
  assert.ok(existsSync(MODULE), 'NotImplemented: llm-mutants.mjs is not there yet');
  const { root, before } = staticRepo([{ rel: 'src/a.ts' }, ...more], opts);
  write(root, 'fake-runner.mjs', FAKE_RUNNER);
  appendFileSync(join(root, '.gitignore'), 'fake-runner.mjs\nfake-llm.log\nmutants.json\n');
  const slot = tmp('llm-slot-');
  temps.push(slot);
  return { root, before, slot };
}

function cli(fx, args, { fake = {}, env = {} } = {}) {
  const r = spawnSync(process.execPath, [join(fx.root, '.claude', 'hooks', 'llm-mutants.mjs'), ...args], {
    cwd: fx.root,
    encoding: 'utf8',
    timeout: 120000,
    env: childEnv({
      HEAVY_SLOT_DIR: fx.slot,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      GATE_LLM_RUNNER_CMD: join(fx.root, 'fake-runner.mjs'),
      FAKE_LLM: JSON.stringify(fake),
      FAKE_LLM_LOG: join(fx.root, 'fake-llm.log'),
      [SWITCH]: undefined,
      ...env,
    }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const show = (r) => `${r.status}\n${r.stdout}\n${r.stderr}`;
const runnerCalls = (fx) => {
  const f = join(fx.root, 'fake-llm.log');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const submit = (fx, input) => {
  write(fx.root, 'mutants.json', JSON.stringify(input));
  const r = cli(fx, ['submit', 'mutants.json']);
  assert.equal(r.status, 0, show(r));
  return r;
};
// Line 2 of the fixture source: `export const src_a_2 = 2 + 1;`
const M = (over = {}) => ({ file: A, function: 'src_a_2', original: 'src_a_2 = 2 + 1', replacement: 'src_a_2 = 2 - 1', why: 'no test reads the sign', ...over });

// ------------------------------------------------------------------ pure rules

const SRC = ['export function allow(contaId, dono) {', '  if (contaId === dono) return true;', '  return false;', '}', 'export const same = (a, b) => a === b;', ''].join('\n');
const TARGETS = [{ path: 'server/src/p.ts', ranges: [[1, 3]] }];
const reader = (p) => (p === 'server/src/p.ts' ? SRC : null);
const good = (over = {}) => ({ file: 'server/src/p.ts', function: 'allow', original: 'contaId === dono', replacement: 'contaId !== dono', why: 'w', ...over });

test('validateMutants accepts a mutant of a changed line and locates it by its text', async () => {
  const { validateMutants, mutantId } = await lib();
  const out = validateMutants({ mutants: [good()] }, TARGETS, reader);
  assert.deepEqual(out.rejected, []);
  assert.equal(out.valid.length, 1);
  const [m] = out.valid;
  assert.equal(m.path, 'server/src/p.ts');
  assert.equal(m.line, 2);
  assert.equal(m.id, mutantId('server/src/p.ts', 'contaId === dono', 'contaId !== dono'));
  assert.match(m.id, /^llm:[0-9a-f]{8}$/);
  assert.notEqual(m.id, mutantId('server/src/p.ts', 'contaId === dono', 'true'));
});

test('validateMutants rejects what cannot be run or is not the item’s to prove', async () => {
  const { validateMutants } = await lib();
  const reasonOf = (m) => {
    const out = validateMutants({ mutants: [m] }, TARGETS, reader);
    assert.equal(out.valid.length, 0, JSON.stringify(m));
    assert.equal(out.rejected.length, 1);
    assert.equal(out.rejected[0].index, 0);
    return out.rejected[0].reason;
  };
  assert.equal(reasonOf(good({ file: 'server/src/other.ts' })), 'not-a-target');
  assert.equal(reasonOf(good({ original: 'contaId == dono' })), 'not-found');
  assert.equal(reasonOf(good({ original: '===', replacement: '!==' })), 'ambiguous');
  assert.equal(reasonOf(good({ replacement: 'contaId === dono' })), 'no-change');
  // line 5 is outside the changed lines 1–3
  assert.equal(reasonOf(good({ function: 'same', original: 'a === b', replacement: 'a !== b' })), 'outside-diff');
  assert.equal(reasonOf(good({ function: '' })), 'malformed');
  assert.equal(reasonOf({ file: 'server/src/p.ts', original: 'return false' }), 'malformed');
  assert.equal(reasonOf('not an object'), 'malformed');
});

test('validateMutants keeps at most three mutants of one function and drops a repeat', async () => {
  const { validateMutants, MAX_PER_FUNCTION } = await lib();
  assert.equal(MAX_PER_FUNCTION, 3);
  const four = [
    good(),
    good({ original: 'return true', replacement: 'return false' }),
    good({ original: 'return false;', replacement: 'return true;' }),
    good({ original: 'allow(contaId, dono)', replacement: 'allow(dono, contaId)' }),
  ];
  const out = validateMutants({ mutants: [...four, good()] }, TARGETS, reader);
  assert.equal(out.valid.length, 3);
  assert.deepEqual(out.rejected.map((r) => [r.index, r.reason]), [[3, 'over-cap'], [4, 'duplicate']]);
});

test('applyMutant swaps the one occurrence and nothing else', async () => {
  const { applyMutant } = await lib();
  const text = applyMutant(SRC, { original: 'contaId === dono', replacement: 'contaId !== dono' });
  assert.equal(text, SRC.replace('contaId === dono', 'contaId !== dono'));
  assert.equal(text.length, SRC.length);
});

test('classifyRun: a failing test kills, a suite that did not load proves nothing', async () => {
  const { classifyRun } = await lib();
  const report = (o) => ({ numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numFailedTestSuites: 0, testResults: [], ...o });
  const failing = report({ numPassedTests: 1, numFailedTests: 1, numFailedTestSuites: 1, testResults: [{ name: '/x/a.spec.ts', assertionResults: [{ fullName: 'a refuses', status: 'failed' }] }] });
  assert.deepEqual(classifyRun({ report: failing, timedOut: false }), { status: 'killed', killedBy: 'a refuses' });
  assert.deepEqual(classifyRun({ report: report({}), timedOut: false }), { status: 'survived' });
  assert.deepEqual(classifyRun({ report: report({ numTotalTests: 0, numPassedTests: 0, numFailedTestSuites: 1 }), timedOut: false }), { status: 'invalid', reason: 'suite-did-not-load' });
  assert.deepEqual(classifyRun({ report: report({ numTotalTests: 0, numPassedTests: 0 }), timedOut: false }), { status: 'invalid', reason: 'no-test-ran' });
  // an endless loop is a kill, as in Stryker
  assert.deepEqual(classifyRun({ report: null, timedOut: true }), { status: 'killed', killedBy: 'timeout' });
  assert.deepEqual(classifyRun({ report: null, timedOut: false }), { status: 'error', reason: 'runner produced no report' });
});

test('llmMutantsLine: the FACTS line of each outcome, none when no risk-axis file changed', async () => {
  const { llmMutantsLine } = await lib();
  const base = { targets: 2, mutants: 3, killed: 3, survived: 0, unjustified: [], justified: [], missing: [], rejected: [], skipped: [], notCovered: [], errors: [] };
  assert.equal(llmMutantsLine({ ...base, status: 'not-needed', targets: 0, mutants: 0, killed: 0 }), null);
  assert.equal(llmMutantsLine({ ...base, status: 'ok' }), 'ok — 3 mutants on 2 risk-axis files: 3 killed');
  assert.match(llmMutantsLine({ ...base, status: 'off' }), /^off \(GATE_LLM_MUTANTS=off\) — 2 risk-axis files/);
  const missing = llmMutantsLine({ ...base, status: 'missing', missing: ['server/src/a.ts'], rejected: [{ index: 0, path: 'server/src/a.ts', reason: 'not-found' }] });
  assert.match(missing, /^MISSING — no valid mutant for server\/src\/a\.ts/);
  assert.ok(missing.includes('rejected server/src/a.ts — not-found'), missing);
  const fail = llmMutantsLine({
    ...base,
    status: 'fail',
    killed: 1,
    survived: 2,
    unjustified: [{ id: 'llm:0a1b2c3d', path: 'server/src/a.ts', line: 2, function: 'f', replacement: 'x - 1' }],
    justified: [{ id: 'llm:ffffffff', path: 'server/src/a.ts', line: 3, justification: 'same value' }],
  });
  assert.match(fail, /^FAIL — /);
  assert.ok(fail.includes('server/src/a.ts:2 — llm:0a1b2c3d → x - 1'), fail);
  assert.ok(fail.includes('justified server/src/a.ts:3 — llm:ffffffff — same value'), fail);
  assert.match(llmMutantsLine({ ...base, status: 'error', errors: [{ reason: 'baseline red: server/src/a.spec.ts' }] }), /^FAIL — error: baseline red: server\/src\/a\.spec\.ts/);
  const noted = llmMutantsLine({ ...base, status: 'ok', skipped: [{ path: 'server/src/b.ts', reason: 'only a comment changed' }], notCovered: [{ path: '.claude/hooks/x.mjs', reason: 'no-runner' }] });
  assert.ok(noted.includes('skipped server/src/b.ts — only a comment changed'), noted);
  assert.ok(noted.includes('notCovered .claude/hooks/x.mjs — no-runner'), noted);
});

// ------------------------------------------------------------------ plan

test('plan lists the risk-axis sources of the diff with their changed lines and guarding tests', () => {
  const fx = repo([{ rel: 'src/plain.ts', axis: false }], { change: { '.claude/hooks/zz-new.mjs': 'export const lockId = 1;\n' } });
  const r = cli(fx, ['plan']);
  assert.equal(r.status, 0, show(r));
  assert.equal(r.json.needed, true);
  assert.equal(r.json.cap, 3);
  assert.deepEqual(r.json.targets, [{ path: A, axes: ['perms'], ranges: [[1, 3]], tests: ['server/src/a.spec.ts'] }]);
  // a risk-axis file no package runner can test is named, never silently left out
  assert.deepEqual(r.json.notCovered, [{ path: '.claude/hooks/zz-new.mjs', reason: 'no-runner' }]);
});

test('plan needs nothing when the diff touches no risk-axis source', () => {
  const { root } = staticRepo([{ rel: 'src/plain.ts', axis: false }]);
  assert.ok(existsSync(MODULE), 'NotImplemented: llm-mutants.mjs is not there yet');
  const slot = tmp('llm-slot-');
  temps.push(slot);
  const fx = { root, slot };
  const p = cli(fx, ['plan']);
  assert.equal(p.status, 0, show(p));
  assert.equal(p.json.needed, false);
  assert.deepEqual(p.json.targets, []);
  const r = cli(fx, ['run']);
  assert.equal(r.status, 0, show(r));
  assert.equal(r.json.status, 'not-needed');
});

// ------------------------------------------------------------------ run

test('run without a submitted mutant for a risk-axis file is MISSING and exits 1', () => {
  const fx = repo();
  const r = cli(fx, ['run']);
  assert.equal(r.status, 1, show(r));
  assert.equal(r.json.status, 'missing');
  assert.deepEqual(r.json.missing, [A]);
  assert.deepEqual(runnerCalls(fx), [], 'nothing to run');
});

test('a mutant a guarding test kills passes; the source is put back as it was', () => {
  const fx = repo();
  submit(fx, { mutants: [M()] });
  const r = cli(fx, ['run'], { fake: { kill: ['2 - 1'] } });
  assert.equal(r.status, 0, show(r));
  assert.equal(r.json.status, 'ok');
  assert.equal(r.json.targets, 1);
  assert.equal(r.json.mutants, 1);
  assert.equal(r.json.killed, 1);
  assert.equal(r.json.survived, 0);
  assert.equal(r.json.ran, 1);
  assert.equal(readFileSync(join(fx.root, A), 'utf8'), fx.before['src/a.ts']);
  assert.equal(existsSync(join(fx.root, BACKUP)), false);
  const calls = runnerCalls(fx);
  // the untouched code first (the tests must be green before a mutant means anything), then the mutant
  assert.deepEqual(calls.map((c) => c.killed), [null, '2 - 1']);
  for (const c of calls) {
    assert.equal(c.runner, 'jest');
    assert.deepEqual(c.tests, ['src/a.spec.ts'], 'only the tests that guard the mutated file');
  }
});

test('a surviving mutant fails; justified under `## Mutantes equivalentes` with its id, it passes', () => {
  const fx = repo();
  submit(fx, { mutants: [M()] });
  const r = cli(fx, ['run']);
  assert.equal(r.status, 1, show(r));
  assert.equal(r.json.status, 'fail');
  assert.equal(r.json.survived, 1);
  assert.equal(r.json.unjustified.length, 1);
  const [s] = r.json.unjustified;
  assert.deepEqual({ path: s.path, line: s.line, function: s.function, replacement: s.replacement }, { path: A, line: 2, function: 'src_a_2', replacement: 'src_a_2 = 2 - 1' });
  assert.match(s.id, /^llm:[0-9a-f]{8}$/);

  // the path:line alone is a Stryker justification — it does not cover this mutant
  appendFileSync(join(fx.root, DOC), `\n## Mutantes equivalentes\n- \`${A}:2\` — o sinal não muda o resultado\n`);
  const still = cli(fx, ['run']);
  assert.equal(still.json.status, 'fail', show(still));

  appendFileSync(join(fx.root, DOC), `- \`${A}:2\` — ${s.id} — o valor nunca é lido\n`);
  const ok = cli(fx, ['run']);
  assert.equal(ok.status, 0, show(ok));
  assert.equal(ok.json.status, 'ok');
  assert.deepEqual(ok.json.unjustified, []);
  assert.equal(ok.json.justified.length, 1);
  assert.equal(ok.json.justified[0].id, s.id);
  assert.ok(ok.json.justified[0].justification.includes('o valor nunca é lido'));
});

test('a mutant on a risk-axis file no test guards survives without a run', () => {
  const fx = repo([{ rel: 'src/lonely.ts', spec: false }]);
  submit(fx, {
    mutants: [M(), { file: 'server/src/lonely.ts', function: 'src_lonely_1', original: 'src_lonely_1 = 1 + 1', replacement: 'src_lonely_1 = 1 - 1', why: 'w' }],
  });
  const r = cli(fx, ['run'], { fake: { kill: ['2 - 1'] } });
  assert.equal(r.status, 1, show(r));
  assert.equal(r.json.status, 'fail');
  assert.equal(r.json.killed, 1);
  assert.deepEqual(r.json.unjustified.map((s) => [s.path, s.reason]), [['server/src/lonely.ts', 'no-test']]);
  assert.equal(runnerCalls(fx).some((c) => c.tests.length === 0), false, 'the runner is never called with no test');
});

test('a mutant that breaks the suite is rejected, and a file left with no valid mutant is MISSING', () => {
  const fx = repo();
  submit(fx, { mutants: [M({ replacement: 'src_a_2 = 2 +' }), M({ original: 'nowhere', replacement: 'x' })] });
  const r = cli(fx, ['run'], { fake: { broken: ['2 +\n', '2 +;'] } });
  assert.equal(r.status, 1, show(r));
  assert.equal(r.json.status, 'missing');
  assert.deepEqual(r.json.missing, [A]);
  assert.deepEqual(r.json.rejected.map((x) => x.reason).sort(), ['not-found', 'suite-did-not-load']);
  assert.equal(r.json.killed, 0);
  assert.equal(readFileSync(join(fx.root, A), 'utf8'), fx.before['src/a.ts']);
});

test('a file skipped with a reason is not MISSING; a skip without a reason is rejected', () => {
  const fx = repo();
  submit(fx, { mutants: [], skip: [{ file: A, reason: 'só comentário mudou' }] });
  const r = cli(fx, ['run']);
  assert.equal(r.status, 0, show(r));
  assert.equal(r.json.status, 'ok');
  assert.deepEqual(r.json.skipped, [{ path: A, reason: 'só comentário mudou' }]);

  submit(fx, { mutants: [], skip: [{ file: A, reason: '  ' }] });
  const bad = cli(fx, ['run']);
  assert.equal(bad.status, 1, show(bad));
  assert.equal(bad.json.status, 'missing');
});

test('a verdict is reused while the source and its tests are the same, and run again when a test changes', () => {
  const fx = repo();
  submit(fx, { mutants: [M()] });
  const first = cli(fx, ['run']);
  assert.equal(first.json.status, 'fail', show(first));
  const n = runnerCalls(fx).length;
  assert.equal(n, 2);

  const again = cli(fx, ['run']);
  assert.equal(again.json.status, 'fail', show(again));
  assert.equal(again.json.ran, 0);
  assert.equal(runnerCalls(fx).length, n, 'nothing changed: the runner is not called');

  // the implementer adds the killing test
  write(fx.root, 'server/src/a.spec.ts', "it('src/a', () => {});\nit('a refuses another conta', () => {});\n");
  const fixed = cli(fx, ['run'], { fake: { kill: ['2 - 1'] } });
  assert.equal(fixed.status, 0, show(fixed));
  assert.equal(fixed.json.status, 'ok');
  assert.equal(fixed.json.ran, 1);
  assert.equal(fixed.json.killed, 1);
});

test('guarding tests red on the untouched code: an error, exit 2, no mutant applied', () => {
  const fx = repo();
  submit(fx, { mutants: [M()] });
  const r = cli(fx, ['run'], { fake: { baselineRed: true } });
  assert.equal(r.status, 2, show(r));
  assert.equal(r.json.status, 'error');
  assert.match(r.json.errors[0].reason, /baseline/);
  assert.equal(runnerCalls(fx).length, 1, 'only the baseline ran');
  assert.equal(r.json.killed, 0);
});

test('GATE_LLM_MUTANTS=off runs nothing and says so', () => {
  const fx = repo();
  const r = cli(fx, ['run'], { env: { [SWITCH]: 'off' } });
  assert.equal(r.status, 0, show(r));
  assert.equal(r.json.status, 'off');
  assert.equal(r.json.targets, 1);
  assert.deepEqual(runnerCalls(fx), []);
});

test('submit replaces the list, keeps it in the state dir and refuses what is not a list of mutants', () => {
  const fx = repo();
  const r = submit(fx, { mutants: [M()], skip: [] });
  assert.deepEqual(r.json, { submitted: 1, skip: 0 });
  assert.equal(JSON.parse(readFileSync(join(fx.root, STATE), 'utf8')).submitted.mutants.length, 1);
  submit(fx, { mutants: [M(), M({ original: 'src_a_3 = 3 + 1', replacement: 'src_a_3 = 3 - 1', function: 'src_a_3' })] });
  assert.equal(JSON.parse(readFileSync(join(fx.root, STATE), 'utf8')).submitted.mutants.length, 2);
  write(fx.root, 'mutants.json', '{ "mutants": "all of them" }');
  const bad = cli(fx, ['submit', 'mutants.json']);
  assert.equal(bad.status, 2, show(bad));
  assert.equal(JSON.parse(readFileSync(join(fx.root, STATE), 'utf8')).submitted.mutants.length, 2, 'the list in place stays');
});

// A run killed between "mutate" and "restore" leaves the mutated source: the next command puts it back.
test('a source left mutated by a dead run is restored from the backup by the next command', () => {
  const fx = repo();
  const original = fx.before['src/a.ts'];
  write(fx.root, A, original.replace('2 + 1', '2 - 1'));
  write(fx.root, BACKUP, JSON.stringify({ path: A, content: original }));
  const r = cli(fx, ['plan']);
  assert.equal(r.status, 0, show(r));
  assert.equal(readFileSync(join(fx.root, A), 'utf8'), original);
  assert.equal(existsSync(join(fx.root, BACKUP)), false);
});

// ------------------------------------------------------------------ the mechanic

function mechanic(fx, fake = {}) {
  const r = spawnSync(process.execPath, [join(fx.root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--json'], {
    cwd: fx.root,
    encoding: 'utf8',
    timeout: 170000,
    env: childEnv({
      HEAVY_SLOT_DIR: fx.slot,
      GATE_MUTATE_SAMPLE: undefined,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(fx.root),
      FAKE_PLAN: JSON.stringify(strykerPlan({})),
      GATE_LLM_RUNNER_CMD: join(fx.root, 'fake-runner.mjs'),
      FAKE_LLM: JSON.stringify(fake),
      FAKE_LLM_LOG: join(fx.root, 'fake-llm.log'),
      [SWITCH]: undefined,
    }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('gate-mechanic runs the LLM mutants and puts their line in the FACTS', async () => {
  const { renderFacts, mechanicFailed } = await import(pathToFileURL(join(HERE, 'gate-mechanic.mjs')).href);
  const fx = repo();
  const none = mechanic(fx);
  assert.match(String(none.json?.llmMutants), /^MISSING — no valid mutant for server\/src\/a\.ts/, show(none));
  assert.ok(renderFacts(none.json).includes(`- LLM mutants: ${none.json.llmMutants}`));

  submit(fx, { mutants: [M()] });
  const killed = mechanic(fx, { kill: ['2 - 1'] });
  assert.equal(killed.json?.llmMutants, 'ok — 1 mutant on 1 risk-axis file: 1 killed', show(killed));
  assert.equal(readFileSync(join(fx.root, A), 'utf8'), fx.before['src/a.ts']);

  // the verdict of the mechanic: MISSING and FAIL fail it, ok does not
  const facts = { commands: [], llmMutants: killed.json.llmMutants };
  assert.equal(mechanicFailed(facts), false);
  assert.equal(mechanicFailed({ commands: [] }), false);
  assert.equal(mechanicFailed({ ...facts, llmMutants: none.json.llmMutants }), true);
  assert.equal(mechanicFailed({ ...facts, llmMutants: 'FAIL — 1 unjustified survivor: server/src/a.ts:2 — llm:0a1b2c3d → x' }), true);
  assert.equal(mechanicFailed({ ...facts, llmMutants: 'off (GATE_LLM_MUTANTS=off) — 1 risk-axis file without LLM mutants' }), false);
});

test('FACTS of an item with no risk-axis source carry no LLM mutants line', async () => {
  const { renderFacts } = await import(pathToFileURL(join(HERE, 'gate-mechanic.mjs')).href);
  assert.ok(existsSync(MODULE), 'NotImplemented: llm-mutants.mjs is not there yet');
  const { root } = staticRepo([{ rel: 'src/plain.ts', axis: false }]);
  write(root, 'fake-runner.mjs', FAKE_RUNNER);
  const slot = tmp('llm-slot-');
  temps.push(slot);
  const r = mechanic({ root, slot });
  assert.ok(r.json, show(r));
  assert.equal('llmMutants' in r.json, false);
  assert.equal(renderFacts(r.json).includes('LLM mutants'), false);
});

// ------------------------------------------------------------------ the agent that writes them

test('the mutant-writer agent exists, reads only, and answers in the shape submit takes', () => {
  const file = join(HERE, '..', 'agents', 'mutant-writer.md');
  assert.ok(existsSync(file), 'NotImplemented: .claude/agents/mutant-writer.md is not there yet');
  const md = readFileSync(file, 'utf8');
  const fm = Object.fromEntries(
    md.split('---')[1].trim().split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]),
  );
  assert.equal(fm.name, 'mutant-writer');
  assert.equal(fm.model, 'sonnet');
  assert.equal(fm.effort, 'high');
  assert.equal(fm.tools, 'Read, Grep, Glob', 'it reads code and tests; it never edits or runs anything');
  for (const key of ['"mutants"', '"file"', '"function"', '"original"', '"replacement"', '"why"', '"skip"']) assert.ok(md.includes(key), `names the field ${key}`);
});
