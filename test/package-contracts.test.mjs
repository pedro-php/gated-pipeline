// Fix hooks-package-contracts — the packages/contracts skeleton. Only its git
// ignores are checked here (AC-22): the package's source is not ignored. The
// other rows (package.json and lockfile, scripts, dual build, loading, Stryker
// and Jest config) checked the source repository's own package.
// Run: node --test .claude/hooks/package-contracts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// ------------------------------------------------------------------- AC-22

// Rows that read the source repository's own package files are not run here.
const KEPT = new Set(['q']);
const AC22 = specRows('hooks-package-contracts', 'AC-22').filter((r) => KEPT.has(r.ex));
for (const row of AC22) {
  test(`AC-22.${row.ex}: ${row.property} → ${row['expected']}`, () => {
    const [first] = spans(row.property);
    assert.match(row.property, /^`git check-ignore /);
    const path = first.replace(/^git check-ignore /, '');
    const r = spawnSync('git', ['check-ignore', '-q', path], { cwd: REPO, encoding: 'utf8' });
    assert.ok(r.status === 0 || r.status === 1, `git check-ignore ${path} answers`);
    assert.equal(r.status === 0 ? 'ignored' : 'not ignored', row['expected']);
  });
}
