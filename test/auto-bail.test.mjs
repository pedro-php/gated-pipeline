// Feature pipeline-examples-autonomy — the run never stops in the middle:
// `wf.mjs await` exists only in specs (AC-30), `wf.mjs bail` ends a run from
// above (AC-31) and the spec is not reopened after its approval (AC-34).
// Run: node --test .claude/hooks/auto-bail.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, realpathSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, read, write, walkTo } from './test-kit.mjs';
import { scrubEnv, killAll, childEnv, tmp, heldEntry, writeQueue, entriesOf, spawnOwner, waitFor, alive, gitRepo } from './heavy-kit.mjs';

scrubEnv();
after(killAll);

const STATE = '.claude/state/current.json';
const raw = (root) => read(root, STATE);
const state = (root) => JSON.parse(raw(root));
const rm = (root) => rmSync(root, { recursive: true, force: true });

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// An item `x` of the new flow at `stage`; 'docs' is reached the regular way.
function itemAt(stage, type = 'fix') {
  const root = makeRepo({ 'lib/a.test.mjs': 'old\n' });
  const doc = walkTo(root, stage === 'docs' ? 'validation' : stage, type);
  if (stage === 'docs') ok(wf(root, ['stage', 'docs']), 'stage docs');
  assert.equal(state(root).stage, stage, `fixture is at ${stage}`);
  return { root, doc };
}

