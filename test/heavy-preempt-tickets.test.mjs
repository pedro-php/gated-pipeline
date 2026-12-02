// Fix heavy-queue-hotfix-priority-preempt — tickets.json: the ticket a
// preempted owner leaves (AC-10), the new entry that consumes it (AC-11), the
// cleanup of dead, malformed and bailed tickets (AC-12) and the file's
// invariant after every edit (R-6).
// `/x/wt-a` in the rows is a throwaway repo named wt-a when a real owner has
// to live there; otherwise the literal path.
// Run: node --test .claude/hooks/heavy-preempt-tickets.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { scrubEnv, heavyLib, tmp, join, writeFileSync, entriesOf, gitRepo, sleep, killAll, heldEntry, writeQueue, runCli, childEnv } from './heavy-kit.mjs';
import {
  specRows,
  ticks,
  editQueue,
  editTickets,
  requestPreempt,
  waitingRequester,
  spawnPreemptOwner,
  until,
  killAllPreempt,
  ticketList,
  readTickets,
  writeTicketsRaw,
  ticket,
  TTL_MS,
  sleepCmd,
  readPid,
  trackPid,
  heavyLibUrl,
  rng,
  within,
} from './heavy-preempt-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

const MIN = 60_000;

// "`/x/wt-a`, `run`, 12" (+ ", valid" / ", expired" / ", expires in 20 min" /
// ", expired 1 min ago") → { wt, kind, seq, expiresInMs }.
function ticketSpec(text) {
  const m = /^`\/x\/(wt-\w+)`, `(run|mutate|mechanic)`, (\d+)(?:, (.*))?$/.exec(text.trim());
  if (!m) throw new Error(`no ticket setup for "${text}"`);
  const when = (m[4] ?? '').trim();
  let expiresInMs = 20 * MIN;
  let x;
  if (when === '' || when === 'valid') expiresInMs = 20 * MIN;
  else if (when === 'expired') expiresInMs = -MIN;
  else if ((x = /^expires in (\d+) min$/.exec(when))) expiresInMs = Number(x[1]) * MIN;
  else if ((x = /^expired (\d+) (min|s) ago$/.exec(when))) expiresInMs = -Number(x[1]) * (x[2] === 'min' ? MIN : 1000);
  else throw new Error(`no ticket setup for "${text}"`);
  return { wt: m[1], kind: m[2], seq: Number(m[3]), expiresInMs };
}

// One real repo per worktree name of a test.
function repos() {
  const made = new Map();
  return (name) => {
    if (!made.has(name)) made.set(name, gitRepo(name));
    return made.get(name);
  };
}

// --------------------------------------------------------------------- AC-10

