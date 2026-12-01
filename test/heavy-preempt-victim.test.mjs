// Fix heavy-queue-hotfix-priority-preempt — the pure choice of a preemption
// victim, heavyPreemptVictim(entries, requesterId, { now, graceMs, slots,
// alive }) (AC-7), and its rules: the victim's shape (R-2), one request per
// hotfix (R-3), no victim twice (R-4), `small` only has priority (R-11).
// Run: node --test .claude/hooks/heavy-preempt-victim.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heavyLib, entry } from './heavy-kit.mjs';
import { specRows, jsonCell, durationMs, rng } from './heavy-preempt-kit.mjs';

const NOW = Date.parse('2026-10-08T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

async function lib() {
  const hs = await heavyLib();
  assert.equal(typeof hs.heavyPreemptVictim, 'function', 'heavy-slot.mjs exports heavyPreemptVictim');
  return hs;
}

// ---------------------------------------------------------------------- AC-7

// The requester column → its waiting entry (or { missing } for an id that is
// not in the queue). "hotfix" with no kind is `incident`.
function requesterOf(text) {
  const t = text.trim();
  if (/^id que não está na fila$/.test(t)) return { missing: true, id: 'H-missing' };
  const r = { id: 'H', seq: 100, worktree: '/x/wt-H', branch: 'fix/hot-a', state: 'waiting', startedAt: null };
  if (/^normal\b/.test(t)) Object.assign(r, { lane: 'normal', hotfixKind: null });
  else if (/^hotfix\b/.test(t)) Object.assign(r, { lane: 'hotfix', hotfixKind: 'incident' });
  else throw new Error(`AC-7: no setup for requester "${text}"`);
  let m;
  if ((m = /^hotfix (H\d)\b/.exec(t))) r.id = m[1];
  if (/^hotfix `small`/.test(t)) r.hotfixKind = 'small';
  if (/^hotfix sem `hotfixKind` na entrada/.test(t)) delete r.hotfixKind;
  if ((m = /na worktree (\w+)/.exec(t))) r.worktree = `/x/${m[1]}`;
  if ((m = /esperando há (\d+ (?:min|h))/.exec(t))) r.enqueuedAt = iso(NOW - durationMs(m[1]));
  else if (/`enqueuedAt` 1 min \*\*depois\*\* de `now`/.test(t)) r.enqueuedAt = iso(NOW + 60_000);
  else throw new Error(`AC-7: no wait in requester "${text}"`);
  if ((m = /`preemptRequestedAt` há (\d+ min)/.exec(t))) r.preemptRequestedAt = iso(NOW - durationMs(m[1]));
  return r;
}

// The running column → { entries, dead } (ids whose owner is not alive).
function runningOf(text) {
  const dead = new Set();
  if (/^nenhum$/.test(text.trim())) return { entries: [], dead };
  const entries = text.split(' · ').map((part, i) => {
    const m = /^([A-Z]\d?): (.*)$/.exec(part.trim());
    if (!m) throw new Error(`AC-7: no setup for running entry "${part}"`);
    const id = m[1];
    const body = m[2].replace(/\s*\(slots reduzido de \d+ para \d+\)\s*$/, '');
    const [laneTok, kind, timeTok, ...marks] = body.split(', ');
    const e = { id, seq: i + 1, worktree: `/x/wt-${id}`, branch: `fix/${id}`, pid: 1, pidStart: 0, state: 'running', kind };
    if (laneTok === 'normal') Object.assign(e, { lane: 'normal', hotfixKind: null });
    else if (laneTok === 'hotfix') Object.assign(e, { lane: 'hotfix', hotfixKind: 'incident' });
    else if (laneTok === 'hotfix `small`') Object.assign(e, { lane: 'hotfix', hotfixKind: 'small' });
    else if (laneTok !== 'sem `lane`') throw new Error(`AC-7: no setup for lane "${laneTok}"`);
    if (!['mechanic', 'mutate', 'run'].includes(kind)) throw new Error(`AC-7: no setup for kind "${kind}"`);
    let t;
    if ((t = /^iniciado (\d\d:\d\d:\d\d)$/.exec(timeTok))) e.startedAt = `2026-10-08T${t[1]}.000Z`;
    else e.startedAt = iso(NOW - durationMs(timeTok));
    e.enqueuedAt = iso(Date.parse(e.startedAt) - 60_000);
    for (const mark of marks) {
      let x;
      if (mark === 'com `preemptBy` de outro hotfix') e.preemptBy = { id: 'H-other', branch: 'fix/other-hot', at: iso(NOW - 30_000) };
      else if (mark === 'com `preemptedAt` (retomada)') e.preemptedAt = iso(NOW - 20 * 60_000);
      else if (mark === '`alive` falso') dead.add(id);
      else if ((x = /^`preemptBy` = (H\d?)$/.exec(mark))) e.preemptBy = { id: x[1], branch: 'fix/hot-a', at: iso(NOW - 60_000) };
      else if ((x = /^`seq` (\d+)$/.exec(mark))) e.seq = Number(x[1]);
      else if ((x = /^worktree (\w+)$/.exec(mark))) e.worktree = `/x/${x[1]}`;
      else throw new Error(`AC-7: no setup for mark "${mark}"`);
    }
    return e;
  });
  return { entries, dead };
}

const graceOf = (text) => (/^0$/.test(text.trim()) ? 0 : durationMs(text));

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-7')) {
  test(`AC-7.${row.ex}: requester ${row['requerente H']}, grace ${row['graça']}, slots ${row.slots}, running ${row['rodando (id: `lane`, `kind`, iniciado há, marcas)']} → ${row['esperado']}`, async () => {
    const req = requesterOf(row['requerente H']);
    const { entries, dead } = runningOf(row['rodando (id: `lane`, `kind`, iniciado há, marcas)']);
    const queue = req.missing ? entries : [...entries, req];
    const hs = await lib();
    const got = hs.heavyPreemptVictim(structuredClone(queue), req.id, {
      now: NOW,
      graceMs: graceOf(row['graça']),
      slots: Number(row.slots),
      alive: (e) => !dead.has(e.id),
    });
    assert.equal(got, jsonCell(row['esperado']));
  });
}

