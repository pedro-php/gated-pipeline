// Feature dedupe-redundant-tests — gate round 1 hardening of test-dedupe.mjs
// (AC-21). Two verifies of different packages share one --evidence file: each
// records its batch by re-reading the file under a mutex, so neither drops the
// other's. The package's Stryker run mark (gate-mutate.mjs's markRun) is judged
// and taken under the package's mutex, and a dead one removed only under it:
// of runs racing for one package, one holds it at a time. A run's
// minutes count from the moment the heavy queue grants its slot (the wait is
// not charged); its line in the spent tally is written before it waits, and is
// closed even when the process ends inside the slot (exit 75 of a preemption).
// The CLI cases run the hook in a throwaway git repo with its own heavy queue
// (HEAVY_SLOT_DIR) and no test runner installed.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-dedupe-hardening2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markRun, unmarkRun } from './gate-mutate.mjs';
import { pidStartOf } from './heavy-slot.mjs';
import { killAll, ROOMY_MEMINFO } from './heavy-kit.mjs';
import { requestPreempt, waitingRequester } from './heavy-preempt-kit.mjs';

const HOOK = fileURLToPath(new URL('./test-dedupe.mjs', import.meta.url));
const GATE_MUTATE_URL = new URL('./gate-mutate.mjs', import.meta.url).href;
const HEAVY_URL = new URL('./heavy-slot.mjs', import.meta.url).href;
const SUBJECT = 'src/a/x';

const temps = [];
after(async () => {
  await killAll();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(50);
  }
  assert.fail(`timed out waiting for ${what}`);
}

const specFile = (pkg) => `${pkg}/src/a/x.spec.ts`;
const tkey = (pkg, name) => `${specFile(pkg)} › ${name}`;
const mkey = (pkg, line) => JSON.stringify([`${pkg}/src/a/x.ts`, line, 1, line, 2, 'ConditionalExpression', 'true']);
const dedupeDir = (root, pkg) => join(root, pkg, 'reports', 'mutation', 'dedupe');
const measureFile = (root, pkg) => join(dedupeDir(root, pkg), 'src__a__x@measure.json');
const spentFile = (root, pkg) => join(dedupeDir(root, pkg), '@spent.json');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function measurement(pkg, over = {}) {
  const file = specFile(pkg);
  return {
    pkg,
    subject: SUBJECT,
    minutes: 5,
    skipped: null,
    failed: false,
    testFiles: [file],
    testFileLines: { [file]: 2 },
    coveredFiles: [`${pkg}/src/a/x.ts`],
    mutatedFiles: [`${pkg}/src/a/x.ts`],
    before: { mutants: { [mkey(pkg, 1)]: 'Killed' }, coverage: {}, tests: { [file]: 2 } },
    kills: { [tkey(pkg, 't1')]: [mkey(pkg, 1)], [tkey(pkg, 't2')]: [mkey(pkg, 1)] },
    unattributed: [],
    coversUnattributed: [],
    files: { [file]: { readsSourceAsText: false, callsSpecRows: false } },
    testFacts: {},
    ...over,
  };
}

// A throwaway repo with the given packages, each with src/a/x.ts and its spec;
// `pretest` (a CommonJS script body) becomes the package's `pretest: node slow.js`.
function repo(pkgs, { pretest } = {}) {
  const root = tempDir('test-dedupe-hard2-');
  mkdirSync(join(root, '.claude'), { recursive: true });
  const r = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const pkg of pkgs) {
    mkdirSync(join(root, pkg, 'src', 'a'), { recursive: true });
    writeFileSync(join(root, specFile(pkg)), "it('t1', () => {});\nit('t2', () => {});\n");
    writeFileSync(join(root, pkg, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
    mkdirSync(dedupeDir(root, pkg), { recursive: true });
    if (pretest) {
      writeFileSync(join(root, pkg, 'package.json'), JSON.stringify({ scripts: { pretest: 'node slow.js' } }));
      writeFileSync(join(root, pkg, 'slow.js'), pretest);
    }
  }
  return root;
}

const heavyEnv = (extra = {}) => ({
  ...process.env,
  HEAVY_SLOT_DIR: tempDir('test-dedupe-hard2-heavy-'),
  HEAVY_SLOT_ID: '',
  HEAVY_SLOT_POLL_MS: '100',
  HEAVY_SLOT_KILL_GRACE_MS: '500',
  HEAVY_MEMINFO: ROOMY_MEMINFO,
  ...extra,
});

function hookAsync(root, args, env) {
  const child = spawn(process.execPath, [HOOK, ...args], { cwd: root, env });
  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d;
  });
  child.stdout.resume();
  const done = new Promise((res) => child.on('close', (status, signal) => res({ status, signal, stderr })));
  return { child, done };
}

