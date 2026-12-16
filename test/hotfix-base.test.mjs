// Hotfix base branch — a /hotfix forks from and merges back into the branch the user chose
// (`branches.hotfixBases`): `development` (default, the normal path) or `main` (emergency).
//   - `wf base-question <slug>` prints the fixed question; answer-gate records the answer;
//     `wf start … hotfix <kind> --base <b>` consumes it, and only then
//   - every diff of the item is computed against its base (tier, risk paths, page facts, OKF, origin)
//   - merge-approved merges into the item's base only — `main` only for a hotfix whose state says so
//   - the merge result names the back-merge and the project's hint (printed, never run)
// Run: node scripts/run-tests.mjs hotfix-base.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write, read, git, commitAll, wf } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const QUESTION = 'Which branch does this hotfix start from and merge back into?';
const DEV_LABEL = 'development (Recommended)';
const MAIN_LABEL = 'main';
const SLUG = 'prod-down';
const BRANCH = `worktree-${SLUG}`;
const HINT = 'scripts/deploy-hotfix.sh --dry-run, then scripts/deploy-hotfix.sh --push';
const STATE = '.claude/state/current.json';
const CHOICE = '.claude/state/base-choice.json';

const twoBaseConfig = (extra = {}) =>
  JSON.stringify(
    {
      branches: {
        base: 'development',
        mainline: ['development', 'main'],
        hotfixBases: ['development', 'main'],
        afterMergeHint: { main: HINT },
        ...extra,
      },
    },
    null,
    2
  ) + '\n';

// The main checkout on `development`; the two bases diverge: `main` holds an earlier hotfix
// (`main-only.txt`) and development a file of its own (`dev-only.txt`). `config` null → no
// gated.config.json (the suite's default config: only `development`).
function repo({ config = twoBaseConfig() } = {}) {
  const files = { 'a.txt': 'a\n', ...(config ? { 'gated.config.json': config } : {}) };
  const root = makeRepo(files, { branch: null });
  temps.push(root);
  git(root, ['checkout', '-q', '-b', 'main']);
  write(root, 'main-only.txt', 'an earlier hotfix, only on main\n');
  commitAll(root, 'earlier hotfix on main');
  git(root, ['checkout', '-q', 'development']);
  write(root, 'dev-only.txt', 'only on development\n');
  commitAll(root, 'development moves on');
  return root;
}

// The item's worktree, forked from `from`.
function worktree(root, from = 'main', branch = BRANCH) {
  const wt = join(root, '.claude', 'worktrees', branch);
  git(root, ['worktree', 'add', '-q', '-b', branch, wt, from]);
  return wt;
}

function answer(cwd, answers, session = 's-1') {
  const questions = Object.keys(answers).map((q) => ({ question: q, header: 'Base', multiSelect: false, options: [] }));
  return hook(cwd, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: session,
    cwd,
    tool_input: { questions },
    tool_response: { questions, answers },
  });
}

const choiceOf = (root) => {
  const raw = read(root, CHOICE);
  return raw === null ? null : JSON.parse(raw);
};
const stateOf = (dir) => {
  const raw = read(dir, STATE);
  return raw === null ? null : JSON.parse(raw);
};

// Ask, answer `label`, start the hotfix in `wt` with --base `base`.
function startOn(root, wt, base, label = base === 'main' ? MAIN_LABEL : DEV_LABEL) {
  const q = wf(root, ['base-question', SLUG]);
  assert.equal(q.status, 0, q.stderr);
  answer(root, { [QUESTION]: label });
  const s = wf(wt, ['start', SLUG, 'hotfix', 'incident', '--base', base]);
  assert.equal(s.status, 0, s.stderr);
  return s;
}

// ------------------------------------------------------------------ the question

test('base-question prints the fixed question and labels, development first and recommended', () => {
  const root = repo();
  const q = wf(root, ['base-question', SLUG]);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.stdout.trim().split('\n').length, 1, 'one JSON line');
  assert.deepEqual(q.json, {
    question: QUESTION,
    header: 'Base',
    options: [
      { label: DEV_LABEL, description: 'Normal path: forks from development, reaches prod with the next promotion.' },
      {
        label: MAIN_LABEL,
        description: 'Emergency: forks from main, merges into main, deploy right after. development must receive main afterwards.',
      },
    ],
  });
});