// ------------------------------------------------------------- generators

const KINDS = ['mechanic', 'mutate', 'run'];
const WTS = ['/x/W', '/x/V', '/x/U', '/x/T'];

// A random queue with a waiting requester `H` and 0–5 running entries.
function randomCase(r, { requesterKind } = {}) {
  const used = new Set();
  const seq = () => {
    let s;
    do s = 1 + r(200);
    while (used.has(s));
    used.add(s);
    return s;
  };
  const hk = requesterKind ?? ['incident', 'incident', 'small', null, undefined][r(5)];
  const H = {
    id: 'H',
    seq: seq(),
    worktree: WTS[r(WTS.length)],
    branch: 'fix/h',
    pid: 1,
    pidStart: 0,
    state: 'waiting',
    kind: KINDS[r(3)],
    lane: r(6) === 0 ? 'normal' : 'hotfix',
    enqueuedAt: iso(NOW - r(20 * 60_000) + 60_000),
    startedAt: null,
  };
  if (hk !== undefined) H.hotfixKind = H.lane === 'normal' ? null : hk;
  if (r(4) === 0) H.preemptRequestedAt = iso(NOW - r(15 * 60_000));
  const running = Array.from({ length: r(6) }, (_, i) => {
    const e = {
      id: `R${i}`,
      seq: seq(),
      worktree: WTS[r(WTS.length)],
      branch: `fix/r${i}`,
      pid: 1,
      pidStart: 0,
      state: 'running',
      kind: KINDS[r(3)],
      enqueuedAt: iso(NOW - 90 * 60_000),
      // Coarse start times so ties happen and the seq tie-break is exercised.
      startedAt: iso(NOW - 60_000 * (1 + r(8))),
    };
    const lane = r(5);
    if (lane <= 2) Object.assign(e, { lane: 'normal', hotfixKind: null });
    else if (lane === 3) Object.assign(e, { lane: 'hotfix', hotfixKind: r(2) ? 'incident' : 'small' });
    if (r(6) === 0) e.preemptBy = { id: r(2) ? 'H' : 'H-other', branch: null, at: iso(NOW - r(60_000)) };
    if (r(6) === 0) e.preemptedAt = iso(NOW - r(20 * 60_000));
    return e;
  });
  const others = r(3) === 0 ? [{ ...H, id: 'W2', seq: seq(), lane: 'normal', hotfixKind: null }] : [];
  const dead = new Set(running.filter(() => r(6) === 0).map((e) => e.id));
  return {
    entries: [...running, H, ...others],
    H,
    opts: { now: NOW, graceMs: [0, 60_000, 300_000, 300_000][r(4)], slots: 1 + r(4), alive: (e) => !dead.has(e.id) },
    dead,
  };
}

