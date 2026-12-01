// Fix: summary-facts-evidencia-go-each-submodulo — evidence the collector was
// blind to: Go tests inside a submodule, Prettier-split `.each` titles, and ACs
// only the gate can prove (`**Prova:** portão (suíte inteira)`).
// Run: node --test .claude/hooks/summary-facts-evidencia.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTest, decide } from './summary-facts.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const FILE_OK = ['-c', 'protocol.file.allow=always'];
const CRED_URL = 'https://user:tok@example.invalid/fork.git';

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const git = (cwd, ...args) => sh(cwd, 'git', [...FILE_OK, ...args]);

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
function commitAll(root, msg = 'c') {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', msg);
}
function identity(dir) {
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
}

// Same shape as summary-facts.test.mjs: a temp repo on `development`, the item on `work`.
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'wt-facts-ev-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  git(root, 'init', '-q', '-b', 'development');
  identity(root);
  writeFileSync(join(root, 'README.md'), 'base\n');
  commitAll(root, 'base');
  git(root, 'checkout', '-qb', 'work');
  return root;
}

// A separate repo that plays the fork (e.g. gateway-go).
function makeSource(files) {
  const dir = mkdtempSync(join(tmpdir(), 'wt-facts-src-'));
  git(dir, 'init', '-q', '-b', 'main');
  identity(dir);
  for (const [p, t] of Object.entries(files)) put(dir, p, t);
  commitAll(dir, 'src');
  return dir;
}

// Adds `src` as submodule `path` on `development` (so it is the BASE), with a
// credentialed URL in .gitmodules, and restarts `work` there.
function submoduleInBase(root, src, path) {
  git(root, 'checkout', '-q', 'development');
  git(root, 'submodule', 'add', '-q', src, path);
  git(root, 'config', '-f', '.gitmodules', `submodule.${path}.url`, CRED_URL);
  commitAll(root, `sub ${path}`);
  git(root, 'checkout', '-q', '-B', 'work');
  identity(join(root, path));
}

// Commits `files` (and removals) inside the submodule clone, then records the
// new gitlink in the parent. Returns the new submodule commit.
function bumpSubmodule(root, path, files, remove = []) {
  const sub = join(root, path);
  for (const p of remove) git(sub, 'rm', '-q', p);
  for (const [p, t] of Object.entries(files)) put(sub, p, t);
  commitAll(sub, 'bump');
  git(root, 'add', path);
  git(root, 'commit', '-qm', `bump ${path}`);
  return git(sub, 'rev-parse', 'HEAD').trim();
}

function facts(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function itemWithDoc(root, doc) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'fix', 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  const state = JSON.parse(r.stdout);
  put(root, state.artifacts.doc, doc);
  return state;
}

function acLines(n) {
  return Array.from({ length: n }, (_, i) => `- [ ] **AC-${i + 1}** — critério ${i + 1}`).join('\n');
}
function makeDoc(acs, validation = '- Escopo: specific · **Nível do gate: reduced** — hook\n- Resultado: PASS') {
  return `# Fix: item x

## Especificações
${acs}

## Validação
${validation}

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline
`;
}

const paths = (f) => f.diff.files.map((x) => x.path);
const pick = (e) => (e ? { path: e.path, added: e.added, removed: e.removed } : e);
const fileOf = (f, p) => f.diff.files.find((x) => x.path === p);
const evidence = (f) => Object.fromEntries((f.acEvidence ?? []).map((a) => [a.id, a]));
const lineOf = (lines, s) => lines.indexOf(s) + 1;

// ------------------------------------------------------------ AC-1 .. AC-4

