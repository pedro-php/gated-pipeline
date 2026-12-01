// Fix test-weight-reduce — gate round fixes: the harness check of
// gate-mechanic sees untracked test files (AC-7), a `describe.skipIf(c)` /
// `describe.runIf(c)` keeps its condition in the key (AC-4), and the compared
// context covers `vi.hoisted(…)`, the top-level setup statements and the
// literal fixtures declared inside a `describe` (AC-4).
// Run: node --test .claude/hooks/test-weight-fixes.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { comparePilot } from './test-weight.mjs';
import { conventionGreps } from './gate-mechanic.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------------- AC-7

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

const ENTRY = { files: 'frontend/src/m/Page*.test.tsx', harness: 'frontend/src/m/test-utils/harness.tsx', forbid: [], strict: false };

// A repo on `development` with one registered module whose committed test
// imports the harness, then a feature branch with nothing committed yet.
function harnessRoot() {
  const root = mkdtempSync(join(tmpdir(), 'tw-fix-'));
  temps.push(root);
  git(root, ['init', '-q', '-b', 'development']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'user.name', 't']);
  put(root, '.claude/test-harness.json', JSON.stringify([ENTRY], null, 2));
  put(root, ENTRY.harness, 'export const h = 1\n');
  put(root, 'frontend/src/m/Page.test.tsx', "import { h } from './test-utils/harness'\nit('ok', () => { expect(h).toBe(1) })\n");
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'feature/x']);
  return root;
}

test('AC-7: a new test file not yet added to git, without its harness, is `sem harness`', () => {
  const root = harnessRoot();
  const path = 'frontend/src/m/Page.new.test.tsx';
  const line = "it('b', () => {})";
  put(root, path, `${line}\n`);
  const greps = conventionGreps({ root, files: [], doc: '', tests: [], added: [{ file: path, line: 1, text: line }] });
  assert.deepEqual(greps.harness, [`sem harness: ${path}`]);
});

test('AC-7: an untracked test file git ignores is not checked', () => {
  const root = harnessRoot();
  put(root, '.gitignore', 'frontend/src/m/Page.ignored.test.tsx\n');
  put(root, 'frontend/src/m/Page.ignored.test.tsx', "it('b', () => {})\n");
  const greps = conventionGreps({ root, files: [], doc: '', tests: [], added: [] });
  assert.deepEqual(greps.harness, []);
});

// ------------------------------------------------------------------- AC-4

const one = (before, after) => comparePilot({ 'A.test.tsx': before }, { 'A.test.tsx': after });

test('AC-4: describe.skipIf(c) keeps its condition — a changed condition is reported', () => {
  const t = (c) => `describe.skipIf(${c})('x', () => {it('a', () => {})})`;
  assert.deepEqual(one(t('false'), t('false')), []);
  assert.deepEqual(one(t('false'), t('true')), ["perdido: describe.skipIf(false)>it:'a'"]);
});

test('AC-4: describe.runIf(c) keeps its condition — a changed condition is reported', () => {
  const t = (c) => `describe.runIf(${c})('x', () => {it('a', () => {})})`;
  assert.deepEqual(one(t('true'), t('true')), []);
  assert.deepEqual(one(t('true'), t('false')), ["perdido: describe.runIf(true)>it:'a'"]);
});

test('AC-4: a changed vi.hoisted(…) initializer is a context change', () => {
  const t = (v) =>
    `const m = vi.hoisted(()=>({perm:[${v}]}))\nvi.mock('./s', () => ({ get: () => m.perm }))\nit('a', () => {})`;
  assert.deepEqual(one(t("'a'"), t("'a'")), []);
  assert.deepEqual(one(t("'a'"), t("'b'")), ["contexto mudou: it:'a'"]);
});

test('AC-4: removing a top-level vi.useFakeTimers() is a context change', () => {
  const head = "import { it, vi } from 'vitest'\n";
  assert.deepEqual(one(`${head}vi.useFakeTimers();\nit('a', () => {})`, `${head}it('a', () => {})`), ["contexto mudou: it:'a'"]);
});

test('AC-4: a changed top-level assignment (process.env) is a context change, ASI style', () => {
  const t = (v) => `import { it } from 'vitest'\nprocess.env.X = '${v}'\nit('a', () => {})`;
  assert.deepEqual(one(t('1'), t('1')), []);
  assert.deepEqual(one(t('1'), t('2')), ["contexto mudou: it:'a'"]);
  assert.deepEqual(one(t('1'), "import { it } from 'vitest'\nit('a', () => {})"), ["contexto mudou: it:'a'"]);
});

test('AC-4: a literal const declared inside the describe callback is a fixture', () => {
  const t = (v) => `describe('x', () => {const perms = [${v}]; it('a', () => { expect(perms).toBeTruthy() })})`;
  assert.deepEqual(one(t("'a'"), t("'a'")), []);
  assert.deepEqual(one(t("'a'"), t("'b'")), ["contexto mudou: it:'a'"]);
});

test('AC-4: the innermost describe literal wins over a file literal of the same name', () => {
  const t = (v) => `const perms = ['top']\ndescribe('x', () => {\n  const perms = [${v}]\n  it('a', () => { expect(perms).toBeTruthy() })\n})`;
  assert.deepEqual(one(t("'a'"), t("'b'")), ["contexto mudou: it:'a'"]);
});

test('AC-4: moving an identical describe literal to the top of the file is no problem', () => {
  const inside = "describe('x', () => {\n  const perms = ['a']\n  it('a', () => { expect(perms).toBeTruthy() })\n})";
  const top = "const perms = ['a']\ndescribe('x', () => {\n  it('a', () => { expect(perms).toBeTruthy() })\n})";
  assert.deepEqual(one(inside, top), []);
});

test('AC-4: a type alias ending in `>` on the line before vi.hoisted is not part of the setup', () => {
  const t = (v) => `type A = Record<string, ${v}>\nconst h = vi.hoisted(() => ({ n: 1 }))\nit('a', () => {})`;
  assert.deepEqual(one(t('number'), t('string')), []);
});

test('AC-4: an arrow helper whose body starts on the next line is no setup statement', () => {
  const t = (fn) => `import { it, vi } from 'vitest'\nconst batch = () =>\n  vi.mocked(api.${fn})\nit('a', () => { batch() })`;
  assert.deepEqual(one(t('getA'), t('getB')), []);
});

test('AC-4: a top-level hook, vi.mock or test loop is no setup statement', () => {
  const t = (v) =>
    `vi.mock('./s')\nafterEach(() => {})\nfor (const n of [1]) {\n  it('loop', () => { expect(n).toBe(${v}) })\n}\nit('a', () => {})`;
  assert.deepEqual(one(t('1'), t('2')), ["corpo mudou: it:'loop'"]);
});