// --------------------------------------------- AC-21 shared evidence file

test('AC-21: two verifies of different packages sharing one --evidence both keep their item', async () => {
  const root = repo(['server', 'socket'], { pretest: 'setTimeout(() => process.exit(1), 1500);\n' });
  for (const pkg of ['server', 'socket']) writeFileSync(measureFile(root, pkg), JSON.stringify(measurement(pkg)));
  const ev = join(root, 'ev.json');
  const env = heavyEnv();
  const [a, b] = await Promise.all(
    ['server', 'socket'].map((pkg) => hookAsync(root, ['verify', pkg, SUBJECT, '--evidence', ev], env).done),
  );
  assert.equal(a.status, 2, a.stderr);
  assert.equal(b.status, 2, b.stderr);
  const recorded = readJson(ev);
  assert.deepEqual(
    recorded.skipped.map((s) => [s.pkg, s.reason]).sort(),
    [
      ['server', 'verification failed: pretest exited 1'],
      ['socket', 'verification failed: pretest exited 1'],
    ],
  );
  assert.ok(!existsSync(`${ev}.lock`), 'the evidence mutex is released');
});

test('AC-21: a mutex left on the evidence by a dead verify is cleared, and the batch is recorded', () => {
  const root = repo(['server']);
  writeFileSync(measureFile(root, 'server'), JSON.stringify(measurement('server', { skipped: 'no mutated file' })));
  const ev = join(root, 'ev.json');
  mkdirSync(`${ev}.lock`);
  writeFileSync(join(`${ev}.lock`, 'owner.json'), JSON.stringify({ pid: 2147483646, pidStart: 1 }));
  const r = spawnSync(process.execPath, [HOOK, 'verify', 'server', SUBJECT, '--evidence', ev], {
    cwd: root,
    encoding: 'utf8',
    env: heavyEnv(),
    timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readJson(ev).skipped, [{ pkg: 'server', subject: SUBJECT, reason: 'no mutated file' }]);
  assert.ok(!existsSync(`${ev}.lock`), 'the dead mutex is gone');
});

// ------------------------------------------------ AC-21 the run mark

// Each child waits for the same instant, takes the mark, holds it 800 ms and
// prints the interval it held it (or REFUSED).
const RACER = `
const { markRun, unmarkRun } = await import(process.env.GATE_MUTATE_URL);
const [root, startAt] = process.argv.slice(2);
while (Date.now() < Number(startAt)) {}
let from = null;
try { markRun(root, "p"); from = Date.now(); } catch {}
if (from !== null) {
  await new Promise((r) => setTimeout(r, 800));
  const to = Date.now();
  unmarkRun(root, "p");
  console.log(JSON.stringify([from, to]));
} else console.log("REFUSED");
`;

// Rounds 3–5 start over the mark of a dead run: every racer judges it dead,
// and removing it must never remove the fresh mark of the one that won.
test('AC-21: the Stryker run mark is taken atomically — of runs racing for one package, one holds it at a time', async () => {
  const dir = tempDir('test-dedupe-racer-');
  const racer = join(dir, 'racer.mjs');
  writeFileSync(racer, RACER);
  for (let round = 0; round < 6; round++) {
    const root = tempDir('test-dedupe-race-');
    mkdirSync(join(root, 'p', '.stryker-tmp'), { recursive: true });
    if (round >= 3) writeFileSync(join(root, 'p', '.stryker-tmp', 'gate-run.json'), JSON.stringify({ pid: 2147483646, pidStart: 1 }));
    const startAt = Date.now() + 1500;
    const outs = await Promise.all(
      Array.from(
        { length: 6 },
        () =>
          new Promise((res) => {
            let out = '';
            const c = spawn(process.execPath, [racer, root, String(startAt)], { env: { ...process.env, GATE_MUTATE_URL } });
            c.stdout.on('data', (d) => {
              out += d;
            });
            c.on('close', () => res(out.trim()));
          }),
      ),
    );
    const held = outs
      .filter((o) => o !== 'REFUSED')
      .map((o) => JSON.parse(o))
      .sort((x, y) => x[0] - y[0]);
    assert.ok(held.length >= 1, `round ${round}: someone takes the mark (${outs.join(' | ')})`);
    for (let i = 1; i < held.length; i++)
      assert.ok(held[i][0] >= held[i - 1][1], `round ${round}: two runs held the mark at once (${outs.join(' | ')})`);
  }
});

function markDir() {
  const root = tempDir('test-dedupe-mark-');
  mkdirSync(join(root, 'p', '.stryker-tmp'), { recursive: true });
  return root;
}
const markOf = (root) => join(root, 'p', '.stryker-tmp', 'gate-run.json');

test('AC-21: markRun takes over the mark of a dead run, and leaves nothing else beside it', () => {
  const root = markDir();
  writeFileSync(markOf(root), JSON.stringify({ pid: 2147483646, pidStart: 1 }));
  markRun(root, 'p');
  assert.equal(readJson(markOf(root)).pid, process.pid);
  assert.deepEqual(readdirSync(join(root, 'p', '.stryker-tmp')), ['gate-run.json']);
  unmarkRun(root, 'p');
  assert.ok(!existsSync(markOf(root)));
});

test('AC-21: markRun refuses the mark of another live run and keeps it', () => {
  const root = markDir();
  const theirs = JSON.stringify({ pid: process.ppid, pidStart: pidStartOf(process.ppid) });
  writeFileSync(markOf(root), theirs);
  assert.throws(() => markRun(root, 'p'), new RegExp(`p \\(pid ${process.ppid}\\)`));
  assert.equal(readFileSync(markOf(root), 'utf8'), theirs);
});

// A child that runs `markRun` or `liveRuns` on package p, then prints when it
// returned and what liveRuns found.
const JUDGE = `
const { markRun, liveRuns } = await import(process.env.GATE_MUTATE_URL);
const [root, what] = process.argv.slice(1);
const found = what === "mark" ? markRun(root, "p") : liveRuns(root, [{ id: "p", dir: "p" }]);
console.log(JSON.stringify({ at: Date.now(), found: found ?? null, pid: process.pid }));
`;

// Holds the package's mutex (the queue's format: a directory with the owner's
// { pid, pidStart }) for `ms`, while a child judges the dead mark.
async function judgeWhileLocked(what, ms) {
  const root = markDir();
  writeFileSync(markOf(root), JSON.stringify({ pid: 2147483646, pidStart: 1 }));
  const lock = join(root, 'p', '.stryker-tmp', 'gate-run.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, pidStart: pidStartOf(process.pid) }));
  let out = '';
  let err = '';
  const child = spawn(process.execPath, ['--input-type=module', '-e', JUDGE, root, what], { env: { ...process.env, GATE_MUTATE_URL } });
  child.stdout.on('data', (d) => {
    out += d;
  });
  child.stderr.on('data', (d) => {
    err += d;
  });
  const closed = new Promise((res) => child.on('close', res));
  await sleep(ms);
  const releasedAt = Date.now();
  assert.ok(existsSync(markOf(root)), `the dead mark is still there while the mutex is held (${err})`);
  rmSync(lock, { recursive: true, force: true });
  assert.equal(await closed, 0, err);
  return { root, releasedAt, ...JSON.parse(out) };
}

test('AC-21: liveRuns removes a dead mark only under the package\'s mutex — it waits while another process holds it', async () => {
  const { root, releasedAt, at, found } = await judgeWhileLocked('live', 700);
  assert.ok(at >= releasedAt, 'it returned only after the mutex was released');
  assert.deepEqual(found, []);
  assert.ok(!existsSync(markOf(root)), 'the dead mark is removed');
});

test('AC-21: markRun judges and takes the mark under the package\'s mutex — it waits while another process holds it', async () => {
  const { root, releasedAt, at, pid } = await judgeWhileLocked('mark', 700);
  assert.ok(at >= releasedAt, 'it returned only after the mutex was released');
  assert.equal(readJson(markOf(root)).pid, pid, 'the mark is the child\'s');
});

test('AC-21: markRun of a run that already holds the mark takes it again', () => {
  const root = markDir();
  markRun(root, 'p');
  markRun(root, 'p');
  assert.equal(readJson(markOf(root)).pid, process.pid);
  unmarkRun(root, 'p');
});

// --------------------------------------------- AC-21 the budget clock

const HOLDER = `
import { writeFileSync } from "node:fs";
const { withHeavySlot } = await import(process.env.HEAVY_URL);
const [ready, ms] = process.argv.slice(2);
await withHeavySlot("run", async () => {
  writeFileSync(ready, "");
  await new Promise((r) => setTimeout(r, Number(ms)));
});
`;

test('AC-21: the minutes of a run count from the moment its heavy slot is granted — the queue wait is not charged', async () => {
  const root = repo(['server']);
  const dir = tempDir('test-dedupe-holder-');
  const holder = join(dir, 'holder.mjs');
  const ready = join(dir, 'ready');
  writeFileSync(holder, HOLDER);
  const env = heavyEnv({ HEAVY_SLOTS: '1' });
  const h = spawn(process.execPath, [holder, ready, '4000'], { cwd: root, env: { ...env, HEAVY_URL } });
  const held = new Promise((res) => h.on('close', res));
  await waitFor(() => existsSync(ready), 30000, 'the holder to get the only slot');
  const r = await hookAsync(root, ['measure', 'server', SUBJECT], env).done;
  await held;
  assert.equal(r.status, 2, r.stderr);
  const spent = readJson(spentFile(root, 'server'));
  assert.equal(spent.length, 1, JSON.stringify(spent));
  assert.ok(spent[0].minutes < 0.03, `the ~4 s spent waiting for the slot is not charged: ${JSON.stringify(spent)}`);
  assert.ok(readJson(measureFile(root, 'server')).minutes < 0.03, 'nor in the measurement');
});

test('AC-21: a run that never gets its heavy slot is charged 0 minutes, its line closed', () => {
  const root = repo(['server']);
  rmSync(join(root, '.git'), { recursive: true, force: true }); // no queue to resolve: withHeavySlot throws before the slot
  const env = { ...process.env, HEAVY_SLOT_ID: '' };
  delete env.HEAVY_SLOT_DIR;
  const r = spawnSync(process.execPath, [HOOK, 'measure', 'server', SUBJECT], { cwd: root, encoding: 'utf8', env, timeout: 60000 });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /heavy:/);
  const spent = readJson(spentFile(root, 'server'));
  assert.deepEqual(
    spent.map((s) => [s.subject, s.command, s.minutes, s.open]),
    [[SUBJECT, 'measure', 0, undefined]],
  );
});

test('AC-21: the spent tally is edited under its own mutex — one left by a dead run is cleared, and the line is written', () => {
  const root = repo(['server']);
  const lock = `${spentFile(root, 'server')}.lock`;
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2147483646, pidStart: 1 }));
  const r = spawnSync(process.execPath, [HOOK, 'measure', 'server', SUBJECT], {
    cwd: root,
    encoding: 'utf8',
    env: heavyEnv(),
    timeout: 60000,
  });
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(
    readJson(spentFile(root, 'server')).map((s) => [s.subject, s.command, s.open]),
    [[SUBJECT, 'measure', undefined]],
  );
  assert.ok(!existsSync(lock), 'the dead mutex is gone');
});

