// Self-test of gate-mutate-static-kit.mjs (the 3-pass fake Stryker): the fake is spawned directly, with
// no gate-mutate, so the later runs can trust what it does. Run:
// unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-kit.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATIC_STRYKER, STATIC_REASON, mut, plan, strykerEnv } from './gate-mutate-static-kit.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'static-kit-'));
  dirs.push(root);
  mkdirSync(join(root, 'server', 'src'), { recursive: true });
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  writeFileSync(join(root, 'fake-stryker.mjs'), STATIC_STRYKER);
  return root;
}

function call(root, planObj, { args = [], env = {} } = {}) {
  const r = spawnSync(process.execPath, [join(root, 'fake-stryker.mjs'), ...args], {
    cwd: join(root, 'server'),
    encoding: 'utf8',
    env: { ...process.env, ...strykerEnv(root), FAKE_PLAN: JSON.stringify(planObj), ...env },
  });
  const rep = join(root, 'server', 'reports', 'mutation', 'mutation.json');
  return { status: r.status, signal: r.signal, stdout: r.stdout, report: existsSync(rep) ? JSON.parse(readFileSync(rep, 'utf8')) : null };
}
const log = (root) =>
  readFileSync(join(root, 'fake.log'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
const progress = (root) => JSON.parse(readFileSync(join(root, 'progress.json'), 'utf8'));
const PLAN = plan({
  mutants: { 'src/a.ts': [mut({ line: 3, col: 14, endCol: 20, static: true, kills: ['src/b.spec.ts › neg'] }), mut({ line: 3, col: 15, endCol: 18, mutatorName: 'StringLiteral' })] },
  tests: { 'src/a.spec.ts': ['tag'], 'src/b.spec.ts': ['neg'] },
});

test('static kit: pass 1 (ignore) turns the static mutant Ignored, writes progress entries, nested range keeps both', () => {
  const root = sandbox();
  const progressFile = join(root, 'progress.json');
  const r = call(root, PLAN, { args: ['--mutate', 'src/a.ts:1-3'], env: { GATE_MUTATE_STATIC: 'ignore', GATE_MUTATE_PROGRESS: progressFile, GATE_MUTATE_TESTS: '["src/a.spec.ts","src/b.spec.ts"]' } });
  assert.equal(r.status, 0);
  const [stat, other] = r.report.files['src/a.ts'].mutants;
  assert.equal(stat.status, 'Ignored');
  assert.equal(stat.statusReason, STATIC_REASON);
  assert.equal(stat.static, true);
  assert.equal(other.static, undefined);
  assert.deepEqual(
    progress(root).entries.map((e) => [e.pass, e.status, e.static]),
    [
      [1, 'Ignored', true],
      [1, 'Survived', false],
    ]
  );
  assert.equal(log(root)[0].pass, 1);
});

test('static kit: pass 2 by column range, pass 3 on the second sight; the tests env decides the verdict', () => {
  const root = sandbox();
  const range = ['--mutate', 'src/a.ts:3:13-3:19'];
  const p2 = call(root, PLAN, { args: range, env: { GATE_MUTATE_TESTS: '["src/a.spec.ts"]' } });
  const m2 = p2.report.files['src/a.ts'].mutants;
  assert.equal(m2.length, 2, 'the nested mutant comes along in the range');
  assert.equal(m2[0].status, 'Survived', 'the own guard does not kill');
  const p3 = call(root, PLAN, { args: range, env: { GATE_MUTATE_TESTS: '["src/a.spec.ts","src/b.spec.ts"]' } });
  const m3 = p3.report.files['src/a.ts'].mutants[0];
  assert.equal(m3.status, 'Killed');
  const names = new Map(Object.entries(p3.report.testFiles).flatMap(([f, d]) => d.tests.map((t) => [t.id, `${f} › ${t.name}`])));
  assert.deepEqual(m3.killedBy.map((id) => names.get(id)), ['src/b.spec.ts › neg']);
  assert.deepEqual(
    log(root).map((c) => [c.pass, c.ranges]),
    [
      [2, ['src/a.ts:3:13-3:19']],
      [3, ['src/a.ts:3:13-3:19']],
    ]
  );
});

test('static kit: a line-range call without ignore is pass 0; `after` stops mid-pass with the progress written', () => {
  const root = sandbox();
  const p = plan({ ...PLAN, pass: { 0: { after: 1, exit: 1 } } });
  const progressFile = join(root, 'progress.json');
  const r = call(root, p, { args: ['--mutate', 'src/a.ts:1-3'], env: { GATE_MUTATE_PROGRESS: progressFile } });
  assert.equal(r.status, 1);
  assert.equal(r.report, null, 'no report after a failure');
  assert.equal(progress(root).entries.length, 1);
  assert.equal(log(root)[0].pass, 0);
});

test('static kit: oom prints the Stryker line and writes no report; signal kills the call', () => {
  const root = sandbox();
  const oom = call(root, plan({ ...PLAN, pass: { 1: { oom: 'stdout' } } }), { args: ['--mutate', 'src/a.ts:1-3'], env: { GATE_MUTATE_STATIC: 'ignore' } });
  assert.equal(oom.status, 1);
  assert.match(oom.stdout, /ran out of memory/);
  assert.equal(oom.report, null);
  const killed = call(sandbox(), plan({ ...PLAN, pass: { 1: { after: 1, signal: 'SIGKILL' } } }), { args: ['--mutate', 'src/a.ts:1-3'], env: { GATE_MUTATE_STATIC: 'ignore' } });
  assert.equal(killed.signal, 'SIGKILL');
});
