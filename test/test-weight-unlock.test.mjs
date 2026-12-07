// Hotfix conhecimento-pendentes (pending knowledge) — `test-weight.mjs check` and the test-owner.
// A pilot test file the test-owner edited during the item (recorded in
// `.claude/state/unlock-history.jsonl`, shown on the summary page) is a
// justified change, not a refactor that lost what it pins: `check` must not
// report it. Any other changed pilot file still is.
// Run: node --test .claude/hooks/test-weight-unlock.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = join(dirname(fileURLToPath(import.meta.url)), 'test-weight.mjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}
function check(root) {
  const r = spawnSync('node', [TOOL, 'check', '--root', root], { cwd: root, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const ENTRY = { files: 'src/mod/*.spec.ts', harness: 'src/mod/test-utils/harness.ts', forbid: [], strict: true };
const spec = (count) => `import { total } from './test-utils/harness'\nit('counts the perms', () => { expect(total()).toBe(${count}) })\n`;

// `development` holds two pilot files; the branch changes the body of both.
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'tw-unlock-'));
  temps.push(root);
  git(root, ['init', '-q', '-b', 'development']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'user.name', 't']);
  put(root, '.gitignore', '.claude/state/\n');
  put(root, '.claude/test-harness.json', JSON.stringify([ENTRY], null, 2));
  put(root, ENTRY.harness, 'export const total = () => 97\n');
  put(root, 'src/mod/a.spec.ts', spec(97));
  put(root, 'src/mod/b.spec.ts', spec(97).replace('counts the perms', 'counts the active ones'));
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'feature/x']);
  put(root, 'src/mod/a.spec.ts', spec(98));
  return root;
}

function unlocked(root, files) {
  put(root, '.claude/state/unlock-history.jsonl', files.map((file) => JSON.stringify({ file, reason: 'new perm' })).join('\n') + '\n');
}

test('without a test-owner record, a changed pilot body is reported', () => {
  const root = repo();
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /body changed: /);
});

test('a pilot file the test-owner edited (unlock-history.jsonl) is not reported', () => {
  const root = repo();
  unlocked(root, ['src/mod/a.spec.ts']);
  const r = check(root);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.out.trim(), '');
});

test('the record excuses only its own file: another changed pilot file is still reported', () => {
  const root = repo();
  put(root, 'src/mod/b.spec.ts', spec(98).replace('counts the perms', 'counts the active ones'));
  unlocked(root, ['src/mod/a.spec.ts']);
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /body changed: .*counts the active ones/);
  assert.doesNotMatch(r.out, /counts the perms/);
});

test('a broken line in the record excuses nothing', () => {
  const root = repo();
  put(root, '.claude/state/unlock-history.jsonl', '{"file":\n');
  const r = check(root);
  assert.equal(r.status, 1, r.out);
});
