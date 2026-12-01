// Fix: stop-hook-loop — the Stop gate must always have an escape. Every test
// here pins one exit from the block; without them the hook re-fires forever.
// Run: node --test .claude/hooks/guard-completion.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

// The fixture is a real tree carrying its own copy of the hooks, so a test can
// run tree A's hook with tree B's cwd — which is exactly the production shape
// (the harness runs the main checkout's copy for a worktree session) and what
// pins the rule that the SESSION's cwd decides which state is read.
function makeTree(state) {
  const root = mkdtempSync(join(tmpdir(), 'wt-stop-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  // Every hook module: the Stop gate imports its siblings (state, heavy queue).
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  if (state) writeState(root, state);
  return root;
}

function writeState(root, state) {
  writeFileSync(
    join(root, '.claude', 'state', 'current.json'),
    JSON.stringify(state, null, 2) + '\n',
  );
}
function readStateFile(root) {
  return JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
}

function runStop(root, payload) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'guard-completion.mjs')], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
  let decision = 'allow';
  if (r.stdout && r.stdout.trim()) {
    try {
      decision = JSON.parse(r.stdout).decision === 'block' ? 'block' : 'allow';
    } catch {
      /* non-JSON stdout => allow */
    }
  }
  return { decision, stdout: r.stdout, status: r.status };
}

const SESSION = 's-1';
const live = (over = {}) => ({
  item: 'x',
  slug: 'x',
  type: 'feature',
  stage: 'implementation',
  mode: 'auto',
  session: SESSION,
  touched: new Date().toISOString(),
  ...over,
});

// --- pipeline-exemplos-autonomia AC-13: no modes — every live item past specs
// holds the turn; an old state with `mode: "pause"` is still let go. ---------

// A state written by the new flow: no `mode` at all.
const flow2 = (over = {}) => {
  const { mode, ...rest } = live();
  return { ...rest, flow: 2, ...over };
};
const stop = (state) => {
  const root = makeTree(state);
  const res = runStop(root, { cwd: root, session_id: SESSION });
  rmSync(root, { recursive: true, force: true });
  return res;
};

test('AC-13.a: no `mode`, stage implementation → the stop is blocked', () => {
  const res = stop(flow2({ stage: 'implementation' }));
  assert.equal(res.status, 0);
  assert.equal(res.decision, 'block');
});

for (const stage of ['tests', 'implementation', 'validation', 'docs']) {
  test(`AC-13: a live item without \`mode\` in ${stage} holds the turn`, () => {
    assert.equal(stop(flow2({ stage })).decision, 'block');
  });
}

test('AC-13.b: no `mode`, stage specs → the stop is released', () => {
  assert.equal(stop(flow2({ stage: 'specs' })).decision, 'allow');
  // Same item one stage later: held. The release is about `specs`, nothing else.
  assert.equal(stop(flow2({ stage: 'tests' })).decision, 'block');
});

test('AC-13: specs never holds the turn — not even an old state with `mode: "auto"`', () => {
  assert.equal(stop(live({ stage: 'specs', mode: 'auto' })).decision, 'allow');
  assert.equal(stop(flow2({ stage: 'specs', stopRounds: undefined })).decision, 'allow');
});

test('AC-13.c: an old state with `mode: "pause"`, stage implementation → released', () => {
  assert.equal(stop(live({ stage: 'implementation', mode: 'pause' })).decision, 'allow');
  // The same state without the old field is a new-flow item: held.
  assert.equal(stop(flow2({ stage: 'implementation' })).decision, 'block');
});

test('AC-13.c: an old `mode: "pause"` item is released in every stage — it never loops after the merge', () => {
  for (const stage of ['tests', 'implementation', 'validation', 'docs']) {
    assert.equal(stop(live({ stage, mode: 'pause' })).decision, 'allow', stage);
  }
  assert.equal(stop(flow2({ stage: 'docs' })).decision, 'block', 'contrast: without the old field, docs holds');
});

