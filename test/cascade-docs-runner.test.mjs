// Item cascata-seguimento — AC-4: at stage docs the respawn runner `wf.mjs resume` hands out is
// recorded in state.cascade.runner.docs once per position (launches counted, recipients started).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-docs-runner.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { makeRepo, wf, write, read, walkTo } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const STATE = '.claude/state/current.json';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));

// "resume, resume, início r1, resume" -> argv lists for wf.mjs.
const stepsOf = (cell) =>
  cell.split(',').map((raw) => {
    const t = raw.trim();
    const m = /^início (r\d+)$/.exec(t);
    if (m) return ['resume', '--slices', '--recipient', m[1]];
    assert.equal(t, 'resume', `unknown step ${t}`);
    return ['resume'];
  });

for (const row of specRows('cascata-seguimento', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row['sequência em docs (feature, sem registro antes)']}`, () => {
    const root = makeRepo();
    temps.push(root);
    walkTo(root, 'tests', 'feature');
    const s = stateOf(root);
    s.stage = 'docs';
    delete s.stageAgents;
    delete s.cascade;
    write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
    for (const args of stepsOf(row['sequência em docs (feature, sem registro antes)'])) {
      const r = wf(root, args);
      assert.equal(r.status, 0, `wf ${args.join(' ')}: ${r.stderr}`);
    }
    const want = JSON.parse(row['esperado: state.cascade.runner.docs'].replaceAll('`', ''));
    assert.deepEqual(stateOf(root).cascade?.runner?.docs, want);
  });
}