// "one: `/x/wt-a`, `run`, 12, …" / "two: `run` 12 and `mechanic` 9" → [{ kind, seq, …flags }].
function ticketsAfter(text) {
  const t = text.trim();
  let m;
  if ((m = /^two: `(\w+)` (\d+) and `(\w+)` (\d+)$/.exec(t))) {
    return [
      { kind: m[1], seq: Number(m[2]) },
      { kind: m[3], seq: Number(m[4]) },
    ];
  }
  if ((m = /^one: `\/x\/(wt-\w+)`, `(\w+)`, (\d+)(.*)$/.exec(t))) {
    const rest = m[4];
    return [
      {
        kind: m[2],
        seq: Number(m[3]),
        byRequester: /`by` = the requester's id/.test(rest),
        ttl: /expires 30 min after `preemptedAt`/.test(rest),
        newExpiry: /with the `expiresAt` of the new preemption/.test(rest),
      },
    ];
  }
  throw new Error(`AC-10: no check for "${text}"`);
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-10')) {
  test(`AC-10.${row.ex}: victim ${row['victim (`worktree`, `kind`, `seq`)']}, tickets before ${row['tickets before']} → tickets after ${row['expected: tickets after']}; victim entry ${row["expected: victim's entry"]}`, async () => {
    const repo = repos();
    const v = ticketSpec(row['victim (`worktree`, `kind`, `seq`)']);
    const root = repo(v.wt);
    const dir = tmp('heavy-tk10-');
    const ctl = tmp('heavy-tk10-ctl-');
    // The victim enters with the row's seq: the file's seq is one below it.
    await editQueue(dir, (q) => {
      q.seq = v.seq - 1;
    });
    const pidFile = join(ctl, 'cmd.pid');
    const o = spawnPreemptOwner('victim10', {
      cwd: root,
      env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', OWNER_KIND: v.kind, OWNER_OPTS: JSON.stringify({ slots: 1 }), OWNER_RUNS: JSON.stringify([sleepCmd(pidFile)]) },
    });
    const start = await until(() => o.ev('start'), { owners: [o], what: 'the victim runs' });
    trackPid(await until(() => readPid(pidFile), { owners: [o], what: 'its command' }));
    const mine = entriesOf(dir).find((e) => e.id === start.id);
    assert.equal(mine?.seq, v.seq, 'fixture: the victim holds the row seq');
    // Tickets already there (written after the victim entered, so it never consumed them).
    if (!/^none$/.test(row['tickets before'].trim())) {
      const before = ticketSpec(row['tickets before']);
      await editTickets(dir, (t) => {
        t.tickets.push(ticket({ worktree: repo(before.wt), kind: before.kind, seq: before.seq, expiresInMs: before.expiresInMs, by: 'older-requester' }));
      });
    }
    const h = waitingRequester();
    const askedAt = Date.now();
    await requestPreempt(dir, start.id, h.e);
    const exited = await within(o.exited, 8000);
    assert.ok(exited, `the victim leaves: ${o.stderr()}`);
    const doneAt = Date.now();
    assert.equal(o.code, 75, o.stderr());

    const got = ticketList(dir);
    const want = ticketsAfter(row['expected: tickets after']);
    assert.equal(got.length, want.length, `tickets: ${JSON.stringify(got)}`);
    for (const w of want) {
      const t = got.find((x) => x.kind === w.kind && x.seq === w.seq);
      assert.ok(t, `a ticket ${w.kind} seq ${w.seq}: ${JSON.stringify(got)}`);
      assert.equal(t.worktree, root);
      for (const k of ['worktree', 'kind', 'seq', 'preemptedAt', 'expiresAt', 'by']) assert.ok(k in t, `ticket.${k}`);
      if (w.byRequester) assert.equal(t.by, h.e.id, 'by = the requester id');
      if (w.ttl) {
        assert.equal(Date.parse(t.expiresAt) - Date.parse(t.preemptedAt), TTL_MS, 'expires 30 min after preemptedAt');
        assert.ok(Date.parse(t.preemptedAt) >= askedAt - 1000 && Date.parse(t.preemptedAt) <= doneAt + 1000, `preemptedAt ${t.preemptedAt} is the preemption`);
      }
      if (w.newExpiry) {
        const exp = Date.parse(t.expiresAt);
        assert.ok(exp >= askedAt + TTL_MS - 1000 && exp <= doneAt + TTL_MS + 1000, `expiresAt ${t.expiresAt} is the new preemption's`);
      }
    }
    assert.match(row["expected: victim's entry"], /^removed$/);
    assert.ok(!entriesOf(dir).some((e) => e.id === start.id), 'the victim entry is removed');
  });
}

// --------------------------------------------------------------------- AC-11

