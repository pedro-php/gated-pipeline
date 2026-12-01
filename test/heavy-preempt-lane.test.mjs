// Fix heavy-queue-hotfix-priority-preempt — the lane of a queue entry:
// heavyLaneOf(root) (AC-1), the lane and hotfixKind every new entry records
// when it enters (AC-2), and no environment variable moving the lane or the
// grace (R-7).
// Run: node --test .claude/hooks/heavy-preempt-lane.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import {
  scrubEnv,
  heavyLib,
  gitRepo,
  git,
  tmp,
  join,
  mkdirSync,
  existsSync,
  readFileSync,
  heldEntry,
  entry,
  writeQueue,
  entriesOf,
  procStart,
  childEnv,
  writeConfig,
  sleep,
  killAll,
} from './heavy-kit.mjs';
import {
  specRows,
  ticks,
  jsonCell,
  setState,
  stateRepo,
  spawnPreemptOwner,
  spawnCli,
  until,
  killAllPreempt,
  ticket,
  writeTicketsRaw,
  readTicketsRaw,
  heavyLibUrl,
  rng,
} from './heavy-preempt-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

// "`HEAVY_LANE=hotfix`" → ['HEAVY_LANE', 'hotfix']; "—" → null.
function envOf(cell) {
  const t = ticks(cell);
  if (!t.length) {
    assert.match(cell.trim(), /^—$/, `no setup for environment "${cell}"`);
    return null;
  }
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(t[0]);
  if (!m) throw new Error(`no setup for environment "${cell}"`);
  return [m[1], m[2]];
}

// Runs fn with process.env[name] = value, restoring it afterwards.
function withEnv(pair, fn) {
  if (!pair) return fn();
  const [k, v] = pair;
  const had = Object.hasOwn(process.env, k);
  const old = process.env[k];
  process.env[k] = v;
  try {
    return fn();
  } finally {
    if (had) process.env[k] = old;
    else delete process.env[k];
  }
}

// The tree a row describes; returns the directory heavyLaneOf is called from.
function arrangeAc1(row) {
  const cell = row['`current.json` da worktree'];
  const from = row['chamado de'];
  if (/fora de reposit[óo]rio git/.test(from)) {
    assert.match(cell, /arquivo ausente/, `AC-1.${row.ex}: no setup for "${cell}" outside git`);
    return tmp('heavy-lane-nogit-');
  }
  if (/worktree ligada/.test(cell)) {
    const m = /^`([^`]*)` na worktree ligada; `([^`]*)` no checkout principal$/.exec(cell.trim());
    if (!m) throw new Error(`AC-1.${row.ex}: no setup for "${cell}"`);
    const main = gitRepo('main-lane');
    const wt = join(dirname(main), 'wt-lane-linked');
    git(main, ['worktree', 'add', '-q', '-b', 'side-lane', wt]);
    setState(wt, m[1]);
    setState(main, m[2]);
    assert.match(from, /raiz da worktree ligada/, `AC-1.${row.ex}: called from "${from}"`);
    return wt;
  }
  const root = gitRepo('wt-lane');
  if (/arquivo ausente/.test(cell)) setState(root, undefined);
  else {
    const t = ticks(cell);
    if (!t.length) throw new Error(`AC-1.${row.ex}: no setup for "${cell}"`);
    setState(root, t[0]);
  }
  if (/^raiz da worktree$/.test(from.trim())) return root;
  if (/subpasta `sub\/deep`/.test(from)) {
    mkdirSync(join(root, 'sub', 'deep'), { recursive: true });
    return join(root, 'sub', 'deep');
  }
  throw new Error(`AC-1.${row.ex}: no setup for "chamado de" = "${from}"`);
}