test('AC-1: a changed submodule commit expands into its own files, read from the new commit, never from disk', () => {
  const root = makeRepo();
  const src = makeSource({
    'pkg/q.go': 'package q\n\nconst A = 1\n',
    'web/a.spec.ts': "it('outra', () => {});\n",
  });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(3)));
  const goTest = ['package q', '', 'import "testing"', '', '// AC-1 lê a fila', 'func TestQueue(t *testing.T) {}', ''];
  bumpSubmodule(root, 'forkmod', {
    'pkg/q.go': 'package q\n\nconst A = 2\nconst B = 3\n',
    'pkg/q_test.go': goTest.join('\n'),
    'web/a.spec.ts': "it('AC-2 da web', () => {});\n",
    'img.bin': Buffer.from([0, 1, 2, 0, 255]),
  });
  // The submodule's working tree drifts after the commit: none of it may count.
  put(root, 'forkmod/pkg/q.go', 'package q\n\nconst A = 9\nconst B = 9\nconst C = 9\nconst D = 9\n');
  put(root, 'forkmod/pkg/q_test.go', 'package q\n');
  put(root, 'forkmod/web/a.spec.ts', "it('sumiu', () => {});\n");
  put(root, 'forkmod/web/disk.spec.ts', "it('AC-3 só no disco', () => {});\n");

  const f = facts(root);
  const p = paths(f);
  assert.deepEqual(pick(fileOf(f, 'forkmod/pkg/q.go')), { path: 'forkmod/pkg/q.go', added: 2, removed: 1 }, JSON.stringify(p));
  assert.deepEqual(pick(fileOf(f, 'forkmod/pkg/q_test.go')), {
    path: 'forkmod/pkg/q_test.go',
    added: goTest.length - 1,
    removed: 0,
  });
  assert.deepEqual(pick(fileOf(f, 'forkmod/web/a.spec.ts')), { path: 'forkmod/web/a.spec.ts', added: 1, removed: 1 });
  const bin = fileOf(f, 'forkmod/img.bin');
  assert.deepEqual(
    bin && { added: bin.added, removed: bin.removed, binary: bin.binary },
    { added: null, removed: null, binary: true },
    'a binary file in the submodule is reported like one in the parent'
  );
  assert.ok(!p.includes('forkmod'), 'the gitlink line gives way to the expanded files');
  assert.ok(!p.includes('forkmod/web/disk.spec.ts'), 'an untracked file in the submodule working tree does not enter');

  const by = evidence(f);
  assert.deepEqual(by['AC-1']?.tests, [{ file: 'forkmod/pkg/q_test.go', line: 5, name: 'TestQueue' }]);
  assert.deepEqual(by['AC-2']?.tests, [{ file: 'forkmod/web/a.spec.ts', line: 1, name: 'AC-2 da web' }]);
  assert.deepEqual(by['AC-3']?.tests, [], 'text on disk only is not evidence');
});

test('AC-1: a submodule working tree marked -dirty still diffs the two gitlink commits', () => {
  const root = makeRepo();
  const src = makeSource({ 'pkg/q.go': 'package q\n' });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(1)));
  bumpSubmodule(root, 'forkmod', { 'pkg/r.go': 'package q\n\nvar R = 1\n' });
  put(root, 'forkmod/pkg/q.go', 'package q\n\nvar dirty = 1\n'); // tracked edit -> `-dirty`
  const f = facts(root);
  assert.deepEqual(pick(fileOf(f, 'forkmod/pkg/r.go')), { path: 'forkmod/pkg/r.go', added: 3, removed: 0 }, JSON.stringify(paths(f)));
  assert.equal(fileOf(f, 'forkmod/pkg/q.go'), undefined, 'the dirty edit is not part of old..new');
  assert.ok(!f.missing.some((m) => m.includes('forkmod')), JSON.stringify(f.missing));
});

test('AC-2: the submodule -U0 diff feeds deltas (new _test.go) and focusSkips (added test.only) with the prefix', () => {
  const root = makeRepo();
  const src = makeSource({ 'web/x.spec.ts': "test('a', () => {});\n", 'pkg/q.go': 'package q\n' });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(1)));
  bumpSubmodule(root, 'forkmod', {
    'web/x.spec.ts': "test('a', () => {});\ntest.only('b', () => {});\n",
    'pkg/new_test.go': 'package q\n\nimport "testing"\n\nfunc TestNew(t *testing.T) {}\n',
  });
  const f = facts(root);
  assert.equal(f.deltas?.testFilesAdded, 1, JSON.stringify(f.deltas));
  assert.ok(
    f.integrity.focusSkips.some((s) => s.file === 'forkmod/web/x.spec.ts' && s.line === 2 && s.kind === 'only'),
    JSON.stringify(f.integrity.focusSkips)
  );
});

