// Fix heavy-step-queue — gate-mutate side: the `mutate` slot (only when a
// Stryker will run), reentrancy under the mechanic, GATE_MUTATE_FILES and
// RuntimeError never counting as killed. Pinned through the CLI with the fake
// GATE_STRYKER_CMD; runStryker stays internal.
// Run: node --test .claude/hooks/heavy-mutate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, wf, write, featureDoc, mutantAt, FIXTURE_WAIVER, HOOKS } from './test-kit.mjs';
import {
  scrubEnv,
  killAll,
  childEnv,
  tmp,
  heldEntry,
  entry,
  procStart,
  writeQueue,
  readQueue,
  entriesOf,
  existsSync,
  readFileSync,
  sleep,
  legacyItem,
} from './heavy-kit.mjs';

scrubEnv();
after(killAll);

// The fake Stryker also records what heavy-step-queue adds: the files list,
// the slot id it inherited and the queue as it stood while it ran.
const FAKE = [
  "import { appendFileSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';",
  'let queue = null;',
  "try { queue = JSON.parse(readFileSync(process.env.HEAVY_SLOT_DIR + '/queue.json', 'utf8')); } catch {}",
  'appendFileSync(process.env.FAKE_LOG, JSON.stringify({',
  '  cwd: process.cwd(),',
  '  args: process.argv.slice(2),',
  '  tests: process.env.GATE_MUTATE_TESTS,',
  '  files: process.env.GATE_MUTATE_FILES ?? null,',
  '  slotId: process.env.HEAVY_SLOT_ID ?? null,',
  '  queue,',
  "}) + '\\n');",
  "const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');",
  "const pkg = process.cwd().split('/').pop();",
  'if (reports[pkg]) {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  '}',
  'process.exit(Number(process.env.FAKE_EXIT || 0));',
  '',
].join('\n');

const env = (root, extra = {}) =>
  childEnv({
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
    FAKE_LOG: join(root, 'fake.log'),
    ...extra,
  });

