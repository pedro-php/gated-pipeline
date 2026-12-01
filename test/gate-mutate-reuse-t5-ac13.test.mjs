// Item gate-mutate-reuse-speedup, run t5 — AC-13: chunkMemory(previous, split),
// the limit the package remembers after a memory overflow. Runner over the
// approved rows; R-2 (pure half) lives here too.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t5-ac13.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, SLUG, fn, clean } from './gate-mutate-reuse-t5-kit.test.mjs';

// "`null`" / "`30`" / "`\"x\"` (estado ilegível)" → null | number | string
function previousOf(cell) {
  const c = String(cell).trim();
  const q = /^`("[^"]*")/.exec(c);
  if (q) return JSON.parse(q[1]);
  const t = /^`([^`]+)`/.exec(c)?.[1];
  assert.ok(t !== undefined, `"previous" understood: ${cell}`);
  if (t === 'null') return null;
  assert.ok(Number.isFinite(Number(t)), `"previous" understood: ${cell}`);
  return Number(t);
}

// The `split` cell → the split entry chunkMemory reads, or null.
function splitOf(cell) {
  const c = String(cell).trim();
  if (/^`null`/.test(c)) return null;
  const reason = /`reason`\s*`([a-z-]+)`/.exec(c)?.[1];
  assert.ok(reason, `"split" reason understood: ${cell}`);
  const rest = c.slice(c.indexOf(';') + 1);
  const files = /só fatias de 1 arquivo|uma fatia de 1 arquivo/.test(rest) ? ['src/a.ts'] : ['src/a.ts', 'src/b.ts'];
  const chunks = [];
  const grouped = /fatias de ([\d ]+(?:e \d+)*) testes,\s*`([a-z-]+)`/.exec(rest);
  if (grouped) {
    for (const n of grouped[1].split(/\s+e\s+/)) chunks.push({ files, tests: Number(n), status: grouped[2] });
  } else {
    for (const m of rest.matchAll(/(\d+)\s*(?:testes?\s*)?`(ok|out-of-memory|no-tests|error)`/g)) chunks.push({ files, tests: Number(m[1]), status: m[2] });
  }
  assert.ok(chunks.length > 0, `"split" chunks understood: ${cell}`);
  return { pkg: 'server', reason, chunks };
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-13')) {
  test(`AC-13.${row.ex}: chunkMemory(${row["`previous`"]}, ${row['`split` desta execução']}) = ${row['esperado']}`, () => {
    const previous = previousOf(row["`previous`"]);
    const split = splitOf(row['`split` desta execução']);
    const want = clean(row['esperado']) === 'null' ? null : Number(clean(row['esperado']));
    assert.deepEqual(fn('chunkMemory')(previous, split), want);
  });
}

// ------------------------------------------------------------------- R-2
// A tiny deterministic generator (no fast-check in the hooks package).
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];

function randomSplit(rnd) {
  if (rnd() < 0.2) return null;
  const chunks = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => ({
    files: ['src/a.ts', 'src/b.ts'].slice(0, 1 + Math.floor(rnd() * 2)),
    tests: 1 + Math.floor(rnd() * 80),
    status: pick(rnd, ['ok', 'ok', 'out-of-memory', 'no-tests', 'error']),
  }));
  return { pkg: 'server', reason: pick(rnd, ['out-of-memory', 'remembered']), chunks };
}

test('R-2: over any sequence of executions the remembered limit never grows, and is >= 1 whenever it exists (chunkMemory folded)', () => {
  const chunkMemory = fn('chunkMemory');
  for (let seed = 1; seed <= 300; seed++) {
    const rnd = lcg(seed);
    let memory = null;
    for (let step = 0; step < 8; step++) {
      const split = randomSplit(rnd);
      const next = chunkMemory(memory, split);
      assert.ok(next === null || (Number.isInteger(next) && next >= 1), `seed ${seed} step ${step}: ${next} is null or an integer >= 1`);
      if (memory !== null) assert.ok(next !== null && next <= memory, `seed ${seed} step ${step}: ${next} <= ${memory}`);
      memory = next;
    }
  }
});