test('AC-3: an uninitialized submodule (empty dir) is one gap by path, without its URL, and the gitlink stays', () => {
  const root = makeRepo();
  const src = makeSource({ 'pkg/q.go': 'package q\n' });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(1)));
  bumpSubmodule(root, 'forkmod', { 'pkg/q.go': 'package q\n\nvar X = 1\n' });
  git(root, 'submodule', 'deinit', '-q', '-f', 'forkmod'); // leaves an empty directory
  put(root, 'README.md', 'base\nparent change\n');
  put(root, 'pkg/parent.go', 'package parent\n'); // same relative path shape as the fork's files
  const f = facts(root);
  const p = paths(f);
  assert.equal(f.missing.filter((m) => m.includes('forkmod')).length, 1, JSON.stringify(f.missing));
  assert.ok(!f.missing.some((m) => /tok|example\.invalid|user:/.test(m)), 'the .gitmodules URL never reaches the page');
  assert.ok(p.includes('forkmod'), 'the gitlink line stays');
  assert.ok(!p.some((x) => x.startsWith('forkmod/')), `parent files are not prefixed: ${JSON.stringify(p)}`);
});

test('AC-3: a new gitlink commit absent from the submodule object store is one gap; nothing is expanded', () => {
  const root = makeRepo();
  const src = makeSource({ 'pkg/q.go': 'package q\n' });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(1)));
  // A commit that exists only in the source repo, never fetched into the clone.
  put(src, 'pkg/q.go', 'package q\n\nvar Y = 2\n');
  commitAll(src, 'unfetched');
  const unfetched = git(src, 'rev-parse', 'HEAD').trim();
  git(root, 'update-index', '--cacheinfo', `160000,${unfetched},forkmod`);
  git(root, 'commit', '-qm', 'point at unfetched');
  put(root, 'README.md', 'base\nparent change\n');
  const f = facts(root);
  const p = paths(f);
  assert.equal(f.missing.filter((m) => m.includes('forkmod')).length, 1, JSON.stringify(f.missing));
  assert.ok(!f.missing.some((m) => /tok|example\.invalid|user:/.test(m)), JSON.stringify(f.missing));
  assert.ok(p.includes('forkmod'));
  assert.ok(!p.some((x) => x.startsWith('forkmod/')), JSON.stringify(p));
});

test('AC-3: an old gitlink commit absent from the submodule object store is one gap too', () => {
  const root = makeRepo();
  const src = makeSource({ 'pkg/q.go': 'package q\n' });
  submoduleInBase(root, src, 'forkmod');
  // The BASE points at a commit the clone never saw.
  put(src, 'pkg/q.go', 'package q\n\nvar Old = 1\n');
  commitAll(src, 'unfetched-old');
  const unfetched = git(src, 'rev-parse', 'HEAD').trim();
  git(root, 'checkout', '-q', 'development');
  git(root, 'update-index', '--cacheinfo', `160000,${unfetched},forkmod`);
  git(root, 'commit', '-qm', 'base points at unfetched');
  git(root, 'checkout', '-q', '-B', 'work');
  itemWithDoc(root, makeDoc(acLines(1)));
  bumpSubmodule(root, 'forkmod', { 'pkg/z.go': 'package q\n' });
  const f = facts(root);
  const p = paths(f);
  assert.equal(f.missing.filter((m) => m.includes('forkmod')).length, 1, JSON.stringify(f.missing));
  assert.ok(p.includes('forkmod'));
  assert.ok(!p.some((x) => x.startsWith('forkmod/')), JSON.stringify(p));
});

test('AC-3: two submodules are handled one by one — the readable one expands, the unreadable one is a gap', () => {
  const root = makeRepo();
  const srcA = makeSource({ 'pkg/a.go': 'package a\n' });
  const srcB = makeSource({ 'pkg/b.go': 'package b\n' });
  submoduleInBase(root, srcA, 'fork-a');
  submoduleInBase(root, srcB, 'fork-b');
  itemWithDoc(root, makeDoc(acLines(1)));
  bumpSubmodule(root, 'fork-a', { 'pkg/a.go': 'package a\n\nvar A = 1\n' });
  put(srcB, 'pkg/b.go', 'package b\n\nvar B = 1\n');
  commitAll(srcB, 'unfetched');
  git(root, 'update-index', '--cacheinfo', `160000,${git(srcB, 'rev-parse', 'HEAD').trim()},fork-b`);
  git(root, 'commit', '-qm', 'point b at unfetched');
  const f = facts(root);
  const p = paths(f);
  assert.deepEqual(pick(fileOf(f, 'fork-a/pkg/a.go')), { path: 'fork-a/pkg/a.go', added: 2, removed: 0 }, JSON.stringify(p));
  assert.ok(!p.includes('fork-a'), 'readable submodule: gitlink line replaced');
  assert.ok(p.includes('fork-b'), 'unreadable submodule: gitlink line stays');
  assert.equal(f.missing.filter((m) => m.includes('fork-b')).length, 1, JSON.stringify(f.missing));
  assert.ok(!f.missing.some((m) => m.includes('fork-a')), JSON.stringify(f.missing));
});