function mutate(root, args, extra = {}, { timeout = 60000 } = {}) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    env: env(root, extra),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON */
  }
  return { json, status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// gate-mutate started in the background: resolves once it prints the queue
// line or exits, whichever comes first; the caller kills it.
async function mutateUntilQueued(root, args, extra) {
  const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    env: env(root, extra),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let err = '';
  let out = '';
  child.stderr.on('data', (d) => (err += d));
  child.stdout.on('data', (d) => (out += d));
  let exited = false;
  const done = new Promise((r) => child.once('exit', (code) => ((exited = true), r(code))));
  const end = Date.now() + 20000;
  while (!exited && !/heavy: #\d+ in queue/.test(err) && Date.now() < end) await sleep(40);
  const queued = /heavy: #\d+ in queue/.test(err);
  const wasRunning = !exited;
  if (!exited) child.kill('SIGTERM');
  await Promise.race([done, sleep(5000)]);
  if (!exited) child.kill('SIGKILL');
  return { queued, wasRunning, stderr: err, stdout: out };
}

const w = (root, args, extra = {}) =>
  wf(root, args, {
    GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
    FAKE_LOG: join(root, 'fake.log'),
    ...extra,
  });

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// start → specs → tests → implementation on a repo with the fake Stryker.
function repo(files, docExtra = '') {
  const root = mutationRepo({ ...files, 'fake-stryker.mjs': FAKE });
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: `**Mutantes de spec:** não\n\n${docExtra}` }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  return { root, doc: started.json.artifacts.doc };
}

const calls = (root) =>
  existsSync(join(root, 'fake.log'))
    ? readFileSync(join(root, 'fake.log'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const clearCalls = (root) => rmSync(join(root, 'fake.log'), { force: true });

const AB = {
  'server/src/a.ts': 'export const a = 1;\n',
  'server/src/a.spec.ts': "it('a', () => {});\n",
  'frontend/src/b.tsx': 'export const b = 1;\n',
  'frontend/src/b.test.tsx': "it('b', () => {});\n",
};
const KILLED = JSON.stringify({
  server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } },
  frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Killed')] } } },
});
const editAB = (root) => {
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  write(root, 'frontend/src/b.tsx', 'export const b = 1;\nexport const y = 2;\n');
};

function fullQueue(dir) {
  const a = heldEntry({ seq: 1, worktree: '/x/other-wt', kind: 'mechanic' });
  const b = heldEntry({ seq: 2, worktree: '/x/other-wt', kind: 'mutate' });
  writeQueue(dir, [a.e, b.e], 2);
  return [a, b];
}

// --------------------------------------------------------------------- AC-27

test('AC-27: gate-mutate (alone) holds one `mutate` slot from the first Stryker to the last, and releases it; `wf round premutate` too', () => {
  const { root } = repo(AB);
  editAB(root);
  const dir = tmp('heavy-m27-');
  const res = mutate(root, ['--pending'], { HEAVY_SLOT_DIR: dir, FAKE_REPORTS: KILLED });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const got = calls(root);
  assert.equal(got.length, 2, 'server and frontend');
  const ids = new Set(got.map((c) => c.slotId));
  assert.equal(ids.size, 1, 'one slot for every package');
  const [id] = ids;
  assert.ok(id, 'Stryker runs inside the slot (HEAVY_SLOT_ID set)');
  for (const c of got) {
    const mine = (c.queue?.entries ?? []).filter((e) => e.id === id);
    assert.equal(mine.length, 1, JSON.stringify(c.queue));
    assert.equal(mine[0].kind, 'mutate');
    assert.equal(mine[0].state, 'running');
    assert.equal(c.queue.entries.length, 1);
  }
  assert.deepEqual(entriesOf(dir), [], 'released after the last Stryker');

  clearCalls(root);
  const dir2 = tmp('heavy-m27w-');
  const pre = w(root, ['round', 'premutate'], { HEAVY_SLOT_DIR: dir2, FAKE_REPORTS: KILLED });
  assert.ok(pre.status === 0 || pre.status === 1, pre.stderr);
  const viaWf = calls(root);
  assert.equal(viaWf.length, 2);
  assert.ok(viaWf.every((c) => c.slotId && c.queue?.entries?.some((e) => e.id === c.slotId && e.kind === 'mutate')));
  assert.deepEqual(entriesOf(dir2), []);
});

test('AC-27: no slot for --dry-run, nothing to mutate, no mutable lines, NoTest-only packages or a reused premutate — they finish with every slot taken', async () => {
  const dir = tmp('heavy-m27n-');
  fullQueue(dir);
  const ids = () => entriesOf(dir).map((e) => e.id);
  const before = ids();
  const noSlot = (label, r, statuses) => {
    assert.equal(r.signal, null, `${label}: finished (never waited in the queue): ${r.stderr}`);
    assert.ok(statuses.includes(r.status), `${label}: exit ${r.status} ${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /heavy: #\d+ in queue/, label);
    assert.deepEqual(ids(), before, `${label}: no queue entry`);
  };

  // --dry-run
  const main = repo(AB).root;
  editAB(main);
  noSlot('--dry-run', mutate(main, ['--pending', '--dry-run'], { HEAVY_SLOT_DIR: dir }, { timeout: 20000 }), [0]);
  noSlot('--dry-run (round mode)', mutate(main, ['--dry-run'], { HEAVY_SLOT_DIR: dir }, { timeout: 20000 }), [0]);
  // nothing to mutate
  const docs = repo(AB).root;
  write(docs, 'docs/only.md', 'text\n');
  noSlot('nothing to mutate', mutate(docs, ['--pending'], { HEAVY_SLOT_DIR: dir }, { timeout: 20000 }), [0]);
  // no mutable lines: deletion-only and non-code
  const del = repo({ ...AB, 'server/src/a.ts': 'export const a = 1;\nif (x) throw new Error();\n', 'frontend/src/s.css': 'a{}\n' }).root;
  write(del, 'server/src/a.ts', 'export const a = 1;\n');
  write(del, 'frontend/src/s.css', 'a{color:red}\n');
  noSlot('no mutable lines', mutate(del, ['--pending'], { HEAVY_SLOT_DIR: dir }, { timeout: 20000 }), [0, 1]);
  // only NoTest packages
  const notest = repo({ 'server/src/a.ts': 'export const a = 1;\n' }).root;
  write(notest, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  noSlot('NoTest only', mutate(notest, ['--pending'], { HEAVY_SLOT_DIR: dir }, { timeout: 20000 }), [1]);
  // reused premutate: a round opened on a clean premutate of this very tree
  const reuse = repo(AB).root;
  editAB(reuse);
  const free = tmp('heavy-m27free-');
  ok(w(reuse, ['model', 'preflight', 'fixture-model']), 'model preflight');
  const p1 = w(reuse, ['round', 'premutate'], { HEAVY_SLOT_DIR: free, FAKE_REPORTS: KILLED });
  ok(w(reuse, p1.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation']), 'stage validation');
  const p2 = w(reuse, ['round', 'premutate'], { HEAVY_SLOT_DIR: free, FAKE_REPORTS: KILLED });
  assert.equal(p2.status, 0, `a clean premutate: ${p2.stderr}${p2.stdout}`);
  ok(w(reuse, ['round', 'start']), 'round start');
  clearCalls(reuse);
  const reused = mutate(reuse, [], { HEAVY_SLOT_DIR: dir, FAKE_REPORTS: KILLED }, { timeout: 20000 });
  noSlot('reused premutate', reused, [0]);
  assert.equal(reused.json?.reused, 'premutate');
  for (const r of [main, docs, del, notest, reuse]) assert.deepEqual(calls(r), [], 'Stryker never ran');

  // Control: the same queue makes a run that does call Stryker wait its turn.
  const control = await mutateUntilQueued(main, ['--pending'], { HEAVY_SLOT_DIR: dir, FAKE_REPORTS: KILLED });
  assert.ok(control.queued && control.wasRunning, `a Stryker run waits for a slot: ${control.stderr}`);
  assert.deepEqual(calls(main), [], 'Stryker never started while waiting');
});

// --------------------------------------------------------------------- AC-28

test('AC-28: under the mechanic (HEAVY_SLOT_ID of an ancestor owner) gate-mutate finishes with both slots taken and adds no entry', async () => {
  const { root } = repo(AB);
  editAB(root);
  const dir = tmp('heavy-m28-');
  const P = entry({ id: 'mech-parent', kind: 'mechanic', pid: process.pid, pidStart: procStart(process.pid), worktree: root });
  const other = heldEntry({ seq: 9, worktree: '/x/other-wt', kind: 'mutate' });
  writeQueue(dir, [P, other.e]);
  const r = mutate(root, ['--pending'], { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_ID: 'mech-parent', FAKE_REPORTS: KILLED }, { timeout: 30000 });
  assert.equal(r.signal, null, `no deadlock: ${r.stderr}`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const got = calls(root);
  assert.equal(got.length, 2);
  assert.ok(got.every((c) => c.slotId === 'mech-parent'), 'Stryker runs in the parent\'s slot');
  assert.deepEqual(readQueue(dir).entries, [P, other.e], 'no new entry, nothing changed');

  // Control: without the inherited id the same run queues behind the two.
  clearCalls(root);
  const control = await mutateUntilQueued(root, ['--pending'], { HEAVY_SLOT_DIR: dir, FAKE_REPORTS: KILLED });
  assert.ok(control.queued && control.wasRunning, control.stderr);
  assert.deepEqual(calls(root), []);
});

// --------------------------------------------------------------------- AC-29

test('AC-29: each package gets GATE_MUTATE_FILES = JSON of its target files, package-relative, no line range, no duplicates', () => {
  const { root } = repo({
    ...AB,
    'server/src/a.ts': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n',
    'server/src/deep/c.ts': 'export const c = 1;\n',
    'server/src/deep/c.spec.ts': "it('c', () => {});\n",
  });
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 40;\n');
  write(root, 'server/src/deep/c.ts', 'export const c = 10;\n');
  write(root, 'frontend/src/b.tsx', 'export const b = 1;\nexport const y = 2;\n');
  const reports = JSON.stringify({
    server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] }, 'src/deep/c.ts': { mutants: [mutantAt(1, 'Killed')] } } },
    frontend: { files: { 'src/b.tsx': { mutants: [mutantAt(2, 'Killed')] } } },
  });
  const res = mutate(root, ['--pending'], { HEAVY_SLOT_DIR: tmp('heavy-m29-'), FAKE_REPORTS: reports });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const byPkg = Object.fromEntries(calls(root).map((c) => [c.cwd.split('/').pop(), c]));
  assert.ok(byPkg.server && byPkg.frontend, JSON.stringify(calls(root)));
  const serverFiles = JSON.parse(byPkg.server.files ?? 'null');
  assert.deepEqual(serverFiles && [...serverFiles].sort(), ['src/a.ts', 'src/deep/c.ts']);
  assert.equal(serverFiles.length, 2, 'no duplicates although src/a.ts has two ranges');
  assert.deepEqual(JSON.parse(byPkg.frontend.files ?? 'null'), ['src/b.tsx']);
  assert.ok(byPkg.server.args.includes('src/a.ts:2-2') || byPkg.server.args.join(' ').includes('src/a.ts:2-2'), 'ranges still go to --mutate');
});

// --------------------------------------------------------------------- AC-30

const RUNTIME = JSON.stringify({
  server: {
    files: {
      'src/a.ts': {
        mutants: [mutantAt(2, 'RuntimeError'), mutantAt(3, 'Timeout'), mutantAt(4, 'Killed'), mutantAt(5, 'CompileError')],
      },
    },
  },
});
// server/src/a.ts carries a risk axis (`setInterval` → concurrency): outside
// every risk axis a survivor is only a warning (pipeline-exemplos-autonomia
// AC-41), and these tests pin what happens to one that still fails the gate.
const A5 = {
  'server/src/a.ts': 'export const a = 1;\nexport const tick = () => setInterval(() => {}, 1000);\n',
  'server/src/a.spec.ts': "it('a', () => {});\n",
};
const editA5 = (root) =>
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\nexport const e = 5;\nexport const tick = () => setInterval(() => {}, 1000);\n');

test('AC-30: survivors() keeps RuntimeError; Timeout, Killed and CompileError stay killed', async () => {
  const { survivors } = await import(join(HOOKS, 'gate-mutate.mjs'));
  const got = survivors(JSON.parse(RUNTIME).server, 'server').map((s) => `${s.path}:${s.line}:${s.status}`);
  assert.deepEqual(got, ['server/src/a.ts:2:RuntimeError']);
});

test('AC-30: a RuntimeError mutant in a risk-axis file is unjustified with reason "worker morto por memória/erro de runtime" and gate-mutate exits 1', () => {
  const { root } = repo(A5);
  editA5(root);
  const res = mutate(root, ['--pending'], { HEAVY_SLOT_DIR: tmp('heavy-m30-'), FAKE_REPORTS: RUNTIME });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(
    res.json.survivors.map((s) => `${s.path}:${s.line}:${s.status}`),
    ['server/src/a.ts:2:RuntimeError']
  );
  assert.equal(res.json.unjustified.length, 1);
  const [u] = res.json.unjustified;
  assert.equal(`${u.path}:${u.line}`, 'server/src/a.ts:2');
  assert.equal(u.status, 'RuntimeError');
  assert.equal(u.reason, 'worker morto por memória/erro de runtime');
});

test('AC-30: a RuntimeError justified in ## Mutantes equivalentes is justified, like any survivor', () => {
  const line = '- `server/src/a.ts:2` — o runner morreu por memória; reproduzido à mão e o teste mata o mutante';
  const { root } = repo(A5, `## Mutantes equivalentes\n${line}\n`);
  editA5(root);
  const res = mutate(root, ['--pending'], { HEAVY_SLOT_DIR: tmp('heavy-m30j-'), FAKE_REPORTS: RUNTIME });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json.unjustified, []);
  assert.deepEqual(res.json.justified.map((j) => `${j.path}:${j.line}`), ['server/src/a.ts:2']);
});
