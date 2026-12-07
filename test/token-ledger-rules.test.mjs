// Item token-ledger — rules R-1 (privacy of output), R-2 (sums), R-4 (determinism), R-5 (closed section is final).
// Run: node --test .claude/hooks/token-ledger-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { buildLedger } from './token-ledger.mjs';
import { withWorld, callLine as kitCallLine, docText, sectionMd, sectionOf, iso, snapshot } from './token-ledger-kit.mjs';

// Calls without a branch run on the alpha item's worktree.
const callLine = (o) => kitCallLine({ branch: 'worktree-alpha', ...o });
const CARD = 'docs/knowledge/token-cost.md';
const ALPHA = 'docs/features/2026-10-20-alpha.md';
const BETA = 'docs/fixes/2026-10-22-beta.md';
const ACTIVE = { slug: 'alpha', doc: ALPHA };

// ---- scenarios ---------------------------------------------------------------------------------

const calls = (slug, day, base) => [
  callLine({ id: `${slug}1`, ts: iso(day, '10:00'), branch: `worktree-${slug}`, usage: { input_tokens: base, output_tokens: 7 } }),
  callLine({ id: `${slug}2`, ts: iso(day, '11:00'), branch: `worktree-${slug}`, model: 'model-x', usage: { output_tokens: 11, cache_read_input_tokens: 5 } }),
];
const outside = () => [
  callLine({ id: 'o1', ts: '2026-10-21T02:00:00.000Z', branch: 'main', usage: { input_tokens: 250000 } }),
  callLine({ id: 'o2', ts: '2026-10-22T15:00:00.000Z', branch: 'main', usage: { input_tokens: 90000, cache_read_input_tokens: 4 } }),
];
const EVENTS = ['start', 'finish'].map((event, i) => ({ slug: 'alpha', startToken: 't', event, stage: event === 'start' ? 'specs' : null, round: null, at: iso('2026-10-20', i ? '10:30' : '09:00') }));

function scenario() {
  return {
    docs: { [ALPHA]: docText(), [BETA]: docText() },
    active: ACTIVE,
    merges: { alpha: '2026-10-21T12:00:00Z' },
    events: EVENTS,
  };
}
function feed(w) {
  w.transcripts([...calls('alpha', '2026-10-20', 1000), ...calls('beta', '2026-10-22', 2000), ...outside()]);
}

// ---- R-1 ---------------------------------------------------------------------------------------

const CANARIES = ['CANARY_MSG_TEXT', 'CANARY_BAIL_REASON', 'CANARYSESSION', 'CANARYUSER', 'canary@example.org', 'CANARY_ABSPATH', 'CANARYPROJ', 'CANARYHOME', 'CANARY_TOOLOUT'];

function dirty(w) {
  const bash = (i, command) => [
    JSON.stringify({ type: 'assistant', timestamp: iso('2026-10-20', `10:0${i}`), gitBranch: 'worktree-alpha', cwd: '/home/CANARYUSER/proj', message: { id: `b${i}`, content: [{ type: 'tool_use', id: `tu${i}`, name: 'Bash', input: { command } }] } }),
    JSON.stringify({ type: 'user', timestamp: iso('2026-10-20', `10:0${i}`), gitBranch: 'worktree-alpha', message: { content: [{ type: 'tool_result', tool_use_id: `tu${i}`, content: 'CANARY_TOOLOUT canary@example.org' }] } }),
  ];
  const text = callLine({
    id: 'a1',
    ts: iso('2026-10-20', '10:10'),
    usage: { input_tokens: 1000, output_tokens: 3 },
    extra: { cwd: '/home/CANARYUSER/proj', sessionId: 'CANARYSESSION-1234', userEmail: 'canary@example.org' },
    content: [{ type: 'text', text: 'CANARY_MSG_TEXT to canary@example.org at /home/CANARY_ABSPATH/x' }],
  });
  const weird = callLine({ id: 'a2', ts: iso('2026-10-20', '10:20'), model: 'Evil CANARYHOME Model', usage: { output_tokens: 9 } });
  w.transcripts(
    [...bash(1, 'node .claude/hooks/wf.mjs start alpha'), ...bash(2, 'node .claude/hooks/wf.mjs bail "CANARY_BAIL_REASON /home/CANARY_ABSPATH"'), text, weird],
    { proj: '-home-CANARYPROJ', session: 'CANARYSESSION-1234' },
  );
}
function leaks(w, r, extraRoots = []) {
  const bad = [];
  const hay = { stdout: r.stdout, stderr: r.stderr };
  for (const [k, v] of Object.entries(hay)) for (const c of CANARIES) if (v.includes(c)) bad.push(`${k} has ${c}`);
  for (const [k, v] of Object.entries(hay)) for (const p of [w.root, w.home]) if (v.includes(p)) bad.push(`${k} has path ${p}`);
  for (const dir of [w.repo, w.stats, ...extraRoots]) {
    for (const [file, text] of Object.entries(snapshot(dir))) {
      for (const c of CANARIES) if (text.includes(c)) bad.push(`${file} has ${c}`);
      for (const p of [w.root, w.home]) if (text.includes(p)) bad.push(`${file} has path ${p}`);
    }
  }
  return bad;
}

