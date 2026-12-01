// Shared helpers of the gate-followups-*.test.mjs files (fix gate-followups).
// It holds no test of its own; it is named *.test.mjs so it sits under the
// test lock with the files that use it.
//
// The windows of Defeito 4 are built the way a real run builds them: an item
// walked by `wf.mjs` (photographs taken by `round start`), `development`
// advanced by a commit of its own and merged into the item branch in the
// middle of the run. Every child runs with HEAVY_SLOT_DIR pointing at a
// throwaway queue and the fake Stryker of mutate-incremental-kit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mutationRepo, walkTo, write, read, git, commitAll, FIXTURE_WAIVER } from './test-kit.mjs';
import { FAKE, wfRun, gateMutate, childRun, state, patchState, temps, cleanup, linesOf } from './mutate-incremental-kit.test.mjs';

export { write, read, git, commitAll, state, patchState, temps, cleanup, linesOf, childRun, gateMutate };

export const BRANCH = 'feature/x';

// Every code span of a cell, in order; the first one; a cell that is one span.
export const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
export const code = (cell) => spans(cell)[0] ?? String(cell).trim();
export function onlyCode(cell) {
  const m = /^`([\s\S]*)`$/.exec(String(cell).trim());
  assert.ok(m, `cell is one code span: ${cell}`);
  return m[1];
}

// The fake Stryker reports every line it is handed as killed: the premutate
// of a fixture never stops on a survivor.
const KILL_ALL = { server: { default: 'Killed' }, frontend: { default: 'Killed' }, socket: { default: 'Killed' } };
export const w = (root, args, env = {}) => wfRun(root, args, { spec: KILL_ALL, env });
export const mutate = (root, args, env = {}) => gateMutate(root, args, { spec: KILL_ALL, env });
export const diffCli = (root, args) => childRun(root, 'gate-diff.mjs', args, { spec: KILL_ALL });
export const factsCli = (root) => childRun(root, 'summary-facts.mjs', [], { spec: KILL_ALL });

export function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// A test file with three assertions in one case, and a second case — the
// shape every Defeito 4 window edits. Lines: 2 = expect(1), 3 = expect(2).
export const SPEC_BASE = [
  "it('a', () => {",
  '  expect(1).toBe(1);',
  '  expect(2).toBe(2);',
  '  expect(3).toBe(3);',
  '});',
  '',
  "it('b', () => {",
  '  expect(4).toBe(4);',
  '});',
  '',
].join('\n');
// What the item adds to a test it owns (appended at the end).
export const OWN_CASE = "\nit('proprio', () => {\n  expect(9).toBe(9);\n});\n";

// Removes the (first) line that holds `needle`.
export function dropLine(root, rel, needle) {
  const text = read(root, rel);
  assert.ok(text !== null, `fixture: ${rel} exists`);
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.includes(needle));
  assert.ok(i !== -1, `fixture: ${rel} has a line with ${needle}`);
  lines.splice(i, 1);
  write(root, rel, lines.join('\n'));
}

// A source file of `n` plain lines (no risk axis); line k = `export const vk = k;`.
export const sourceBody = (n = 12) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';
// Rewrites lines a..b of a source file.
export function rewriteLines(root, rel, a, b = a, tag = 'w') {
  const lines = read(root, rel).split('\n');
  for (let n = a; n <= b; n++) lines[n - 1] = `export const ${tag}${n} = ${n} * 2;`;
  write(root, rel, lines.join('\n'));
}

// An item at `implementation` whose `development` holds `files`.
export function newItem(files = {}) {
  const root = mutationRepo({ 'fake-stryker.mjs': FAKE, 'server/src/i/item.ts': 'export const item = 0;\n', ...files });
  temps.push(root);
  const doc = walkTo(root, 'implementation');
  return { root, doc };
}

// `implementation` → `validation`, the way a fixer gets there.
export function toValidation(root) {
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  const pre = w(root, ['round', 'premutate']);
  assert.ok(pre.status === 0 || pre.status === 1, `premutate: ${pre.stderr}${pre.stdout}`);
  return ok(w(root, pre.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation']), 'stage validation');
}

// Premutate of the current tree, then `round start`; returns the result unchecked.
export function roundStart(root) {
  const pre = w(root, ['round', 'premutate']);
  assert.ok(pre.status === 0 || pre.status === 1, `premutate: ${pre.stderr}${pre.stdout}`);
  return w(root, pre.status === 1 ? ['round', 'start', '--survivors', FIXTURE_WAIVER] : ['round', 'start']);
}
export const openRound = (root) => ok(roundStart(root), 'round start');

// `git merge-base HEAD development`, or null.
export function mergeBase(root) {
  const r = spawnSync('git', ['merge-base', 'HEAD', 'development'], { cwd: root, encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

// `development` moves by one commit made by `apply(root)`; the item's work is
// committed first (the tree it photographs does not change).
export function advanceDev(root, apply) {
  commitAll(root, 'item');
  git(root, ['checkout', '-q', 'development']);
  apply(root);
  commitAll(root, 'development anda');
  git(root, ['checkout', '-q', BRANCH]);
}

// Merges `development` into the item branch. A conflict is handed to
// `resolve(root)`, which leaves the tree as the merge must record it.
export function mergeDev(root, resolve = null) {
  const r = spawnSync('git', ['merge', '-q', '--no-edit', 'development'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) {
    assert.ok(resolve, `fixture: merge of development conflicted: ${r.stdout}${r.stderr}`);
    resolve(root);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '--no-edit']);
  }
  return mergeBase(root);
}

// The `viaMerge` paths of a gate-diff result (a list of paths, or of hits).
export const viaMergePaths = (json) => (Array.isArray(json?.viaMerge) ? json.viaMerge.map((v) => (typeof v === 'string' ? v : v?.path)) : []);