test('AC-4: a submodule added by the item lists every file of its commit as added, with the prefix', () => {
  const root = makeRepo();
  const src = makeSource({
    'pkg/a.go': 'package a\n\nvar A = 1\n',
    'pkg/a_test.go': 'package a\n\nfunc TestA(t *testing.T) {}\n\n',
  });
  itemWithDoc(root, makeDoc(acLines(1)));
  git(root, 'submodule', 'add', '-q', src, 'newmod');
  commitAll(root, 'add newmod');
  const f = facts(root);
  assert.deepEqual(pick(fileOf(f, 'newmod/pkg/a.go')), { path: 'newmod/pkg/a.go', added: 3, removed: 0 }, JSON.stringify(paths(f)));
  assert.deepEqual(pick(fileOf(f, 'newmod/pkg/a_test.go')), { path: 'newmod/pkg/a_test.go', added: 4, removed: 0 });
  assert.ok(!f.missing.some((m) => m.includes('newmod')), JSON.stringify(f.missing));
});

test('AC-4: a submodule removed by the item keeps only its gitlink line and no gap', () => {
  const root = makeRepo();
  const src = makeSource({ 'pkg/a.go': 'package a\n' });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(1)));
  git(root, 'rm', '-q', '-f', 'forkmod');
  commitAll(root, 'remove forkmod');
  const f = facts(root);
  const p = paths(f);
  assert.ok(p.includes('forkmod'), JSON.stringify(p));
  assert.ok(!p.some((x) => x.startsWith('forkmod/')), JSON.stringify(p));
  assert.ok(!f.missing.some((m) => m.includes('forkmod')), JSON.stringify(f.missing));
});

test('AC-4: a submodule nested inside the changed submodule is not expanded — its gitlink appears prefixed, no gap', () => {
  const root = makeRepo();
  const src = makeSource({ 'pkg/a.go': 'package a\n' });
  const inner = makeSource({ 'deep/x.go': 'package deep\n' });
  submoduleInBase(root, src, 'forkmod');
  itemWithDoc(root, makeDoc(acLines(1)));
  const sub = join(root, 'forkmod');
  git(sub, 'submodule', 'add', '-q', inner, 'inner');
  put(sub, 'pkg/a.go', 'package a\n\nvar A = 1\n');
  commitAll(sub, 'nest');
  git(root, 'add', 'forkmod');
  git(root, 'commit', '-qm', 'bump with nested');
  const f = facts(root);
  const p = paths(f);
  assert.ok(p.includes('forkmod/inner'), JSON.stringify(p));
  assert.ok(p.includes('forkmod/pkg/a.go'), JSON.stringify(p));
  assert.ok(!p.some((x) => x.startsWith('forkmod/inner/')), JSON.stringify(p));
  assert.ok(!f.missing.some((m) => m.includes('forkmod')), JSON.stringify(f.missing));
});

// ------------------------------------------------------------------ AC-5

test('AC-5: isTest accepts *_test.go and refuses look-alikes', () => {
  assert.equal(isTest('foo_test.go'), true);
  assert.equal(isTest('a/b/foo_test.go'), true);
  for (const p of ['foo.go', 'test.go', '_test.go.bak', 'foo_test.gox']) assert.equal(isTest(p), false, p);
});

test('AC-5: a non-test .go file is source and enters the reading guide; its _test.go does not', () => {
  const root = makeRepo();
  itemWithDoc(root, makeDoc(acLines(1)));
  put(root, 'svc/cmd/main.go', 'package main\n\nfunc main() {}\n');
  put(root, 'svc/cmd/main_test.go', 'package main\n\nimport "testing"\n\nfunc TestMain2(t *testing.T) {}\n');
  const f = facts(root);
  const src = (f.diff.sourceFiles ?? []).map((x) => (typeof x === 'string' ? x : x.path));
  assert.ok(src.includes('svc/cmd/main.go'), JSON.stringify(src));
  assert.ok(!src.includes('svc/cmd/main_test.go'), JSON.stringify(src));
  const guide = f.readingGuide.map((h) => h.file);
  assert.ok(guide.includes('svc/cmd/main.go'), JSON.stringify(guide));
  assert.ok(!guide.includes('svc/cmd/main_test.go'), JSON.stringify(guide));
});