test('base-question with the default config (only development) is refused: nothing to ask', () => {
  const root = repo({ config: null });
  const q = wf(root, ['base-question', SLUG]);
  assert.notEqual(q.status, 0);
  assert.match(q.stderr, /only development — there is nothing to ask/);
});

test('base-question refuses a slug that is not kebab-case', () => {
  const root = repo();
  const q = wf(root, ['base-question', 'Bad_Slug']);
  assert.notEqual(q.status, 0);
});

test('the answer hook records the chosen base for the slug asked, in this session', () => {
  const root = repo();
  assert.equal(wf(root, ['base-question', SLUG]).status, 0);
  answer(root, { [QUESTION]: MAIN_LABEL });
  const c = choiceOf(root);
  assert.equal(c?.slug, SLUG);
  assert.equal(c?.base, 'main');
  assert.equal(c?.session, 's-1');
  answer(root, { [QUESTION]: DEV_LABEL });
  assert.equal(choiceOf(root)?.base, 'development', 'a new answer replaces the choice');
});

test('the answer hook records nothing without the question asked, from another session, or for a label not offered', () => {
  const root = repo();
  answer(root, { [QUESTION]: MAIN_LABEL });
  assert.equal(choiceOf(root), null, 'no base-question was run');
  assert.equal(wf(root, ['base-question', SLUG]).status, 0);
  answer(root, { [QUESTION]: MAIN_LABEL }, 's-other');
  assert.equal(choiceOf(root), null, 'another session');
  answer(root, { [QUESTION]: 'production' });
  assert.equal(choiceOf(root), null, 'a label the question does not offer');
  answer(root, { [`${QUESTION} `]: MAIN_LABEL });
  assert.equal(choiceOf(root), null, 'another question text');
  answer(root, { [QUESTION]: MAIN_LABEL });
  assert.equal(choiceOf(root)?.base, 'main', 'control: the exact answer records');
});

test('a tool write into the choice file is denied (only the answer hook writes it)', () => {
  const root = repo();
  const r = hook(root, 'guard-stage.mjs', {
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: join(root, CHOICE), content: '{"slug":"prod-down","base":"main"}' },
  });
  assert.equal(r.decision, 'deny', r.stdout);
});

// ------------------------------------------------------------------ start --base

test('start --base main without a recorded answer is refused, and nothing starts', () => {
  const root = repo();
  const wt = worktree(root);
  const s = wf(wt, ['start', SLUG, 'hotfix', 'incident', '--base', 'main']);
  assert.notEqual(s.status, 0);
  assert.match(s.stderr, /no answer to the base question is recorded/);
  assert.match(s.stderr, /base-question prod-down/);
  assert.equal(stateOf(wt), null);
});

test('start --base refuses an answer for another slug, another branch, or a base outside hotfixBases', () => {
  const root = repo();
  const wt = worktree(root);
  assert.equal(wf(root, ['base-question', 'other-item']).status, 0);
  answer(root, { [QUESTION]: MAIN_LABEL });
  let s = wf(wt, ['start', SLUG, 'hotfix', 'incident', '--base', 'main']);
  assert.notEqual(s.status, 0);
  assert.match(s.stderr, /for another item \('other-item'\)/);
  assert.equal(wf(root, ['base-question', SLUG]).status, 0);
  answer(root, { [QUESTION]: DEV_LABEL });
  s = wf(wt, ['start', SLUG, 'hotfix', 'incident', '--base', 'main']);
  assert.notEqual(s.status, 0);
  assert.match(s.stderr, /the user chose development, not main/);
  s = wf(wt, ['start', SLUG, 'hotfix', 'incident', '--base', 'release']);
  assert.notEqual(s.status, 0);
  assert.match(s.stderr, /not in branches\.hotfixBases/);
  assert.equal(stateOf(wt), null);
});

test('start --base main with the recorded answer records base main and uses the choice up', () => {
  const root = repo();
  const wt = worktree(root);
  startOn(root, wt, 'main');
  const st = stateOf(wt);
  assert.equal(st.type, 'hotfix');
  assert.equal(st.base, 'main');
  assert.equal(choiceOf(root), null, 'the choice is consumed');
});

