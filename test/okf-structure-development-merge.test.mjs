// Fix okf-structure-development — merge-approved.mjs checks the OKF structure
// of the merge result before creating the merge commit (AC-9..AC-13, R-2, R-3).
//
// Fixtures are throwaway repos (makeRepo, in os.tmpdir()) with `development`
// checked out and an approval recorded for branch fix/b. "Clean" is a docs/
// with index.md, frontmatter and root-absolute links that passes
// `okf-check --structure`.
// Run: node --test .claude/hooks/okf-structure-development-merge.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';
import { validBundle, okFile, spans, code, mulberry32 } from './okf-kit.test.mjs';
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
const SEED = 20261007;

// ------------------------------------------------------------------ docs fixtures

const CARD = 'knowledge/c.md';
const cardBody = (line) => `# C\n\n${line}\n\nline two.\n`;
const CLEAN = {
  'a.md': true,
  [CARD]: okFile(CARD, { body: cardBody('line one.') }),
  'features/y.md': true,
};
const noFm = (rel) => `# ${posix.basename(rel, '.md')}\n\nText without frontmatter of the doc ${rel}.\n`;
const card = (rel, hrefs) => okFile(rel, { body: `# Card\n\n${hrefs.map((h, i) => `- [target ${i + 1}](${h})`).join('\n')}\n` });

function writeClean(root) {
  validBundle(join(root, 'docs'), CLEAN);
  const rep = checkBundle(join(root, 'docs'), { mode: 'structure' });
  assert.deepEqual(rep.errors, [], 'fixture: the clean docs/ passes okf-check --structure');
}

// `docs/` on development.
function applyDev(root, cell) {
  const c = cell.trim();
  if (/^no `docs\/index\.md`$/.test(c)) return;
  writeClean(root);
  if (c === 'clean') return;
  const m = /^`docs\/([^`]+)` without frontmatter$/.exec(c);
  if (m) return void write(root, `docs/${m[1]}`, noFm(m[1]));
  assert.fail(`no fixture for docs/ on development: ${cell}`);
}

// Branch change (AC-9, AC-12).
function applyBranch(root, cell) {
  const c = cell.trim();
  let m;
  if ((m = /^new `docs\/([^`]+)`, with frontmatter$/.exec(c))) return void write(root, `docs/${m[1]}`, okFile(m[1]));
  if ((m = /^new `docs\/([^`]+)`, no frontmatter$/.exec(c))) return void write(root, `docs/${m[1]}`, noFm(m[1]));
  if ((m = /^card with the relative link `([^`]+)`$/.exec(c)) || (m = /^card with a link to `([^`]+)`$/.exec(c))) {
    return void write(root, `docs/${CARD}`, card(CARD, [m[1]]));
  }
  if ((m = /^adds frontmatter to `docs\/([^`]+)`$/.exec(c))) return void write(root, `docs/${m[1]}`, okFile(m[1]));
  if ((m = /^only `([^`]+)`$/.exec(c))) return void write(root, m[1], 'b\n');
  assert.fail(`no fixture for branch change: ${cell}`);
}

// Merge result (AC-10, AC-13) → { dev, branch(root), devAfter(root)?, links? }.
function resultPlan(cell) {
  const c = cell.trim();
  let m;
  if ((m = /^`docs\/([^`]+)` without frontmatter$/.exec(c))) {
    const rel = m[1];
    return { dev: 'clean', branch: (r) => write(r, `docs/${rel}`, noFm(rel)) };
  }
  if ((m = /^(\d+) relative links in `docs\/([^`]+)`$/.exec(c))) {
    const n = Number(m[1]);
    const rel = m[2];
    const href = posix.relative(posix.dirname(rel), 'a.md');
    return { dev: 'clean', n, branch: (r) => write(r, `docs/${rel}`, card(rel, Array.from({ length: n }, () => href))) };
  }
  if ((m = /^text conflict in `docs\/([^`]+)`/.exec(c))) {
    const rel = m[1];
    assert.equal(rel, CARD, 'fixture: the conflicting doc is the card of the clean bundle');
    return {
      dev: 'clean',
      branch: (r) => write(r, `docs/${rel}`, okFile(rel, { body: cardBody('line one, on the branch.') })),
      devAfter: (r) => write(r, `docs/${rel}`, okFile(rel, { body: cardBody('line one, on development.') })),
    };
  }
  if (c === 'clean') return { dev: 'clean', branch: (r) => write(r, 'server/src/a.ts', 'b\n') };
  if (/^no `docs\/index\.md`$/.test(c)) return { dev: c, branch: (r) => write(r, 'server/src/a.ts', 'b\n') };
  return assert.fail(`no fixture for merge result: ${cell}`);
}

