// Fix heavy-queue-hotfix-priority-preempt — admission order: the pure
// heavyAdmissionOrder (AC-3, R-1) and the real admission of waiting owners
// with the slots held by fixtures (AC-4).
// Run: node --test .claude/hooks/heavy-preempt-order.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEnv, heavyLib, tmp, join, writeFileSync, heldEntry, entry, writeQueue, entriesOf, sleep, killAll } from './heavy-kit.mjs';
import { specRows, ticks, jsonCell, stateRepo, spawnPreemptOwner, until, killAllPreempt, rng, FIX_STATE, within } from './heavy-preempt-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

// ---------------------------------------------------------------------- AC-3

// "N3: waiting, normal, 3 · H5: waiting, hotfix/incident, 5" → entries.
function entriesOfCell(cell) {
  if (/^none$/.test(cell.trim())) return [];
  return cell.split(' · ').map((part) => {
    const m = /^(\w+): (waiting|running), (normal|hotfix\/incident|hotfix\/small|no `lane`), (\d+)( \(resumed from a ticket\))?$/.exec(part.trim());
    if (!m) throw new Error(`AC-3: no setup for entry "${part}"`);
    const e = entry({ id: m[1], state: m[2], seq: Number(m[4]), worktree: `/x/wt-${m[1]}` });
    if (m[2] === 'waiting') e.startedAt = null;
    if (m[3] === 'normal') Object.assign(e, { lane: 'normal', hotfixKind: null });
    else if (m[3].startsWith('hotfix/')) Object.assign(e, { lane: 'hotfix', hotfixKind: m[3].slice('hotfix/'.length) });
    if (m[5]) e.preemptedAt = new Date(Date.now() - 60_000).toISOString();
    return e;
  });
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-3')) {
  test(`AC-3.${row.ex}: heavyAdmissionOrder(${row['entries (id: state, `lane`/`hotfixKind`, `seq`)']}) → ${row.expected}`, async () => {
    const entries = entriesOfCell(row['entries (id: state, `lane`/`hotfixKind`, `seq`)']);
    const hs = await heavyLib();
    assert.equal(typeof hs.heavyAdmissionOrder, 'function', 'heavy-slot.mjs exports heavyAdmissionOrder');
    assert.deepEqual(hs.heavyAdmissionOrder(entries), jsonCell(row.expected));
  });
}

// ----------------------------------------------------------------------- R-1

function randomQueue(r) {
  const n = r(13);
  const seqs = Array.from({ length: 60 }, (_, i) => i + 1);
  for (let i = seqs.length - 1; i > 0; i--) {
    const j = r(i + 1);
    [seqs[i], seqs[j]] = [seqs[j], seqs[i]];
  }
  return Array.from({ length: n }, (_, i) => {
    const state = r(3) === 0 ? 'running' : 'waiting';
    const e = entry({ id: `e${i}`, seq: seqs[i], state, worktree: `/x/wt-${r(4)}` });
    if (state === 'waiting') e.startedAt = null;
    const lane = r(3);
    if (lane === 0) Object.assign(e, { lane: 'hotfix', hotfixKind: r(2) ? 'incident' : 'small' });
    else if (lane === 1) Object.assign(e, { lane: 'normal', hotfixKind: null });
    if (r(5) === 0) e.preemptedAt = new Date(Date.now() - r(600_000)).toISOString();
    return e;
  });
}

test('R-1: over 600 seeded queues, every waiting hotfix comes before every waiting non-hotfix, and inside a lane the order is seq', async () => {
  const hs = await heavyLib();
  assert.equal(typeof hs.heavyAdmissionOrder, 'function', 'heavy-slot.mjs exports heavyAdmissionOrder');
  const r = rng(424242);
  for (let k = 0; k < 600; k++) {
    const q = randomQueue(r);
    const order = hs.heavyAdmissionOrder(structuredClone(q));
    const waiting = q.filter((e) => e.state === 'waiting');
    assert.deepEqual([...order].sort(), waiting.map((e) => e.id).sort(), `queue ${k}: exactly the waiting ids`);
    const pos = new Map(order.map((id, i) => [id, i]));
    const hot = (e) => e.lane === 'hotfix';
    for (const a of waiting) {
      for (const b of waiting) {
        if (a === b) continue;
        if (hot(a) && !hot(b)) assert.ok(pos.get(a.id) < pos.get(b.id), `queue ${k}: hotfix ${a.id} before ${b.id}: ${order}`);
        if (hot(a) === hot(b)) {
          assert.equal(pos.get(a.id) < pos.get(b.id), a.seq < b.seq, `queue ${k}: same lane, seq order (${a.id}:${a.seq}, ${b.id}:${b.seq}): ${order}`);
        }
      }
    }
  }
});