test('R-1 item, card and backfill (with and without --write) emit only numbers, slugs, days, models and roles — no canary text, id, cwd, e-mail or path', () => {
  withWorld({ ...scenario(), docs: { [ALPHA]: docText() } }, (w) => {
    dirty(w);
    const env = { HOME: join(w.base, 'CANARYHOME') };
    for (const argv of [['item'], ['item', '--write'], ['card'], ['card', '--write'], ['backfill'], ['backfill', '--write']]) {
      const r = w.run(argv, env);
      assert.equal(r.status, 0, `${argv.join(' ')}: ${r.stderr}`);
      assert.ok(r.stdout.length > 0 || argv.includes('--write'), `${argv.join(' ')} prints`);
      assert.deepEqual(leaks(w, r), [], argv.join(' '));
    }
    assert.ok(w.read(ALPHA).includes('- **Total:**'), 'the doc was written');
    assert.ok(w.read(ALPHA).includes('invalid-model'), 'a non-conforming model id is shown as invalid-model');
  });
});

test('R-1 error paths (bad --root, bad --doc, unreadable card line) leak neither paths nor line content', () => {
  withWorld(scenario(), (w) => {
    feed(w);
    const r1 = w.run(['item', '--root', '/does/not/CANARYPATH/exist']);
    assert.equal(r1.status, 2);
    assert.ok(r1.stderr.length > 0);
    assert.ok(!r1.stderr.includes('CANARYPATH'));
    const r2 = w.run(['item', '--doc', '../CANARY_ABSPATH.md']);
    assert.equal(r2.status, 2);
    assert.ok(r2.stderr.length > 0);
    assert.ok(!r2.stderr.includes('CANARY_ABSPATH'));
    assert.equal(w.run(['card', '--write']).status, 0);
    const lines = w.read(CARD).split('\n');
    const outsideAt = lines.findIndex((l) => l.startsWith('## Outside items'));
    assert.ok(outsideAt >= 0);
    const n = lines.findIndex((l, i) => i > outsideAt && l.includes('2026-10-22'));
    assert.ok(n >= 0);
    lines[n] = lines[n].replace(/(\d+(?:\.\d{3})*,\d{2})(?!.*\d+(?:\.\d{3})*,\d{2})/, 'canary@example.org');
    w.write(CARD, lines.join('\n'));
    w.resetTranscripts();
    w.transcripts([callLine({ id: 'old', ts: iso('2026-10-30'), branch: 'main', usage: { input_tokens: 1 } })]);
    const r3 = w.run(['card', '--write']);
    assert.equal(r3.status, 1);
    assert.ok(r3.stderr.includes(`line ${n + 1} unreadable`));
    assert.deepEqual(leaks(w, r3).filter((b) => !b.startsWith('token-cost') && !b.includes(CARD)), []);
    assert.ok(!r3.stderr.includes('canary@example.org'));
  });
});

// ---- R-2 ---------------------------------------------------------------------------------------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const NUM = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output'];
const tokensOf = (o) => NUM.reduce((s, k) => s + o[k], 0);