// ------------------------------------------------------------------ repo fixtures

const head = (root, ref = 'development') => git(root, ['rev-parse', `refs/heads/${ref}`]);
const approvalFile = (root) => join(root, '.claude', 'state', 'approvals', `${BR.replace(/\//g, '__')}.json`);

// development (with `dev` docs) → branch fix/b with `branch` → back on
// development, which then gets `devAfter` (if any).
function build({ dev, branch, devAfter = null }) {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  applyDev(root, dev);
  commitAll(root, 'docs on development');
  git(root, ['checkout', '-qb', BR]);
  branch(root);
  commitAll(root, 'branch change');
  const sha = head(root, BR);
  git(root, ['checkout', '-q', 'development']);
  if (devAfter) {
    devAfter(root);
    commitAll(root, 'development moves');
  }
  return { root, sha };
}

function approve(root, sha, { override = null, decision = 'MERGE' } = {}) {
  write(root, `.claude/state/approvals/${BR.replace(/\//g, '__')}.json`, JSON.stringify({ branch: BR, sha, override, decision, at: new Date().toISOString() }));
  assert.equal(readApproval(root, BR)?.sha, sha, 'fixture: the approval is recorded for the branch head');
}

async function merge(root, decision = 'MERGE') {
  const { mergeApproved } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
  return mergeApproved({ root, branch: BR, decision, runCheck: noChecks });
}

const parents = (root, rev) => git(root, ['rev-list', '--parents', '-n', '1', rev]).split(' ').slice(1);

// The tree `git merge-tree --write-tree` gives for development + fix/b.
const mergeTree = (root) => git(root, ['merge-tree', '--write-tree', 'refs/heads/development', `refs/heads/${BR}`]).split('\n')[0];