function facts(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, `summary-facts: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// ---------------------------------------------------------------------- AC-30

test('AC-30: in specs, wf await still hands the question to the user', () => {
  const { root } = itemAt('specs');
  const r = wf(root, ['await', 'which data source?']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(state(root).awaitingUser, 'which data source?');
  // The same command past specs is refused (the rest of AC-30, stage by stage, below).
  const { root: later } = itemAt('tests');
  assert.equal(wf(later, ['await', 'which data source?']).status, 1);
  rm(root);
  rm(later);
});

for (const stage of ['tests', 'implementation', 'validation', 'docs']) {
  test(`AC-30: in ${stage}, wf await fails, points at wf.mjs bail and records nothing`, () => {
    const { root } = itemAt(stage);
    const before = raw(root);
    const r = wf(root, ['await', 'may I go on?']);
    assert.equal(r.status, 1, `await in ${stage} must fail: ${r.stdout}`);
    assert.match(r.stderr, /wf\.mjs bail/);
    assert.equal(raw(root), before, 'a refused await writes no state');
    assert.equal(state(root).awaitingUser, undefined);
    rm(root);
  });
}

// ---------------------------------------------------------------------- AC-31

// The example table of AC-31, row by row.
const BAIL_ROWS = [
  { ex: 'a', stage: 'implementation', args: ['dead end'], expect: { stage: 'docs', bailStage: 'implementation' } },
  { ex: 'b', stage: 'validation', args: ['heavy queue for 12h'], expect: { stage: 'docs', bailStage: 'validation' } },
  { ex: 'f', stage: 'tests', args: ['impossible spec'], expect: { stage: 'docs', bailStage: 'tests' } },
  { ex: 'g', stage: 'implementation', args: ['   '], expect: 'refused' },
  { ex: 'c', stage: 'tests', args: [], expect: 'refused' },
  { ex: 'd', stage: 'specs', args: ['x'], expect: 'refused' },
  { ex: 'e', stage: 'docs', args: ['x'], expect: 'refused' },
];

for (const row of BAIL_ROWS) {
  const shown = row.args.length ? JSON.stringify(row.args[0]) : 'no reason';
  if (row.expect === 'refused') {
    test(`AC-31.${row.ex}: bail in ${row.stage} with ${shown} is refused — exit 1, a message, no state change`, () => {
      const { root } = itemAt(row.stage);
      const before = raw(root);
      const r = wf(root, ['bail', ...row.args]);
      assert.equal(r.status, 1, `bail must be refused: ${r.stdout}`);
      assert.ok(r.stderr.trim().length > 0, 'the refusal says why');
      assert.equal(raw(root), before, 'a refused bail writes no state');
      assert.equal(state(root).bail, undefined);
      assert.equal(state(root).stage, row.stage);
      // Control: what was refused is this call, not the command — a run that
      // can be ended (tests, with a reason) is ended by the same command.
      const { root: control } = itemAt('tests');
      ok(wf(control, ['bail', 'control']), 'control bail in tests');
      assert.equal(state(control).stage, 'docs');
      rm(root);
      rm(control);
    });
    continue;
  }
  test(`AC-31.${row.ex}: bail in ${row.stage} with ${shown} records state.bail and takes the item straight to docs`, () => {
    const { root } = itemAt(row.stage);
    const t0 = Date.now();
    const r = ok(wf(root, ['bail', ...row.args]), 'bail');
    const st = state(root);
    assert.equal(st.stage, row.expect.stage);
    assert.deepEqual(Object.keys(st.bail).sort(), ['at', 'reason', 'stage']);
    assert.equal(st.bail.stage, row.expect.bailStage);
    assert.equal(st.bail.reason, row.args[0]);
    const at = Date.parse(st.bail.at);
    assert.ok(at >= t0 - 1000 && at <= Date.now() + 1000, `bail.at is now: ${st.bail.at}`);
    // One line of JSON on stdout, like every new subcommand.
    assert.equal(r.stdout.trim().split('\n').length, 1, r.stdout);
    assert.equal(typeof JSON.parse(r.stdout), 'object');
    rm(root);
  });
}

test('AC-31: the reason is trimmed and cut at 300 characters', () => {
  const { root } = itemAt('implementation');
  ok(wf(root, ['bail', '   stuck in the heavy step \n']), 'bail');
  assert.equal(state(root).bail.reason, 'stuck in the heavy step');
  rm(root);

  const { root: long } = itemAt('implementation');
  ok(wf(long, ['bail', `  ${'y'.repeat(400)}  `]), 'bail with a long reason');
  const reason = state(long).bail.reason;
  assert.equal(reason.length, 300, `cut at 300: ${reason.length}`);
  assert.ok(reason.startsWith('y'.repeat(299)), 'the cut keeps the start of the reason');
  rm(long);

  const { root: exact } = itemAt('implementation');
  ok(wf(exact, ['bail', 'z'.repeat(300)]), 'bail with exactly 300 characters');
  assert.equal(state(exact).bail.reason, 'z'.repeat(300), 'a reason that fits is kept whole');
  rm(exact);
});

test('AC-31: after a bail the page decision is DO NOT MERGE with the reason `run ended at <stage>: <reason>`', () => {
  const { root } = itemAt('implementation');
  ok(wf(root, ['bail', 'dead end']), 'bail');
  const d = facts(root).decision;
  assert.equal(d.verdict, 'DO NOT MERGE');
  assert.ok(d.reasons.includes('run ended at implementation: dead end'), JSON.stringify(d.reasons));
  assert.ok(!d.reasons.includes('the spec changed after approval'), 'the spec did not change in this run');
  rm(root);

  const { root: inTests } = itemAt('tests');
  ok(wf(inTests, ['bail', 'impossible spec']), 'bail');
  const reasons = facts(inTests).decision.reasons;
  assert.ok(reasons.includes('run ended at tests: impossible spec'), JSON.stringify(reasons));
  rm(inTests);
});

test('AC-31: a bail over a spec that changed after its approval also carries `the spec changed after approval`', () => {
  const { root, doc } = itemAt('implementation');
  const text = read(root, doc);
  assert.ok(text.includes('does X'), 'the fixture AC text');
  // The AC text edited after the user approved the spec.
  const changed = text.replace('does X', 'does Y');
  write(root, doc, changed);
  ok(wf(root, ['bail', 'dead end']), 'bail is not subject to the freeze');
  const d = facts(root).decision;
  assert.equal(d.verdict, 'DO NOT MERGE');
  assert.ok(d.reasons.includes('run ended at implementation: dead end'), JSON.stringify(d.reasons));
  assert.ok(d.reasons.includes('the spec changed after approval'), JSON.stringify(d.reasons));
  rm(root);
});

const PAGE = `
## In short
The run was ended before it finished; nothing should be merged.

## What changed
- nothing changed for the user

## Pre-mortem
- no new code goes in → no new risk

## Rollback
- **Signal:** does not apply, nothing was merged
- **Threshold:** does not apply

## Findings and next steps
- redo the spec before trying again

## Cap warnings
- _(none)_

## Weakened tests
- _(none)_

## Published summary
- https://claude.ai/public/artifacts/fixture-summary
`;

test('AC-31: after a bail, finish still demands the published summary page — and goes through once it is linked', () => {
  const { root, doc } = itemAt('implementation');
  // defect-origin-trace AC-5.e: without the `origin` mark finish skips the
  // `## Origin` check (pinned in wf.test.mjs); this test pins the summary page.
  const unmarked = state(root);
  delete unmarked.origin;
  write(root, STATE, `${JSON.stringify(unmarked, null, 2)}\n`);
  ok(wf(root, ['bail', 'dead end']), 'bail');
  const refused = wf(root, ['finish']);
  assert.equal(refused.status, 1, 'finish without the page must be refused');
  assert.match(refused.stderr, /page summary <url>/);
  assert.equal(state(root).stage, 'docs', 'the item is still there to be documented');
  appendFileSync(join(root, doc), PAGE);
  const done = wf(root, ['finish']);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(done.json?.finished, 'x');
  rm(root);
});

// --- AC-31: the heavy step of this worktree ---------------------------------

const mineIn = (root) => {
  const real = realpathSync(root);
  return (e) => e.worktree === root || e.worktree === real;
};

