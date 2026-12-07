// Fix gateway-go-worktree-precondition AC-8 — the registry declares
// `worktreeLocal` on every entry, and worktree-env.mjs names no app, package
// or submodule (R-1 of the registry).
// Run: node --test .claude/hooks/worktree-env-registry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPackages } from './packages.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');

const span = (s) => /`([^`]*)`/.exec(String(s))?.[1] ?? String(s).trim();
// The expected cell is a JS literal (`null` or an object with bare keys).
const literal = (cell) => new Function(`return (${span(cell)});`)();

const { entries } = loadPackages(REPO);

// Row d (a package discovered from `packages/`) checks the source repository's
// own packages, not the engine, so it is left out.
for (const row of specRows('gateway-go-worktree-precondition', 'AC-8').filter((r) => r.ex !== 'd')) {
  test(`AC-8.${row.ex}: worktreeLocal of ${row['input']}`, () => {
    const entry = entries.find((e) => e.id === span(row['input']));
    assert.ok(entry, `registry has an entry for ${row['input']}`);
    assert.deepEqual(entry.worktreeLocal, literal(row['expected: worktreeLocal']));
  });
}

test('AC-8: every registry entry declares worktreeLocal (object or null)', () => {
  for (const e of entries) {
    assert.ok('worktreeLocal' in e, `${e.id} declares worktreeLocal`);
  }
});

test('AC-8: worktree-env.mjs names no app, package nor submodule', () => {
  const file = join(HOOKS, 'worktree-env.mjs');
  assert.equal(existsSync(file), true, 'worktree-env.mjs exists');
  const c = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  const apps = entries.map((e) => e.id).filter((id) => !id.startsWith('packages/'));
  assert.ok(apps.length >= 3, 'the registry declares the apps');
  const mods = existsSync(join(REPO, '.gitmodules'))
    ? [...readFileSync(join(REPO, '.gitmodules'), 'utf8').matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1])
    : [];
  const names = [...apps, ...mods];
  const forms = (a) => [`${a}/`, `${a}\\/`, `${a}|`, `|${a}`, `"${a}"`, `'${a}'`, `\`${a}\``];
  const offenders = names.filter((a) => forms(a).some((t) => c.includes(t)));
  if (/packages\/[A-Za-z]/.test(c)) offenders.push('packages/<name> path');
  assert.deepEqual(offenders, []);
});