// Structure errors of `docs/` in tree `tree` (null when it has no docs/index.md).
function treeErrors(root, tree) {
  const has = spawnSync('git', ['cat-file', '-e', `${tree}:docs/index.md`], { cwd: root });
  if (has.status !== 0) return null;
  const dir = mkdtempSync(join(tmpdir(), 'okf-merge-tree-'));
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

// A problem line `file rule detail` of a reason or of the okf field.
const PROBLEM_LINE = /^\s*(?:[-*•]\s*)?[\w./-]+\.md [a-z]+(?:-[a-z]+)+(?:\s.*)?$/;
const problemLines = (text) => String(text ?? '').split('\n').slice(1).filter((l) => PROBLEM_LINE.test(l));

// The checkout state R-2 / AC-11 compare: HEAD of development, current
// branch, index, working tree (status + bytes of every listed path), the
// approvals folder and a merge in progress.
function snapshot(root) {
  const status = git(root, ['status', '--porcelain=v1', '-uall']);
  const files = {};
  for (const line of status.split('\n').filter(Boolean)) {
    const p = line.slice(3);
    const abs = join(root, p);
    files[p] = existsSync(abs) ? readFileSync(abs).toString('base64') : null;
  }
  const dir = join(root, '.claude', 'state', 'approvals');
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

// Values the rows name, read from the rows (never copied here).
const okfRefusal = () => code(specRows('okf-structure-development', 'AC-10').find((r) => r.ex === 'c')['expected: reason starts with']);
const okfValue = (ex) => code(specRows('okf-structure-development', 'AC-13').find((r) => r.ex === ex)['expected: okf']);

// ------------------------------------------------------------------- AC-9

for (const row of specRows('okf-structure-development', 'AC-9')) {
  const dev = row['`docs/` on development'];
  const change = row['branch change'];
  const wantOk = JSON.parse(code(row['expected: ok']));
  const wantDev = row['expected: development'];
  test(`AC-9.${row.ex}: docs/ on development ${dev}, branch ${change} → ok ${wantOk}, development ${wantDev}`, async () => {
    const { root, sha } = build({ dev, branch: (r) => applyBranch(r, change) });
    approve(root, sha);
    const before = head(root);
    const r = await merge(root);
    assert.equal(r.ok, wantOk, `ok: ${r.reason ?? ''}`);
    if (/^with the merge commit$/.test(wantDev)) {
      const now = head(root);
      assert.notEqual(now, before, 'development moved');
      assert.deepEqual(parents(root, now), [before, sha], 'development points at a merge commit of development and the branch');
    } else if (/^unchanged$/.test(wantDev)) assert.equal(head(root), before, 'development did not move');
    else assert.fail(`AC-9.${row.ex}: no assertion for ${wantDev}`);
  });
}

test('AC-9: mergeResultOkf(root, ref) gives the structure errors of the tree development would have with ref (git merge-tree), without touching the checkout', async () => {
  // development moves after the branch: its broken doc is only in the merge result.
  const { root } = build({
    dev: 'clean',
    branch: (r) => write(r, 'docs/features/from-branch.md', noFm('features/from-branch.md')),
    devAfter: (r) => write(r, 'docs/features/from-development.md', noFm('features/from-development.md')),
  });
  const want = treeErrors(root, mergeTree(root));
  assert.equal(want.length, 2, 'fixture: the merge result has one error from each side');
  const before = snapshot(root);
  const { mergeResultOkf } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
  const got = mergeResultOkf(root, BR);
  assert.equal(got.skipped, false);
  const key = (e) => `${e.file} ${e.rule} ${e.detail}`;
  assert.deepEqual(got.errors.map(key).sort(), want.map(key).sort());
  assert.deepEqual(snapshot(root), before, 'the checkout is untouched');
});

test('AC-9: mergeResultOkf(root, ref) skips (skipped: true, no errors) when the merge result has no docs/index.md', async () => {
  const { root } = build({ dev: 'no `docs/index.md`', branch: (r) => write(r, 'docs/x.md', noFm('x.md')) });
  const { mergeResultOkf } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
  const got = mergeResultOkf(root, BR);
  assert.equal(got.skipped, true);
  assert.deepEqual(got.errors, []);
});

// ------------------------------------------------------------------- AC-10

// The item's own worktree (so the merge-approved CLI computes a page
// decision): the item doc carries a frontmatter, the AC has its test and the
// state waives the item's own OKF check, so the page allows the merge without
// override and the only thing left to refuse it is the merge-result check.
const ITEM_DOC = 'docs/fixes/2026-01-01-x.md';
const ITEM_BODY = `# Fix: x

## Specifications
- [x] **AC-1** — the page names the right base · **No table:** page text · **Failure:** wrong base

## Validation
- Scope: specific · **Gate tier: reduced** — hook only
- Result: PASS

### Gate rounds

| round | finding | lens | category | RED test | result |
|---|---|---|---|---|---|

## Tests changed between rounds
- _(none)_

## Equivalent mutants
- _(none)_

## In short
The page names the right base.

## What changed
- the base is the branch

## Findings and next steps
- no finding; next step: publish the page

## Pre-mortem
- stale tag → wrong base

## Rollback
- **Signal:** page with the wrong base
- **Threshold:** one occurrence

## Not tested
- _(none)_

## Decisions
- ref through refs/heads — tag with the same name — none

## Outcome and next steps
- **E2E coverage:** NO — pipeline change
`;
const PAGE_DECISION = 'MERGE WITH CONDITIONS';

function buildWithWorktree(plan) {
  const root = makeRepo({ '.gitignore': IGNORE, 'server/src/a.ts': 'a\n' }, { branch: null });
  temps.push(root);
  applyDev(root, plan.dev);
  commitAll(root, 'docs on development');
  const wt = join(root, '.claude', 'worktrees', 'item');
  git(root, ['worktree', 'add', '-q', '-b', BR, wt]);
  plan.branch(wt);
  write(wt, ITEM_DOC, okFile(ITEM_DOC.slice('docs/'.length), { body: ITEM_BODY }));
  write(wt, 'tools/a.test.mjs', "test('AC-1: names the base', () => {});\n");
  commitAll(wt, 'branch change');
  write(
    wt,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: ITEM_DOC }, okfWaived: "fixture: the item's OKF is outside this test" }),
  );
  if (plan.devAfter) {
    plan.devAfter(root);
    commitAll(root, 'development moves');
  }
  const sha = head(root, BR);
  approve(root, sha, { decision: PAGE_DECISION });
  return { root, sha };
}