// ---------------------------------------------------------------------- AC-1

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-1')) {
  test(`AC-1.${row.ex}: heavyLaneOf — ${row['`current.json` da worktree']} from ${row['chamado de']}, env ${row.ambiente} → lane ${row['esperado: `lane`']}, hotfixKind ${row['esperado: `hotfixKind`']}`, async () => {
    const at = arrangeAc1(row);
    const env = envOf(row.ambiente);
    const hs = await heavyLib();
    assert.equal(typeof hs.heavyLaneOf, 'function', 'heavy-slot.mjs exports heavyLaneOf');
    let got;
    assert.doesNotThrow(() => {
      got = withEnv(env, () => hs.heavyLaneOf(at));
    }, 'heavyLaneOf never throws');
    assert.ok(got && typeof got === 'object', `an object { lane, hotfixKind }: ${JSON.stringify(got)}`);
    assert.equal(got.lane, jsonCell(row['esperado: `lane`']), `lane: ${JSON.stringify(got)}`);
    assert.equal(got.hotfixKind, jsonCell(row['esperado: `hotfixKind`']), `hotfixKind: ${JSON.stringify(got)}`);
  });
}

// ---------------------------------------------------------------------- AC-2

// "`{...}`" → the object; "ausente" → undefined; row e/f carry extra text.
function ownerState(cell) {
  if (/^ausente$/.test(cell.trim())) return { first: undefined };
  const t = ticks(cell);
  if (!t.length) throw new Error(`AC-2: no setup for state "${cell}"`);
  const out = { first: t[0] };
  if (/trocado pelo teste para/.test(cell)) out.switchTo = t[1];
  if (/ticket `run` válido da worktree/.test(cell)) out.runTicket = true;
  return out;
}