test('R-2 property: Σ stage counters and Σ exact US$ = total; Σ role lines = the stage line (300 seeded ledgers)', () => {
  const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'model-x', 'claude-fable-5-1'];
  const ROLES = ['main', 'implementer', 'test-writer', 'validator-judge · concurrency', 'spec-writer', 'unknown'];
  for (let seed = 1; seed <= 300; seed += 1) {
    const rand = rng(seed);
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const int = (max) => Math.floor(rand() * max);
    const events = [{ slug: 's', startToken: 't', event: 'start', stage: pick(['specs', 'tests']), round: null, at: iso('2026-11-10', '09:00') }];
    if (rand() < 0.8) events.push({ slug: 's', startToken: 't', event: 'stage', stage: 'implementation', round: null, at: iso('2026-11-10', '10:00') });
    if (rand() < 0.6) events.push({ slug: 's', startToken: 't', event: 'stage', stage: 'validation', round: null, at: iso('2026-11-10', '11:00') });
    if (rand() < 0.5) events.push({ slug: 's', startToken: 't', event: 'round', stage: null, round: 1 + int(3), at: iso('2026-11-10', '11:30') });
    if (rand() < 0.4) events.push({ slug: 's', startToken: 't', event: 'finish', stage: null, round: null, at: iso('2026-11-10', '13:00') });
    const cs = Array.from({ length: 1 + int(25) }, (_, i) => ({
      id: `c${seed}-${i}`, session: 's', file: 'f', role: pick(ROLES),
      ts: Date.parse(iso('2026-11-10', '08:00')) + int(7 * 3600) * 1000,
      model: pick(MODELS), speed: null, branch: 'worktree-s',
      input: int(2_000_000), cacheWrite5m: int(500_000), cacheWrite1h: int(500_000), cacheRead: int(3_000_000), output: int(300_000),
    }));
    const L = buildLedger(cs, events, iso('2026-11-11'), 'page');
    const all = cs.reduce((s, c) => s + tokensOf(c), 0);
    const total = typeof L.total === 'number' ? L.total : tokensOf(L.total);
    assert.equal(total, all, `seed ${seed}: total = Σ calls`);
    assert.equal(L.stages.reduce((s, st) => s + tokensOf(st), 0), total, `seed ${seed}: Σ stage counters = total`);
    if (typeof L.total === 'object') for (const k of NUM) assert.equal(L.stages.reduce((s, st) => s + st[k], 0), L.total[k], `seed ${seed}: ${k}`);
    const usd = L.stages.reduce((s, st) => s + st.usdExact, 0);
    assert.ok(Math.abs(usd - L.usdExact) <= 1e-6 * Math.max(1, L.usdExact), `seed ${seed}: Σ stage US$ = total US$`);
    let nCalls = 0;
    for (const st of L.stages) {
      assert.equal(st.roles.reduce((s, r) => s + r.tokens, 0), tokensOf(st), `seed ${seed} ${st.stage}: Σ role tokens = stage`);
      const ru = st.roles.reduce((s, r) => s + r.usdExact, 0);
      assert.ok(Math.abs(ru - st.usdExact) <= 1e-6 * Math.max(1, st.usdExact), `seed ${seed} ${st.stage}: Σ role US$ = stage`);
      nCalls += st.roles.reduce((s, r) => s + r.calls, 0);
    }
    assert.equal(nCalls, cs.length, `seed ${seed}: every call is in exactly one role line`);
  }
});

// ---- R-4 ---------------------------------------------------------------------------------------

test('R-4 item --write, card --write and backfill --write repeated on the same inputs write the same bytes', () => {
  for (const argv of [['item', '--write'], ['card', '--write'], ['backfill', '--write']]) {
    withWorld(scenario(), (w) => {
      feed(w);
      assert.equal(w.run(argv).status, 0);
      const first = w.snap();
      assert.equal(w.run(argv).status, 0);
      assert.deepEqual(w.snap(), first, `${argv.join(' ')} twice`);
    });
  }
});

test('R-4 two independent worlds with the same inputs write the same bytes, and the stdout of a dry run repeats', () => {
  const snaps = [];
  const outs = [];
  for (let i = 0; i < 2; i += 1) {
    withWorld(scenario(), (w) => {
      feed(w);
      assert.equal(w.run(['backfill', '--write']).status, 0);
      assert.equal(w.run(['item', '--write']).status, 0);
      snaps.push(Object.fromEntries(Object.entries(w.snap()).filter(([k]) => k.startsWith('docs/'))));
      const a = w.run(['card']);
      const b = w.run(['card']);
      assert.equal(a.status, 0);
      assert.equal(a.stdout, b.stdout);
      outs.push(a.stdout);
    });
  }
  assert.deepEqual(snaps[0], snaps[1]);
  assert.equal(outs[0], outs[1]);
  assert.ok(outs[0].includes('## By item'));
});

// ---- R-5 ---------------------------------------------------------------------------------------

test('R-5 a doc with a closed (merge) section is never rewritten by item, card or backfill', () => {
  const closed = docText({ section: sectionMd({ label: 'merge', usd: '9,99' }) });
  withWorld({ ...scenario(), docs: { [ALPHA]: closed, [BETA]: docText() } }, (w) => {
    feed(w);
    for (const argv of [['item', '--write'], ['card', '--write'], ['backfill', '--write'], ['item'], ['backfill']]) {
      const r = w.run(argv);
      assert.ok([0, 2].includes(r.status), `${argv.join(' ')}: exit ${r.status} ${r.stderr}`);
      assert.equal(w.read(ALPHA), closed, `${argv.join(' ')} leaves the closed doc byte for byte`);
    }
    assert.ok(w.read(BETA).includes('- **Total:**'), 'backfill did run on the open doc');
    const item = sectionOf(w.read(CARD), '## By item');
    assert.ok(item.some((l) => l.includes('alpha') && l.includes('9,99')), 'the card reads the closed section as it is');
  });
});
