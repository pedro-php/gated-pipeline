// Fix: summary-facts-evidencia-go-each-submodulo — gate round 2 finding.
//   - AC-3: a submodule whose pointer did not move but whose working tree has
//     an edit to a tracked file is not "pointer changed but not staged": the
//     submodule's working tree never enters the page (AC-1, `-dirty` ignored),
//     so it is no gap either (3 judges + Opus refute: RED).
// Run: node --test .claude/hooks/summary-facts-evidencia-r2.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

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
  const root = mkdtempSync(join(tmpdir(), 'wt-facts-r2-'));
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
// A branch that carries the base's submodule at the base's pointer, plus one
// ordinary change of its own so the diff is not empty.
function repoWithUnmovedSubmodule() {
  const src = mkdtempSync(join(tmpdir(), 'wt-src-r2-'));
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
  put(root, 'src/a.ts', 'export const a = 1;\n');
  git(root, 'add', 'src/a.ts');
  git(root, 'commit', '-qm', 'work');
  return root;
}
const forkGaps = (f) => f.missing.filter((m) => m.includes('forkmod'));

test('AC-3: a submodule with an unmoved pointer and a dirty tracked file is no gap', () => {
  const root = repoWithUnmovedSubmodule();
  put(join(root, 'forkmod'), 'pkg/q.go', 'package q // dirty\n');
  const f = facts(root);
  assert.deepEqual(forkGaps(f), []);
});

test('AC-3: a submodule with an unmoved pointer and only untracked files is no gap', () => {
  const root = repoWithUnmovedSubmodule();
  put(join(root, 'forkmod'), 'untracked.txt', 'x\n');
  const f = facts(root);
  assert.deepEqual(forkGaps(f), []);
});

test('AC-3: a submodule with an unmoved pointer, dirty tracked and untracked files is no gap', () => {
  const root = repoWithUnmovedSubmodule();
  put(join(root, 'forkmod'), 'pkg/q.go', 'package q // dirty\n');
  put(join(root, 'forkmod'), 'untracked.txt', 'x\n');
  const f = facts(root);
  assert.deepEqual(forkGaps(f), []);
});
