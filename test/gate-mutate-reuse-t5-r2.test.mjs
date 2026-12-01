// Item gate-mutate-reuse-speedup, run t5 — R-2 over real executions: for an
// item and a package, execution e1 before e2 leaves gate.mutateChunks[p] after
// e2 <= after e1, and >= 1 when it exists. The pure half (chunkMemory folded)
// is in gate-mutate-reuse-t5-ac13.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t5-r2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { write } from './test-kit.mjs';
import { PKG, src, memFixture, memoryOf, OOM_WHOLE, runSplit } from './gate-mutate-reuse-t5-kit.test.mjs';
import { body, cleanupAll } from './gate-mutate-split-kit.mjs';

after(cleanupAll);

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pad = (n) => String(n).padStart(3, '0');

// Set the guard tests of `name` to exactly `count` sibling specs.
function setTests(root, name, count, from) {
  for (let i = 1; i <= Math.max(count, from); i++) {
    const rel = `${PKG}/src/${name}.t${pad(i)}.spec.ts`;
    if (i <= count) write(root, rel, "it('t', () => {});\n");
    else rmSync(join(root, rel), { force: true });
  }
}

for (const seed of [11, 4242]) {
  test(`R-2: seed ${seed} — over four executions of a package that overflows, the remembered limit never grows and stays >= 1`, () => {
    const rnd = lcg(seed);
    const counts = Array.from({ length: 4 }, () => 5 + Math.floor(rnd() * 56));
    const { root } = memFixture({ files: { a: counts[0], b: counts[0] } });
    let previous = null;
    let widest = counts[0];
    counts.forEach((count, step) => {
      if (step > 0) {
        setTests(root, 'a', count, widest);
        setTests(root, 'b', count, widest);
        widest = Math.max(widest, count);
        // a changed line, so the execution is not skipped as already proven
        write(root, `${PKG}/${src('a')}`, body(src('a'), { lines: 3 + step }));
      }
      const res = runSplit(root, OOM_WHOLE(['a', 'b']));
      assert.equal(res.status, 0, `step ${step}: exit ${res.status}: ${res.stdout.slice(0, 300)}${res.stderr.slice(-300)}`);
      const memory = memoryOf(root)?.[PKG];
      assert.ok(Number.isInteger(memory) && memory >= 1, `step ${step} (tests per file ${count}): gate.mutateChunks.${PKG} is an integer >= 1, got ${JSON.stringify(memoryOf(root))}`);
      if (previous !== null) assert.ok(memory <= previous, `step ${step}: ${memory} <= ${previous}`);
      previous = memory;
    });
  });
}