const startOf = (e) => Date.parse(e.startedAt);
const newer = (a, b) => startOf(a) > startOf(b) || (startOf(a) === startOf(b) && a.seq > b.seq);

// ----------------------------------------------------------------------- R-2

test('R-2: over 800 seeded queues, a victim is always a live, unmarked, normal running entry of another worktree, the newest of them, and only for an incident hotfix', async () => {
  const hs = await lib();
  const r = rng(7001);
  let chosen = 0;
  for (let k = 0; k < 800; k++) {
    const c = randomCase(r);
    const v = hs.heavyPreemptVictim(structuredClone(c.entries), 'H', c.opts);
    if (v === null) continue;
    chosen += 1;
    const ve = c.entries.find((e) => e.id === v);
    const ctx = `case ${k}: ${JSON.stringify({ v, H: c.H, entries: c.entries, dead: [...c.dead], graceMs: c.opts.graceMs, slots: c.opts.slots })}`;
    assert.ok(ve, `the victim is an entry of the queue — ${ctx}`);
    assert.equal(c.H.hotfixKind, 'incident', `only an incident hotfix gets a victim — ${ctx}`);
    assert.equal(ve.state, 'running', ctx);
    assert.equal(ve.lane, 'normal', ctx);
    assert.equal(ve.preemptBy, undefined, ctx);
    assert.equal(ve.preemptedAt, undefined, ctx);
    assert.ok(c.opts.alive(ve), ctx);
    assert.notEqual(ve.worktree, c.H.worktree, ctx);
    const candidates = c.entries.filter(
      (e) => e.state === 'running' && e.lane === 'normal' && !e.preemptBy && !e.preemptedAt && c.opts.alive(e) && e.worktree !== c.H.worktree
    );
    for (const o of candidates) if (o !== ve) assert.ok(newer(ve, o), `the victim is the newest candidate (startedAt, then seq) — ${ctx}`);
  }
  assert.ok(chosen >= 20, `the generator reaches the victim branch (${chosen} victims in 800 queues)`);
});

// ----------------------------------------------------------------------- R-3

test('R-3: a hotfix with a pending request (preemptBy = its id on a live running entry) never gets a second victim', async () => {
  const hs = await lib();
  const r = rng(7003);
  let control = 0;
  for (let k = 0; k < 600; k++) {
    const c = randomCase(r, { requesterKind: 'incident' });
    for (const e of c.entries) if (e.preemptBy?.id === 'H') delete e.preemptBy;
    // Control: the same queue without any pending request.
    if (hs.heavyPreemptVictim(structuredClone(c.entries), 'H', c.opts) !== null) control += 1;
    const live = c.entries.filter((e) => e.state === 'running' && c.opts.alive(e));
    if (!live.length) continue;
    live[r(live.length)].preemptBy = { id: 'H', branch: 'fix/h', at: iso(NOW - 10_000) };
    assert.equal(hs.heavyPreemptVictim(structuredClone(c.entries), 'H', c.opts), null, `case ${k}: ${JSON.stringify(c.entries)}`);
  }
  assert.ok(control >= 20, `the control queues do get victims (${control})`);
});

