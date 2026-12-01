// Fix: gate-convergencia-v2 — regression tests for the findings CONFIRMED in
// gate round 1 (docs/fixes/2026-09-24-gate-convergencia-v2.md › Rodadas do
// portão). Each test is a judge's or refuter's RED repro, named by the AC it
// defends.
// Run: node --test .claude/hooks/gate-conv-v2-r1.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import * as kit from './test-kit.mjs';
import { legacyItem } from './heavy-kit.mjs';
import { isAridLine, guardingTests } from './gate-mutate.mjs';

const { mutationRepo, strykerEnv, wf, write, featureDoc, FAKE_STRYKER, mutantAt, strykerCalls } = kit;
const SPEC_MUTANTS = '**Mutantes de spec:** não';
const RF = ['readFile', 'Sync'].join('');
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));
const state = (root) => w(root, ['get']).json;
const ok = (r, what) => {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
};
const childEnv = (root, env = {}) => ({
  ...process.env,
  CLAUDE_CODE_SESSION_ID: 's-1',
  CLAUDE_CODE_CHILD_SESSION: '',
  ...strykerEnv(root, env),
});
const mutate = (root, args = [], env = {}) => {
  const r = spawnSync('node', [join(root, '.claude/hooks/gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: childEnv(root, env),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* not JSON */
  }
  return { ...r, json };
};

const NO_TEST = { 'server/src/a.ts': 'export const a = 1;\n', 'notes.txt': 'one\n' };

// pipeline-exemplos-autonomia: these fixtures only need to reach a later stage,
// so the item is one from before flow 2 (no published and approved spec asked).
function toImplementation(root) {
  const doc = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start').json.artifacts.doc;
  legacyItem(root);
  write(root, doc, featureDoc({ extra: SPEC_MUTANTS }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'f', '--no-spec-mutants', 'f']), 'stage implementation');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  return doc;
}

function toRound1(root) {
  toImplementation(root);
  const pre = w(root, ['round', 'premutate']);
  ok(w(root, ['stage', 'validation', ...(pre.status === 1 ? ['--survivors', 'fixture'] : [])]), 'stage validation');
  ok(w(root, ['round', 'start']), 'round start');
}

// ---------------------------------------------------------------- F1 (AC-3/AC-4)

test('gate-conv-v2 AC-3: after a rewind from an open round, a fresh premutate lets the item back into validation', () => {
  const root = mutationRepo(NO_TEST);
  toRound1(root);
  ok(w(root, ['stage', 'implementation', '--rewind', 'lacuna de spec aceita']), 'rewind');
  write(root, 'server/src/a.ts', 'export const a = 2;\n');
  const pre = w(root, ['round', 'premutate']);
  assert.ok([0, 1].includes(pre.status), pre.stderr);
  const back = w(root, ['stage', 'validation', '--survivors', 'fixture']);
  assert.equal(back.status, 0, back.stderr);
  // The window the next round closes is the open round's: round 2 opens.
  const r2 = w(root, ['round', 'start']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.json?.round, 2);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-3: docs → validation after the docs stage wrote docs re-enters with a premutate taken at docs', () => {
  const root = mutationRepo(NO_TEST);
  toRound1(root);
  ok(w(root, ['stage', 'docs']), 'stage docs');
  write(root, 'docs/knowledge/card.md', '# card\n');
  ok(w(root, ['round', 'premutate']), 'round premutate at docs');
  const back = w(root, ['stage', 'validation', '--rewind', 'usuário achou problema']);
  assert.equal(back.status, 0, back.stderr);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------- F2 / F3 (AC-6)

test('gate-conv-v2 AC-6: parentheses inside strings and comments do not open or close an arid call', () => {
  const src = [
    'items.forEach((it) => {', // 1
    "  this.logger.debug('processing (' + it.id);", // 2
    '  if (it.qty > 0) total += it.qty;', // 3
    '});', // 4
  ].join('\n');
  assert.equal(isAridLine(src, 2), true);
  assert.equal(isAridLine(src, 3), false);

  const commented = ['promise.then((x) => {', '  // this.logger.debug(', '  if (x.amount > limit) block();', '});'].join('\n');
  assert.equal(isAridLine(commented, 3), false);

  const blockComment = ['run(() => {', '  /* console.log( */', '  if (a > b) go();', '});'].join('\n');
  assert.equal(isAridLine(blockComment, 3), false);

  const multi = ['this.logger.debug({', "  msg: 'close ) here',", '  big: a > 10,', '});', 'return a > 10;'].join('\n');
  assert.equal(isAridLine(multi, 3), true, 'still inside the call after a `)` in a string');
  assert.equal(isAridLine(multi, 5), false);
});

test('gate-conv-v2 AC-6: code before the opener on the same line is not arid unless the mutant column sits inside the call', () => {
  const src = "if (user == null) this.logger.warn('no user');";
  assert.equal(isAridLine(src, 1), false);
  const opener = src.indexOf('this.logger.warn(');
  assert.equal(isAridLine(src, 1, opener + "this.logger.warn('".length + 1), true, 'column inside the call');
  assert.equal(isAridLine(src, 1, src.indexOf('user') + 1), false, 'column in the condition');
});

const B = 'server/src/b.ts';
// pipeline-exemplos-autonomia AC-41: a survivor only fails the run in a file
// with a risk axis, so the fixture source names `contaId` (axis `perms`).
const HEAD = 'export function b(x: number, logger: { debug: (m: unknown) => void }) { // contaId';

test('gate-conv-v2 AC-6: an untested range is arid only when every line of it is — a log line first does not hide the block', () => {
  for (const [label, body, want] of [
    ['log first', ['  logger.debug(x);', '  if (x === 10) return 7;', '  return 3;'], 1],
    ['only logs', ['  logger.debug(x);', '  logger.debug(x + 1);'], 0],
  ]) {
    const root = mutationRepo({ [B]: `${HEAD}\n}\n` });
    toImplementation(root);
    write(root, B, [HEAD, ...body, '}', ''].join('\n'));
    const m = mutate(root, ['--pending'], { FAKE_REPORTS: '{}' });
    assert.equal(m.status, want, `${label}: ${m.stdout}`);
    const p = w(root, ['round', 'premutate'], { FAKE_REPORTS: '{}' });
    assert.equal(p.status, want, `${label} premutate`);
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- F5 (AC-1)

test('gate-conv-v2 AC-1: a git failure (pruned round photograph) exits 2 with a reason, and premutate records it as mechanical', () => {
  const root = mutationRepo({ ...NO_TEST, 'server/src/a.spec.ts': 'export const t = 0;\n' });
  toRound1(root);
  kit.git(root, ['prune', '--expire=now']);
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  const m = mutate(root, ['--pending']);
  assert.equal(m.status, 2, m.stderr);
  assert.ok((m.json?.errors ?? []).some((e) => /git/.test(e.reason)), m.stdout);
  const p = w(root, ['round', 'premutate']);
  assert.equal(p.status, 2);
  assert.equal(state(root)?.gate?.premutate?.exit, 2);
  const start = w(root, ['round', 'start', '--survivors', 'waive']);
  assert.notEqual(start.status, 0);
  assert.match(start.stderr, /mechanically/);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------- F6 (AC-2)

test('gate-conv-v2 AC-2: a wf write made while round premutate runs Stryker is not lost', async () => {
  const slow = FAKE_STRYKER.replace('process.exit(', 'await new Promise((r) => setTimeout(r, 1500));\nprocess.exit(');
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': 'it(1)\n', 'fake-stryker.mjs': slow });
  const env = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } }) };
  const doc = ok(w(root, ['start', 'x', 'fix', 'auto'], env), 'start').json.artifacts.doc;
  legacyItem(root);
  write(root, doc, featureDoc({ extra: SPEC_MUTANTS }));
  ok(w(root, ['stage', 'tests'], env), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'f', '--no-spec-mutants', 'f'], env), 'stage implementation');
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  const child = spawn('node', [join(root, '.claude/hooks/wf.mjs'), 'round', 'premutate'], { cwd: root, env: childEnv(root, env) });
  const done = new Promise((r) => child.on('exit', r));
  await new Promise((r) => setTimeout(r, 400));
  ok(w(root, ['mode', 'pause'], env), 'mode pause');
  ok(w(root, ['model', 'preflight', 'opus-x'], env), 'model preflight');
  assert.equal(await done, 0);
  assert.ok(strykerCalls(root).length >= 1, 'Stryker ran');
  const s = state(root);
  assert.equal(s.mode, 'pause');
  assert.equal(s.models?.preflight, 'opus-x');
  assert.equal(s.gate?.premutate?.exit, 0);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------- F4 (AC-10)

test('gate-conv-v2 AC-10: retry accepts only config or environment changes', () => {
  const refused = [
    ['server/prisma/schema.prisma', 'model X { id Int @id }\n'],
    ['server/prisma/migrations/20260928_add/migration.sql', 'SELECT 1;\n'],
    ['.claude/skills/_pipeline/gate.md', '# gate\n'],
    ['.claude/agents/validator-judge.md', '# judge\n'],
    ['scripts/e2e/run.mjs', 'export {};\n'],
  ];
  for (const [rel, text] of refused) {
    const root = mutationRepo(NO_TEST);
    toRound1(root);
    const before = JSON.stringify(state(root)?.gate);
    write(root, rel, text);
    const r = w(root, ['round', 'retry', 'timeout do Stryker']);
    assert.notEqual(r.status, 0, `${rel} is a fix, not a retry`);
    assert.equal(JSON.stringify(state(root)?.gate), before, rel);
    rmSync(root, { recursive: true, force: true });
  }
  for (const [rel, text] of [
    ['server/package.json', '{ "name": "server" }\n'],
    ['server/stryker.config.mjs', 'export default {};\n'],
    ['docker-compose.yaml', 'services: {}\n'],
    ['.env.example', 'A=1\n'],
  ]) {
    const root = mutationRepo(NO_TEST);
    toRound1(root);
    write(root, rel, text);
    const r = w(root, ['round', 'retry', 'registry 401']);
    assert.equal(r.status, 0, `${rel}: ${r.stderr}`);
    rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- minors

test('gate-conv-v2 AC-4: --survivors on a clean premutate records no waiver', () => {
  const root = mutationRepo({ 'notes.txt': 'one\n' });
  toImplementation(root);
  write(root, 'notes.txt', 'two\n');
  ok(w(root, ['round', 'premutate']), 'premutate clean');
  ok(w(root, ['stage', 'validation']), 'stage validation');
  ok(w(root, ['round', 'start', '--survivors', 'nada a dispensar']), 'round start');
  assert.deepEqual(state(root)?.gate?.premutateWaivers ?? [], []);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-5: a tree changed after round start is exit 2 even with a clean premutate to reuse', () => {
  const root = mutationRepo({ ...NO_TEST, 'server/src/a.spec.ts': 'it(1)\n' });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  const env = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } }) };
  ok(w(root, ['round', 'premutate'], env), 'premutate');
  ok(w(root, ['stage', 'validation'], env), 'stage validation');
  ok(w(root, ['round', 'start'], env), 'round start');
  write(root, 'server/src/a.ts', 'export const a = 3;\nexport const z = 2;\n');
  const m = mutate(root, [], env);
  assert.equal(m.status, 2, m.stdout);
  assert.notEqual(m.json?.reused, 'premutate');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-5: a premutate of the same tree but the wrong window (taken mid-round) is not reused', () => {
  const root = mutationRepo({ ...NO_TEST, 'server/src/a.spec.ts': 'it(1)\n' });
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  const env = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } }) };
  ok(w(root, ['round', 'premutate'], env), 'premutate');
  ok(w(root, ['stage', 'validation'], env), 'stage validation');
  ok(w(root, ['round', 'start'], env), 'round start');
  // Same tree, but proven as round 1's window (empty) — not round 1's round-0 window.
  ok(w(root, ['round', 'premutate'], env), 'premutate mid-round');
  assert.equal(state(root)?.gate?.premutate?.round, 1);
  const calls = strykerCalls(root).length;
  const m = mutate(root, [], env);
  assert.equal(m.status, 0, m.stdout);
  assert.notEqual(m.json?.reused, 'premutate');
  assert.equal(strykerCalls(root).length, calls + 1, 'Stryker ran for the round');
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-7: --pending defers nothing, even when the open round is the last', () => {
  // AC-41: `setInterval(` gives the file a risk axis (`concurrency`), so its survivor is still unjustified.
  const root = mutationRepo({
    'frontend/src/b.tsx': 'export const b = 1; // setInterval(\n',
    'frontend/src/b.test.tsx': "it('b', () => {});\n",
    'notes.txt': 'one\n',
  });
  toImplementation(root);
  const rep = JSON.stringify({ frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Survived')] } } } });
  write(root, 'frontend/src/b.tsx', 'export const b = 1; // setInterval(\nexport const c = 2 > 1;\n');
  const pre = w(root, ['round', 'premutate'], { FAKE_REPORTS: rep });
  ok(w(root, ['stage', 'validation', ...(pre.status === 1 ? ['--survivors', 'r0'] : [])]), 'stage validation');
  for (const n of [1, 2, 3]) {
    write(root, 'notes.txt', `round ${n}\n`);
    const p = w(root, ['round', 'premutate'], { FAKE_REPORTS: rep });
    ok(w(root, ['round', 'start', ...(p.status === 1 ? ['--survivors', `r${n}`] : [])]), `round ${n}`);
  }
  assert.equal(state(root)?.gate?.round, 3);
  write(root, 'frontend/src/b.tsx', 'export const b = 1; // setInterval(\nexport const c = 3 > 1;\n');
  const m = mutate(root, ['--pending'], { FAKE_REPORTS: rep });
  assert.equal(m.status, 1, m.stdout);
  assert.deepEqual(m.json?.deferred ?? [], []);
  assert.equal(m.json?.unjustified?.length, 1);
  rmSync(root, { recursive: true, force: true });
});

test('gate-conv-v2 AC-17: guardingTests itself leaves out a test that reads source as text', () => {
  const root = mutationRepo({
    'server/src/x/x.service.ts': 'export const x = 1;\n',
    'server/src/x/x.service.spec.ts': "it('x', () => {});\n",
    'server/src/x/x.service.guard.spec.ts':
      // READ stands for the fs read call (see RF): the mechanic's source-text grep reads test lines.
      "import { READ } from 'node:fs';\nconst read = (rel: string) => READ(rel, 'utf8');\nit('g', () => read('x.service.ts'));\n".replaceAll('READ', RF),
  });
  const files = [{ path: 'server/src/x/x.service.ts', class: 'src', status: 'modified', ranges: [[1, 1]] }];
  const tests = guardingTests(root, 'server', files, ['src/x/x.service.ts:1-1']);
  assert.deepEqual(tests, ['src/x/x.service.spec.ts']);
  rmSync(root, { recursive: true, force: true });
});
