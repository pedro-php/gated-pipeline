// Fix heavy-step-queue — the mechanic's heavy phase: lint, build, typecheck
// (and weakened) run first, outside the queue; then ONE `mechanic` slot holds
// the tests, the hook suite, test:db and gate-mutate. FACTS keep the
// planCommands order. The packages are fakes whose npm scripts log when they
// ran and with which HEAVY_SLOT_ID.
// Run: node --test .claude/hooks/heavy-mechanic.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { mutationRepo, wf, write, featureDoc, mutantAt, FIXTURE_WAIVER } from './test-kit.mjs';
import { scrubEnv, killAll, childEnv, tmp, heldEntry, writeQueue, entriesOf, existsSync, readFileSync, sleep, waitFor, legacyItem } from './heavy-kit.mjs';
import { planCommands } from './gate-mechanic.mjs';

scrubEnv();
after(killAll);

const FAKE = [
  "import { appendFileSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';",
  'let queue = null;',
  "try { queue = JSON.parse(readFileSync(process.env.HEAVY_SLOT_DIR + '/queue.json', 'utf8')); } catch {}",
  "appendFileSync(process.env.MECH_LOG, JSON.stringify({ step: 'stryker', pkg: process.cwd().split('/').pop(), t: Date.now(), slotId: process.env.HEAVY_SLOT_ID ?? null, queue }) + '\\n');",
  "const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');",
  "const pkg = process.cwd().split('/').pop();",
  'if (reports[pkg]) {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  '}',
  '',
].join('\n');

// Every npm script of the fake packages: log, then exit with MECH_EXITS[step].
const MLOG = [
  "import { appendFileSync } from 'node:fs';",
  'const step = process.argv[2];',
  "appendFileSync(process.env.MECH_LOG, JSON.stringify({ step, t: Date.now(), slotId: process.env.HEAVY_SLOT_ID ?? null }) + '\\n');",
  "process.exit(Number(JSON.parse(process.env.MECH_EXITS || '{}')[step] || 0));",
  '',
].join('\n');
const HOOK_TEST = [
  "import { appendFileSync } from 'node:fs';",
  "import { test } from 'node:test';",
  "test('logs', () => { appendFileSync(process.env.MECH_LOG, JSON.stringify({ step: 'hooks-test', t: Date.now(), slotId: process.env.HEAVY_SLOT_ID ?? null }) + '\\n'); });",
  '',
].join('\n');
const pkgJson = (name) =>
  JSON.stringify({
    name,
    version: '1.0.0',
    scripts: {
      'lint:ci': `node ../mlog.mjs ${name}-lint`,
      lint: `node ../mlog.mjs ${name}-lint`,
      build: `node ../mlog.mjs ${name}-build`,
      typecheck: `node ../mlog.mjs ${name}-typecheck`,
      test: `node ../mlog.mjs ${name}-test`,
    },
  });

const w = (root, args, extra = {}) =>
  wf(root, args, { GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'), FAKE_LOG: join(root, 'fake.log'), ...extra });
function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

const SURVIVED = JSON.stringify({
  server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } },
  frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Survived')] } } },
});
const KILLED = JSON.stringify({
  server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } },
  frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Killed')] } } },
});