function cliMerge(root) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'merge-approved.mjs'), BR], { cwd: root, encoding: 'utf8', timeout: 120000 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { status: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

for (const row of specRows('okf-structure-development', 'AC-10')) {
  const result = row['merge result'];
  const starts = code(row['expected: reason starts with']);
  const has = code(row['expected: reason contains']);
  const exit = Number(row['expected: exit']);
  test(`AC-10.${row.ex}: merge result ${result} → reason starts with ${starts}, contains ${has}, exit ${exit}`, () => {
    const plan = resultPlan(result);
    const { root } = buildWithWorktree(plan);
    const before = head(root);
    const r = cliMerge(root);
    assert.ok(r.json, `the CLI prints its JSON result: ${r.stdout.slice(0, 400)} ${r.stderr.slice(0, 400)}`);
    assert.equal(r.json.ok, false, `refused: ${JSON.stringify(r.json).slice(0, 600)}`);
    assert.equal(typeof r.json.reason, 'string');
    assert.ok(r.json.reason.startsWith(starts), `reason starts with ${starts}: ${r.json.reason}`);
    assert.ok(r.json.reason.includes(has), `reason contains ${has}: ${r.json.reason}`);
    assert.equal(r.status, exit, 'exit code');
    assert.equal(head(root), before, 'development did not move');
  });
}

test('AC-10: the OKF refusal lists at most 10 `file rule detail` lines and never the text of the doc', async () => {
  const { root, sha } = build({
    dev: 'clean',
    branch: (r) => {
      write(r, 'docs/features/x.md', noFm('features/x.md'));
      write(r, `docs/${CARD}`, card(CARD, Array.from({ length: 14 }, () => '../a.md')));
    },
  });
  approve(root, sha);
  const r = await merge(root);
  assert.equal(r.ok, false, 'refused');
  assert.ok(String(r.reason).startsWith(okfRefusal()), r.reason);
  const lines = problemLines(r.reason);
  assert.equal(lines.length, 10, `10 problem lines: ${r.reason}`);
  assert.ok(!r.reason.includes('Text without frontmatter'), 'the reason never carries the content of a doc');
  assert.ok(!r.reason.includes('target 1'), 'the reason never carries the content of a doc');
});

// ------------------------------------------------------------------- AC-11

for (const row of specRows('okf-structure-development', 'AC-11')) {
  const pre = row['main checkout before'];
  const wantHead = row['expected: development HEAD'];
  const wantState = row['expected: state after'];
  test(`AC-11.${row.ex}: checkout ${pre}, OKF refusal → HEAD of development ${wantHead}, ${wantState}`, async () => {
    // An OKF refusal: the branch brings a doc without frontmatter.
    const { root, sha } = build({ dev: 'clean', branch: (r) => write(r, 'docs/features/x.md', noFm('features/x.md')) });
    approve(root, sha);
    let draft = null;
    if (pre.trim() !== 'clean') {
      const [file, text] = spans(pre);
      assert.ok(file && text && /uncommitted/.test(pre), `fixture: ${pre}`);
      draft = { file, content: `${text}\n` };
      write(root, file, draft.content);
    }
    const before = head(root);
    const approvalBytes = readFileSync(approvalFile(root));
    const r = await merge(root);
    assert.match(wantHead, /^same as before$/);
    assert.equal(head(root), before, `HEAD of development unchanged (ok ${r.ok}: ${r.reason ?? ''})`);
    if (/empty `git status --porcelain`/.test(wantState)) assert.equal(git(root, ['status', '--porcelain']), '');
    else if (/^no `\.git\/MERGE_HEAD`$/.test(wantState)) assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
    else if (/approval file byte for byte identical/.test(wantState)) assert.deepEqual(readFileSync(approvalFile(root)), approvalBytes);
    else if (/^`[^`]+` with `[^`]+`$/.test(wantState.trim())) {
      const [file, text] = spans(wantState);
      assert.ok(draft && draft.file === file, `fixture: ${file} was written before`);
      const now = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null;
      assert.equal(now, draft.content, `${file} keeps its uncommitted text`);
      assert.ok(now.includes(text));
    } else assert.fail(`AC-11.${row.ex}: no assertion for ${wantState}`);
  });
}

// ------------------------------------------------------------------- AC-12

for (const row of specRows('okf-structure-development', 'AC-12')) {
  const dev = row['`docs/` committed on development'];
  const worktree = row['working tree of the main checkout'];
  const change = row['branch change'];
  const wantOk = JSON.parse(code(row['expected: ok']));
  test(`AC-12.${row.ex}: committed ${dev}, working tree ${worktree}, branch ${change} → ok ${wantOk}`, async () => {
    const { root, sha } = build({ dev, branch: (r) => applyBranch(r, change) });
    approve(root, sha);
    const m = /^`docs\/([^`]+)` (without|with) frontmatter, uncommitted$/.exec(worktree.trim());
    assert.ok(m, `fixture: ${worktree}`);
    write(root, `docs/${m[1]}`, m[2] === 'with' ? okFile(m[1]) : noFm(m[1]));
    const draft = readFileSync(join(root, 'docs', m[1]));
    const r = await merge(root);
    assert.equal(r.ok, wantOk, `ok: ${r.reason ?? ''}`);
    assert.deepEqual(readFileSync(join(root, 'docs', m[1])), draft, 'the uncommitted doc is left as it was');
  });
}

// ------------------------------------------------------------------- AC-13

for (const row of specRows('okf-structure-development', 'AC-13')) {
  const approval = row['approval'];
  const decision = code(row['page decision']);
  const result = row['merge result'];
  const wantOk = JSON.parse(code(row['expected: ok']));
  const wantOkf = row['expected: okf'];
  test(`AC-13.${row.ex}: approval ${approval}, page ${decision}, merge result ${result} → ok ${wantOk}, okf ${wantOkf}`, async () => {
    const override = /^no override$/.test(approval.trim()) ? null : /override/.test(approval) ? OVERRIDE : assert.fail(`fixture: ${approval}`);
    const plan = resultPlan(result);
    const { root, sha } = build(plan);
    approve(root, sha, { override, decision });
    const r = await merge(root, decision);
    assert.equal(r.ok, wantOk, `ok: ${r.reason ?? ''}`);
    if (/^absent$/.test(wantOkf.trim())) {
      assert.equal(r.okf, undefined, 'no okf field');
      return;
    }
    assert.equal(typeof r.okf, 'string', `the result carries okf: ${JSON.stringify(r)}`);
    const [first, ...more] = spans(wantOkf);
    if (/followed by/.test(wantOkf)) {
      assert.ok(r.okf.startsWith(first), `okf starts with ${first}: ${r.okf}`);
      for (const m of more) assert.ok(problemLines(r.okf).some((l) => l.includes(m)), `okf lists ${m} on a line after the first: ${r.okf}`);
    } else if (/with (\d+) lines/.test(wantOkf)) {
      const n = Number(/with (\d+) lines/.exec(wantOkf)[1]);
      assert.ok(r.okf.startsWith(first), `okf starts with ${first}: ${r.okf}`);
      assert.equal(problemLines(r.okf).length, n, `${n} problem lines: ${r.okf}`);
      for (const m of more) assert.ok(r.okf.includes(m), `okf contains ${m}: ${r.okf}`);
    } else assert.equal(r.okf, first);
  });
}

// ------------------------------------------------------------------- R-2

// Broken docs the branch can bring (each gives structure errors).
const BROKEN = [
  (r, i) => write(r, `docs/features/no-fm-${i}.md`, noFm(`features/no-fm-${i}.md`)),
  (r, i) => write(r, `docs/knowledge/rel-${i}.md`, card(`knowledge/rel-${i}.md`, ['../a.md'])),
  (r, i) => write(r, `docs/knowledge/broken-${i}.md`, card(`knowledge/broken-${i}.md`, [`/knowledge/missing-${i}.md`])),
];

test('R-2: every mergeApproved call refused by the OKF check leaves HEAD of development, index, working tree and .claude/state/approvals/ of the main checkout as they were', async () => {
  const rnd = mulberry32(SEED);
  const int = (n) => Math.floor(rnd() * n);
  for (let k = 0; k < 8; k++) {
    const nBroken = 1 + int(3);
    const { root, sha } = build({
      dev: 'clean',
      branch: (r) => {
        for (let i = 0; i < nBroken; i++) BROKEN[int(BROKEN.length)](r, i);
      },
    });
    approve(root, sha);
    // Uncommitted work in the main checkout: untracked files and unstaged edits.
    const dirt = int(4);
    for (let i = 0; i < dirt; i++) {
      const pick = int(4);
      const text = `draft ${k}.${i} ${int(1e6)}\n`;
      if (pick === 0) write(root, `notes-${i}.txt`, text);
      else if (pick === 1) write(root, `docs/draft-${i}.md`, text);
      else if (pick === 2) write(root, 'server/src/a.ts', text);
      else write(root, 'docs/a.md', okFile('a.md', { body: `# a\n\n${text}` }));
    }
    const before = snapshot(root);
    const r = await merge(root);
    assert.equal(r.ok, false, `case ${k}: refused`);
    assert.ok(String(r.reason).startsWith(okfRefusal()), `case ${k}: refused by the OKF check: ${r.reason}`);
    assert.deepEqual(snapshot(root), before, `case ${k}: the main checkout is untouched`);
  }
});

