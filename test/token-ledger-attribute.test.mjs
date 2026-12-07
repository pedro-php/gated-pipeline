// Item token-ledger — AC-2 `attribute(calls, items, eventsBySlug, cuts)` and R-3 (partition).
// Run: node --test .claude/hooks/token-ledger-attribute.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attribute, readCalls, stageOf } from './token-ledger.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const DAY = '2026-11-10';
const iso = (hhmm, day = DAY) => `${day}T${hhmm}:00.000Z`;
const docOf = (name) => `docs/features/${name}.md`;
const itemOf = (slug, name = slug, date = '2026-11-01') => ({ slug, docPath: docOf(name), date, lane: 'feature' });
const ev = (slug, event, hhmm, extra = {}) => ({ slug, startToken: 'tok', event, stage: event === 'start' ? 'specs' : null, round: null, at: iso(hhmm), ...extra });
const NUMS = { input: 1, cacheWrite5m: 2, cacheWrite1h: 3, cacheRead: 4, output: 5 };

let seq = 0;
function mkCall({ branch, session = 's1', hhmm = '11:00', day = DAY, id }) {
  seq += 1;
  return { id: id ?? `c${seq}`, session, file: `f-${session}`, role: 'main', ts: Date.parse(iso(hhmm, day)), model: 'claude-sonnet-5-5', speed: null, branch, ...NUMS };
}
const idsOf = (calls) => calls.map((c) => c.id).sort();
function locate(result, id) {
  const where = Object.entries(result.items).filter(([, calls]) => calls.some((c) => c.id === id)).map(([doc]) => doc);
  const inOutside = result.outside.some((c) => c.id === id);
  assert.equal(where.length + (inOutside ? 1 : 0), 1, 'a call has exactly one destination');
  return inOutside ? 'outside items' : where[0];
}

// Scenario per row: the call under test is `target`; the others set the session up.
function scenario(row) {
  const branch = row['gitBranch of the call'];
  const ex = row.ex;
  const alpha = itemOf('alpha');
  const events = { alpha: [ev('alpha', 'start', '08:00'), ev('alpha', 'finish', '10:00')] };
  const cuts = { alpha: iso('12:00') };
  let items = [alpha];
  let calls;
  let target;
  if (ex === 'a' || ex === 'g' || ex === 'f' || ex === 'h') {
    target = mkCall({ branch, session: 'other' });
    calls = [target];
  } else if (ex === 'c' || ex === 'd' || ex === 'e') {
    const hhmm = ex === 'c' ? '11:00' : ex === 'd' ? '13:00' : '07:00';
    target = mkCall({ branch, hhmm });
    calls = [mkCall({ branch: 'worktree-alpha', hhmm: '09:00' }), target];
  } else if (ex === 'i') {
    items = [alpha, itemOf('beta')];
    events.beta = [ev('beta', 'start', '08:30'), ev('beta', 'finish', '11:00')];
    events.alpha = [ev('alpha', 'start', '08:00'), ev('alpha', 'finish', '10:00')];
    cuts.alpha = iso('14:00');
    cuts.beta = iso('15:00');
    target = mkCall({ branch, hhmm: '12:00' });
    calls = [mkCall({ branch: 'worktree-alpha', hhmm: '09:00' }), mkCall({ branch: 'worktree-beta', hhmm: '09:30' }), target];
  } else if (ex === 'k') {
    items = [itemOf('alpha', '2026-10-01-alpha', '2026-10-01'), itemOf('alpha', '2026-10-20-alpha', '2026-10-20')];
    target = mkCall({ branch, day: '2026-10-25' });
    calls = [target];
  } else {
    throw new Error(`no scenario for ${ex}`);
  }
  return { calls, items, events, cuts, target };
}

function expectedDoc(cell) {
  if (/^outside items/.test(cell)) return 'outside items';
  const m = /^item (\S+)/.exec(cell);
  assert.ok(m, `unparsable destination: ${cell}`);
  return docOf(m[1]);
}

