// Published pages are temporary: once merge-approved has merged the item, it names the item's pages
// in `temporaryPages`, and the agent deletes each one (the engine only names them; a refused merge
// names none). A page is recorded in the item state with `wf page <kind> <url>`, never linked from
// the doc — the link would go dead. The merge approval carries the record, for a merge run after the
// worktree is gone. An item from before the record still counts its doc links (old headings).
// Run: node scripts/run-tests.mjs temp-pages.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write, git, commitAll, wf } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SLUG = 'pages-go';
const BRANCH = `worktree-${SLUG}`;
const SPEC = 'https://claude.ai/artifact/SpecPage0001';
const SUMMARY = 'https://claude.ai/artifact/SummaryPage02';
const noChecks = () => ({ status: 0 });

function answer(cwd, answers) {
  const questions = Object.keys(answers).map((q) => ({ question: q, header: 'Merge', multiSelect: false, options: [] }));
  return hook(cwd, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    cwd,
    tool_input: { questions },
    tool_response: { questions, answers },
  });
}

// A hotfix item on development: `pages` recorded with `wf page` and `links` appended to its doc (an
// item from before the record), committed, merge question asked and approved.
async function approvedItem(links, pages = {}) {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
  temps.push(root);
  const wt = join(root, '.claude', 'worktrees', BRANCH);
  git(root, ['worktree', 'add', '-q', '-b', BRANCH, wt, 'development']);
  const s = wf(wt, ['start', SLUG, 'hotfix', 'incident']);
  assert.equal(s.status, 0, s.stderr);
  const doc = JSON.parse(readFileSync(join(wt, '.claude/state/current.json'), 'utf8')).artifacts.doc;
  write(wt, 'fix.txt', 'the fix\n');
  const seeded = existsSync(join(wt, doc)) ? readFileSync(join(wt, doc), 'utf8') : '# Hotfix: pages go\n';
  write(wt, doc, `${seeded}\n${links}`);
  commitAll(wt, 'the fix');
  for (const [kind, url] of Object.entries(pages)) {
    const r = wf(wt, ['page', kind, url]);
    assert.equal(r.status, 0, r.stderr);
  }
  const q = wf(wt, ['merge-question']);
  assert.equal(q.status, 0, q.stderr);
  answer(wt, { [q.json.question]: q.json.approve });
  const mod = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  return { root, wt, doc, mod };
}

const BOTH = `## Published spec\n\n${SPEC}\n\n## Published summary\n\n[Summary](${SUMMARY})\n`;

test('legacy doc links: a merged item names both published pages as temporary, spec first', async () => {
  const { root, mod } = await approvedItem(BOTH);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.temporaryPages, [
    { page: 'spec', url: SPEC },
    { page: 'summary', url: SUMMARY },
  ]);
});

test('a merged item with only a summary page names that one (a /hotfix has no spec page)', async () => {
  const { root, mod } = await approvedItem(`## Published summary\n\n${SUMMARY}\n`);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.temporaryPages, [{ page: 'summary', url: SUMMARY }]);
});

test('a merged item with no page link names none', async () => {
  const { root, mod } = await approvedItem('');
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.temporaryPages, undefined);
});

test('a link outside the two headings is no page of the item', async () => {
  const { root, mod } = await approvedItem(`## Notes\n\nhttps://claude.ai/artifact/SomeoneElses\n\n${BOTH}`);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.temporaryPages.map((p) => p.url), [SPEC, SUMMARY]);
});

test('a refused merge names no page: nothing is deleted before the merge', async () => {
  const { root, wt, mod } = await approvedItem(BOTH);
  write(wt, 'late.txt', 'moved after approval\n');
  commitAll(wt, 'late');
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, false);
  assert.equal(r.temporaryPages, undefined);
});

test('the item worktree gone: the pages come from the item doc the merge changed', async () => {
  const { root, wt, mod } = await approvedItem(BOTH);
  git(root, ['worktree', 'remove', '--force', wt]);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: 'MERGE', runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.temporaryPages.map((p) => p.page), ['spec', 'summary']);
});