test('start --base main refuses a tree that is not on main (forked from development)', () => {
  const root = repo();
  const wt = worktree(root, 'development');
  assert.equal(wf(root, ['base-question', SLUG]).status, 0);
  answer(root, { [QUESTION]: MAIN_LABEL });
  const s = wf(wt, ['start', SLUG, 'hotfix', 'incident', '--base', 'main']);
  assert.notEqual(s.status, 0);
  assert.match(s.stderr, /git reset --keep main/);
  assert.equal(stateOf(wt), null);
});

test('a project with two hotfix bases refuses a hotfix start without --base (the question comes first)', () => {
  const root = repo();
  const wt = worktree(root);
  const s = wf(wt, ['start', SLUG, 'hotfix', 'small']);
  assert.notEqual(s.status, 0);
  assert.match(s.stderr, /base-question prod-down/);
});

test('default config (hotfixBases unset): no question, the hotfix starts as before with no base of its own', () => {
  const root = repo({ config: null });
  const wt = worktree(root, 'development');
  const s = wf(wt, ['start', SLUG, 'hotfix', 'small']);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(stateOf(wt).base, undefined);
});

for (const type of ['fix', 'feature']) {
  test(`start --base main on a /${type} is refused, even with a recorded answer`, () => {
    const root = repo();
    const wt = worktree(root);
    assert.equal(wf(root, ['base-question', SLUG]).status, 0);
    answer(root, { [QUESTION]: MAIN_LABEL });
    const s = wf(wt, ['start', SLUG, type, '--base', 'main']);
    assert.notEqual(s.status, 0);
    assert.match(s.stderr, /--base is only for a \/hotfix/);
    assert.equal(stateOf(wt), null);
  });
}

// ------------------------------------------------------------------ diffs against the base

// A main-based hotfix item with one committed change (`fix.txt`).
function mainItem() {
  const root = repo();
  const wt = worktree(root);
  startOn(root, wt, 'main');
  write(wt, 'fix.txt', 'the fix\n');
  commitAll(wt, 'the fix');
  return { root, wt };
}

test('changed files and tier of a main-based hotfix are computed against main: no other branch\'s file is the item\'s', async () => {
  const { wt } = mainItem();
  const { changedFiles, tierOf } = await import(join(wt, '.claude/hooks/risk-paths.mjs'));
  const files = changedFiles(wt);
  assert.deepEqual(files, ['fix.txt']);
  assert.deepEqual(tierOf(wt).files, ['fix.txt']);
  // Control: the same tree diffed against development carries main's earlier hotfix.
  assert.ok(changedFiles(wt, 'development').includes('main-only.txt'), 'control: the fixture diverges');
});

test('the summary facts of a main-based hotfix diff against main and name the base', () => {
  const { wt } = mainItem();
  const r = spawnSync(process.execPath, [join(wt, '.claude/hooks/summary-facts.mjs')], { cwd: wt, encoding: 'utf8' });
  const facts = JSON.parse(r.stdout);
  assert.equal(facts.base.ref, 'main');
  assert.equal(facts.base.item, 'main');
  assert.equal(facts.base.backTo, 'development');
  const paths = facts.diff.files.map((f) => f.path);
  assert.ok(paths.includes('fix.txt'), paths.join(', '));
  assert.ok(!paths.includes('dev-only.txt'), paths.join(', '));
  assert.ok(!paths.includes('main-only.txt'), paths.join(', '));
});

test('the OKF and the fork point of a main-based hotfix use main; a development hotfix keeps development', async () => {
  const { root, wt } = mainItem();
  const { treeBase } = await import(join(wt, '.claude/hooks/config.mjs'));
  const { forkBase } = await import(join(wt, '.claude/hooks/gate-diff.mjs'));
  assert.equal(treeBase(wt), 'main');
  assert.equal(forkBase(wt), git(root, ['rev-parse', 'refs/heads/main']));
  const other = worktree(root, 'development', 'worktree-normal');
  assert.equal(treeBase(other), 'development');
});