for (const row of specRows('token-ledger', 'AC-2')) {
  const title = `AC-2 ${row.ex}: ${row['gitBranch of the call']} / ${row['session']} / ${row['instant']}`;
  if (row.ex === 'b') {
    test(title, () => {
      const root = mkdtempSync(join(tmpdir(), 'ledger-attr-'));
      try {
        const dir = join(root, 'proj');
        mkdirSync(join(dir, 'sess1', 'subagents'), { recursive: true });
        const base = { type: 'assistant', timestamp: iso('11:00'), message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 1, output_tokens: 1 } } };
        const branchOfSession = /worktree-[\w-]+/.exec(row['session'])[0];
        writeFileSync(join(dir, 'sess1.jsonl'), `${JSON.stringify({ ...base, gitBranch: branchOfSession, message: { ...base.message, id: 'main1' } })}\n`);
        writeFileSync(join(dir, 'sess1', 'subagents', 'agent-a.jsonl'), `${JSON.stringify({ ...base, message: { ...base.message, id: 'sub1' } })}\n`);
        writeFileSync(join(dir, 'sess1', 'subagents', 'agent-a.meta.json'), JSON.stringify({ agentType: 'test-writer', description: 'x' }));
        const calls = readCalls([dir]);
        const res = attribute(calls, [itemOf('alpha')], { alpha: [ev('alpha', 'start', '08:00')] }, {});
        assert.equal(locate(res, 'sub1'), expectedDoc(row['expected: destination']));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  } else if (row.ex === 'j') {
    // "not read": covered by the readCalls default-directories test in token-ledger-calls.test.mjs.
    test(title, () => {
      assert.equal(row['expected: destination'], 'not read');
      assert.ok(readCalls.length >= 0);
      const root = mkdtempSync(join(tmpdir(), 'ledger-attr-j-'));
      try {
        // a directory that is not given to readCalls is never read: only the listed dirs are
        const mine = join(root, 'mine');
        const other = join(root, 'other');
        for (const [d, id] of [[mine, 'mine'], [other, 'other']]) {
          mkdirSync(d, { recursive: true });
          writeFileSync(join(d, 's.jsonl'), `${JSON.stringify({ type: 'assistant', timestamp: iso('11:00'), gitBranch: 'worktree-alpha', message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: 1, output_tokens: 1 } } })}\n`);
        }
        const ids = readCalls([mine]).map((c) => c.id);
        assert.deepEqual(ids, ['mine']);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  } else {
    test(title, () => {
      const s = scenario(row);
      const res = attribute(s.calls, s.items, s.events, s.cuts);
      assert.equal(locate(res, s.target.id), expectedDoc(row['expected: destination']));
      if (/merge stage/.test(row['expected: destination'])) {
        assert.equal(stageOf(s.target.ts, s.events[row.ex === 'i' ? 'beta' : 'alpha']), 'merge');
      }
    });
  }
}

test('AC-2 k: before both docs of a repeated slug the oldest doc wins', () => {
  const items = [itemOf('alpha', '2026-10-20-alpha', '2026-10-20'), itemOf('alpha', '2026-10-01-alpha', '2026-10-01')];
  const c = mkCall({ branch: 'worktree-alpha', day: '2026-09-15' });
  const res = attribute([c], items, {}, {});
  assert.equal(locate(res, c.id), docOf('2026-10-01-alpha'));
});

test('AC-2 a tail call from a development session of an item never leaks into an unrelated item', () => {
  const items = [itemOf('alpha'), itemOf('beta')];
  const events = { alpha: [ev('alpha', 'start', '08:00'), ev('alpha', 'finish', '10:00')], beta: [ev('beta', 'start', '08:00'), ev('beta', 'finish', '10:00')] };
  const cuts = { alpha: iso('12:00'), beta: iso('12:00') };
  const a = mkCall({ branch: 'worktree-alpha', session: 'sa', hhmm: '09:00' });
  const d = mkCall({ branch: 'development', session: 'sa', hhmm: '11:00' });
  const other = mkCall({ branch: 'development', session: 'unrelated', hhmm: '11:00' });
  const res = attribute([a, d, other], items, events, cuts);
  assert.equal(locate(res, d.id), docOf('alpha'));
  assert.equal(locate(res, other.id), 'outside items');
});

// ---------- R-3: partition ----------
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test('R-3 sum(items) + outside = sum(all) and no call has two destinations (seeded property, 200 cases)', () => {
  const branches = ['worktree-alpha', 'worktree-beta', 'worktree-no-doc', 'development', 'main', 'feature/x', undefined, null, ''];
  for (let seed = 1; seed <= 200; seed++) {
    const rnd = lcg(seed);
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const hh = () => String(Math.floor(rnd() * 24)).padStart(2, '0');
    const items = [itemOf('alpha'), itemOf('beta')];
    if (rnd() < 0.5) items.push(itemOf('alpha', '2026-10-20-alpha', '2026-10-20'));
    const events = {};
    const cuts = {};
    for (const slug of ['alpha', 'beta']) {
      events[slug] = [ev(slug, 'start', `${hh()}:00`), ev(slug, 'finish', `${hh()}:30`)];
      if (rnd() < 0.8) cuts[slug] = iso(`${hh()}:45`);
    }
    const n = Math.floor(rnd() * 40);
    const calls = [];
    for (let i = 0; i < n; i++) {
      const c = mkCall({ branch: pick(branches), session: pick(['s1', 's2', 's3']), hhmm: `${hh()}:${String(Math.floor(rnd() * 60)).padStart(2, '0')}`, id: `r${seed}-${i}` });
      for (const k of Object.keys(NUMS)) c[k] = Math.floor(rnd() * 1000);
      calls.push(c);
    }
    const res = attribute(calls, items, events, cuts);
    const routed = [...Object.values(res.items).flat(), ...res.outside];
    assert.deepEqual(idsOf(routed), idsOf(calls), `seed ${seed}: every call exactly once`);
    for (const k of Object.keys(NUMS)) {
      const sum = (arr) => arr.reduce((a, c) => a + c[k], 0);
      const perItem = Object.values(res.items).reduce((a, arr) => a + sum(arr), 0);
      assert.equal(perItem + sum(res.outside), sum(calls), `seed ${seed}: ${k}`);
    }
  }
});