const TOP = 30;

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-11')) {
  test(`AC-11.${row.ex}: ticket ${row.ticket}, new entry ${row['new entry (`worktree`, `kind`)']}, waiting ${row['waiting in the queue']} → seq ${row['expected: `seq` of the new entry']}, ticket ${row['expected: ticket']}, order ${row['expected: admission order']}`, async () => {
    const repo = repos();
    const dir = tmp('heavy-tk11-');
    // Slots full by a fixture, so new entries wait and can be read.
    const held = heldEntry({ seq: 1, worktree: '/x/wt-held', lane: 'normal', hotfixKind: null });
    const waiting = [];
    const w = row['waiting in the queue'].trim();
    let m;
    if ((m = /^([NH]) (normal|hotfix), `seq` (\d+)$/.exec(w))) {
      const f = waitingRequester(
        m[2] === 'normal'
          ? { id: `fixture-${m[1]}`, seq: Number(m[3]), lane: 'normal', hotfixKind: null, worktree: '/x/wt-n', branch: 'fix/n' }
          : { id: `fixture-${m[1]}`, seq: Number(m[3]), worktree: '/x/wt-h' }
      );
      waiting.push({ label: m[1], e: f.e });
    } else if (w !== 'none') throw new Error(`AC-11.${row.ex}: no setup for "${w}"`);
    writeQueue(dir, [held.e, ...waiting.map((x) => x.e)], TOP);
    let tk = null;
    if (!/^none$/.test(row.ticket.trim())) {
      const s = ticketSpec(row.ticket);
      tk = ticket({ worktree: repo(s.wt), kind: s.kind, seq: s.seq, expiresInMs: s.expiresInMs });
      writeTicketsRaw(dir, { tickets: [tk] });
    }
    const who = row['new entry (`worktree`, `kind`)'].trim();
    const two = /^two `\/x\/(wt-\w+)`, `(\w+)` entries coming in together$/.exec(who);
    const one = /^`\/x\/(wt-\w+)`, `(\w+)`$/.exec(who);
    if (!two && !one) throw new Error(`AC-11.${row.ex}: no setup for "${who}"`);
    const [, wt, kind] = two ?? one;
    const go = join(tmp('heavy-tk11-go-'), 'go');
    const env = { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', OWNER_KIND: kind, OWNER_OPTS: JSON.stringify({ slots: 1 }), OWNER_GO: go };
    const owners = Array.from({ length: two ? 2 : 1 }, (_, i) => spawnPreemptOwner(`new${i}`, { cwd: repo(wt), env }));
    await sleep(two ? 400 : 50); // both children up and polling the barrier
    writeFileSync(go, '');
    const mine = await until(
      () => {
        const es = owners.map((o) => entriesOf(dir).find((e) => e.pid === o.pid));
        return es.every(Boolean) ? es : null;
      },
      { owners, what: 'the new entries enter' }
    );

    const seqWant = row['expected: `seq` of the new entry'].trim();
    const topPlus = (n) => TOP + n;
    if (two) {
      assert.match(seqWant, /^one with (\d+), the other with top `seq` \+ 1$/);
      const n = Number(/^one with (\d+)/.exec(seqWant)[1]);
      assert.deepEqual(mine.map((e) => e.seq).sort((a, b) => a - b), [n, topPlus(1)].sort((a, b) => a - b), `seqs: ${mine.map((e) => e.seq)}`);
    } else if (/^\d+$/.test(seqWant)) {
      assert.equal(mine[0].seq, Number(seqWant), 'the new entry inherits the ticket seq');
      assert.equal(mine[0].preemptedAt, tk.preemptedAt, 'and records the ticket preemptedAt');
    } else {
      assert.match(seqWant, /^top `seq` \+ 1$/);
      assert.equal(mine[0].seq, topPlus(1), 'a fresh seq');
      assert.equal(mine[0].preemptedAt, undefined, 'no preemptedAt without a ticket');
    }

    const tWant = row['expected: ticket'].trim();
    const left = ticketList(dir).filter((t) => tk && t.worktree === tk.worktree && t.kind === tk.kind && t.seq === tk.seq);
    if (tWant === 'removed') assert.deepEqual(left, [], `the ticket is gone: ${JSON.stringify(readTickets(dir))}`);
    else if (tWant === 'kept') assert.deepEqual(left, [tk], 'the ticket stays as it was');
    else assert.equal(tWant, '—');

    const hs = await heavyLib();
    assert.equal(typeof hs.heavyAdmissionOrder, 'function', 'heavy-slot.mjs exports heavyAdmissionOrder');
    const label = new Map(waiting.map((x) => [x.e.id, x.label]));
    if (two) {
      const byTicket = mine.find((e) => e.seq !== topPlus(1));
      label.set(byTicket?.id, 'the one with 12');
      for (const e of mine) if (e !== byTicket) label.set(e.id, 'the other');
    } else label.set(mine[0].id, 'new');
    const order = hs.heavyAdmissionOrder(entriesOf(dir)).map((id) => label.get(id) ?? id);
    assert.deepEqual(order, row['expected: admission order'].split(', ').map((s) => s.trim()));
    for (const o of owners) o.child.kill('SIGTERM');
  });
}

// --------------------------------------------------------------------- AC-12