test('AC-31: bail ends the running heavy step of this worktree and frees its slot; the other worktree keeps its own', async () => {
  const { root } = itemAt('implementation');
  const dir = tmp('heavy-bail-run-');
  const other = heldEntry({ seq: 1, worktree: '/x/other-wt', kind: 'mechanic' });
  writeQueue(dir, [other.e], 1);
  const mine = spawnOwner('mine', { cwd: root, env: { HEAVY_SLOT_DIR: dir, OWNER_KIND: 'mechanic', OWNER_HOLD: join(tmp('heavy-bail-ctl-'), 'never') } });
  await waitFor(() => mine.ev('start'), { owners: [mine], what: 'this worktree holds a slot' });
  const isMine = mineIn(root);
  assert.equal(entriesOf(dir).filter(isMine).length, 1, 'fixture: one queue entry of this worktree');
  assert.equal(entriesOf(dir).find(isMine).state, 'running');

  const r = wf(root, ['bail', 'heavy queue for 12h'], childEnv({ HEAVY_SLOT_DIR: dir }));
  assert.equal(r.status, 0, r.stderr);
  await waitFor(() => mine.done, { timeout: 15000, what: 'the heavy step of this worktree is ended' });
  assert.ok(
    entriesOf(dir)
      .filter(isMine)
      .every((e) => !alive(e.pid)),
    'no live queue entry is left for this worktree',
  );

  // The other worktree was not touched…
  assert.ok(alive(other.s.pid), 'the heavy step of the other worktree is still running');
  assert.ok(entriesOf(dir).some((e) => e.id === other.e.id && e.state === 'running'), 'its queue entry is still there');
  // …and the slot this worktree held is free: with 2 slots and the other one
  // still taken, a third worktree starts right away.
  const third = gitRepo('wt-third');
  const next = spawnOwner('next', { cwd: third, env: { HEAVY_SLOT_DIR: dir, OWNER_HOLD_MS: '50' } });
  await waitFor(() => next.ev('start'), { owners: [next], timeout: 15000, what: 'the freed slot is taken by another worktree' });
  await next.exited;
  assert.ok(alive(other.s.pid));
  rm(root);
});

test('AC-31: bail takes this worktree out of the heavy queue when its step is still waiting, and leaves the running ones alone', async () => {
  const { root } = itemAt('validation');
  const dir = tmp('heavy-bail-wait-');
  const a = heldEntry({ seq: 1, worktree: '/x/other-a', kind: 'mechanic' });
  const b = heldEntry({ seq: 2, worktree: '/x/other-b', kind: 'mutate' });
  writeQueue(dir, [a.e, b.e], 2);
  const mine = spawnOwner('waiting', { cwd: root, env: { HEAVY_SLOT_DIR: dir, OWNER_KIND: 'mutate' } });
  const isMine = mineIn(root);
  await waitFor(() => entriesOf(dir).some((e) => isMine(e) && e.state === 'waiting'), { owners: [mine], what: 'this worktree waits in the queue' });

  const r = wf(root, ['bail', 'heavy queue for 12h'], childEnv({ HEAVY_SLOT_DIR: dir }));
  assert.equal(r.status, 0, r.stderr);
  await waitFor(() => mine.done, { timeout: 15000, what: 'the waiting heavy step of this worktree is ended' });
  assert.equal(mine.ev('start'), undefined, 'it never got to run');
  assert.ok(
    entriesOf(dir)
      .filter(isMine)
      .every((e) => !alive(e.pid)),
    'no live queue entry is left for this worktree',
  );
  for (const o of [a, b]) {
    assert.ok(alive(o.s.pid), `${o.e.worktree}: still running`);
    assert.ok(entriesOf(dir).some((e) => e.id === o.e.id && e.state === 'running'), `${o.e.worktree}: entry untouched`);
  }
  rm(root);
});

// ---------------------------------------------------------------------- AC-34

for (const stage of ['tests', 'implementation', 'validation']) {
  test(`AC-34: from ${stage}, after the spec was approved, stage specs --rewind is refused and points at wf.mjs bail`, () => {
    const { root } = itemAt(stage);
    const before = raw(root);
    const r = wf(root, ['stage', 'specs', '--rewind', 'reopen the spec']);
    assert.equal(r.status, 1, `the spec must not be reopened: ${r.stdout}`);
    assert.match(r.stderr, /wf\.mjs bail/);
    assert.equal(raw(root), before, 'a refused rewind writes no state');
    assert.equal(state(root).stage, stage);
    rm(root);
  });
}

test('AC-34: the other rewinds still work after the approval', () => {
  const { root } = itemAt('validation');
  const toImpl = wf(root, ['stage', 'implementation', '--rewind', 'gate finding needs a fix']);
  assert.equal(toImpl.status, 0, toImpl.stderr);
  assert.equal(state(root).stage, 'implementation');
  const toTests = wf(root, ['stage', 'tests', '--rewind', 'a test was missing']);
  assert.equal(toTests.status, 0, toTests.stderr);
  const st = state(root);
  assert.equal(st.stage, 'tests');
  assert.deepEqual(
    st.rewinds.map((x) => [x.from, x.to, x.reason]),
    [
      ['validation', 'implementation', 'gate finding needs a fix'],
      ['implementation', 'tests', 'a test was missing'],
    ],
  );
  // The spec stays closed from there too.
  assert.equal(wf(root, ['stage', 'specs', '--rewind', 'reopen']).status, 1);
  rm(root);
});