test('summary page: the decision card names the base and the findings start with the mandatory back-merge', async () => {
  const { baseLine, backMergeLine, renderPage } = await import('./summary-page.mjs');
  const main = { base: { ref: 'main', commit: 'x', item: 'main', backTo: 'development' } };
  assert.equal(baseLine(main), 'Base: main — emergency path');
  assert.match(backMergeLine(main), /merge main into development/);
  const dev = { base: { ref: 'development', commit: 'x', item: 'development' } };
  assert.equal(baseLine(dev), 'Base: development — normal path');
  assert.equal(backMergeLine(dev), null);
  assert.equal(baseLine({ base: { ref: 'development', commit: 'x' } }), null, 'an item with no base of its own: no line');
  assert.equal(typeof renderPage, 'function');
});

test('origin attributes a commit to the hotfix that merged it into main', async () => {
  const { root, wt } = mainItem();
  const fixSha = git(wt, ['rev-parse', 'HEAD']);
  write(wt, `docs/hotfixes/2026-01-01-${SLUG}.md`, '# Hotfix: prod down\n');
  commitAll(wt, 'doc');
  git(root, ['checkout', '-q', 'main']);
  git(root, ['merge', '-q', '--no-ff', '-m', `Merge branch '${BRANCH}' into main`, BRANCH]);
  const { resolveOriginItem } = await import(join(root, '.claude/hooks/origin.mjs'));
  assert.equal(resolveOriginItem(fixSha, { cwd: root }), SLUG);
});

test('config: hotfixBases and afterMergeHint must name mainline branches', async () => {
  const { checkConfig } = await import('./config.mjs');
  assert.deepEqual(checkConfig({ branches: { hotfixBases: ['development', 'main'], afterMergeHint: { main: 'x' } } }), []);
  assert.ok(checkConfig({ branches: { hotfixBases: ['development', 'prod'] } }).some((p) => /'prod' is not in branches\.mainline/.test(p)));
  assert.ok(checkConfig({ branches: { hotfixBases: [] } }).some((p) => /hotfixBases/.test(p)));
  assert.ok(checkConfig({ branches: { afterMergeHint: { prod: 'x' } } }).some((p) => /afterMergeHint: 'prod'/.test(p)));
  assert.ok(checkConfig({ branches: { afterMergeHint: { main: '' } } }).some((p) => /afterMergeHint\.main/.test(p)));
});

// ------------------------------------------------------------------ the merge

const noChecks = () => ({ status: 0 });

// A finished main-based hotfix (or the `state` given) in its worktree, the merge question asked and
// answered with its approve label. Returns what merge-approved needs.
async function approvedItem({ state } = {}) {
  const { root, wt } = mainItem();
  if (state) write(wt, STATE, JSON.stringify({ ...stateOf(wt), ...state }));
  const q = wf(wt, ['merge-question']);
  if (q.status !== 0) return { root, wt, q };
  answer(wt, { [q.json.question]: q.json.approve });
  const mod = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  return { root, wt, q, mod };
}

test('merge-question of a main-based hotfix names main, and the approval records it', async () => {
  const { root, q, mod } = await approvedItem();
  assert.equal(q.status, 0, q.stderr);
  assert.match(q.json.question, new RegExp(`^Merge ${BRANCH} @ [0-9a-f]{8} into main\\? Page: `));
  assert.equal(mod.readApproval(root, BRANCH)?.base, 'main');
});

test('merge-approved: base main + HEAD main → merges into main and prints the back-merge and the hint', async () => {
  const { root, mod } = await approvedItem();
  git(root, ['checkout', '-q', 'main']);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.into, 'main');
  assert.deepEqual(r.next, ['main now ahead of development: merge main into development next', HINT]);
  assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', `refs/heads/${BRANCH}`, 'refs/heads/main'], { cwd: root }).status, 0);
  assert.notEqual(
    spawnSync('git', ['merge-base', '--is-ancestor', `refs/heads/${BRANCH}`, 'refs/heads/development'], { cwd: root }).status,
    0,
    'development is untouched'
  );
});

test('merge-approved: base main + HEAD development → refused, development as it was', async () => {
  const { root, mod } = await approvedItem();
  const before = git(root, ['rev-parse', 'refs/heads/development']);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.match(r.reason, /goes only into main: HEAD is on development/);
  assert.equal(git(root, ['rev-parse', 'refs/heads/development']), before);
});

