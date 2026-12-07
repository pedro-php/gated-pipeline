// Item token-ledger — AC-5 `inferEvents(lines, slug)` (backfill windows from transcripts).
// Run: node --test .claude/hooks/token-ledger-infer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferEvents } from './token-ledger.mjs';
import { withWorld, callLine, docText, iso as isoAt } from './token-ledger-kit.mjs';

// ---- one item over several sessions, one session over several items (CLI level) ----------------

const wfLines = (id, ts, command, branch = 'worktree-alpha') => [
  JSON.stringify({ type: 'assistant', timestamp: ts, gitBranch: branch, message: { id: `m-${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command } }] } }),
  JSON.stringify({ type: 'user', timestamp: ts, gitBranch: branch, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: 'ok' }] } }),
];
const spendLine = (id, ts, input, branch = 'worktree-alpha') => callLine({ id, ts, branch, usage: { input_tokens: input } });
const stageRowsOf = (out) => out.split('\n').filter((l) => l.split('|').length === 9 && !/stage|---|total/.test(l)).map((l) => l.split('|')[1].trim());

test('token-ledger AC-5.c inferred gate rounds keep counting across sessions of the same item', () => {
  const doc = 'docs/features/2026-11-11-alpha.md';
  withWorld({ docs: { [doc]: docText() }, active: { slug: 'alpha', doc } }, (w) => {
    const d = (h) => isoAt('2026-11-11', h);
    w.transcripts([
      ...wfLines('s1a', d('08:00'), 'node .claude/hooks/wf.mjs start alpha feature auto'),
      ...wfLines('s1b', d('09:00'), 'node .claude/hooks/wf.mjs round start'),
      spendLine('c1', d('09:10'), 1000),
    ], { session: 'sess1' });
    w.transcripts([
      ...wfLines('s2a', d('10:00'), 'node .claude/hooks/wf.mjs round start'),
      spendLine('c2', d('10:10'), 2000),
    ], { session: 'sess2' });
    const r = w.run(['item']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(stageRowsOf(r.stdout), ['validation r1', 'validation r2'], r.stdout);
  });
});

test('token-ledger AC-5.c a tool_use copied into a resumed session counts once', () => {
  const d = (h) => isoAt('2026-11-11', h);
  const round = 'node .claude/hooks/wf.mjs round start';
  const ev = inferEvents([...wfLines('r1', d('09:00'), round), ...wfLines('r1', d('09:00'), round), ...wfLines('r2', d('09:30'), round)], 'alpha');
  assert.deepEqual(ev.map((e) => [e.event, e.round, e.at]), [['round', 1, d('09:00')], ['round', 2, d('09:30')]]);
});

test("token-ledger AC-5.c validation round number ignores another item's round start in the same session", () => {
  const doc = 'docs/features/2026-10-20-alpha.md';
  withWorld({ docs: { [doc]: docText() } }, (w) => {
    const d = (h) => isoAt('2026-10-20', h);
    w.transcripts([
      ...wfLines('b0', d('08:00'), 'node .claude/hooks/wf.mjs start beta fix', 'worktree-beta'),
      ...wfLines('b1', d('08:10'), 'node .claude/hooks/wf.mjs stage validation', 'worktree-beta'),
      ...wfLines('b2', d('08:20'), 'node .claude/hooks/wf.mjs round start', 'worktree-beta'),
      ...wfLines('a0', d('09:00'), 'node .claude/hooks/wf.mjs start alpha feature', 'worktree-alpha'),
      ...wfLines('a1', d('09:10'), 'node .claude/hooks/wf.mjs stage validation', 'worktree-alpha'),
      ...wfLines('a2', d('09:20'), 'node .claude/hooks/wf.mjs round start', 'worktree-alpha'),
      spendLine('c1', d('09:30'), 1000, 'worktree-alpha'),
    ], { session: 'shared' });
    const r = w.run(['item', '--doc', doc]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(stageRowsOf(r.stdout), ['validation r1'], r.stdout);
  });
});

test("token-ledger AC-2.i another item's finish in the same session does not open alpha's merge tail", () => {
  const doc = 'docs/features/2026-10-20-alpha.md';
  const beta = 'docs/fixes/2026-10-20-beta.md';
  withWorld({ docs: { [doc]: docText(), [beta]: docText() } }, (w) => {
    const d = (h) => isoAt('2026-10-20', h);
    w.transcripts([
      ...wfLines('a', d('08:00'), 'node .claude/hooks/wf.mjs start alpha feature', 'worktree-alpha'),
      spendLine('a1', d('08:30'), 1000, 'worktree-alpha'),
      ...wfLines('b', d('09:00'), 'cd /r/.claude/worktrees/beta && node .claude/hooks/wf.mjs start beta fix', 'worktree-beta'),
      ...wfLines('c', d('09:30'), 'cd /r/.claude/worktrees/beta && node .claude/hooks/wf.mjs finish', 'worktree-beta'),
      spendLine('b1', d('09:40'), 100, 'worktree-beta'),
      spendLine('dev', d('10:00'), 7, 'development'),
      spendLine('a2', d('10:30'), 1000, 'worktree-alpha'),
    ], { session: 'shared' });
    const r = w.run(['item', '--doc', doc]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Total:\*\* 2\.000 tokens/, r.stdout);
    assert.deepEqual(stageRowsOf(r.stdout), ['specs'], r.stdout);
  });
});

test("token-ledger AC-5 the item's own wf.mjs command on a development line of its session counts (cd into its worktree or none)", () => {
  const d = (h) => isoAt('2026-10-20', h);
  const ev = inferEvents([
    ...wfLines('dv1', d('08:00'), 'node .claude/hooks/wf.mjs stage docs', 'development'),
    ...wfLines('dv2', d('09:00'), 'cd /r/.claude/worktrees/alpha && node .claude/hooks/wf.mjs finish', 'development'),
  ], 'alpha');
  assert.deepEqual(ev.map((e) => [e.event, e.stage, e.at]), [['stage', 'docs', d('08:00')], ['finish', null, d('09:00')]]);
});

test("token-ledger AC-5 a command that cds into another item's worktree, or sits on another worktree branch, is not this item's", () => {
  const d = (h) => isoAt('2026-10-20', h);
  const ev = inferEvents([
    ...wfLines('ob1', d('09:00'), 'cd /r/.claude/worktrees/beta && node .claude/hooks/wf.mjs finish', 'development'),
    ...wfLines('ob2', d('09:10'), 'cd /r/.claude/worktrees/beta && rtk node .claude/hooks/wf.mjs round start', 'worktree-alpha'),
    ...wfLines('ob3', d('09:20'), 'node .claude/hooks/wf.mjs stage docs', 'worktree-beta'),
    // The last cd before the script decides the checkout it acts on.
    ...wfLines('ob4', d('09:30'), 'cd /r/.claude/worktrees/beta && cd /r/.claude/worktrees/alpha && node .claude/hooks/wf.mjs stage tests', 'development'),
  ], 'alpha');
  assert.deepEqual(ev.map((e) => [e.event, e.stage, e.at]), [['stage', 'tests', d('09:30')]]);
});

test("token-ledger AC-2.c the item's finish run from the main checkout opens the merge tail; another item's does not", () => {
  const doc = 'docs/features/2026-10-20-alpha.md';
  withWorld({ docs: { [doc]: docText() } }, (w) => {
    const d = (h) => isoAt('2026-10-20', h);
    w.transcripts([
      ...wfLines('t0', d('08:00'), 'node .claude/hooks/wf.mjs start alpha feature', 'worktree-alpha'),
      spendLine('t1', d('08:30'), 1000, 'worktree-alpha'),
      ...wfLines('t2', d('09:00'), 'cd /r/.claude/worktrees/beta && node .claude/hooks/wf.mjs finish', 'development'),
      spendLine('t3', d('09:05'), 50, 'development'),
      ...wfLines('t4', d('09:10'), 'cd /r/.claude/worktrees/alpha && node .claude/hooks/wf.mjs finish', 'development'),
      spendLine('t5', d('09:20'), 7, 'development'),
    ], { session: 'sess1' });
    const r = w.run(['item', '--doc', doc]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Total:\*\* 1\.007 tokens/, r.stdout);
    assert.deepEqual(stageRowsOf(r.stdout), ['specs', 'merge'], r.stdout);
  });
});

test('token-ledger AC-5 the inference keeps no transcript text in memory: item sessions larger than the heap still run', () => {
  const doc = 'docs/features/2026-10-20-alpha.md';
  withWorld({ docs: { [doc]: docText() } }, (w) => {
    const d = (h) => isoAt('2026-10-20', h);
    const filler = Array(8000).fill(JSON.stringify({ type: 'user', message: { role: 'user', content: 'x'.repeat(2000) } })).join('\n');
    for (let s = 0; s < 6; s += 1) {
      w.transcripts([
        ...wfLines(`mem${s}`, d(`0${s}:00`), 'node .claude/hooks/wf.mjs stage tests', 'worktree-alpha'),
        spendLine(`mem-c${s}`, d(`0${s}:30`), 1000, 'worktree-alpha'),
        filler,
      ], { session: `mem${s}` });
    }
    // Six sessions of 16 MB against a 64 MB heap: the run may hold one file at a time, never all of them.
    const r = w.run(['item', '--doc', doc], { NODE_OPTIONS: '--max-old-space-size=64' });
    assert.equal(r.status, 0, r.stderr.slice(0, 400));
    assert.match(r.stdout, /Total:\*\* 6\.000 tokens/, r.stdout);
    assert.deepEqual(stageRowsOf(r.stdout), ['tests'], r.stdout);
  });
});

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const iso = (min) => new Date(Date.parse('2026-11-10T10:00:00.000Z') + min * 60_000).toISOString();
const strip = (cell) => String(cell).replace(/`/g, '');

function bash(i, minute, command) {
  return { type: 'assistant', timestamp: iso(minute), message: { id: `m${i}`, content: [{ type: 'tool_use', id: `tu${i}`, name: 'Bash', input: { command } }] } };
}
function result(i, minute, isError) {
  return { type: 'user', timestamp: iso(minute), message: { content: [{ type: 'tool_result', tool_use_id: `tu${i}`, content: 'x', ...(isError ? { is_error: true } : {}) }] } };
}
const call = (i, minute, command, isError = false) => [bash(i, minute, command), result(i, minute, isError)];
const shape = (e) => ({ slug: e.slug, startToken: e.startToken, event: e.event, at: e.at });

// Row d ("only the log counts") is pinned at the CLI level in token-ledger-cli.test.mjs.
for (const row of specRows('token-ledger', 'AC-5').filter((r) => r.ex !== 'd')) {
  const command = strip(row['command in the transcript']);
  const failed = /is_error: true/.test(row['tool_result']);
  const expected = row['expected'];

  test(`AC-5 ${row.ex}: ${command} -> ${expected}`, () => {
    if (row.ex === 'c') {
      const lines = [...call(1, 0, command), ...call(2, 30, command)];
      const ev = inferEvents(lines, 'alpha');
      assert.equal(ev.length, 2);
      assert.deepEqual(ev.map((e) => [e.event, e.round, e.at]), [['round', 1, iso(0)], ['round', 2, iso(30)]]);
      return;
    }
    const ev = inferEvents(call(1, 5, command, failed), 'alpha');
    if (/^no window/.test(expected)) {
      assert.deepEqual(ev, []);
    } else if (row.ex === 'g') {
      assert.equal(ev.length, 1);
      assert.deepEqual(shape(ev[0]), { slug: 'alpha', startToken: null, event: 'bail', at: iso(5) });
      assert.ok(!JSON.stringify(ev).includes('complained'), 'bail text must not be kept');
    } else {
      assert.equal(ev.length, 1);
      assert.deepEqual(shape(ev[0]), { slug: 'alpha', startToken: null, event: 'stage', at: iso(5) });
      assert.equal(ev[0].stage, 'tests');
    }
  });
}

test('AC-5 start and finish verbs open a window with the slug', () => {
  const ev = inferEvents([...call(1, 0, 'node .claude/hooks/wf.mjs start alpha'), ...call(2, 9, 'node .claude/hooks/wf.mjs finish')], 'alpha');
  assert.deepEqual(ev.map((e) => [e.slug, e.event, e.at, e.startToken]), [['alpha', 'start', iso(0), null], ['alpha', 'finish', iso(9), null]]);
});

test('AC-5 a tool_use without tool_result opens no window', () => {
  assert.deepEqual(inferEvents([bash(1, 0, 'node .claude/hooks/wf.mjs stage tests')], 'alpha'), []);
});

test('AC-5 a --help command opens no window', () => {
  assert.deepEqual(inferEvents(call(1, 0, 'node .claude/hooks/wf.mjs stage tests --help'), 'alpha'), []);
});

test('AC-5 each separator (&&, ;, ||, |) finds the wf.mjs section', () => {
  for (const sep of ['&&', ';', '||', '|']) {
    const ev = inferEvents(call(1, 0, `cd /x ${sep} node .claude/hooks/wf.mjs stage docs`), 'alpha');
    assert.equal(ev.length, 1, `separator ${sep}`);
    assert.equal(ev[0].stage, 'docs');
  }
});