// A repo at round 1 whose change touches server and frontend source + tests
// and adds a hook test; the round's premutate was not clean, and each
// package's mutation.json is rewritten after it, so the premutate is not
// reused and the mechanic's own gate-mutate runs Stryker. server/src/a.ts carries a risk axis
// (`setInterval` → concurrency): a survivor outside every risk axis is only a
// warning (pipeline-exemplos-autonomia AC-41) and would leave the premutate clean.
function mechRepo() {
  const root = mutationRepo({
    'fake-stryker.mjs': FAKE,
    'mlog.mjs': MLOG,
    'server/package.json': pkgJson('server'),
    'frontend/package.json': pkgJson('frontend'),
    'server/src/a.ts': 'export const a = 1;\n',
    'server/src/a.spec.ts': "it('a', () => {});\n",
    'frontend/src/b.tsx': 'export const b = 1;\n',
    'frontend/src/b.test.tsx': "it('b', () => {});\n",
  });
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\nexport const tick = () => setInterval(() => {}, 1000);\n');
  write(root, 'server/src/a.spec.ts', "it('a', () => {});\nit('z', () => {});\n");
  write(root, 'frontend/src/b.tsx', 'export const b = 1;\nexport const y = 2;\n');
  write(root, 'frontend/src/b.test.tsx', "it('b', () => {});\nit('y', () => {});\n");
  write(root, '.claude/hooks/zz-heavy.test.mjs', HOOK_TEST);
  const setupLog = join(tmp('heavy-setup-'), 'log');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  const p1 = w(root, ['round', 'premutate'], { FAKE_REPORTS: SURVIVED, MECH_LOG: setupLog });
  assert.ok(p1.status === 0 || p1.status === 1, `premutate: ${p1.stderr}${p1.stdout}`);
  ok(w(root, p1.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation']), 'stage validation');
  const p2 = w(root, ['round', 'premutate'], { FAKE_REPORTS: SURVIVED, MECH_LOG: setupLog });
  assert.equal(p2.status, 1, `an unclean premutate: ${p2.stderr}${p2.stdout}`);
  ok(w(root, ['round', 'start', '--survivors', FIXTURE_WAIVER]), 'round start');
  // Each package's mutation.json rewritten after the premutate: its mark no
  // longer binds the current report, so the round cannot reuse the premutate
  // (gate-mutate-reuse-speedup AC-7, `report-mismatch`) and the mechanic's
  // gate-mutate runs Stryker on both packages.
  for (const pkg of ['server', 'frontend']) write(root, `${pkg}/reports/mutation/mutation.json`, JSON.stringify({ files: {} }));
  return root;
}

function mechEnv(root, extra = {}) {
  return childEnv({
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
    FAKE_LOG: join(root, 'fake.log'),
    FAKE_REPORTS: KILLED,
    ...extra,
  });
}

function mechanic(root, args, extra = {}, timeout = 120000) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    env: mechEnv(root, extra),
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function startMechanic(root, args, extra = {}) {
  const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), ...args], {
    cwd: root,
    env: mechEnv(root, extra),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const m = { child, out: '', err: '', done: false, name: 'mechanic', code: null, signal: null };
  child.stdout.on('data', (d) => (m.out += d));
  child.stderr.on('data', (d) => (m.err += d));
  m.stderr = () => m.err;
  m.log = () => m.out.slice(-2000);
  m.exited = new Promise((r) =>
    child.once('exit', (code, signal) => {
      m.done = true;
      m.code = code;
      m.signal = signal;
      r(code);
    })
  );
  return m;
}

const steps = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const NON_TEST = ['server-lint', 'server-build', 'server-typecheck', 'frontend-lint', 'frontend-build'];
const TESTS = ['server-test', 'frontend-test', 'hooks-test'];

function fullQueue(dir) {
  const a = heldEntry({ seq: 1, worktree: '/x/other-wt', kind: 'mechanic' });
  const b = heldEntry({ seq: 2, worktree: '/x/other-wt', kind: 'mutate' });
  writeQueue(dir, [a.e, b.e], 2);
  return [a, b];
}

// --------------------------------------------------------------------- AC-24

test('AC-24: with both slots taken, the mechanic finishes lint/build/typecheck, prints the queue line and starts no test, hook suite or gate-mutate until a slot opens — then all of them run in ONE `mechanic` slot', async () => {
  const root = mechRepo();
  const dir = tmp('heavy-k24-');
  const log = join(tmp('heavy-k24log-'), 'mech.log');
  const [a, b] = fullQueue(dir);
  const m = startMechanic(root, ['--scope', 'specific'], { HEAVY_SLOT_DIR: dir, MECH_LOG: log });
  await waitFor(() => /heavy: #1 in queue, behind other-wt \(/.test(m.err), { owners: [m], timeout: 60000, what: 'the mechanic waits in the queue' });
  await sleep(400);
  const before = steps(log).map((s) => s.step);
  for (const s of NON_TEST) assert.ok(before.includes(s), `${s} ran before the wait: ${before}`);
  for (const s of [...TESTS, 'stryker']) assert.ok(!before.includes(s), `${s} must wait for the slot: ${before}`);
  const waiting = entriesOf(dir).filter((e) => e.state === 'waiting');
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].kind, 'mechanic');
  assert.equal(waiting[0].worktree, root);

  const releasedAt = Date.now();
  await a.s.kill();
  await m.exited;
  assert.equal(m.signal, null, m.err);
  const all = steps(log);
  const heavy = all.filter((s) => TESTS.includes(s.step) || s.step === 'stryker');
  for (const s of [...TESTS, 'stryker']) assert.ok(heavy.some((h) => h.step === s), `${s} ran: ${JSON.stringify(all)}`);
  for (const h of heavy) assert.ok(h.t >= releasedAt, `${h.step} started only after the slot opened`);
  const ids = new Set(heavy.map((h) => h.slotId));
  assert.equal(ids.size, 1, `one slot for the whole heavy phase: ${[...ids]}`);
  const [id] = ids;
  assert.ok(id, 'the heavy phase runs inside a slot');
  for (const s of all.filter((x) => NON_TEST.includes(x.step))) assert.equal(s.slotId, null, `${s.step} runs outside the slot`);
  for (const sk of all.filter((x) => x.step === 'stryker')) {
    const mine = sk.queue.entries.filter((e) => e.worktree === root);
    assert.equal(mine.length, 1, 'gate-mutate reenters: no `mutate` entry of its own');
    assert.equal(mine[0].id, id);
    assert.equal(mine[0].kind, 'mechanic');
  }
  assert.deepEqual(
    entriesOf(dir).map((e) => e.id),
    [b.e.id],
    'the mechanic released its slot'
  );
});

