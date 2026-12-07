// Fix test-weight-reduce — the CLI of `test-weight.mjs`: `check` (AC-8, rows
// over a throwaway git repo whose base branch is `development`) and `measure`
// (AC-10).
// Run: node --test .claude/hooks/test-weight-cli.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const TOOL = join(HOOKS, 'test-weight.mjs');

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
function tool(root, args) {
  const r = spawnSync('node', [TOOL, ...args], { cwd: root, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

// A registered module: one glob, its harness, one base test file.
const ENTRY = { files: 'src/mod/A*.test.tsx', harness: 'src/mod/test-utils/harness.tsx', forbid: ['importOriginal<typeof import'], strict: false };
const BASE_TEST = [
  "import { account } from './test-utils/harness'",
  "it('sums', () => { expect(account.secret).toBe(1) })",
  "it('lists', () => { expect([1]).toHaveLength(1) })",
  '',
].join('\n');

// A git repo whose `development` holds the registry, the harness and the base
// test file; the work happens on a feature branch.
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'tw-cli-'));
  temps.push(root);
  git(root, ['init', '-q', '-b', 'development']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'user.name', 't']);
  put(root, '.claude/test-harness.json', JSON.stringify([ENTRY], null, 2));
  put(root, ENTRY.harness, 'export const account = { secret: 1 }\n');
  put(root, 'src/mod/A.test.tsx', BASE_TEST);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'feature/x']);
  return root;
}

// ------------------------------------------------------------------- AC-8

// The fixture and argv a row's `situation` describes.
function situation(root, s) {
  const args = ['check', '--root', root];
  if (/tree equal to the base/.test(s)) return args;
  if (/a test removed from a registered file/.test(s)) {
    put(root, 'src/mod/A.test.tsx', BASE_TEST.split('\n').filter((l) => !l.includes("'sums'")).join('\n'));
    return args;
  }
  if (/new registered file, only in the tree/.test(s)) {
    put(root, 'src/mod/A.new.test.tsx', "import { account } from './test-utils/harness'\nit('new', () => { expect(account).toBeTruthy() })\n");
    return args;
  }
  if (/without a value/.test(s)) return [...args, /(--\w+)/.exec(s)[1]];
  if (/^--/.test(s)) return [...args, ...s.split(/\s+/)];
  if (/unknown argument/.test(s)) return [...args, /(--\w+)/.exec(s)[1]];
  assert.fail(`AC-8: no fixture for the situation ${s}`);
}

for (const row of specRows('test-weight-reduce', 'AC-8')) {
  const code = Number(row['expected: output']);
  const want = row['expected: text'];
  test(`AC-8.${row.ex}: check with ${row['situation']} exits ${code}${want === '(nothing)' ? ', prints nothing' : `, prints ${want}`}`, () => {
    const root = repo();
    const r = tool(root, situation(root, row['situation']));
    assert.equal(r.status, code, r.out);
    if (want === '(nothing)') assert.equal(r.out.trim(), '', 'no output');
    else assert.ok(r.out.includes(want), `output has ${want}: ${r.out}`);
    // Never the body of a test: the base bodies' own words stay out of the output.
    assert.ok(!r.out.includes('secret'), `no test body in the output: ${r.out}`);
  });
}

// ------------------------------------------------------------------ AC-10

test('AC-10: measure prints, per registry entry, the base and tree weights {files, lines, preamble, tests, mutantFiles}', () => {
  const root = repo();
  // The tree adds a mutants file of one test (2 lines, 1 of preamble).
  put(root, 'src/mod/A.mutants.test.tsx', "import { account } from './test-utils/harness'\nit('kills', () => { expect(account).toBeTruthy() })\n");
  const r = tool(root, ['measure', '--root', root]);
  assert.equal(r.status, 0, r.out);
  let json;
  assert.doesNotThrow(() => {
    json = JSON.parse(r.stdout);
  }, `measure prints JSON: ${r.stdout}`);
  assert.deepEqual(Object.keys(json), [ENTRY.files]);
  // Base: A.test.tsx — 3 lines, 1 of preamble, 2 tests.
  assert.deepEqual(json[ENTRY.files].base, { files: 1, lines: 3, preamble: 1, tests: 2, mutantFiles: 0 });
  assert.deepEqual(json[ENTRY.files].tree, { files: 2, lines: 5, preamble: 2, tests: 3, mutantFiles: 1 });
});
