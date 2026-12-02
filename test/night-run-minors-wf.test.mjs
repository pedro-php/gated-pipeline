// night-run-minors-e2e-teardown — parseAt across DST (AC-3), defer write order (AC-4), resume of a deferred item (AC-6).
// Run: node --test .claude/hooks/night-run-minors-wf.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, write, wf, featureDoc, approveSpec } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'night-run-minors-e2e-teardown';
const HERE = dirname(fileURLToPath(import.meta.url));
const NIGHT = join(HERE, 'night-run.mjs');
const STATE = join('.claude', 'state', 'current.json');
const NOW = '2026-10-28T18:00:00.000Z';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tmp = (p) => {
  const d = mkdtempSync(join(tmpdir(), `nrm-${p}-`));
  temps.push(d);
  return d;
};
const clean = (s) => s.replaceAll('`', '').trim();
const said = (r) => r.stdout + r.stderr;
const keyOf = (row, frag) => Object.keys(row).find((k) => k.includes(frag));

// ---------------------------------------------------------------------- AC-3

// Runs parseAt in a child with TZ set; `now` is built from the row's local time in that child.
const CHILD = `
  import { parseAt } from ${JSON.stringify(NIGHT)};
  const [nowText, atText, expText] = process.argv.slice(1);
  const local = (t) => { const [d, h] = t.split(' '); const [y, mo, da] = d.split('-').map(Number); const [hh, mm] = h.split(':').map(Number); return new Date(y, mo - 1, da, hh, mm, 0, 0); };
  const out = { offset: local(expText.match(/\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}/)?.[0] ?? nowText).getTimezoneOffset() };
  try { out.iso = parseAt(atText, local(nowText)).toISOString(); } catch (e) { out.err = e.message; }
  if (!/^refusal/.test(expText)) out.want = local(expText.match(/\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}/)[0]).toISOString();
  process.stdout.write(JSON.stringify(out));
`;

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-3')) {
  test(`${SLUG} AC-3.${row.ex}: ${clean(row['time zone (`TZ`)'])} now ${row['now (local)']} --at ${clean(row['`--at`'])}`, () => {
    const exp = row.expected;
    const r = spawnSync(
      'node',
      ['--input-type=module', '-e', CHILD, row['now (local)'], clean(row['`--at`']), exp],
      { env: { PATH: process.env.PATH, TZ: clean(row['time zone (`TZ`)']) }, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    if (/^refusal/.test(exp)) {
      assert.equal(out.err, exp.match(/`([^`]+)`/)[1], `refused, got ${JSON.stringify(out)}`);
      return;
    }
    assert.equal(out.err, undefined);
    assert.equal(out.iso, out.want);
    if (/-04:00/.test(exp)) assert.equal(out.offset, 240, 'first of the two 01:30 (EDT)');
  });
}

for (const nowIso of ['2026-03-08T09:00:00Z', '2026-03-08T08:00:00Z']) {
  test(`${SLUG} AC-3: HH:MM skipped today but already past moves to tomorrow (now ${nowIso})`, () => {
    const child = `
      import { parseAt } from ${JSON.stringify(NIGHT)};
      try { process.stdout.write(parseAt('02:30', new Date(process.argv[1])).toISOString()); }
      catch (e) { process.stdout.write('ERR ' + e.message); }
    `;
    const r = spawnSync('node', ['--input-type=module', '-e', child, nowIso], {
      env: { PATH: process.env.PATH, TZ: 'America/New_York' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '2026-03-09T06:30:00.000Z');
  });
}

// ---------------------------------------------------------------------- AC-4

function env(extra = {}) {
  return { TZ: 'America/Argentina/Buenos_Aires', NIGHT_RUN_NOW: NOW, NIGHT_QUEUE_DIR: join(tmp('q'), 'night'), ...extra };
}
const qfile = (e) => join(e.NIGHT_QUEUE_DIR, 'queue.json');
function writeQ(e, entries) {
  mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
  writeFileSync(qfile(e), JSON.stringify({ entries }));
}
const state = (root) => JSON.parse(readFileSync(join(root, STATE), 'utf8'));
const patchState = (root, over) => writeFileSync(join(root, STATE), JSON.stringify({ ...state(root), ...over }, null, 2) + '\n');
function item({ approved = true } = {}) {
  const root = makeRepo();
  temps.push(root);
  const s = wf(root, ['start', 'alpha', 'feature']);
  assert.equal(s.status, 0, `fixture: start: ${s.stderr}`);
  write(root, s.json.artifacts.doc, featureDoc());
  if (approved) assert.ok(approveSpec(root).approved, 'fixture: spec approved');
  return root;
}
const qentry = (root, status, at) => ({ slug: 'alpha', root: realpathSync(root), at, status, nudges: 0 });
const OLD = '2026-10-29T02:30:00.000Z';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test(`${SLUG} AC-4: the state already has deferred while defer --at waits for queue.lock`, async () => {
  const e = env();
  const root = item();
  // A holder process takes queue.lock the real way and keeps it for a fixed 3.5 s (bounded).
  const marker = join(tmp('hold'), 'held');
  const holder = spawn(
    'node',
    [
      '--input-type=module',
      '-e',
      `import { writeNightQueue } from ${JSON.stringify(NIGHT)};
       import { writeFileSync } from 'node:fs';
       writeNightQueue((entries) => { writeFileSync(${JSON.stringify(marker)}, '1'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3500); return entries; }, { dir: process.env.NIGHT_QUEUE_DIR });`,
    ],
    { env: { PATH: process.env.PATH, ...e }, stdio: 'ignore' },
  );
  const holderDone = new Promise((res) => holder.on('close', res));
  for (let i = 0; i < 100 && !existsSync(marker); i++) await sleep(50);
  assert.ok(existsSync(marker), 'fixture: holder has the lock');
  const child = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'defer', '--at', '02:30'], {
    cwd: root,
    env: { PATH: process.env.PATH, ...e },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise((res) => child.on('close', res));
  await sleep(1500);
  const seen = state(root).deferred;
  await holderDone;
  const killer = setTimeout(() => child.kill('SIGKILL'), 20000);
  await closed;
  clearTimeout(killer);
  assert.ok(seen, 'deferred is in the state before the queue entry is written');
});

function deferWith(root, e) {
  return wf(root, ['defer', '--at', '02:30'], e);
}

for (const prior of [false, true]) {
  const what = prior ? 'previous deferred value' : 'no deferred key';
  test(`${SLUG} AC-4: unreadable queue -> exit 1, deferred reverted (${what})`, () => {
    const e = env();
    const root = item();
    if (prior) patchState(root, { deferred: { at: OLD } });
    mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
    writeFileSync(qfile(e), '{not json');
    const r = deferWith(root, e);
    assert.equal(r.status, 1, said(r));
    assert.ok(said(r).includes('unreadable queue'), said(r));
    if (prior) assert.deepEqual(state(root).deferred, { at: OLD });
    else assert.equal('deferred' in state(root), false);
  });

  test(`${SLUG} AC-4: running entry refuses with 'the night run has already started', deferred reverted (${what})`, () => {
    const e = env();
    const root = item();
    if (prior) patchState(root, { deferred: { at: OLD } });
    writeQ(e, [qentry(root, 'running', OLD)]);
    const r = deferWith(root, e);
    assert.equal(r.status, 1, said(r));
    assert.ok(said(r).includes('the night run has already started'), said(r));
    if (prior) assert.deepEqual(state(root).deferred, { at: OLD });
    else assert.equal('deferred' in state(root), false);
  });
}

// ---------------------------------------------------------------------- AC-6

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-6')) {
  test(`${SLUG} AC-6.${row.ex}: approved ${row['spec approved']}, deferred ${row['`deferred` in the state']}, entry ${clean(row['entry of this tree'])}`, () => {
    const e = env();
    const root = item({ approved: row['spec approved'] === 'yes' });
    const cell = row['entry of this tree'];
    const entryAt = /already past/.test(cell) ? '2026-10-27T23:00:00.000Z' : '2026-10-28T23:00:00.000Z';
    if (row['`deferred` in the state'] === 'yes') patchState(root, { deferred: { at: entryAt } });
    const st = /`(queued|running|failed|done)`/.exec(cell)?.[1];
    if (st) writeQ(e, [qentry(root, st, entryAt)]);
    else if (/unreadable/.test(cell)) {
      mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
      writeFileSync(qfile(e), '{not json');
    }
    const r = wf(root, ['resume'], e);
    assert.equal(r.status, 0, said(r));
    assert.equal(r.json.action, clean(row[keyOf(row, 'expected: `action`')]));
    const atCell = row[keyOf(row, 'expected: `at`')];
    if (/null/.test(atCell)) assert.equal(r.json.at, null);
    else if (/^ISO/.test(atCell)) assert.equal(r.json.at, entryAt);
  });
}

// ---------------------------------------------------------------------- AC-3 (the DST gap itself)

// Between 03:00 and 03:29 EDT on the DST day the normalised 02:30 (03:30 EDT) is still ahead,
// but the wall-clock slot 02:30 is already behind: the next 02:30 is tomorrow's, which exists.
for (const nowIso of ['2026-03-08T07:00:00Z', '2026-03-08T07:15:00Z', '2026-03-08T07:29:00Z']) {
  test(`${SLUG} AC-3: HH:MM skipped today, wall clock already past the gap (now ${nowIso}) moves to tomorrow`, () => {
    const child = `
      import { parseAt } from ${JSON.stringify(NIGHT)};
      try { process.stdout.write(parseAt('02:30', new Date(process.argv[1])).toISOString()); }
      catch (e) { process.stdout.write('ERR ' + e.message); }
    `;
    const r = spawnSync('node', ['--input-type=module', '-e', child, nowIso], {
      env: { PATH: process.env.PATH, TZ: 'America/New_York' },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '2026-03-09T06:30:00.000Z');
  });
}

// ---------------------------------------------------------------------- AC-4 (a night write during the lock wait)

// Runs `wf defer --at 02:30` while a holder keeps queue.lock. Once the defer's own state write has
// landed (its `deferred.at` differs from `before`), the night session's write `night(state)` is
// applied, then the lock is released. Returns { code, out }. No fixed sleeps: every wait is a poll.
async function deferAcrossNightWrite(root, e, night, before = undefined) {
  const dir = tmp('hold');
  const marker = join(dir, 'held');
  const release = join(dir, 'release');
  const holder = spawn(
    'node',
    [
      '--input-type=module',
      '-e',
      `import { writeNightQueue } from ${JSON.stringify(NIGHT)};
       import { writeFileSync, existsSync } from 'node:fs';
       writeNightQueue((entries) => {
         writeFileSync(${JSON.stringify(marker)}, '1');
         const t0 = Date.now();
         while (!existsSync(${JSON.stringify(release)}) && Date.now() - t0 < 20000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
         return entries;
       }, { dir: process.env.NIGHT_QUEUE_DIR });`,
    ],
    { env: { PATH: process.env.PATH, ...e }, stdio: 'ignore' },
  );
  const holderDone = new Promise((res) => holder.on('close', res));
  for (let i = 0; i < 200 && !existsSync(marker); i++) await sleep(50);
  assert.ok(existsSync(marker), 'fixture: holder has the lock');
  const child = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'defer', '--at', '02:30'], {
    cwd: root,
    env: { PATH: process.env.PATH, ...e },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const closed = new Promise((res) => child.on('close', res));
  const landed = () => state(root).deferred?.at !== before;
  for (let i = 0; i < 300 && !landed(); i++) await sleep(50);
  assert.ok(landed(), 'fixture: the defer wrote its state and waits for queue.lock');
  const s = state(root);
  night(s);
  writeFileSync(join(root, STATE), JSON.stringify(s, null, 2) + '\n');
  writeFileSync(release, '1');
  await holderDone;
  const killer = setTimeout(() => child.kill('SIGKILL'), 20000);
  const code = await closed;
  clearTimeout(killer);
  return { code, out };
}

test(`${SLUG} AC-4: a refused defer does not write its stale state over the night session's (stage moved, deferred dropped)`, async () => {
  const e = env();
  const root = item();
  writeQ(e, [qentry(root, 'running', OLD)]);
  const r = await deferAcrossNightWrite(root, e, (s) => {
    delete s.deferred;
    s.stage = 'tests';
    s.nightMark = 'written-by-night';
  });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes('the night run has already started'), r.out);
  const after_ = state(root);
  assert.equal(after_.stage, 'tests', 'night session stage survives');
  assert.equal(after_.nightMark, 'written-by-night', 'night session write survives');
  assert.equal('deferred' in after_, false);
});

test(`${SLUG} AC-4: a refused defer reverts only deferred on the current state (a night field survives)`, async () => {
  const e = env();
  const root = item();
  patchState(root, { deferred: { at: OLD } });
  writeQ(e, [qentry(root, 'running', OLD)]);
  const r = await deferAcrossNightWrite(root, e, (s) => {
    s.nightMark = 'written-by-night';
  }, OLD);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes('the night run has already started'), r.out);
  const after_ = state(root);
  assert.deepEqual(after_.deferred, { at: OLD }, 'deferred back to the value before the command');
  assert.equal(after_.nightMark, 'written-by-night', 'night session write survives');
});

test(`${SLUG} AC-4: a refused defer undoes only the deferred it wrote (another writer's deferred stays)`, async () => {
  const e = env();
  const root = item();
  patchState(root, { deferred: { at: OLD } });
  writeQ(e, [qentry(root, 'running', OLD)]);
  const other = { at: '2026-10-30T01:00:00.000Z' };
  const r = await deferAcrossNightWrite(root, e, (s) => {
    s.deferred = other;
  }, OLD);
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(state(root).deferred, other);
});

test(`${SLUG} AC-4: no state save after the queue write lands (a night write during the lock wait survives)`, async () => {
  const e = env();
  const root = item();
  writeQ(e, [qentry(root, 'queued', OLD)]);
  const r = await deferAcrossNightWrite(root, e, (s) => {
    s.nightMark = 'written-by-night';
  });
  assert.equal(r.code, 0, r.out);
  const after_ = state(root);
  assert.equal(after_.nightMark, 'written-by-night', 'night session write survives');
  const queued = JSON.parse(readFileSync(qfile(e), 'utf8')).entries[0];
  assert.equal(queued.status, 'queued');
  assert.deepEqual(after_.deferred, { at: queued.at }, 'deferred matches the queue entry');
});
