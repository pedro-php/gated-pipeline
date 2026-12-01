// Fix: summary-facts-evidencia-go-each-submodulo — the two submodule cases the
// first test file could not tell apart from a wrong implementation (found by
// backwards-proof.mjs in implementation):
//   - the submodule's checked-out HEAD lags the committed gitlink: the pointer
//     that merges is the index's, not the working tree's (AC-1);
//   - an uninitialized submodule dir resolves to the PARENT repo, which may
//     hold the fork's commits: it must still be a gap, never the parent's
//     diff under the submodule prefix (AC-3).
// Run: node --test .claude/hooks/summary-facts-evidencia-extra.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide } from './summary-facts.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const FILE_OK = ['-c', 'protocol.file.allow=always'];

function git(cwd, ...args) {
  const r = spawnSync('git', [...FILE_OK, ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
function identity(dir) {
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
}
function commitAll(dir, msg) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', msg);
}

// Parent on `development` with `src` as submodule `forkmod`, item on `work`.
function makeRepo(src) {
  const root = mkdtempSync(join(tmpdir(), 'wt-facts-ev2-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  git(root, 'init', '-q', '-b', 'development');
  identity(root);
  put(root, 'README.md', 'base\n');
  commitAll(root, 'base');
  git(root, 'submodule', 'add', '-q', src, 'forkmod');
  commitAll(root, 'sub');
  git(root, 'checkout', '-qb', 'work');
  identity(join(root, 'forkmod'));
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'fix', 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  const doc = JSON.parse(r.stdout).artifacts.doc;
  put(root, doc, '# Fix: x\n\n## Especificações\n- [ ] **AC-1** — um\n\n## Validação\n- Escopo: all · Resultado: PASS\n');
  return root;
}
function makeSource() {
  const dir = mkdtempSync(join(tmpdir(), 'wt-facts-src2-'));
  git(dir, 'init', '-q', '-b', 'main');
  identity(dir);
  put(dir, 'pkg/q.go', 'package q\n');
  commitAll(dir, 'src');
  return dir;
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
const paths = (f) => f.diff.files.map((x) => x.path);

test('AC-1: a submodule checked out behind its committed gitlink still expands to the committed commit', () => {
  const src = makeSource();
  const root = makeRepo(src);
  const sub = join(root, 'forkmod');
  const old = git(sub, 'rev-parse', 'HEAD').trim();
  put(sub, 'pkg/q_test.go', '// AC-1 — fila\nfunc TestQ(t *testing.T) {}\n');
  commitAll(sub, 'bump');
  git(root, 'add', 'forkmod');
  git(root, 'commit', '-qm', 'bump forkmod');
  // The working tree of the submodule goes back to the base commit.
  git(sub, 'checkout', '-q', old);
  const f = facts(root);
  assert.ok(paths(f).includes('forkmod/pkg/q_test.go'), JSON.stringify(paths(f)));
  assert.equal(f.acEvidence.find((a) => a.id === 'AC-1')?.verified, true);
  assert.ok(!f.missing.some((m) => m.includes('forkmod')), JSON.stringify(f.missing));
});

// Preflight minors: docs write the scope in backticks or bold; a Go comment
// with no `func TestX(` in its window has no name, whatever `.Run(` follows.
test('AC-9: Escopo written as `all` or **all** counts as all', () => {
  for (const scope of ['`all`', '**all**', 'all']) {
    const d = decide({
      type: 'fix',
      base: { ref: 'development' },
      gate: { verdict: 'PASS', scope, rows: [] },
      acEvidence: [{ id: 'AC-1', text: 'x', tests: [], verified: false, proof: 'gate' }],
      missing: [],
    });
    assert.ok(!d.reasons.some((r) => /AC-1\b/.test(r)), `${scope}: ${JSON.stringify(d.reasons)}`);
    assert.ok(d.conditions.some((c) => /AC-1 provado pelo portão/.test(c)), scope);
  }
});

test('AC-6: a Go comment names only a func TestX in its window, never a nearby .Run title', () => {
  const src = makeSource();
  const root = makeRepo(src);
  put(root, 'svc/q_test.go', 'package q\n\n// AC-1 x\nvar a = 1\nvar b = 2\n\tt.Run("sub", func(t *testing.T) {})\n');
  const f = facts(root);
  assert.deepEqual(f.acEvidence.find((a) => a.id === 'AC-1')?.tests, [{ file: 'svc/q_test.go', line: 3, name: null }]);
});

test('AC-8: a lone literal after a line ending in `))` is not an .each title, even with .each( balanced above', () => {
  const src = makeSource();
  const root = makeRepo(src);
  put(root, 'web/a.spec.ts', "wrap(it.each([[1]]))\n  'AC-1 not a title',\n");
  const f = facts(root);
  assert.deepEqual(f.acEvidence.find((a) => a.id === 'AC-1')?.tests, []);
});

test('AC-3: an uninitialized submodule is a gap even when the parent repo holds its commits', () => {
  const src = makeSource();
  const root = makeRepo(src);
  const sub = join(root, 'forkmod');
  put(sub, 'pkg/q.go', 'package q\n\nvar X = 1\n');
  commitAll(sub, 'bump');
  git(root, 'add', 'forkmod');
  git(root, 'commit', '-qm', 'bump forkmod');
  // The parent's own object store gets the fork's commits…
  git(root, 'fetch', '-q', sub, 'HEAD');
  // …and the submodule dir is left empty.
  git(root, 'submodule', 'deinit', '-q', '-f', 'forkmod');
  rmSync(join(root, '.git', 'modules', 'forkmod'), { recursive: true, force: true });
  const f = facts(root);
  const p = paths(f);
  assert.equal(f.missing.filter((m) => m.includes('forkmod')).length, 1, JSON.stringify(f.missing));
  assert.ok(p.includes('forkmod'), JSON.stringify(p));
  assert.ok(!p.some((x) => x.startsWith('forkmod/')), `the parent's diff is not the fork's: ${JSON.stringify(p)}`);
});