const STOP = `
const m = await import(process.env.LIB_URL);
await m.stopWorktreeSteps(process.env.ROOT);
`;

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-12')) {
  test(`AC-12.${row.ex}: tickets.json ${row['`tickets.json` before']}, then ${row.action} → ${row['expected: `tickets.json` after (value read)']}`, async () => {
    const repo = repos();
    const dir = tmp('heavy-tk12-');
    const before = row['`tickets.json` before'].trim();
    let valid = null;
    let m;
    if ((m = /^`\/x\/(wt-\w+)`, `(\w+)`, (\d+) and `\/x\/(wt-\w+)`, `(\w+)`, (\d+), both valid$/.exec(before))) {
      writeTicketsRaw(dir, {
        tickets: [
          ticket({ worktree: repo(m[1]), kind: m[2], seq: Number(m[3]) }),
          (valid = ticket({ worktree: repo(m[4]), kind: m[5], seq: Number(m[6]) })),
        ],
      });
    } else if (/^one valid ticket and one without `seq`$/.test(before)) {
      valid = ticket({ worktree: '/x/wt-a', kind: 'run', seq: 12 });
      const noSeq = ticket({ worktree: '/x/wt-b', kind: 'mutate', seq: 3 });
      delete noSeq.seq;
      writeTicketsRaw(dir, { tickets: [valid, noSeq] });
    } else if (/^`\/x\//.test(before)) {
      const s = ticketSpec(before);
      valid = ticket({ worktree: `/x/${s.wt}`, kind: s.kind, seq: s.seq, expiresInMs: s.expiresInMs });
      writeTicketsRaw(dir, { tickets: [valid] });
    } else {
      const t = ticks(before);
      if (t.length !== 1) throw new Error(`AC-12.${row.ex}: no setup for "${before}"`);
      writeTicketsRaw(dir, t[0]);
    }

    const action = row.action.trim();
    let newEntry = null;
    if (/^`heavy-slot\.mjs status`( from another worktree)?$/.test(action)) {
      const r = runCli(['status'], { cwd: repo('wt-other'), env: { HEAVY_SLOT_DIR: dir } });
      assert.equal(r.status, 0, r.stderr);
    } else if ((m = /^`stopWorktreeSteps` on `\/x\/(wt-\w+)`$/.exec(action))) {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', STOP], {
        encoding: 'utf8',
        env: childEnv({ LIB_URL: heavyLibUrl, ROOT: repo(m[1]), HEAVY_SLOT_DIR: dir }),
      });
      assert.equal(r.status, 0, `stopWorktreeSteps: ${r.stderr}`);
    } else if ((m = /^new entry from `\/x\/(wt-\w+)`, `(\w+)`$/.exec(action))) {
      writeQueue(dir, [], TOP);
      const hs = await heavyLib();
      await hs.withHeavySlot(
        m[2],
        async (slot) => {
          newEntry = entriesOf(dir).find((e) => e.id === slot.id);
        },
        { dir, root: repo(m[1]), slots: 2, pollMs: 30 }
      );
    } else throw new Error(`AC-12.${row.ex}: no setup for "${action}"`);

    const want = row['expected: `tickets.json` after (value read)'].trim();
    const got = readTickets(dir);
    if ((m = /^`(\{[^`]*\})`(; the entry gets top `seq` \+ 1)?$/.exec(want))) {
      assert.deepEqual(got, JSON.parse(m[1]), `tickets.json: ${JSON.stringify(got)}`);
      if (m[2]) assert.equal(newEntry?.seq, TOP + 1, 'the entry gets a fresh seq');
    } else if (/^the same ticket$/.test(want) || /^only the valid one$/.test(want) || /^only `\/x\/wt-b`, `mutate`, 3$/.test(want)) {
      assert.deepEqual(got, { tickets: [valid] }, `tickets.json: ${JSON.stringify(got)}`);
    } else throw new Error(`AC-12.${row.ex}: no check for "${want}"`);
  });
}

// ----------------------------------------------------------------------- R-6

test('R-6: after a real edit of the queue, every ticket left is unexpired, has the six fields, expires exactly 30 min after preemptedAt, and is the only one of its (worktree, kind) — 40 seeded files', async () => {
  const hs = await heavyLib();
  const r = rng(6006);
  const wts = ['/x/wt-a', '/x/wt-b', '/x/wt-c'];
  const kinds = ['run', 'mutate', 'mechanic'];
  let kept = 0;
  for (let k = 0; k < 40; k++) {
    const dir = tmp('heavy-r6-');
    writeQueue(dir, [], 5);
    const list = Array.from({ length: r(7) }, () => {
      const t = ticket({ worktree: wts[r(3)], kind: kinds[r(3)], seq: 1 + r(40), expiresInMs: (r(4) === 0 ? -1 : 1) * (1 + r(29)) * MIN, by: `req-${r(5)}` });
      const twist = r(8);
      if (twist === 0) delete t[['worktree', 'kind', 'seq', 'preemptedAt', 'expiresAt', 'by'][r(6)]];
      if (twist === 1) t.preemptedAt = new Date(Date.parse(t.expiresAt) - TTL_MS + 1 + r(MIN)).toISOString();
      if (twist === 2) t.seq = String(t.seq);
      if (twist === 3) t.expiresAt = 'soon';
      return t;
    });
    if (r(10) === 0) list.push('junk');
    writeTicketsRaw(dir, { tickets: list });
    hs.heavyQueueStatus({ dir });
    const after = readTickets(dir);
    assert.ok(after && Array.isArray(after.tickets), `file ${k}: tickets.json is { tickets: [] } after the edit: ${JSON.stringify(after)}`);
    const now = Date.now();
    const seen = new Set();
    for (const t of after.tickets) {
      const ctx = `file ${k}: ${JSON.stringify(t)} of ${JSON.stringify(list)}`;
      assert.ok(t && typeof t === 'object', ctx);
      for (const f of ['worktree', 'kind', 'seq', 'preemptedAt', 'expiresAt', 'by']) assert.ok(f in t, `${f} — ${ctx}`);
      assert.ok(Date.parse(t.expiresAt) > now, `unexpired — ${ctx}`);
      assert.equal(Date.parse(t.expiresAt) - Date.parse(t.preemptedAt), TTL_MS, `TTL — ${ctx}`);
      const key = `${t.worktree}\0${t.kind}`;
      assert.ok(!seen.has(key), `one per (worktree, kind) — ${ctx}`);
      seen.add(key);
      kept += 1;
    }
  }
  assert.ok(kept >= 10, `valid tickets survive the edit (${kept} kept)`);
});
