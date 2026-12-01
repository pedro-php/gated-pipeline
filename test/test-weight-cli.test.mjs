// Fix test-weight-reduce — the CLI of `test-weight.mjs`: `check` (AC-8, rows
// over a throwaway git repo whose base branch is `development`), `measure`
// (AC-10), and the pilot of this very repository (AC-9, Sem tabela: `check`
// against development, the registry entries of F and S, and every mutants file
// left in F ∪ S listed as não juntável in the report).
// Run: node --test .claude/hooks/test-weight-cli.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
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
  "import { conta } from './test-utils/harness'",
  "it('soma', () => { expect(conta.segredo).toBe(1) })",
  "it('lista', () => { expect([1]).toHaveLength(1) })",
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
  put(root, ENTRY.harness, 'export const conta = { segredo: 1 }\n');
  put(root, 'src/mod/A.test.tsx', BASE_TEST);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'feature/x']);
  return root;
}

// ------------------------------------------------------------------- AC-8

// The fixture and argv a row's `situação` describes.
function situation(root, s) {
  const args = ['check', '--root', root];
  if (/árvore igual à base/.test(s)) return args;
  if (/teste removido de um arquivo registrado/.test(s)) {
    put(root, 'src/mod/A.test.tsx', BASE_TEST.split('\n').filter((l) => !l.includes("'soma'")).join('\n'));
    return args;
  }
  if (/arquivo registrado novo, só na árvore/.test(s)) {
    put(root, 'src/mod/A.novo.test.tsx', "import { conta } from './test-utils/harness'\nit('novo', () => { expect(conta).toBeTruthy() })\n");
    return args;
  }
  if (/sem valor/.test(s)) return [...args, /(--\w+)/.exec(s)[1]];
  if (/^--/.test(s)) return [...args, ...s.split(/\s+/)];
  if (/argumento desconhecido/.test(s)) return [...args, /(--\w+)/.exec(s)[1]];
  assert.fail(`AC-8: no fixture for the situação ${s}`);
}

for (const row of specRows('test-weight-reduce', 'AC-8')) {
  const code = Number(row['esperado: saída']);
  const want = row['esperado: texto'];
  test(`AC-8.${row.ex}: check with ${row['situação']} exits ${code}${want === '(nada)' ? ', prints nothing' : `, prints ${want}`}`, () => {
    const root = repo();
    const r = tool(root, situation(root, row['situação']));
    assert.equal(r.status, code, r.out);
    if (want === '(nada)') assert.equal(r.out.trim(), '', 'no output');
    else assert.ok(r.out.includes(want), `output has ${want}: ${r.out}`);
    // Never the body of a test: the base bodies' own words stay out of the output.
    assert.ok(!r.out.includes('segredo'), `no test body in the output: ${r.out}`);
  });
}

// ------------------------------------------------------------------ AC-10

test('AC-10: measure prints, per registry entry, the base and tree weights {files, lines, preamble, tests, mutantFiles}', () => {
  const root = repo();
  // The tree adds a mutants file of one test (2 lines, 1 of preamble).
  put(root, 'src/mod/A.mutants.test.tsx', "import { conta } from './test-utils/harness'\nit('mata', () => { expect(conta).toBeTruthy() })\n");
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

// ------------------------------------------------------------------- AC-9

// `*` matches inside one path segment, never across `/`.
const globRe = (glob) => new RegExp(`^${glob.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
const F_HARNESS = 'frontend/src/usuario/test-utils/homepage-harness.tsx';
const S_HARNESS = 'server/src/chat/test-utils/conversation-harness.ts';
const REPORT = 'docs/reports/2026-10-14-peso-dos-testes.md';

test('AC-9: in this repository, check exits 0 against development; F and S are registered with their harnesses (S strict); every mutants file left in F ∪ S is listed não juntável in the report', () => {
  const r = tool(REPO, ['check', '--root', REPO, '--base', 'development']);
  assert.equal(r.status, 0, `test-weight.mjs check against development: ${r.out}`);

  const regPath = join(REPO, '.claude', 'test-harness.json');
  assert.ok(existsSync(regPath), '.claude/test-harness.json exists');
  const registry = JSON.parse(readFileSync(regPath, 'utf8'));
  assert.ok(Array.isArray(registry), 'the registry is a list of entries');
  const f = registry.find((e) => e.harness === F_HARNESS);
  const s = registry.find((e) => e.harness === S_HARNESS);
  assert.ok(f, `F is registered with ${F_HARNESS}`);
  assert.ok(s, `S is registered with ${S_HARNESS}`);
  assert.equal(s.strict, true, 'S is strict');

  const tracked = git(REPO, ['ls-files']).split('\n').filter(Boolean);
  const pilot = tracked.filter((p) => globRe(f.files).test(p) || globRe(s.files).test(p));
  assert.ok(pilot.length > 0, 'the F and S globs match tracked test files');
  const leftover = pilot.filter((p) => /\.mutante?s\./i.test(basename(p)));
  assert.ok(existsSync(join(REPO, REPORT)), `${REPORT} exists`);
  const lines = readFileSync(join(REPO, REPORT), 'utf8').split('\n');
  for (const p of leftover) {
    assert.ok(
      lines.some((l) => (l.includes(p) || l.includes(basename(p))) && l.includes('não juntável — ')),
      `${p} is listed as não juntável — <motivo> in ${REPORT}`,
    );
  }
});
