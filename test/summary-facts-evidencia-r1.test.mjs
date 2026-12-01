// Fix: summary-facts-evidencia-go-each-submodulo — gate round 1 findings.
//   - AC-9: the marker counts on the AC's own line only; with nothing after
//     `**AC-n**`, the AC regex runs into the next line (input-validation, refuted
//     by depth: RED).
//   - AC-12: an added Go `t.Skip(` in a `_test.go` is a skip on the page, as a
//     JS `it.skip(` is (spec-blind; spec gap, user decision 2026-09-29).
// Run: node --test .claude/hooks/summary-facts-evidencia-r1.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const MARKER = '**Prova:** portão (suíte inteira)';

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
function makeRepo(docBody) {
  const root = mkdtempSync(join(tmpdir(), 'wt-facts-r1-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  git(root, 'init', '-q', '-b', 'development');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  put(root, 'README.md', 'base\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'work');
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'fix', 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  put(root, JSON.parse(r.stdout).artifacts.doc, `# Fix: x\n\n## Especificações\n${docBody}\n\n## Validação\n- Escopo: all · Resultado: PASS\n`);
  return root;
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
const ev = (f, id) => f.acEvidence.find((a) => a.id === id);

test('AC-9: a marker on the line under a bare **AC-n** is not that AC\'s', () => {
  for (const head of ['- [ ] **AC-1**', '- [ ] **AC-1** —']) {
    const f = facts(makeRepo(`${head}\n  ${MARKER}\n- [ ] **AC-2** — foo`));
    assert.equal(ev(f, 'AC-1')?.proof, null, head);
    assert.ok(f.decision.reasons.some((r) => /AC-1 não tem teste que o nomeie/.test(r)), JSON.stringify(f.decision.reasons));
  }
});

test('AC-9: the next AC\'s marker is never borrowed by a bare AC line above it', () => {
  const f = facts(makeRepo(`- [ ] **AC-1**\n- [ ] **AC-2** — x ${MARKER}\n- [ ] **AC-3** — y`));
  assert.equal(ev(f, 'AC-1')?.proof ?? null, null);
});

test('AC-7: a typed .each<T>( opener still gives its Prettier-split title', () => {
  const root = makeRepo('- [ ] **AC-1** — um\n- [ ] **AC-2** — dois\n- [ ] **AC-3** — três');
  put(
    root,
    'server/src/x.spec.ts',
    [
      "it.each<Kind>(['evolution', 'meta'])(",
      "  'AC-1: %s caixa',",
      '  () => {},',
      ');',
      'it.each<[string, () => Promise<Array<number>>]>([',
      "  ['a', async () => []],",
      '])(',
      "  'AC-2: %s tupla',",
      '  () => {},',
      ');',
      "const x = wrap<Kind>(['a'])(",
      "  'AC-3: not an each',",
      ');',
      '',
    ].join('\n')
  );
  const f = facts(root);
  assert.deepEqual(ev(f, 'AC-1')?.tests, [{ file: 'server/src/x.spec.ts', line: 2, name: 'AC-1: %s caixa' }]);
  assert.deepEqual(ev(f, 'AC-2')?.tests, [{ file: 'server/src/x.spec.ts', line: 8, name: 'AC-2: %s tupla' }]);
  assert.deepEqual(ev(f, 'AC-3')?.tests, []);
});

test('AC-3: a submodule pointer moved but not staged in the parent is a gap, the gitlink line stays', () => {
  const src = mkdtempSync(join(tmpdir(), 'wt-facts-r1-src-'));
  git(src, 'init', '-q', '-b', 'main');
  git(src, 'config', 'user.email', 't@t');
  git(src, 'config', 'user.name', 't');
  put(src, 'pkg/q.go', 'package q\n');
  git(src, 'add', '-A');
  git(src, 'commit', '-qm', 'src');
  const root = makeRepo('- [ ] **AC-1** — fila');
  git(root, 'checkout', '-q', 'development');
  git(root, 'submodule', 'add', '-q', src, 'forkmod');
  git(root, 'commit', '-qm', 'sub');
  git(root, 'checkout', '-q', 'work');
  git(root, 'merge', '-q', 'development');
  const sub = join(root, 'forkmod');
  git(sub, 'config', 'user.email', 't@t');
  git(sub, 'config', 'user.name', 't');
  put(sub, 'pkg/q_test.go', '// AC-1 fila\nfunc TestQ(t *testing.T) {}\n');
  git(sub, 'add', '-A');
  git(sub, 'commit', '-qm', 'bump');
  // No `git add forkmod` in the parent.
  const f = facts(root);
  const p = f.diff.files.map((x) => x.path);
  assert.equal(f.missing.filter((m) => m.includes('forkmod')).length, 1, JSON.stringify(f.missing));
  assert.ok(p.includes('forkmod'), JSON.stringify(p));
  assert.ok(!p.some((x) => x.startsWith('forkmod/')), JSON.stringify(p));
});

test('AC-12: an added t.Skip in a Go test is a skip condition on the page', () => {
  const root = makeRepo('- [ ] **AC-1** — fila');
  put(
    root,
    'svc/q_test.go',
    [
      'package q',
      '',
      'func TestQueue(t *testing.T) {',
      '\tt.Run("AC-1 lê a fila", func(t *testing.T) {',
      '\t\tt.Skip("todo")',
      '\t})',
      '\tt.SkipNow()',
      '\tt.Skipf("x %d", 1)',
      '\tt.Log("Skip( in a string is not a skip")',
      '}',
      '',
    ].join('\n')
  );
  const f = facts(root);
  const skips = f.integrity.focusSkips.filter((s) => s.file === 'svc/q_test.go');
  assert.deepEqual(
    skips.map((s) => [s.line, s.kind]),
    [
      [5, 'skip'],
      [7, 'skip'],
      [8, 'skip'],
    ]
  );
  assert.ok(f.decision.conditions.some((c) => /teste desligado \(skip\) em svc\/q_test\.go:5/.test(c)), JSON.stringify(f.decision.conditions));
});

test('AC-12: JS markers are not read in Go, nor Go markers in JS', () => {
  const root = makeRepo('- [ ] **AC-1** — fila');
  put(root, 'svc/a_test.go', 'package q\n\nfunc TestA(t *testing.T) {\n\tit.only(t)\n}\n');
  put(root, 'web/a.spec.ts', "it('AC-1', () => {\n  t.Skip('x');\n});\n");
  const f = facts(root);
  assert.deepEqual(f.integrity.focusSkips, []);
});