test('merge-approved: an item based on development + HEAD main → refused (as before)', async () => {
  const root = repo();
  const wt = worktree(root, 'development');
  startOn(root, wt, 'development');
  write(wt, 'fix.txt', 'the fix\n');
  commitAll(wt, 'the fix');
  const q = wf(wt, ['merge-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.match(q.json.question, / into development\? /);
  answer(wt, { [q.json.question]: q.json.approve });
  const mod = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  git(root, ['checkout', '-q', 'main']);
  const before = git(root, ['rev-parse', 'refs/heads/main']);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.match(r.reason, /goes only into development: HEAD is on main/);
  assert.equal(git(root, ['rev-parse', 'refs/heads/main']), before);
});

test('merge-approved: a /fix whose state was forged to base main → refused on main, and no merge question either', async () => {
  const { root, q, mod } = await approvedItem({ state: { type: 'fix' } });
  assert.notEqual(q.status, 0, 'merge-question refuses the forged base');
  assert.match(q.stderr, /only a \/hotfix chooses one/);
  const m = mod ?? (await import(join(root, '.claude/hooks/merge-approved.mjs')));
  git(root, ['checkout', '-q', 'main']);
  const before = git(root, ['rev-parse', 'refs/heads/main']);
  const r = m.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.match(r.reason, /only a \/hotfix chooses one/);
  assert.equal(git(root, ['rev-parse', 'refs/heads/main']), before);
});

test('merge-approved: an approval for development does not merge a main-based hotfix', async () => {
  const { root, wt, mod } = await approvedItem();
  // The user's approval names development (an approval of an older question shape).
  const file = mod.approvalPath(root, BRANCH);
  const a = JSON.parse(read(root, file.slice(root.length + 1)));
  write(root, file.slice(root.length + 1), JSON.stringify({ ...a, base: 'development' }));
  git(root, ['checkout', '-q', 'main']);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.match(r.reason, /is for a merge into development, not main/);
  assert.ok(existsSync(join(wt, STATE)));
});

test('a plain git merge on development of a branch approved into main is denied', async () => {
  const { root } = await approvedItem();
  const r = hook(root, 'guard-stage.mjs', {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: `git merge ${BRANCH}` },
  });
  assert.equal(r.decision, 'deny', r.stdout);
  assert.match(r.reason, /approved merging .* into main, not development/);
});

test('wf sync of a main-based hotfix merges main, never development', () => {
  const { root, wt } = mainItem();
  git(root, ['checkout', '-q', 'main']);
  write(root, 'main-later.txt', 'main moved on\n');
  commitAll(root, 'main moves on');
  git(root, ['checkout', '-q', 'development']);
  const s = wf(wt, ['sync']);
  assert.equal(s.status, 0, s.stderr);
  assert.ok(existsSync(join(wt, 'main-later.txt')), 'main came in');
  assert.ok(!existsSync(join(wt, 'dev-only.txt')), 'development did not');
});

test('okf-migrate --stamp of a main-based hotfix takes main as its base by default', async () => {
  const { root, wt } = mainItem();
  write(wt, 'docs/index.md', '# Docs\n');
  // Without the item's base the default would be `development`: renamed away, it cannot be the base.
  git(root, ['branch', '-m', 'development', 'dev-renamed']);
  const { migrateBundle } = await import('../../scripts/okf-migrate.mjs');
  assert.doesNotThrow(() => migrateBundle({ root: join(wt, 'docs'), stamp: true, check: true }));
  assert.throws(() => migrateBundle({ root: join(wt, 'docs'), stamp: true, check: true, base: 'development' }), /--stamp without a base/);
});

test('a merge question into main is an approval question (never recorded as an interview answer)', async () => {
  const { isApprovalQuestion } = await import('./interview.mjs');
  const state = { slug: BRANCH };
  assert.equal(isApprovalQuestion(`Merge ${BRANCH} @ 0123abcd into main? Page: MERGE`, state), true);
  assert.equal(isApprovalQuestion(`Merge ${BRANCH} @ 0123abcd into development? Page: MERGE`, state), true);
});