// ------------------------------------------------------------------ AC-6

const GO = [
  'package q',
  '',
  'import (',
  '\t"fmt"',
  '\t"testing"',
  ')',
  '',
  '// AC-1 — declara a fila com TTL',
  '',
  'func TestQueueArgs(t *testing.T) {',
  '\tt.Run("AC-2 quorum ativo", func(t *testing.T) {',
  '\t\tt.Errorf("AC-3 falhou: %v", 1)',
  '\t})',
  '\tt.Run(`AC-4 crase`, func(t *testing.T) {})',
  '\tt.Run(fmt.Sprintf("AC-5 %d", 1), func(t *testing.T) {})',
  '\tt.Fatalf("AC-5 fatal")',
  '\tx := 1 // AC-5 no fim da linha',
  '\t_ = x',
  '\tcases := []struct{ name string }{',
  '\t\t{name: "AC-6 linha de tabela"},',
  '\t}',
  '\t_ = cases',
  '}',
  '',
  '/* AC-7 bloco */',
  'func TestBlock(t *testing.T) {}',
  '',
  '/*',
  ' * AC-11 dentro do bloco',
  ' */',
  'func TestStar(t *testing.T) {}',
  '',
  '// AC-10 décimo',
  'func TestTen(t *testing.T) {}',
  '',
  'func TestSuite(t *testing.T) {',
  '\ts := suite{}',
  '\ts.Run("AC-12 suite", func() {})',
  '}',
  '',
  '// AC-8 longe',
  '//',
  '//',
  '//',
  '//',
  '//',
  'func TestFar(t *testing.T) {}',
  '',
  '// AC-9 receptor',
  'func (s *Suite) TestRecv(t *testing.T) {}',
  '',
  '// fim',
  '',
  '',
  '',
  '',
];

test('AC-6: Go comments and t.Run titles are evidence; Errorf/Fatalf, Sprintf titles and table names are not', () => {
  const root = makeRepo();
  itemWithDoc(root, makeDoc(acLines(12)));
  put(root, 'svc/q/q_test.go', GO.join('\n'));
  const f = facts(root);
  const by = evidence(f);
  const file = 'svc/q/q_test.go';
  const at = (s) => lineOf(GO, s);
  assert.deepEqual(by['AC-1']?.tests, [{ file, line: at('// AC-1 — declara a fila com TTL'), name: 'TestQueueArgs' }], 'comment + func within 5 lines; AC-1 never matches AC-10/11/12');
  assert.deepEqual(by['AC-2']?.tests, [{ file, line: at('\tt.Run("AC-2 quorum ativo", func(t *testing.T) {'), name: 'AC-2 quorum ativo' }]);
  assert.deepEqual(by['AC-4']?.tests, [{ file, line: at('\tt.Run(`AC-4 crase`, func(t *testing.T) {})'), name: 'AC-4 crase' }]);
  assert.deepEqual(by['AC-7']?.tests, [{ file, line: at('/* AC-7 bloco */'), name: 'TestBlock' }]);
  assert.deepEqual(by['AC-11']?.tests, [{ file, line: at(' * AC-11 dentro do bloco'), name: 'TestStar' }]);
  assert.deepEqual(by['AC-10']?.tests, [{ file, line: at('// AC-10 décimo'), name: 'TestTen' }]);
  assert.deepEqual(by['AC-12']?.tests, [{ file, line: at('\ts.Run("AC-12 suite", func() {})'), name: 'AC-12 suite' }]);
  assert.deepEqual(by['AC-8']?.tests, [{ file, line: at('// AC-8 longe'), name: null }], 'func on the 6th line below is out of the window');
  assert.deepEqual(by['AC-9']?.tests, [{ file, line: at('// AC-9 receptor'), name: null }], 'a method with a receiver is not a TestX');
  assert.equal(by['AC-1']?.verified, true);
  assert.deepEqual(by['AC-3']?.tests, [], 't.Errorf message is not evidence');
  assert.deepEqual(by['AC-5']?.tests, [], 'Sprintf title, Fatalf and trailing comment are not evidence');
  assert.deepEqual(by['AC-6']?.tests, [], 'a table name field is not evidence');
  assert.equal(by['AC-3']?.verified, false);
});

// ------------------------------------------------------------- AC-7 / AC-8

