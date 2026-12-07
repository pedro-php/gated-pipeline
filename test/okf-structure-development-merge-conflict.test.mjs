// Fix okf-structure-development — a text conflict wins over the OKF check of
// the merge result (AC-10 row d, AC-13 row f). When development and the branch
// change the same frontmatter line of a doc, `git merge-tree --write-tree`
// reports a conflict and its tree carries the conflict markers, so the OKF
// structure of that tree is broken too. The OKF verdict must not decide then:
// the existing `git merge` path runs, fails and is undone, with or without
// override, and the main checkout is left as it was.
// Run: node --test .claude/hooks/okf-structure-development-merge-conflict.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';
import { validBundle, okFile, code } from './okf-kit.test.mjs';
import { checkBundle } from './okf-check.mjs';
import { readApproval } from './merge-approved.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const BR = 'fix/b';
const OVERRIDE = 'approved at the question despite DO NOT MERGE';
const IGNORE = '.claude/state/\n.claude/worktrees/\nnode_modules/\n';
const noChecks = () => ({ status: 0 });
const CARD = 'knowledge/c.md';
const BODY = '# C\n\nline one.\n';
const STATE_DIR = ['.claude', 'state'];
const approvalRel = join(...STATE_DIR, 'approvals', `${BR.replace(/\//g, '__')}.json`);

// Read from the rows, never copied here.
const gitRefusal = () => code(specRows('okf-structure-development', 'AC-10').find((r) => r.ex === 'd')['expected: reason starts with']);
const okfRefusal = () => code(specRows('okf-structure-development', 'AC-10').find((r) => r.ex === 'c')['expected: reason starts with']);

const head = (root) => git(root, ['rev-parse', 'refs/heads/development']);

// Structure errors of docs/ in `tree`, computed apart from merge-approved.mjs.
function treeErrors(root, tree) {
  const dir = mkdtempSync(join(tmpdir(), 'okf-conflict-tree-'));
  try {
    const tar = spawnSync('git', ['archive', '--format=tar', tree, 'docs'], { cwd: root, maxBuffer: 1 << 28 });
    assert.equal(tar.status, 0, String(tar.stderr));
    const x = spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout });
    assert.equal(x.status, 0, String(x.stderr));
    return checkBundle(join(dir, 'docs'), { mode: 'structure' }).errors;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// HEAD of development, current branch, index, working tree (status + bytes of
// every listed path), the approvals folder and a merge in progress.
function snapshot(root) {
  const status = git(root, ['status', '--porcelain=v1', '-uall']);
  const files = {};
  for (const line of status.split('\n').filter(Boolean)) {
    const p = line.slice(3);
    const abs = join(root, p);
    files[p] = existsSync(abs) ? readFileSync(abs).toString('base64') : null;
  }
  const dir = join(root, ...STATE_DIR, 'approvals');
  const approvals = {};
  if (existsSync(dir)) for (const f of readdirSync(dir).sort()) approvals[f] = readFileSync(join(dir, f)).toString('base64');
  return {
    head: head(root),
    current: git(root, ['branch', '--show-current']),
    index: git(root, ['ls-files', '-s']),
    status,
    files,
    approvals,
    mergeHead: existsSync(join(root, '.git', 'MERGE_HEAD')),
  };
}

// A clean bundle on development; the branch and development then change the
// same frontmatter line (the title) of the card differently.
function buildConflict() {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  validBundle(join(root, 'docs'), { 'a.md': true, [CARD]: okFile(CARD, { title: 'C', body: BODY }) });
  assert.deepEqual(checkBundle(join(root, 'docs'), { mode: 'structure' }).errors, [], 'fixture: development starts clean');
  commitAll(root, 'docs on development');
  git(root, ['checkout', '-qb', BR]);
  write(root, `docs/${CARD}`, okFile(CARD, { title: 'C on the branch', body: BODY }));
  commitAll(root, 'branch change');
  const sha = git(root, ['rev-parse', `refs/heads/${BR}`]);
  git(root, ['checkout', '-q', 'development']);
  write(root, `docs/${CARD}`, okFile(CARD, { title: 'C on development', body: BODY }));
  commitAll(root, 'development moves');
  // Uncommitted work in the main checkout.
  write(root, 'notes.txt', 'draft\n');
  return { root, sha };
}

for (const mode of [
  { label: 'without override', override: null, decision: 'MERGE' },
  { label: 'with override', override: OVERRIDE, decision: 'DO NOT MERGE' },
]) {
  test(`AC-10 AC-13: a text conflict in docs/${CARD} whose conflicted result breaks the OKF structure, ${mode.label} → refused by git merge (undone), never by the OKF check; checkout untouched, no okf field`, async () => {
    const { root, sha } = buildConflict();
    const mt = spawnSync('git', ['merge-tree', '--write-tree', 'refs/heads/development', `refs/heads/${BR}`], { cwd: root, encoding: 'utf8' });
    assert.equal(mt.status, 1, `fixture: git merge-tree reports a conflict: ${mt.stdout}${mt.stderr}`);
    const errors = treeErrors(root, mt.stdout.split('\n')[0]);
    assert.ok(errors.length > 0, 'fixture: the conflicted merge result has OKF structure errors');

    write(root, approvalRel, JSON.stringify({ branch: BR, sha, override: mode.override, decision: mode.decision, at: new Date().toISOString() }));
    assert.equal(readApproval(root, BR)?.sha, sha, 'fixture: the approval is recorded for the branch head');
    const before = snapshot(root);

    const { mergeApproved } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
    const r = mergeApproved({ root, branch: BR, decision: mode.decision, runCheck: noChecks });

    assert.equal(r.ok, false, `refused: ${r.reason ?? ''}`);
    assert.ok(String(r.reason).startsWith(gitRefusal()), `the git merge refusal: ${r.reason}`);
    assert.ok(String(r.reason).includes(`docs/${CARD}`), `the reason names the conflicting doc: ${r.reason}`);
    assert.ok(!String(r.reason).includes(okfRefusal()), `never the OKF refusal: ${r.reason}`);
    assert.equal(r.okf, undefined, 'no okf field');
    assert.deepEqual(snapshot(root), before, 'HEAD, index, working tree and approval file untouched, no merge in progress');
    assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
  });
}
