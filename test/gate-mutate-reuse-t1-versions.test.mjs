// Feature gate-mutate-reuse-speedup (run t1) — AC-2 (strykerVersion), AC-4
// (packageReset reason "stryker-version"). The rows come from spec-rows/gate-mutate-reuse-speedup.json.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t1-versions.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { specRows, code, spans, fn, call, mutateLib } from './mutate-incremental-kit.test.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-2

const CORE = 'node_modules/@stryker-mutator/core/package.json';
const COLUMN = '`<pkg>/node_modules/@stryker-mutator/core/package.json`';

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-2')) {
  test(`AC-2.${row.ex}: strykerVersion(root, pkg) → ${row['expected']}`, async () => {
    const strykerVersion = await fn(mutateLib, 'strykerVersion');
    const root = mkdtempSync(join(tmpdir(), 'stryker-version-'));
    temps.push(root);
    const cell = String(row[COLUMN]);
    const content = spans(cell)[0];
    if (content !== undefined) {
      mkdirSync(dirname(join(root, 'server', CORE)), { recursive: true });
      writeFileSync(join(root, 'server', CORE), content);
    } else if (/empty/.test(cell)) {
      mkdirSync(dirname(join(root, 'server', CORE)), { recursive: true });
      writeFileSync(join(root, 'server', CORE), '');
    } else {
      assert.ok(/absent/.test(cell), `cell understood: ${cell}`);
    }
    assert.equal(call('strykerVersion', strykerVersion, root, 'server'), JSON.parse(code(row['expected'])));
  });
}

// ---------------------------------------------------------------------- AC-4

const BASE = 'a'.repeat(40);
const REPORT = 'abcd'.repeat(16);
const VALID_MARK = { tree: BASE, from: 'f'.repeat(40), round: 0, mutateSample: 1000, mutated: ['src/a.ts:1-100'], leftOut: [], report: REPORT };

// "valid mark [without `k`] [with `"k":v`, …]" or one code span (the raw text, or null).
function markOf(cell) {
  const text = String(cell).trim();
  if (/^valid mark/.test(text)) {
    const extra = spans(text)
      .filter((s) => /^"\w+":/.test(s))
      .map((s) => JSON.parse(`{${s}}`));
    return JSON.stringify(Object.assign({}, VALID_MARK, ...extra));
  }
  const raw = code(text);
  return raw === 'null' ? null : raw;
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-4')) {
  test(`AC-4.${row.ex}: packageReset → ${row['expected']}`, async () => {
    const packageReset = await fn(mutateLib, 'packageReset');
    const got = call('packageReset', packageReset, {
      mark: markOf(row['mark (text)']),
      reportHash: REPORT,
      baseTree: BASE,
      from: VALID_MARK.from,
      mutateSample: VALID_MARK.mutateSample,
      changed: JSON.parse(code(row['package changes'])),
      strykerVersion: JSON.parse(code(row['installed version'])),
    });
    assert.equal(got, JSON.parse(code(row['expected'])));
  });
}