const EACH = [
  "describe('each', () => {",
  '  it.each([',
  '    [1, 2],',
  '  ])(',
  "    'AC-1 soma %i',",
  '    (a) => {},',
  '  );',
  '',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  test.concurrent.each([',
  '    [1],',
  '  ])(',
  '',
  '    "AC-2 concorrente %i"',
  '  , async () => {});',
  '',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  describe.skip.each([[1]])(   ',
  '    `AC-3 crase`,   ',
  '    () => {},',
  '  );',
  '',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  it.only.each([',
  '    [1],',
  '    [2],',
  '    [3],',
  '    [4],',
  '  ])(',
  "    'AC-4 seis acima',",
  '    () => {},',
  '  );',
  '',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  it.each([',
  '    [1],',
  '    [2],',
  '    [3],',
  '    [4],',
  '    [5],',
  '  ])(',
  "    'AC-5 sete acima',",
  '    () => {},',
  '  );',
  '',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  test.each([',
  '    [g(1), 1],',
  '    [g(2), 2],',
  '    [g(3), 3],',
  '    [g(4), 4],',
  '    [g(5), 5],',
  '    [g(6), 6],',
  '    [g(7), 7],',
  '    [g(8), 8],',
  '    [g(9), 9],',
  '    [g(10), 10],',
  '    [g(11), 11],',
  '    [g(12), 12],',
  '  ])(',
  "    'AC-7 doze linhas',",
  '    () => {},',
  '  );',
  '});',
  '',
];

test('AC-7: a Prettier-split .each title on its own line is evidence, named by the string', () => {
  const root = makeRepo();
  itemWithDoc(root, makeDoc(acLines(7)));
  const file = 'server/src/e.spec.ts';
  put(root, file, EACH.join('\n'));
  put(root, 'server/src/crlf.spec.ts', "it.each([[1]])(\r\n  'AC-6 crlf',\r\n  () => {},\r\n);\r\n");
  const f = facts(root);
  const by = evidence(f);
  const at = (s) => lineOf(EACH, s);
  assert.deepEqual(by['AC-1']?.tests, [{ file, line: at("    'AC-1 soma %i',"), name: 'AC-1 soma %i' }]);
  assert.deepEqual(by['AC-2']?.tests, [{ file, line: at('    "AC-2 concorrente %i"'), name: 'AC-2 concorrente %i' }], 'double quotes, no comma, blank line after )(, test.concurrent.each');
  assert.deepEqual(by['AC-3']?.tests, [{ file, line: at('    `AC-3 crase`,   '), name: 'AC-3 crase' }], 'backticks, trailing spaces, describe.skip.each on the )( line');
  assert.deepEqual(by['AC-4']?.tests, [{ file, line: at("    'AC-4 seis acima',"), name: 'AC-4 seis acima' }], 'it.only.each on the 6th line above');
  assert.deepEqual(by['AC-5']?.tests, [{ file, line: at("    'AC-5 sete acima',"), name: 'AC-5 sete acima' }], 'it.each on the 7th line above still counts: the ( matching )( is found by paren balance, no fixed window');
  assert.deepEqual(by['AC-7']?.tests, [{ file, line: at("    'AC-7 doze linhas',"), name: 'AC-7 doze linhas' }], 'a 12-row table with balanced calls in its rows: test.each is 13 lines above');
  assert.deepEqual(by['AC-6']?.tests, [{ file: 'server/src/crlf.spec.ts', line: 2, name: 'AC-6 crlf' }], 'a trailing \\r is ignored');
  assert.equal(by['AC-1']?.verified, true);
});

const TABLE = [
  "describe('tabelas', () => {",
  '  it.each([',
  "    'AC-1 dentro da tabela',",
  "    'AC-2 outra da tabela',",
  '  ])(',
  "    'caso %s',",
  '    () => {},',
  '  );',
  '',
  '  test.each([[1]])(',
  "    'AC-3 comentada', // nota",
  '    () => {},',
  '  );',
  '',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  // --',
  '  const r = g(1)(',
  "    'AC-4 sem each',",
  '  );',
  '});',
  '',
];

test('AC-8: a string in the .each table, one with a trailing comment, or without .each above is not evidence', () => {
  const root = makeRepo();
  itemWithDoc(root, makeDoc(acLines(5)));
  put(root, 'server/src/t.spec.ts', TABLE.join('\n'));
  // A positive control in the same run, so the negatives are not green by a dead path.
  put(root, 'server/src/ok.spec.ts', "it.each([[1]])(\n  'AC-5 controle',\n  () => {},\n);\n");
  const f = facts(root);
  const by = evidence(f);
  assert.deepEqual(by['AC-5']?.tests, [{ file: 'server/src/ok.spec.ts', line: 2, name: 'AC-5 controle' }]);
  assert.deepEqual(by['AC-1']?.tests, [], 'right after it.each([ — table row');
  assert.deepEqual(by['AC-2']?.tests, [], 'previous line is another row');
  assert.deepEqual(by['AC-3']?.tests, [], 'a comment after the string');
  assert.deepEqual(by['AC-4']?.tests, [], 'the ) of )( closes g(1), not a .each(');
});

// ------------------------------------------------------------ AC-9 .. AC-11

const MARK = '**Prova:** portão (suíte inteira)';

test('AC-9: the marker on the AC line gives proof "gate"; every other AC has proof null, never absent', () => {
  const root = makeRepo();
  itemWithDoc(
    root,
    makeDoc(
      [
        '- [ ] **AC-1** — testado',
        `- [ ] **AC-2** — toda spec existente passa sem edição ${MARK}`,
        '- [ ] **AC-3** — marcador só na continuação',
        `  ${MARK}`,
        '- [ ] **AC-4** — grafia diferente **Prova:** portão',
      ].join('\n'),
      '- Escopo: all · **Nível do gate: reduced** — hook\n- Resultado: PASS'
    )
  );
  put(root, 'server/src/a.spec.ts', "it('AC-1: testado', () => {});\n");
  const f = facts(root);
  const by = evidence(f);
  assert.equal(by['AC-2']?.proof, 'gate');
  assert.equal(by['AC-2']?.verified, false);
  for (const id of ['AC-1', 'AC-3', 'AC-4']) {
    assert.ok(by[id] && 'proof' in by[id], `${id} carries proof`);
    assert.equal(by[id].proof, null, id);
  }
  const d = f.decision;
  assert.ok(!d.reasons.some((r) => /AC-2\b/.test(r) && /não tem teste que o nomeie/.test(r)), JSON.stringify(d.reasons));
  assert.ok(d.conditions.some((c) => /AC-2`? provado pelo portão, sem teste próprio/.test(c)), JSON.stringify(d.conditions));
});

// All-green facts, gate PASS with Escopo all (summary-decision.test.mjs shape).
function green(fn = () => {}) {
  const f = {
    type: 'fix',
    gate: { verdict: 'PASS', scope: 'all', rows: [] },
    acEvidence: [
      { id: 'AC-1', text: 'algo', tests: [{ file: 'a.spec.ts', line: 3, name: 'AC-1: algo' }], verified: true, proof: null },
    ],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    e2e: 'NÃO ganhou — mudança de pipeline',
    visual: { frontendTouched: false, candidates: [] },
    prose: { visual: { images: [], declared: null }, notTested: [] },
    missing: [],
  };
  fn(f);
  return f;
}
const marked = (id) => ({ id, text: 'suíte inteira passa', tests: [], verified: false, proof: 'gate' });
const COND = (id) => new RegExp(`${id}\`? provado pelo portão, sem teste próprio`);
const BLOCK = (id) => new RegExp(`${id}\`? marcado \\*\\*Prova:\\*\\* portão sem PASS com Escopo all`);
const NO_TEST = /não tem teste que o nomeie/;

test('AC-9: a marked, untested AC with gate PASS and Escopo all is one condition, not a blocker', () => {
  assert.equal(decide(green()).verdict, 'MERGE', 'control: the base facts merge');
  for (const [verdict, scope] of [
    ['PASS', 'all'],
    ['PASS COM RESSALVAS', 'all'],
    ['PASS (validator)', 'all (suíte inteira)'],
  ]) {
    const d = decide(
      green((f) => {
        f.gate.verdict = verdict;
        f.gate.scope = scope;
        f.acEvidence.push(marked('AC-2'));
      })
    );
    assert.ok(!d.reasons.some((r) => /AC-2\b/.test(r)), `${verdict}/${scope}: ${JSON.stringify(d.reasons)}`);
    assert.equal(d.conditions.filter((c) => COND('AC-2').test(c)).length, 1, JSON.stringify(d.conditions));
    assert.equal(d.verdict, 'MERGE COM CONDIÇÕES', `${verdict}/${scope}`);
  }
  const two = decide(green((f) => f.acEvidence.push(marked('AC-2'), marked('AC-3'))));
  assert.ok(two.conditions.some((c) => COND('AC-2').test(c)) && two.conditions.some((c) => COND('AC-3').test(c)), JSON.stringify(two.conditions));
  assert.equal(two.verdict, 'MERGE COM CONDIÇÕES');
});

test('AC-10: a marked, untested AC without PASS or without Escopo all is one blocking reason per AC', () => {
  const cases = [
    ['ROUND CAP REACHED (rodada 3 FAIL)', 'all'],
    ['FAIL', 'all'],
    [null, 'all'],
    [undefined, 'all'],
    ['PASS', 'specific'],
    ['PASS', 'none'],
    ['PASS', null],
  ];
  for (const [verdict, scope] of cases) {
    const d = decide(
      green((f) => {
        f.gate.verdict = verdict;
        f.gate.scope = scope;
        f.acEvidence.push(marked('AC-2'));
      })
    );
    const label = `${verdict}/${scope}`;
    assert.equal(d.verdict, 'NÃO MERGEAR', label);
    const about = d.reasons.filter((r) => /AC-2\b/.test(r));
    assert.equal(about.length, 1, `${label}: ${JSON.stringify(d.reasons)}`);
    assert.match(about[0] ?? '', BLOCK('AC-2'), label);
    assert.ok(!d.conditions.some((c) => COND('AC-2').test(c)), label);
  }
  const two = decide(
    green((f) => {
      f.gate.scope = 'specific';
      f.acEvidence.push(marked('AC-2'), marked('AC-3'));
    })
  );
  assert.equal(two.reasons.filter((r) => BLOCK('AC-2').test(r) || BLOCK('AC-3').test(r)).length, 2, JSON.stringify(two.reasons));
});

test('AC-11: a marked AC that a test also names is verified with proof "gate" and no marker condition', () => {
  const root = makeRepo();
  itemWithDoc(
    root,
    makeDoc(`- [ ] **AC-1** — suíte inteira passa ${MARK}`, '- Escopo: all · **Nível do gate: reduced** — hook\n- Resultado: PASS')
  );
  put(root, 'server/src/a.spec.ts', "it('AC-1: a suíte passa', () => {});\n");
  const f = facts(root);
  const by = evidence(f);
  assert.equal(by['AC-1']?.verified, true);
  assert.equal(by['AC-1']?.proof, 'gate');
  assert.ok(!f.decision.conditions.some((c) => COND('AC-1').test(c)), JSON.stringify(f.decision.conditions));

  for (const scope of ['all', 'specific']) {
    const d = decide(
      green((g) => {
        g.gate.scope = scope;
        g.acEvidence[0].proof = 'gate';
      })
    );
    assert.equal(d.verdict, 'MERGE', scope);
    assert.ok(!d.conditions.some((c) => COND('AC-1').test(c)), scope);
    assert.ok(!d.reasons.some((r) => BLOCK('AC-1').test(r)), scope);
  }
});

test('AC-11: an unmarked, untested AC still gives "não tem teste que o nomeie" under any verdict and scope', () => {
  for (const [verdict, scope] of [
    ['PASS', 'all'],
    ['PASS', 'specific'],
    ['ROUND CAP REACHED', 'all'],
    ['FAIL', null],
  ]) {
    const d = decide(
      green((f) => {
        f.gate.verdict = verdict;
        f.gate.scope = scope;
        f.acEvidence.push({ id: 'AC-3', text: 'sem teste', tests: [], verified: false, proof: null });
      })
    );
    assert.equal(d.verdict, 'NÃO MERGEAR', `${verdict}/${scope}`);
    assert.ok(d.reasons.some((r) => /AC-3\b/.test(r) && NO_TEST.test(r)), JSON.stringify(d.reasons));
    assert.ok(!d.conditions.some((c) => COND('AC-3').test(c)));
  }
  const root = makeRepo();
  itemWithDoc(root, makeDoc('- [ ] **AC-1** — sem teste nenhum', '- Escopo: all · **Nível do gate: reduced** — hook\n- Resultado: PASS'));
  const f = facts(root);
  assert.equal(evidence(f)['AC-1']?.proof, null, 'unmarked AC reads proof null');
  assert.ok(f.decision.reasons.some((r) => /AC-1\b/.test(r) && NO_TEST.test(r)), JSON.stringify(f.decision.reasons));
});