// ----------------------------------------------------------------------- R-4

test('R-4: an entry carrying preemptedAt (resumed from a ticket) is never a victim — not even as the only normal running entry', async () => {
  const hs = await lib();
  const r = rng(7004);
  let control = 0;
  for (let k = 0; k < 600; k++) {
    const c = randomCase(r, { requesterKind: 'incident' });
    const v = hs.heavyPreemptVictim(structuredClone(c.entries), 'H', c.opts);
    if (v !== null) {
      control += 1;
      // The same queue with that victim resumed from a ticket.
      const again = structuredClone(c.entries);
      again.find((e) => e.id === v).preemptedAt = iso(NOW - 60_000);
      const v2 = hs.heavyPreemptVictim(again, 'H', c.opts);
      assert.notEqual(v2, v, `case ${k}: a resumed entry is chosen again`);
      if (v2 !== null) assert.equal(again.find((e) => e.id === v2).preemptedAt, undefined, `case ${k}`);
    }
  }
  assert.ok(control >= 20, `victims to resume (${control})`);
  // The only normal running entry, resumed: nobody is preempted.
  const lone = {
    id: 'A',
    seq: 1,
    worktree: '/x/V',
    pid: 1,
    pidStart: 0,
    state: 'running',
    kind: 'run',
    lane: 'normal',
    hotfixKind: null,
    enqueuedAt: iso(NOW - 3600e3),
    startedAt: iso(NOW - 600e3),
    preemptedAt: iso(NOW - 700e3),
  };
  const H = { id: 'H', seq: 2, worktree: '/x/W', pid: 1, pidStart: 0, state: 'waiting', kind: 'run', lane: 'hotfix', hotfixKind: 'incident', enqueuedAt: iso(NOW - 3600e3), startedAt: null };
  assert.equal(hs.heavyPreemptVictim([lone, H], 'H', { now: NOW, graceMs: 300_000, slots: 1, alive: () => true }), null);
  const fresh = { ...lone };
  delete fresh.preemptedAt;
  assert.equal(hs.heavyPreemptVictim([fresh, H], 'H', { now: NOW, graceMs: 300_000, slots: 1, alive: () => true }), 'A', 'control: the same entry, never preempted, is the victim');
});

// ---------------------------------------------------------------------- R-11

test('R-11: a hotfix requester whose hotfixKind is not "incident" never gets a victim, and its admission position does not depend on hotfixKind', async () => {
  const hs = await lib();
  assert.equal(typeof hs.heavyAdmissionOrder, 'function', 'heavy-slot.mjs exports heavyAdmissionOrder');
  const r = rng(7011);
  let control = 0;
  for (let k = 0; k < 600; k++) {
    const c = randomCase(r, { requesterKind: 'incident' });
    c.H.lane = 'hotfix';
    if (hs.heavyPreemptVictim(structuredClone(c.entries), 'H', c.opts) !== null) control += 1;
    for (const kind of ['small', null, undefined, 'INCIDENT', 'urgent']) {
      const q = structuredClone(c.entries);
      const h = q.find((e) => e.id === 'H');
      if (kind === undefined) delete h.hotfixKind;
      else h.hotfixKind = kind;
      assert.equal(hs.heavyPreemptVictim(q, 'H', c.opts), null, `case ${k}: hotfixKind ${kind} got a victim`);
    }
    const posFor = (kind) => {
      const q = structuredClone(c.entries);
      q.find((e) => e.id === 'H').hotfixKind = kind;
      return hs.heavyAdmissionOrder(q).indexOf('H');
    };
    const base = posFor('incident');
    for (const kind of ['small', null]) assert.equal(posFor(kind), base, `case ${k}: the position of H moved with hotfixKind ${kind}`);
  }
  assert.ok(control >= 20, `the same queues with an incident requester do get victims (${control})`);
});

// ------------------------------------------- e2e-stack-heavy-queue: one e2e per worktree