test('publishedPages: the record first, the doc link for a kind not recorded, each url once', async () => {
  const { publishedPages } = await import('./merge-approved.mjs');
  const doc = `# X\n\n## Published spec\n\n${SPEC}\n\n## Published summary\n\n${SUMMARY}\n\n## Later\n\nhttps://claude.ai/artifact/NotOurs\n`;
  assert.deepEqual(publishedPages(doc), [
    { page: 'spec', url: SPEC },
    { page: 'summary', url: SUMMARY },
  ]);
  const OTHER = 'https://claude.ai/artifact/RecordedSum3';
  assert.deepEqual(publishedPages(doc, { summary: OTHER }), [
    { page: 'spec', url: SPEC },
    { page: 'summary', url: OTHER },
  ]);
  assert.deepEqual(publishedPages(null, { spec: SPEC, summary: SPEC }), [{ page: 'spec', url: SPEC }]);
  assert.deepEqual(publishedPages(''), []);
  assert.deepEqual(publishedPages(null), []);
});

// ------------------------------------------------------------------ the record: wf page

const RECORDED = { summary: SUMMARY };

test('wf page records the link in the item state, and the item doc needs none', async () => {
  const { root, mod } = await approvedItem('', RECORDED);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: null, runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.temporaryPages, [{ page: 'summary', url: SUMMARY }]);
});

test('the merge approval carries the recorded pages: the worktree gone, they still come out', async () => {
  const { root, wt, mod } = await approvedItem('', RECORDED);
  assert.deepEqual(mod.readApproval(root, BRANCH).pages, RECORDED);
  git(root, ['worktree', 'remove', '--force', wt]);
  const r = mod.mergeApproved({ root, branch: BRANCH, decision: 'MERGE', runCheck: noChecks });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.temporaryPages, [{ page: 'summary', url: SUMMARY }]);
});

test('an approval without pages keeps its old shape (no pages key)', async () => {
  const { root, mod } = await approvedItem('');
  assert.equal('pages' in mod.readApproval(root, BRANCH), false);
});

function hotfixTree() {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
  temps.push(root);
  const wt = join(root, '.claude', 'worktrees', BRANCH);
  git(root, ['worktree', 'add', '-q', '-b', BRANCH, wt, 'development']);
  assert.equal(wf(wt, ['start', SLUG, 'hotfix', 'incident']).status, 0);
  return { root, wt };
}

test('wf page refuses a kind the lane does not publish, a link that is no claude.ai page, an extra word', () => {
  const { wt } = hotfixTree();
  const spec = wf(wt, ['page', 'spec', SPEC]);
  assert.notEqual(spec.status, 0);
  assert.match(spec.stderr, /page takes summary for a hotfix/);
  for (const bad of ['', 'https://example.com/x', 'https://claude.ai/', '_(publish the page and paste the link here)_']) {
    const r = wf(wt, ['page', 'summary', bad]);
    assert.notEqual(r.status, 0, bad);
    assert.match(r.stderr, /claude\.ai link/);
  }
  const extra = wf(wt, ['page', 'summary', SUMMARY, 'more']);
  assert.notEqual(extra.status, 0);
  const state = () => JSON.parse(readFileSync(join(wt, '.claude/state/current.json'), 'utf8'));
  assert.equal(state().pages, undefined, 'nothing recorded by a refusal');
  assert.equal(wf(wt, ['page', 'summary', SUMMARY]).status, 0);
  const again = 'https://claude.ai/artifact/Republished04';
  assert.equal(wf(wt, ['page', 'summary', again]).status, 0);
  assert.deepEqual(state().pages, { summary: again }, 'a republish replaces the link');
});

test('the refusals name `wf page`, never a doc heading', async () => {
  const { pageMissing, pageUrl } = await import('./state.mjs');
  assert.match(pageMissing('spec'), /\bpage spec <url>/);
  assert.doesNotMatch(pageMissing('summary'), /##/);
  assert.equal(pageUrl({ pages: { spec: SPEC } }, null, 'spec'), SPEC);
  assert.equal(pageUrl({ pages: { spec: 'not a link' } }, null, 'spec'), null);
  assert.equal(pageUrl({}, `## Published spec\n\n${SPEC}\n`, 'spec'), SPEC, 'an item from before: the doc link');
  assert.equal(pageUrl({}, '## Published spec\n\n- _(publish the page and paste the link here)_\n', 'spec'), null);
});

test('the seeded templates carry no published-page section', () => {
  // The suite mirror holds the en templates as the project's docs/templates.
  for (const t of ['feature', 'fix', 'hotfix', 'retire']) {
    const text = readFileSync(new URL(`../../docs/templates/${t}.md`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /^## Published (spec|summary|plan)\s*$/m, t);
  }
});
