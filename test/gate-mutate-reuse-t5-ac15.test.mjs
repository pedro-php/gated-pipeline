// Item gate-mutate-reuse-speedup, run t5 — AC-15: the remembered limit lives in
// `gate.mutateChunks` of the item state in the worktree, written by gate-mutate
// as soon as a package ends (re-reading the state), surviving resume, bail,
// rounds and rewinds, gone when the item ends. Runner over the approved rows.
// The "written {server:44}" of the rows is produced by a real execution (an
// overflowing premutate), not seeded: that is the behaviour under test.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t5-ac15.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { wf, openRound, FIXTURE_WAIVER, git, write } from './test-kit.mjs';
import {
  specRows,
  SLUG,
  STATE,
  memFixture,
  stateOf,
  memoryOf,
  patchState,
  seedMemory,
  OOM_WHOLE,
  premutate,
  wfEnv,
  runSplit,
  stateEnv,
  PATCHING_STRYKER,
  src,
} from './gate-mutate-reuse-t5-kit.test.mjs';
import { cleanupAll } from './gate-mutate-split-kit.mjs';

after(cleanupAll);

const brief = (res) => `status ${res.status}; errors ${JSON.stringify(res.json?.errors)}; stderr ${String(res.stderr).slice(-300)}`;
const jsonIn = (cell) => {
  const m = /`(\{[^`]*\})`/.exec(String(cell));
  return m ? JSON.parse(m[1]) : null;
};
const HEADER = Object.keys(specRows('gate-mutate-reuse-speedup', 'AC-15')[0]).find((k) => /is written/.test(k));
const WRITTEN = jsonIn(HEADER); // {"server":44}

// An item at implementation whose package `server` has two files of `n` guard
// tests each; its first premutate overflows as a whole and each half is fine.
function item(n, extra = {}) {
  return memFixture({ files: { a: n, b: n }, ...extra });
}
const runWf = (root, args, plan = {}) => wf(root, args, wfEnv(root, plan));

// The execution that writes the limit: `wf round premutate` with an overflow.
function written(root, n) {
  const r = premutate(root, OOM_WHOLE(['a', 'b']));
  assert.deepEqual(memoryOf(root), { server: n }, `gate-mutate wrote gate.mutateChunks (round premutate exit ${r.status}: ${r.stderr.slice(-300)})`);
}

function toValidation(root) {
  const plan = OOM_WHOLE(['a', 'b']);
  const st = premutate(root, plan);
  const r = runWf(root, st.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation'], plan);
  assert.equal(r.status, 0, `fixture: stage validation: ${r.stderr}`);
  return plan;
}

function archived(root) {
  const p = join(root, '.claude/state/archive/.last-current.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

const EVENTS = [
  [/^`wf\.mjs resume`$/, 'resume'],
  [/^`wf\.mjs round start`/, 'round'],
  [/--rewind/, 'rewind'],
  [/`wf\.mjs finish`/, 'finish'],
  [/`wf\.mjs abandon`/, 'abandon'],
  [/`gate\.round`/, 'concurrent-round'],
  [/another worktree/, 'worktree'],
  [/`wf\.mjs bail/, 'bail'],
  [/another process writes/, 'concurrent-memory'],
  [/`socket` dies/, 'socket-dies'],
  [/state with/, 'synthetic'],
];

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-15')) {
  const event = row[HEADER];
  const expected = row['expected: `gate.mutateChunks`'];
  test(`AC-15.${row.ex}: ${event} -> ${expected}`, () => {
    const kind = EVENTS.find(([re]) => re.test(event.trim()))?.[1];
    assert.ok(kind, `"event" understood: ${event}`);
    const want = /^`\{/.test(expected.trim()) ? jsonIn(expected) : 'absent';
    assert.ok(want, `"expected" understood: ${expected}`);
    const n = WRITTEN.server;
    let after;

    if (kind === 'resume') {
      const { root } = item(n);
      written(root, n);
      const r = runWf(root, ['resume']);
      assert.equal(r.status, 0, r.stderr);
      after = memoryOf(root);
    } else if (kind === 'bail') {
      const { root } = item(n);
      written(root, n);
      const r = runWf(root, ['bail', 'x']);
      assert.equal(r.status, 0, r.stderr);
      after = memoryOf(root);
    } else if (kind === 'round') {
      const { root } = item(n);
      const plan = toValidation(root);
      assert.deepEqual(memoryOf(root), { server: n }, 'gate-mutate wrote gate.mutateChunks before the round');
      const r = openRound((args) => runWf(root, args, plan));
      assert.equal(r.status, 0, `round start: ${r.stderr}${r.stdout}`);
      after = memoryOf(root);
    } else if (kind === 'rewind') {
      const { root } = item(n);
      toValidation(root);
      assert.deepEqual(memoryOf(root), { server: n }, 'gate-mutate wrote gate.mutateChunks before the rewind');
      const r = runWf(root, ['stage', 'implementation', '--rewind', 'x']);
      assert.equal(r.status, 0, r.stderr);
      after = memoryOf(root);
    } else if (kind === 'finish' || kind === 'abandon') {
      const { root } = item(n);
      written(root, n);
      if (kind === 'finish') {
        patchState(root, {});
        const st = stateOf(root);
        st.stage = 'docs';
        // Not about the `## Origin` check (defect-origin-trace AC-5): drop the mark.
        delete st.origin;
        writeFileSync(join(root, STATE), JSON.stringify(st, null, 2) + '\n');
      }
      const end = runWf(root, kind === 'finish' ? ['finish', '--no-summary', 'fixture: no page'] : ['abandon']);
      assert.equal(end.status, 0, `${kind}: ${end.stderr}`);
      const next = runWf(root, ['start', 'other', 'fix']);
      assert.equal(next.status, 0, `start of another item: ${next.stderr}`);
      after = memoryOf(root) ?? 'absent';
    } else if (kind === 'worktree') {
      const { root } = item(n);
      written(root, n);
      const other = mkdtempSync(join(tmpdir(), 'wt-other-'));
      git(root, ['worktree', 'add', '-q', '-b', 'worktree-other', join(other, 'wt')]);
      const dir = join(other, 'wt');
      const stateFile = join(dir, STATE);
      after = existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, 'utf8'))?.gate?.mutateChunks ?? 'absent') : 'absent';
      assert.deepEqual(memoryOf(root), { server: n }, 'the worktree that ran keeps its limit');
      void spawnSync;
    } else if (kind === 'concurrent-round') {
      const { root } = item(WRITTEN.server === 44 ? 22 : 22);
      write(root, 'fake-stryker.mjs', PATCHING_STRYKER);
      const res = runSplit(root, OOM_WHOLE(['a', 'b']), { env: stateEnv(root, { FAKE_STATE_PATCH: JSON.stringify({ gate: { round: 5 } }) }) });
      assert.equal(res.status, 0, brief(res));
      assert.deepEqual(memoryOf(root), want, `gate-mutate wrote its limit over the re-read state: ${brief(res)}`);
      assert.equal(stateOf(root).gate?.round, 5, 'the gate.round written meanwhile is preserved');
      return;
    } else if (kind === 'concurrent-memory') {
      const { root } = item(40);
      write(root, 'fake-stryker.mjs', PATCHING_STRYKER);
      const res = runSplit(root, OOM_WHOLE(['a', 'b']), { env: stateEnv(root, { FAKE_STATE_PATCH: JSON.stringify({ gate: { mutateChunks: jsonIn(want ? expected : '') } }) }) });
      assert.equal(res.status, 0, brief(res));
      after = memoryOf(root);
    } else if (kind === 'socket-dies') {
      const { root } = item(22, { socket: { files: { z: 3 } } });
      const res = runSplit(root, { by: { ...OOM_WHOLE(['a', 'b']).by, [src('z')]: { signal: 'SIGKILL' } } });
      assert.equal(res.status, 76, `socket is killed by memory pressure: ${brief(res)}`);
      after = memoryOf(root);
    } else {
      // synthetic: {"server":44,"synthetic-package":3} and a server run without overflow
      const { root } = item(5);
      seedMemory(root, jsonIn(event));
      const res = runSplit(root, {});
      assert.equal(res.status, 0, brief(res));
      assert.ok(res.calls.length > 0, 'the server package ran');
      after = memoryOf(root);
    }

    assert.deepEqual(after, want);
  });
}