// --------------------------------------------------------------------- AC-25

// Scope `none` is gone (pipeline-exemplos-autonomia AC-33): what is left of
// this AC is that the scopes that remain wait for a slot.
test('AC-25: with both slots taken, scope specific waits in the queue and runs no test meanwhile', async () => {
  const root = mechRepo();
  const dir = tmp('heavy-k25-');
  const log = join(tmp('heavy-k25log-'), 'mech.log');
  fullQueue(dir);
  const m = startMechanic(root, ['--scope', 'specific'], { HEAVY_SLOT_DIR: dir, MECH_LOG: log });
  await waitFor(() => /heavy: #1 in queue/.test(m.err), { owners: [m], timeout: 60000, what: 'specific waits' });
  assert.ok(!steps(log).some((s) => TESTS.includes(s.step) || s.step === 'stryker'), 'nothing heavy ran while waiting');
  m.child.kill('SIGTERM');
  await Promise.race([m.exited, sleep(5000)]);
});

// --------------------------------------------------------------------- AC-26

test('AC-26: FACTS list commands in planCommands order with each command\'s own exit, although non-tests run before the heavy phase', async () => {
  const root = mechRepo();
  const exits = { 'server-build': 4, 'server-test': 3, 'frontend-test': 6 };
  const log = join(tmp('heavy-k26log-'), 'mech.log');
  const extra = { HEAVY_SLOT_DIR: tmp('heavy-k26-'), MECH_LOG: log, MECH_EXITS: JSON.stringify(exits) };
  const r = mechanic(root, ['--scope', 'specific', '--json'], extra);
  const facts = JSON.parse(r.stdout);
  const cmds = facts.commands.map((c) => c.cmd);

  // Execution: every non-test finished before the first heavy command began.
  const ran = steps(log);
  const lastNonTest = Math.max(...ran.filter((s) => NON_TEST.includes(s.step)).map((s) => s.t));
  const firstTest = Math.min(...ran.filter((s) => TESTS.includes(s.step)).map((s) => s.t));
  assert.ok(lastNonTest <= firstTest, `non-tests first: ${ran.map((s) => s.step)}`);

  // FACTS: planCommands order, not execution order.
  const tests = ['.claude/hooks/zz-heavy.test.mjs', 'frontend/src/b.test.tsx', 'server/src/a.spec.ts'];
  const plan = planCommands({ packages: ['server', 'frontend'], scope: 'specific', tests, files: facts.files, root }).map((c) => c.cmd);
  assert.deepEqual(cmds, plan);
  const serverTest = cmds.findIndex((c) => c.startsWith('npm --prefix server test'));
  assert.ok(serverTest !== -1 && serverTest < cmds.indexOf('npm --prefix frontend run lint'), cmds.join('\n'));

  const exitOf = (prefix) => facts.commands.find((c) => c.cmd.startsWith(prefix))?.exit;
  assert.equal(exitOf('npm --prefix server run build'), 4);
  assert.equal(exitOf('npm --prefix server test'), 3);
  assert.equal(exitOf('npm --prefix frontend test'), 6);
  assert.equal(exitOf('npm --prefix frontend run lint'), 0);
  assert.equal(exitOf('node --test .claude/hooks/zz-heavy.test.mjs'), 0);

  const text = mechanic(root, ['--scope', 'specific'], { ...extra, MECH_LOG: join(tmp('heavy-k26t-'), 'mech.log') });
  const lines = text.stdout.split('\n').filter((l) => l.startsWith('- ') && l.includes(' → exit '));
  assert.deepEqual(
    lines.map((l) => l.slice(2, l.indexOf(' → exit '))),
    plan
  );
  assert.ok(lines.some((l) => l.startsWith('- npm --prefix server run build → exit 4')));
  assert.ok(lines.some((l) => /^- npm --prefix server test.* → exit 3/.test(l)));
  assert.ok(lines.some((l) => /^- npm --prefix frontend test.* → exit 6/.test(l)));
});

// --------------------------------------------------------------------- AC-30

test('AC-30: the FACTS Mutants line shows the RuntimeError reason after the status', () => {
  const root = mechRepo();
  const reports = JSON.stringify({
    server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'RuntimeError')] } } },
    frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Killed')] } } },
  });
  const r = mechanic(root, ['--scope', 'specific'], {
    HEAVY_SLOT_DIR: tmp('heavy-k30-'),
    MECH_LOG: join(tmp('heavy-k30log-'), 'mech.log'),
    FAKE_REPORTS: reports,
  });
  const line = r.stdout.split('\n').find((l) => l.startsWith('- Mutants:'));
  assert.ok(line, r.stdout + r.stderr);
  const at = line.indexOf('server/src/a.ts:2 — RuntimeError');
  assert.ok(at !== -1, line);
  const reason = line.indexOf('worker morto por memória/erro de runtime', at);
  assert.ok(reason > at, `reason after the status: ${line}`);
});