// ---------------------------------------------------------------------- AC-4

// "N1 normal, then H1 hotfix `incident`" → [{ name, state, env }].
function arrivals(cell) {
  const out = [];
  const re = /([A-Z]\d) (normal|hotfix `(incident|small)`|from (?:a )?(?:worktree )?`([^`]*)`(?: worktree)?(?: with `([^`]*)`)?)/g;
  for (const m of cell.matchAll(re)) {
    let state = FIX_STATE;
    const env = {};
    if (m[3]) state = { type: 'hotfix', hotfixKind: m[3], stage: 'validation' };
    else if (m[4] !== undefined) {
      if (m[4] === 'fix') state = FIX_STATE;
      else state = JSON.parse(m[4]);
      if (m[5]) {
        const [k, v] = m[5].split('=');
        env[k] = v;
      }
    }
    out.push({ name: m[1], state, env });
  }
  if (!out.length) throw new Error(`AC-4: no setup for arrivals "${cell}"`);
  return out;
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-4')) {
  test(`AC-4.${row.ex}: slots ${row.slots}, running ${row.running}, arriving ${row['arrive in this order']}, ${row.event} → first to start: ${row['expected: starts first']}`, async () => {
    const slots = Number(row.slots);
    const fixtures = /^(\d+) normal fixtures?$/.exec(row.running.trim());
    if (!fixtures) throw new Error(`AC-4.${row.ex}: no setup for "${row.running}"`);
    const dir = tmp('heavy-ord4-');
    const held = Array.from({ length: Number(fixtures[1]) }, (_, i) =>
      heldEntry({ seq: i + 1, worktree: `/x/fixture-${i}`, lane: 'normal', hotfixKind: null })
    );
    writeQueue(dir, held.map((h) => h.e), held.length);
    const ctl = tmp('heavy-ord4-ctl-');
    const owners = [];
    for (const a of arrivals(row['arrive in this order'])) {
      const root = stateRepo(`wt-${a.name}`, a.state);
      const o = spawnPreemptOwner(a.name, {
        cwd: root,
        env: {
          HEAVY_SLOT_DIR: dir,
          HEAVY_SLOTS: String(slots),
          OWNER_OPTS: JSON.stringify({ slots }),
          OWNER_HOLD: join(ctl, `release-${a.name}`),
          ...a.env,
        },
      });
      owners.push(o);
      await until(() => entriesOf(dir).some((e) => e.pid === o.pid) || o.ev('start'), { owners: [o], what: `${a.name} entered` });
    }
    const expected = row['expected: starts first'].trim();
    const want = /^([A-Z]\d)/.exec(expected)[1];
    if (/right away/.test(expected)) {
      assert.match(row.event, /^none/);
      const first = await until(() => owners.find((o) => o.ev('start')), { owners, timeout: 3000, what: 'a free slot is taken at once' });
      assert.equal(first.name, want);
    } else {
      assert.match(row.event, /fixture ends/, `AC-4.${row.ex}: no setup for event "${row.event}"`);
      await sleep(300);
      assert.deepEqual(owners.filter((o) => o.ev('start')).map((o) => o.name), [], 'nobody starts while the slots are full');
      await held[0].s.kill();
      const first = await until(() => owners.find((o) => o.ev('start')), { owners, timeout: 8000, what: 'a waiter starts once the fixture ends' });
      await sleep(400);
      const started = owners.filter((o) => o.ev('start')).map((o) => o.name);
      assert.deepEqual(started, [want], `the slot went to ${first.name}; started: ${started}`);
    }
    for (const o of owners) writeFileSync(join(ctl, `release-${o.name}`), '');
    for (const h of held) await h.s.kill();
    await Promise.all(owners.map((o) => within(o.exited, 5000)));
  });
}
