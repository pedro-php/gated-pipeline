// Published pages are temporary: once merge-approved has merged the item, it names the pages the
// item doc links (`## Published spec`, `## Published summary`) in `temporaryPages`, read from the
// doc as merged. The agent deletes each one; the engine only names them. A refused merge names none.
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

// A hotfix item on development whose doc carries `links` (appended), committed and approved.
async function approvedItem(links) {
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
  const q = wf(wt, ['merge-question']);
  assert.equal(q.status, 0, q.stderr);
  answer(wt, { [q.json.question]: q.json.approve });
  const mod = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  return { root, wt, doc, mod };
}

const BOTH = `## Published spec\n\n${SPEC}\n\n## Published summary\n\n[Summary](${SUMMARY})\n`;

test('a merged item names both published pages as temporary, spec first', async () => {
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

test('publishedPages reads the links under each heading, once each', async () => {
  const { publishedPages } = await import('./merge-approved.mjs');
  const doc = `# X\n\n## Published spec\n\n${SPEC}\n${SPEC}\n\n## Published summary\n\n${SUMMARY}\n\n## Later\n\nhttps://claude.ai/artifact/NotOurs\n`;
  assert.deepEqual(publishedPages(doc), [
    { page: 'spec', url: SPEC },
    { page: 'summary', url: SUMMARY },
  ]);
  assert.deepEqual(publishedPages(''), []);
  assert.deepEqual(publishedPages(null), []);
});