// The preempted owner exits 75 from inside withHeavySlot: no `finally` of the
// hook runs after it, so only what was written before (and at exit) is left.
test('AC-21: a run preempted inside its slot (exit 75) still leaves its line in the spent tally, written before it ran and closed with its minutes', async () => {
  const root = repo(['server'], {
    pretest: "require('node:fs').writeFileSync('started', '');\nsetTimeout(() => process.exit(1), 30000);\n",
  });
  const env = heavyEnv();
  const { done } = hookAsync(root, ['measure', 'server', SUBJECT], env);
  await waitFor(() => existsSync(join(root, 'server', 'started')), 30000, 'the pretest to start');
  assert.ok(existsSync(spentFile(root, 'server')), 'the line is in the tally before the run ends');
  const open = readJson(spentFile(root, 'server'));
  assert.deepEqual(open.map((s) => [s.subject, s.command]), [[SUBJECT, 'measure']]);
  await sleep(1300);
  const running = readJson(join(env.HEAVY_SLOT_DIR, 'queue.json')).entries.find((e) => e.state === 'running');
  assert.ok(running, 'the measure holds a slot');
  await requestPreempt(env.HEAVY_SLOT_DIR, running.id, waitingRequester().e);
  const r = await done;
  assert.equal(r.status, 75, r.stderr);
  const spent = readJson(spentFile(root, 'server'));
  assert.equal(spent.length, 1, JSON.stringify(spent));
  assert.deepEqual([spent[0].subject, spent[0].command], [SUBJECT, 'measure']);
  assert.ok(spent[0].minutes >= 0.02, `the ~1.3 s in the slot is counted: ${JSON.stringify(spent)}`);
  assert.notEqual(spent[0].open, true, 'the line is closed');
});