const NEW_ENTRY_CHECKS = (row, e) => {
  assert.ok(e, `AC-2.${row.ex}: the owner has an entry`);
  assert.ok('lane' in e, `the entry records lane: ${JSON.stringify(e)}`);
  assert.ok('hotfixKind' in e, `the entry records hotfixKind (null included): ${JSON.stringify(e)}`);
  assert.equal(e.lane, jsonCell(row['esperado: `lane` da entrada']), `lane of the entry: ${JSON.stringify(e)}`);
  assert.equal(e.hotfixKind, jsonCell(row['esperado: `hotfixKind` da entrada']), `hotfixKind of the entry: ${JSON.stringify(e)}`);
};

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-2')) {
  test(`AC-2.${row.ex}: state ${row['estado da worktree do dono']}, enters by ${row['como entra']} → entry lane ${row['esperado: `lane` da entrada']}, hotfixKind ${row['esperado: `hotfixKind` da entrada']}`, async () => {
    const hs = await heavyLib();
    const how = row['como entra'];
    const st = ownerState(row['estado da worktree do dono']);
    const dir = tmp('heavy-lane2-');
    const root = stateRepo('wt-lane2', st.first);

    const inProc = /^`withHeavySlot\('(mechanic|mutate|run)'\)`$/.exec(how.trim());
    if (inProc) {
      let mine = null;
      await hs.withHeavySlot(
        inProc[1],
        async (slot) => {
          mine = entriesOf(dir).find((e) => e.id === slot.id);
        },
        { dir, root, slots: 2, pollMs: 30 }
      );
      NEW_ENTRY_CHECKS(row, mine);
      return;
    }

    if (/heavy-slot\.mjs run -- true/.test(how)) {
      // Slots full by a fixture, so the entry can be read while it waits.
      const held = heldEntry({ seq: 1, worktree: '/x/other-wt', lane: 'normal', hotfixKind: null });
      writeQueue(dir, [held.e], 1);
      const cli = spawnCli('cli2', ['run', '--', 'true'], { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1' } });
      const mine = await until(() => entriesOf(dir).find((e) => e.pid === cli.pid), { owners: [cli], what: 'the CLI entry' });
      NEW_ENTRY_CHECKS(row, mine);
      cli.child.kill('SIGTERM');
      await cli.exited;
      return;
    }

    if (/withHeavySlot\('run'\)` real/.test(how)) {
      assert.ok(st.switchTo, `AC-2.${row.ex}: the row switches the state while the entry waits`);
      const held = heldEntry({ seq: 1, worktree: '/x/other-wt', lane: 'normal', hotfixKind: null });
      writeQueue(dir, [held.e], 1);
      const o = spawnPreemptOwner('o2e', {
        cwd: root,
        env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', OWNER_OPTS: JSON.stringify({ slots: 1 }) },
      });
      const first = await until(() => entriesOf(dir).find((e) => e.pid === o.pid && e.state === 'waiting'), {
        owners: [o],
        what: 'the owner waiting',
      });
      setState(root, st.switchTo);
      await sleep(600); // 15 polls of the waiting owner with the new state on disk
      const later = entriesOf(dir).find((e) => e.pid === o.pid);
      assert.ok(later, 'still waiting');
      assert.equal(later.lane, first.lane, 'the lane never changes after entering');
      assert.equal(later.hotfixKind, first.hotfixKind, 'nor the hotfixKind');
      NEW_ENTRY_CHECKS(row, later);
      o.child.kill('SIGTERM');
      await o.exited;
      return;
    }

    if (/reentrante/.test(how)) {
      assert.ok(st.runTicket, `AC-2.${row.ex}: the row carries a valid run ticket`);
      const parent = entry({ id: 'parent-P', kind: 'mechanic', pid: process.pid, pidStart: procStart(process.pid), worktree: root, seq: 1 });
      const other = heldEntry({ seq: 2, worktree: '/x/other-wt' });
      writeQueue(dir, [parent, other.e], 2);
      writeTicketsRaw(dir, { tickets: [ticket({ worktree: root, kind: 'run', seq: 1 })] });
      const queueBefore = JSON.parse(readFileSync(join(dir, 'queue.json'), 'utf8'));
      const ticketsBefore = JSON.parse(readTicketsRaw(dir));
      const o = spawnPreemptOwner('o2f', { cwd: root, env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_ID: 'parent-P' } });
      await o.exited;
      assert.ok(o.ev('start'), `the reentrant owner ran: ${o.stderr()}`);
      assert.equal(o.ev('start').reentrant, true, 'reentrant');
      const expected = row['esperado: `lane` da entrada'];
      assert.match(expected, /nenhuma entrada nova/);
      assert.match(expected, /`tickets\.json` inalterado/);
      assert.equal(o.ev('start').queue?.entries?.length, 2, 'no new entry while it ran');
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'queue.json'), 'utf8')), queueBefore, 'queue.json untouched');
      assert.deepEqual(JSON.parse(readTicketsRaw(dir)), ticketsBefore, 'tickets.json untouched: a reentrant call never consumes a ticket');
      assert.match(row['esperado: `hotfixKind` da entrada'], /^—$/);
      return;
    }
    throw new Error(`AC-2.${row.ex}: no setup for "${how}"`);
  });
}

// ----------------------------------------------------------------------- R-7

const LISTED = [
  'HEAVY_LANE',
  'HEAVY_PRIORITY',
  'HEAVY_HOTFIX',
  'HEAVY_PREEMPT_GRACE_MINUTES',
  'HEAVY_PREEMPT_GRACE_MS',
  'GATE_PREEMPT_GRACE_MINUTES',
  'HEAVY_HOTFIX_KIND',
];
// The queue variables a test may never vary here: they pick the queue, the
// systemd binaries or the polling (they are not about lane or grace).
const RESERVED = new Set(['HEAVY_SLOT_DIR', 'HEAVY_SYSTEMD_RUN', 'HEAVY_SYSTEMCTL', 'HEAVY_CGROUP_FS', 'HEAVY_SLOT_ID', 'HEAVY_SLOT_POLL_MS']);

function drawnNames(seed, count) {
  const r = rng(seed);
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ_';
  const words = ['LANE', 'HOTFIX', 'GRACE', 'PREEMPT', 'KIND', 'PRIO', 'MODE', 'FAST', 'URGENT', 'SLOT', 'TYPE', 'INCIDENT'];
  const out = new Set();
  while (out.size < count) {
    const parts = [words[r(words.length)]];
    if (r(2)) parts.push(words[r(words.length)]);
    if (r(3) === 0) parts.push(Array.from({ length: 1 + r(5) }, () => A[r(A.length - 1)]).join(''));
    const name = `HEAVY_${parts.join('_')}`;
    if (!RESERVED.has(name) && !LISTED.includes(name)) out.add(name);
  }
  return [...out];
}

// One child per queue directory (HEAVY_SLOT_DIR): heavyLaneOf of every root
// and heavyConfig().preemptGraceMinutes, with the environment under test.
const PROBE = `
const { heavyLaneOf, heavyConfig } = await import(process.env.LIB_URL);
const roots = JSON.parse(process.env.ROOTS);
process.stdout.write(JSON.stringify({
  lanes: roots.map((r) => { try { return heavyLaneOf(r); } catch (e) { return 'threw: ' + e.message; } }),
  grace: (() => { try { return heavyConfig().preemptGraceMinutes; } catch (e) { return 'threw: ' + e.message; } })(),
}));
`;

function probeOnce(env) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', PROBE], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.once('exit', (code) => resolve({ code, out, err }));
  });
}

test('R-7: no environment variable (the listed ones and 20 drawn HEAVY_* names, values hotfix/incident/0/1) changes heavyLaneOf or heavyConfig().preemptGraceMinutes', async () => {
  const hs = await heavyLib();
  assert.equal(typeof hs.heavyLaneOf, 'function', 'heavy-slot.mjs exports heavyLaneOf');
  const roots = [
    stateRepo('wt-r7-small', { type: 'hotfix', hotfixKind: 'small', stage: 'tests' }),
    stateRepo('wt-r7-fix', { type: 'fix', stage: 'validation' }),
    stateRepo('wt-r7-inc', { type: 'hotfix', hotfixKind: 'incident', stage: 'implementation' }),
    stateRepo('wt-r7-none', undefined),
  ];
  const noFile = tmp('heavy-r7-cfg-');
  const withFile = tmp('heavy-r7-cfg-');
  writeConfig(withFile, { preemptGraceMinutes: 10 });
  const dirs = [noFile, withFile];
  // `extra` = { NAME: value } or {} → [{ lanes, grace }] per queue directory.
  const probe = async (extra = {}) => {
    const runs = await Promise.all(
      dirs.map((d) => probeOnce(childEnv({ LIB_URL: heavyLibUrl, ROOTS: JSON.stringify(roots), HEAVY_SLOT_DIR: d, ...extra })))
    );
    return runs.map((r) => {
      assert.equal(r.code, 0, `probe ${JSON.stringify(extra)}: ${r.err}`);
      return JSON.parse(r.out);
    });
  };
  const base = await probe();
  const lanes = [
    { lane: 'hotfix', hotfixKind: 'small' },
    { lane: 'normal', hotfixKind: null },
    { lane: 'hotfix', hotfixKind: 'incident' },
    { lane: 'normal', hotfixKind: null },
  ];
  assert.deepEqual(base, [{ lanes, grace: 5 }, { lanes, grace: 10 }], 'baseline: the lanes of the four trees; grace 5 by default, 10 from the file');
  const names = [...LISTED, ...drawnNames(20261008, 20)];
  assert.equal(names.length, 27);
  const cases = names.flatMap((name) => ['hotfix', 'incident', '0', '1'].map((value) => [name, value]));
  for (let i = 0; i < cases.length; i += 6) {
    const batch = cases.slice(i, i + 6);
    const got = await Promise.all(batch.map(([name, value]) => probe({ [name]: value })));
    batch.forEach(([name, value], j) => assert.deepEqual(got[j], base, `${name}=${value} changed the lane or the grace`));
  }
});