test('AC-13.d: an old state with `mode: "auto"`, stage validation → the stop is blocked', () => {
  assert.equal(stop(live({ stage: 'validation', mode: 'auto' })).decision, 'block');
});

test('AC-13.e: stage done → released', () => {
  assert.equal(stop(flow2({ stage: 'done' })).decision, 'allow');
  assert.equal(stop(live({ stage: 'done', mode: 'auto' })).decision, 'allow');
  // Same item before `finish`: held.
  assert.equal(stop(flow2({ stage: 'docs' })).decision, 'block');
});

test('AC-13: the item of another session, or an abandoned one, is not held even without `mode`', () => {
  const foreign = makeTree(flow2());
  assert.equal(runStop(foreign, { cwd: foreign, session_id: 'other-session' }).decision, 'allow');
  const stale = makeTree(flow2({ touched: new Date(Date.now() - 48 * 3600e3).toISOString() }));
  assert.equal(runStop(stale, { cwd: stale, session_id: SESSION }).decision, 'allow');
  // Control: the same state, live and in its own session, is held.
  const own = makeTree(flow2());
  assert.equal(runStop(own, { cwd: own, session_id: SESSION }).decision, 'block');
  for (const r of [foreign, stale, own]) rmSync(r, { recursive: true, force: true });
});

test('AC-2: an unfinished auto item still blocks the stop', () => {
  const root = makeTree(live());
  const res = runStop(root, { cwd: root, session_id: SESSION });
  assert.equal(res.decision, 'block');
  rmSync(root, { recursive: true, force: true });
});

