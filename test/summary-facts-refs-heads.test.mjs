// Fix: summary-facts-refs-heads — the facts behind the published page resolve
// the base and the item branch by refs/heads/, never by a short name that a
// same-named tag can hijack.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/summary-facts-refs-heads.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, git, write, commitAll, wf } from './test-kit.mjs';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const MIGRATION = 'server/prisma/migrations/20260101000000_x/migration.sql';

// A doc complete enough that, with every AC named by a test, the page has no
// gaps and the decision is a plain MERGE — so any extra condition shows.
const DOC = `# Fix: x

## Especificações
- [x] **AC-1** — a página cita a base certa

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Testes alterados entre rodadas
- _(nenhum)_

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
A página cita a base certa.

## O que mudou
- a base é a branch

## Achados e próximos passos
- nenhum achado; próximo passo: publicar a página

## Pré-mortem
- tag velha → base errada

## Reversão
- **Sinal:** página com base errada
- **Limiar:** uma ocorrência

## Não testado
- _(nenhum)_

## Decisões
- ref por refs/heads — tag homônima — nenhuma

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline
`;

// Runs the collector exactly as merge-approved's pageDecision does: the
// script, from the worktree root, with no flags (unless a test passes some).
function facts(root, args = []) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// Base branch `baseName` (development or main) with an old same-named TAG on
// its first commit and the branch one commit ahead — that commit already
// brought a migration in. The item branch `fix/b` starts at the branch tip.
// With `withTest` the item also adds the test that names its AC-1 (so a clean
// page decides plain MERGE); without it the item diff is docs only.
function repoWithStaleBaseTag(baseName, { withTest = false } = {}) {
  const root = makeRepo({ 'README.md': 'base\n' }, { branch: null });
  roots.push(root);
  if (baseName !== 'development') git(root, ['branch', '-m', 'development', baseName]);
  const oldTip = git(root, ['rev-parse', 'HEAD']);
  git(root, ['tag', baseName, oldTip]);
  write(root, MIGRATION, 'CREATE TABLE "ja_mergeada" (id int);\n');
  commitAll(root, 'already merged migration');
  git(root, ['checkout', '-q', '-b', 'fix/b', `refs/heads/${baseName}`]);
  const s = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(s.status, 0, s.stderr);
  const doc = s.json.artifacts.doc;
  write(root, doc, DOC);
  write(root, 'docs/notas.md', 'notas do item\n');
  if (withTest) write(root, 'tools/a.test.mjs', "test('AC-1: cita a base', () => {});\n");
  commitAll(root, 'item');
  return { root, doc, oldTip };
}

for (const baseName of ['development', 'main']) {
  test(`AC-1: with a stale \`${baseName}\` tag, the no-flag run diffs against refs/heads/${baseName} — item files only, no merged migration`, () => {
    const { root, doc } = repoWithStaleBaseTag(baseName);
    if (baseName === 'main') {
      assert.throws(() => git(root, ['rev-parse', '--verify', '-q', 'refs/heads/development']), 'repo has no development branch');
    }
    const f = facts(root);
    assert.equal(f.base.commit, git(root, ['merge-base', 'HEAD', `refs/heads/${baseName}`]));
    assert.deepEqual(
      f.diff.files.map((x) => x.path).sort(),
      [doc, 'docs/notas.md'].sort(),
      'only the files the item changed'
    );
    assert.deepEqual(f.risk.migrations, [], 'a migration merged before the item is not in its facts');
    assert.ok(
      !f.decision.conditions.some((c) => /migra/i.test(c)),
      `no migration condition: ${JSON.stringify(f.decision.conditions)}`
    );
  });
}