// ------------------------------------------------------------------- R-3

// Docs each side can add after the fork: clean or broken.
const SIDE = [
  (r, tag, i) => write(r, `docs/features/${tag}-${i}.md`, okFile(`features/${tag}-${i}.md`)),
  (r, tag, i) => write(r, `docs/features/${tag}-${i}.md`, noFm(`features/${tag}-${i}.md`)),
  (r, tag, i) => write(r, `docs/knowledge/${tag}-${i}.md`, card(`knowledge/${tag}-${i}.md`, ['../a.md'])),
];

test('R-3: for every accepted merge with docs/index.md in the result, with or without override, the tree the OKF check read (git merge-tree --write-tree) is the tree of the merge commit', async () => {
  const rnd = mulberry32(SEED + 1);
  const int = (n) => Math.floor(rnd() * n);
  for (let k = 0; k < 8; k++) {
    const override = k % 2 === 0 ? OVERRIDE : null;
    // Without override only clean docs: the merge must be accepted.
    const kinds = override ? SIDE.length : 1;
    const nb = int(3);
    const nd = 1 + int(2);
    const { root, sha } = build({
      dev: 'clean',
      branch: (r) => {
        write(r, 'server/src/a.ts', `b${k}\n`);
        for (let i = 0; i < nb; i++) SIDE[int(kinds)](r, 'branch', i);
      },
      devAfter: (r) => {
        for (let i = 0; i < nd; i++) SIDE[int(kinds)](r, 'dev', i);
      },
    });
    const decision = override ? 'DO NOT MERGE' : 'MERGE';
    approve(root, sha, { override, decision });
    const tree = mergeTree(root);
    const errors = treeErrors(root, tree);
    assert.ok(errors, `case ${k}: fixture: the merge result has docs/index.md`);
    const r = await merge(root, decision);
    assert.equal(r.ok, true, `case ${k}: accepted: ${r.reason ?? ''}`);
    assert.equal(git(root, ['rev-parse', 'refs/heads/development^{tree}']), tree, `case ${k}: the merge commit has the merge-tree result`);
    const n = errors.length;
    if (n === 0) assert.equal(r.okf, override ? okfValue('b') : okfValue('d'), `case ${k}`);
    else {
      const prefix = okfValue('a').replace(/\d+/, String(n));
      assert.ok(String(r.okf).startsWith(prefix), `case ${k}: okf starts with ${prefix}: ${r.okf}`);
      const lines = problemLines(r.okf);
      assert.equal(lines.length, Math.min(n, 10), `case ${k}: problem lines: ${r.okf}`);
      for (const e of errors.slice(0, 10)) assert.ok(lines.some((l) => l.includes(`${e.file} ${e.rule}`)), `case ${k}: okf lists ${e.file} ${e.rule}: ${r.okf}`);
    }
  }
});