test('AC-1: stop_hook_active bails out, the gate never blocks twice in a row', () => {
  const root = makeTree(live());
  const res = runStop(root, { cwd: root, session_id: SESSION, stop_hook_active: true });
  assert.equal(res.decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

// Backwards proof: strip the bail and the same payload blocks again. If this
// ever goes green with the line removed, the test above pins nothing.
test('AC-1: removing the stop_hook_active bail reproduces the infinite loop', () => {
  const root = makeTree(live());
  const hook = join(root, '.claude', 'hooks', 'guard-completion.mjs');
  const src = readFileSync(hook, 'utf8');
  const broken = src.replace(/^if \(input\.stop_hook_active\).*$/m, '');
  assert.notEqual(broken, src, 'the bail line must exist to be removed');
  writeFileSync(hook, broken);
  const res = runStop(root, { cwd: root, session_id: SESSION, stop_hook_active: true });
  assert.equal(res.decision, 'block');
  rmSync(root, { recursive: true, force: true });
});

test('AC-2: the same stage cannot be blocked more than MAX_STOP_ROUNDS times', () => {
  const root = makeTree(live());
  const decisions = [];
  for (let i = 0; i < 5; i++) {
    decisions.push(runStop(root, { cwd: root, session_id: SESSION }).decision);
  }
  assert.deepEqual(decisions, ['block', 'block', 'block', 'allow', 'allow']);
  rmSync(root, { recursive: true, force: true });
});

test('AC-2: advancing the stage refills the round budget', () => {
  const root = makeTree(live({ stopRounds: { implementation: 3 } }));
  assert.equal(runStop(root, { cwd: root, session_id: SESSION }).decision, 'allow');
  const st = readStateFile(root);
  writeState(root, { ...st, stage: 'validation', stopRounds: undefined });
  assert.equal(runStop(root, { cwd: root, session_id: SESSION }).decision, 'block');
  rmSync(root, { recursive: true, force: true });
});

test('AC-3: awaitingUser lets an auto item stop for the user', () => {
  const root = makeTree(live({ awaitingUser: 'which inbox?' }));
  assert.equal(runStop(root, { cwd: root, session_id: SESSION }).decision, 'allow');
  rmSync(root, { recursive: true, force: true });
});

test('AC-5: an abandoned item does not gate a later session', () => {
  const stale = makeTree(live({ touched: new Date(Date.now() - 48 * 3600e3).toISOString() }));
  assert.equal(runStop(stale, { cwd: stale, session_id: SESSION }).decision, 'allow');

  const foreign = makeTree(live());
  assert.equal(runStop(foreign, { cwd: foreign, session_id: 'other-session' }).decision, 'allow');

  const legacy = makeTree({ item: 'x', stage: 'specs', mode: 'auto' }); // pre-`touched`
  assert.equal(runStop(legacy, { cwd: legacy, session_id: SESSION }).decision, 'allow');

  for (const r of [stale, foreign, legacy]) rmSync(r, { recursive: true, force: true });
});

test('AC-6: the docs stage is told to finish, not to advance to a nonexistent stage', () => {
  const root = makeTree(live({ stage: 'docs' }));
  const res = runStop(root, { cwd: root, session_id: SESSION });
  assert.equal(res.decision, 'block');
  assert.match(res.stdout, /wf\.mjs finish/);
  assert.doesNotMatch(res.stdout, /stage <next>/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-3: the block advertises escapes that wf actually implements', () => {
  const root = makeTree(live());
  const res = runStop(root, { cwd: root, session_id: SESSION });
  const wf = readFileSync(join(HOOKS, 'wf.mjs'), 'utf8');

  // pipeline-exemplos-autonomia: the modes are gone (AC-12) and `await` only
  // exists in specs, where the gate never blocks — the block must not send
  // the agent to either. Assert the FULL command strings: matching only the
  // first word would let /mode/ be satisfied by ordinary prose.
  assert.doesNotMatch(res.stdout, /wf\.mjs mode/);
  assert.doesNotMatch(res.stdout, /wf\.mjs await/);

  // Every `wf.mjs <cmd>` the message names must exist as a case in wf.mjs.
  const advertised = [...res.stdout.matchAll(/wf\.mjs ([a-z-]+)/g)].map((m) => m[1]);
  assert.ok(advertised.length >= 2, 'the block must name concrete commands');
  for (const cmd of new Set(advertised)) {
    assert.match(wf, new RegExp(`case "${cmd}"`), `wf.mjs must implement '${cmd}'`);
  }

  // The pre-fix message told the model to hand-edit state, which the protocol
  // forbids. It must never come back.
  assert.doesNotMatch(res.stdout, /Switch mode to 'pause' in/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-3: awaitingUser is a one-shot hand-back, not an off switch', () => {
  const root = makeTree(live({ awaitingUser: 'which inbox?' }));
  assert.equal(runStop(root, { cwd: root, session_id: SESSION }).decision, 'allow');
  // Cleared by the gate itself: the next stop blocks again, even though the
  // item legitimately stays at the same stage across gate rounds.
  assert.equal(readStateFile(root).awaitingUser, undefined);
  assert.equal(runStop(root, { cwd: root, session_id: SESSION }).decision, 'block');
  rmSync(root, { recursive: true, force: true });
});

test('AC-4: the gate reads the tree the session is in, not the script it ran', () => {
  // The harness runs the MAIN checkout's hook copy for a worktree session, so
  // keying off the script's own location would read the wrong state entirely.
  const session = makeTree(live());
  const other = makeTree(null);
  assert.equal(runStop(other, { cwd: session, session_id: SESSION }).decision, 'block');
  assert.equal(runStop(session, { cwd: other, session_id: SESSION }).decision, 'allow');
  for (const r of [session, other]) rmSync(r, { recursive: true, force: true });
});

test('AC-2: pause mode and done never block', () => {
  for (const over of [{ mode: 'pause' }, { stage: 'done' }]) {
    const root = makeTree(live(over));
    assert.equal(runStop(root, { cwd: root, session_id: SESSION }).decision, 'allow');
    rmSync(root, { recursive: true, force: true });
  }
});
