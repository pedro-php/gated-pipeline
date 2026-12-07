// Fix retire-r1-prova-por-clean — pins AC-4 (runner over the approved example rows in
// spec-rows/retire-r1-prova-por-clean.json).
//
// `conventionGreps` of an item whose state `type` is exactly "retire" gives
// `acCoverage: "skipped (retire)"` before it looks at the ids; `renderFacts` prints
// `- AC coverage: skipped (retire)` unchanged. Another type (even "Retire") or no state keeps
// today's count.
//
// Each row writes a throwaway git root with the state file the row names and a doc spec.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-prova-greps.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { makeRepo, write } from './test-kit.mjs';
import { conventionGreps, renderFacts } from './gate-mechanic.mjs';
import { specRows, codes } from './retire-prova-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = '.claude/state/current.json';

// The `## Specifications` / `## Rules` of a doc for the row's "ids in the doc's spec" cell.
function docOf(cell) {
  const lines = ['# Item', '', '## Specifications'];
  if (/quoted in `P-n` titles/.test(cell)) {
    lines.push('- **P-1** — delete · `a.spec.ts` › `AC-1: adds` · nominated · risk: no — m1');
    lines.push('- **P-2** — delete · `a.spec.ts` › `AC-2: subtracts` · nominated · risk: no — m2');
  } else if (/^`AC-1`/.test(cell)) {
    lines.push('- [ ] **AC-1** — first');
  } else {
    assert.equal(cell.trim(), 'none', `fixture: unknown ids cell: ${cell}`);
    lines.push('- prose without an id');
  }
  lines.push('');
  if (/`R-1` in Rules/.test(cell)) lines.push('## Rules', '- **R-1** — the lane only deletes tests', '');
  return lines.join('\n');
}

function greps(typeCell, idsCell) {
  const root = makeRepo({});
  temps.push(root);
  const [type] = codes(typeCell);
  if (type) write(root, STATE, JSON.stringify({ type, slug: 'x' }));
  else assert.match(typeCell, /no state/, `fixture: unknown state cell: ${typeCell}`);
  return conventionGreps({ root, files: [], doc: docOf(idsCell), tests: [], added: [] });
}

// `expected: acCoverage` is a string in a code span, or `{ covered: […], uncovered: […] }`.
function wanted(cell) {
  const [text] = codes(cell);
  const object = /^\{ covered: (\[.*?\]), uncovered: (\[.*?\]) \}$/.exec(text);
  return object ? { covered: JSON.parse(object[1]), uncovered: JSON.parse(object[2]) } : text;
}

for (const row of specRows('retire-r1-prova-por-clean', 'AC-4')) {
  test(`AC-4.${row.ex}: state ${row['kind in the state']} · ids ${row["ids in the doc's spec"]} → ${row['expected: `acCoverage`']}`, () => {
    const out = greps(row['kind in the state'], row["ids in the doc's spec"]);
    assert.deepEqual(out.acCoverage, wanted(row['expected: `acCoverage`']));
  });
}

test('AC-4: renderFacts prints the skipped retire line as it is', () => {
  const root = makeRepo({});
  temps.push(root);
  write(root, STATE, JSON.stringify({ type: 'retire', slug: 'x' }));
  const g = conventionGreps({ root, files: [], doc: docOf('`AC-1` and `AC-2` quoted in `P-n` titles'), tests: [], added: [] });
  const text = renderFacts({ scope: 'specific', round: 1, tier: 'reduced', axes: [], commands: [], greps: g, lenses: [], files: [] });
  assert.match(text, /^- AC coverage: skipped \(retire\)$/m);
});