test('AC-2: a tag named like the item branch leaves stamp.branch as the branch name; detached HEAD stays "HEAD"', () => {
  const root = makeRepo({ 'README.md': 'base\n' }, { branch: 'fix/b' });
  roots.push(root);
  write(root, 'docs/notas.md', 'n\n');
  commitAll(root, 'item');

  git(root, ['checkout', '-q', '--detach']);
  assert.equal(facts(root).stamp.branch, 'HEAD', 'detached HEAD keeps "HEAD"');

  git(root, ['checkout', '-q', 'fix/b']);
  git(root, ['tag', 'fix/b', 'HEAD']);
  assert.equal(git(root, ['symbolic-ref', 'HEAD']), 'refs/heads/fix/b', 'on the branch, not detached');
  const f = facts(root);
  assert.equal(f.stamp.branch, 'fix/b');
  assert.notEqual(f.stamp.branch, 'heads/fix/b');
});

test('AC-3: stamp.merged reads the development BRANCH — a development tag containing HEAD does not make it merged', () => {
  const root = makeRepo({ 'README.md': 'base\n' }, { branch: 'fix/b' });
  roots.push(root);
  const devTip = git(root, ['rev-parse', 'refs/heads/development']);
  write(root, 'docs/notas.md', 'n\n');
  commitAll(root, 'item');
  const head = git(root, ['rev-parse', 'HEAD']);
  // A commit on top of the item, reachable only from a TAG named development.
  git(root, ['checkout', '-q', '--detach']);
  commitAll(root, 'looks like a merge');
  git(root, ['tag', 'development', 'HEAD']);
  git(root, ['checkout', '-q', 'fix/b']);
  // Sanity: the tag contains the item's HEAD, the branch does not.
  git(root, ['merge-base', '--is-ancestor', head, 'refs/tags/development']);
  assert.equal(git(root, ['rev-parse', 'refs/heads/development']), devTip);

  const f = facts(root);
  assert.equal(f.stamp.dirty, false);
  assert.equal(f.stamp.merged, false, 'the development branch does not contain HEAD');
});

test('AC-4: base.ref stays the name `development` (not refs/heads/development) and the decision action cites `development`', () => {
  const { root } = repoWithStaleBaseTag('development', { withTest: true });
  const f = facts(root);
  assert.equal(f.base.ref, 'development');
  assert.equal(f.decision.verdict, 'MERGE', JSON.stringify(f.decision));
  assert.ok(f.decision.action.includes('`development`'), f.decision.action);
  assert.ok(!/refs\/heads/.test(JSON.stringify(f.decision)), 'no internal ref in the page text');
});

test('AC-4: in the main fallback base.ref is `main` and the action cites `main`', () => {
  const { root } = repoWithStaleBaseTag('main', { withTest: true });
  const f = facts(root);
  assert.equal(f.base.ref, 'main');
  assert.equal(f.decision.verdict, 'MERGE', JSON.stringify(f.decision));
  assert.ok(f.decision.action.includes('`main`'), f.decision.action);
  assert.ok(!/refs\/heads/.test(JSON.stringify(f.decision)), 'no internal ref in the page text');
});

test('AC-5: an explicit --base <sha> is used as it came', () => {
  const { root, oldTip } = repoWithStaleBaseTag('development');
  const f = facts(root, ['--base', oldTip]);
  assert.equal(f.base.ref, oldTip);
  assert.equal(f.base.commit, oldTip);
  // Diffing from the old commit, the migration is part of the diff: the
  // caller chose that base.
  assert.ok(f.diff.files.some((x) => x.path === MIGRATION), JSON.stringify(f.diff.files));
});

test('AC-5: an explicit --base development is passed to git as it came, even with a same-named tag', () => {
  const { root, oldTip } = repoWithStaleBaseTag('development');
  const f = facts(root, ['--base', 'development']);
  assert.equal(f.base.ref, 'development');
  // git resolves the short name `development` to the tag (refs/tags wins).
  assert.equal(f.base.commit, git(root, ['merge-base', 'HEAD', 'refs/tags/development']));
  assert.equal(f.base.commit, oldTip);
});