// A waiting `incident` e2e entry the freed slot would not admit (an e2e of its
// own worktree holds the compose project) asks nobody to yield.
test('e2e-stack-heavy-queue AC-7: a hotfix e2e entry skipped behind its own worktree running e2e preempts nobody', async () => {
  const hs = await lib();
  const entries = [
    { id: 'h1', kind: 'e2e', state: 'running', worktree: '/x/wt-h', lane: 'hotfix', hotfixKind: 'incident', seq: 1, startedAt: iso(NOW - 600_000) },
    { id: 'n1', kind: 'mechanic', state: 'running', worktree: '/x/wt-n', lane: 'normal', seq: 2, startedAt: iso(NOW - 599_000) },
    { id: 'h2', kind: 'e2e', state: 'waiting', worktree: '/x/wt-h', lane: 'hotfix', hotfixKind: 'incident', seq: 3, enqueuedAt: iso(NOW - 600_000) },
  ];
  const opts = { now: NOW, graceMs: 300_000, slots: 2, alive: () => true };
  assert.equal(hs.heavyNextAdmissible(entries.filter((e) => e.id !== 'n1')), undefined, 'precondition: h2 cannot take a freed slot');
  assert.equal(hs.heavyPreemptVictim(structuredClone(entries), 'h2', opts), null, 'n1 preempted for a requester that cannot be admitted');
  const elsewhere = structuredClone(entries);
  elsewhere.find((e) => e.id === 'h2').worktree = '/x/wt-other';
  assert.equal(hs.heavyPreemptVictim(elsewhere, 'h2', opts), 'n1', 'control: the same requester in another worktree gets its victim');
  const mechanic = structuredClone(entries);
  mechanic.find((e) => e.id === 'h2').kind = 'mechanic';
  assert.equal(hs.heavyPreemptVictim(mechanic, 'h2', opts), 'n1', 'control: a mechanic requester of the same worktree is not held by the e2e rule');
});

// A run.mjs under a parent slot has no entry: its claim holds the worktree for
// the admission and for the preemption alike.
test('e2e-stack-heavy-queue AC-5: a claim of the worktree (run.mjs under a parent slot) skips its e2e entry and asks no victim for it', async () => {
  const hs = await lib();
  const entries = [
    { id: 'p1', kind: 'run', state: 'running', worktree: '/x/wt-h', lane: 'normal', seq: 1, startedAt: iso(NOW - 600_000) },
    { id: 'n1', kind: 'mechanic', state: 'running', worktree: '/x/wt-n', lane: 'normal', seq: 2, startedAt: iso(NOW - 599_000) },
    { id: 'h2', kind: 'e2e', state: 'waiting', worktree: '/x/wt-h', lane: 'hotfix', hotfixKind: 'incident', seq: 3, enqueuedAt: iso(NOW - 600_000) },
    { id: 'w3', kind: 'mechanic', state: 'waiting', worktree: '/x/wt-h', lane: 'normal', seq: 4, enqueuedAt: iso(NOW - 500_000) },
  ];
  const claims = [{ id: 'c1', worktree: '/x/wt-h', pid: 4242, pidStart: 1, at: iso(NOW - 600_000) }];
  const opts = { now: NOW, graceMs: 300_000, slots: 2, alive: () => true };
  assert.equal(hs.heavyNextAdmissible(entries, claims), 'w3', 'the claimed worktree e2e entry is skipped; the one behind it goes');
  assert.equal(hs.heavyNextAdmissible(entries), 'h2', 'control: with no claim the e2e entry has its turn');
  assert.equal(hs.heavyNextAdmissible(entries, [{ ...claims[0], worktree: '/x/wt-other' }]), 'h2', 'a claim of another worktree holds nothing here');
  assert.equal(hs.heavyPreemptVictim(structuredClone(entries), 'h2', { ...opts, claims }), null, 'no victim while the claim holds the worktree');
  assert.equal(hs.heavyPreemptVictim(structuredClone(entries), 'h2', opts), 'n1', 'control: with no claim n1 is the victim');
});
