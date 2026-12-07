// Feature: summary-short-on-top — a short paragraph of what was done, right
// after the merge decision on the summary page.
// Every AC is named as `summary-short AC-n` so it never matches the older
// feature's AC ids in the neighbouring test files.
// Run: node --test .claude/hooks/summary-short.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage } from './summary-page.mjs';
import { missingProse } from './state.mjs';
import { HOOK_MODULES } from './test-kit.mjs';
import { protocolText } from './protocol-slices.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };
const LINK = 'https://claude.ai/artifact/Fx7exampleLinkFixture0';
const SUMMARY = 'The editor now sees the word count before publishing the draft; the `count.service` counts in characters.';

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'wt-summary-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // gate-convergence-v2: summary-facts may import its gate siblings now.
  for (const f of HOOK_MODULES) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), join(root, 'docs', 'templates', 'artifact-page.html'));
  sh(root, 'git', ['init', '-q', '-b', 'development']);
  sh(root, 'git', ['config', 'user.email', 't@t']);
  sh(root, 'git', ['config', 'user.name', 't']);
  writeFileSync(join(root, 'README.md'), 'base\n');
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', 'base']);
  sh(root, 'git', ['checkout', '-qb', 'work']);
  return root;
}

function run(root, script, args = []) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], { cwd: root, encoding: 'utf8', env: ENV });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { ...r, json };
}

// `summary` is the raw body of `## In short`; null leaves the heading out.
function doc(summary) {
  return [
    '# Feature: item x',
    '',
    '## Specifications',
    '- [x] **AC-1** — first',
    '',
    ...(summary === null ? [] : ['## In short', summary, '']),
    '## What changed',
    '- the editor sees the count',
    '',
    '## Pre-mortem',
    '- wrong count → complaint',
    '',
    '## Rollback',
    '- **Signal:** 5xx on /count',
    '- **Threshold:** 1% for 10 min',
    '',
    // gate-convergence-v2 AC-15: finish also asks for this section.
    '## Findings and next steps',
    '- measure the count in production',
    '',
    '## Published summary',
    `- ${LINK}`,
    '',
  ].join('\n');
}

function item(summary) {
  const root = makeRepo();
  const { json } = run(root, 'wf.mjs', ['start', 'item-x', 'feature', 'auto']);
  put(root, json.artifacts.doc, doc(summary));
  return root;
}

function facts(root) {
  const r = run(root, 'summary-facts.mjs');
  assert.equal(r.status, 0, r.stderr);
  return r.json;
}

function page(root) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-summary-out-')), 'summary.html');
  const r = run(root, 'summary-page.mjs', ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(out, 'utf8');
}

const h2s = (html) => [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
function sectionOf(html, title) {
  const i = html.indexOf(`>${title}</h2>`);
  assert.ok(i !== -1, `section ${title} not found`);
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i, next === -1 ? undefined : next);
}

// ------------------------------------------------------------------- AC-1
test('summary-short AC-1: prose.summary is the paragraph under ## In short, lines joined, comments out', () => {
  const f = facts(item(`<!-- template instruction -->\nThe editor now sees the word count\nbefore publishing.`));
  assert.equal(f.prose.summary, 'The editor now sees the word count before publishing.');
  assert.ok(!f.missing.some((m) => /In short/.test(m)), JSON.stringify(f.missing));
});

test('summary-short AC-1: ## Published summary is never read as the summary', () => {
  const f = facts(item(null));
  assert.equal(f.prose.summary, null);
});

for (const [label, body] of [
  ['absent', null],
  ['angle placeholder', '<2–4 sentences: what was done>'],
  ['italic placeholder', '_(write the summary)_'],
  ['only a comment', '<!-- instruction only -->'],
]) {
  test(`summary-short AC-1 AC-3: ${label} → prose.summary null and a gap in missing`, () => {
    const f = facts(item(body));
    assert.equal(f.prose.summary, null);
    assert.ok(f.missing.some((m) => /In short/.test(m)), JSON.stringify(f.missing));
  });
}

// ------------------------------------------------------------------- AC-2
test('summary-short AC-2: In short is the second section of <main>, between Decision and What changed', () => {
  const html = page(item(SUMMARY));
  const main = html.slice(html.indexOf('<main>'));
  const seen = h2s(main);
  assert.deepEqual(seen.slice(0, 3), ['Decision', 'In short', 'What changed'], `order was ${seen}`);
  const sec = sectionOf(html, 'In short');
  assert.match(sec, /The editor now sees the word count before publishing the draft/);
  assert.match(sec, /<code>count\.service<\/code>/);
});

test('summary-short AC-2: summary text is escaped — HTML in it is text, never an element', () => {
  const f = { ...baseFacts(), prose: { ...baseFacts().prose, summary: 'does <img src=x onerror=alert(1)> and `a<b`' } };
  const sec = sectionOf(renderPage(f), 'In short');
  assert.ok(!sec.includes('<img'), sec);
  assert.ok(sec.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(sec.includes('<code>a&lt;b</code>'));
});

// ------------------------------------------------------------------- AC-3
test('summary-short AC-3: no summary → the section is still rendered, marked missing', () => {
  const sec = sectionOf(renderPage(baseFacts()), 'In short');
  assert.match(sec, /missing/);
});

// ------------------------------------------------------------------- AC-4
test('summary-short AC-4: 600 characters is short enough; 601 is not', () => {
  const at = 'a'.repeat(600);
  const over = 'a'.repeat(601);
  assert.ok(!missingProse(doc(at)).some((m) => /In short/.test(m)));
  const miss = missingProse(doc(over));
  assert.ok(miss.includes('## In short (max. 600 characters)'), JSON.stringify(miss));
});

test('summary-short AC-4: the limit counts the joined paragraph, not a single line', () => {
  const twoLines = `${'a'.repeat(400)}\n${'b'.repeat(400)}`;
  assert.ok(missingProse(doc(twoLines)).includes('## In short (max. 600 characters)'));
});

// summary-three-sections (user decision 22/09; hotfix summary-page-1000): the whole page fits in 1000
// characters, so the page now cuts an over-long summary; `finish` still refuses it.
// pipeline-examples-autonomy AC-36: the page budget is 2000 visible characters now, so the
// fixture has to overflow that (2403 characters) for the cut to be the page's doing.
test('summary-short AC-4: an over-long summary lands in missing and is cut on the page', () => {
  const long = `${'word '.repeat(480)}end`;
  const root = item(long);
  const f = facts(root);
  assert.equal(f.prose.summary, long);
  assert.ok(f.missing.some((m) => /In short/.test(m) && /600/.test(m)), JSON.stringify(f.missing));
  const sec = sectionOf(page(root), 'In short');
  assert.ok(!sec.includes(long), 'the text is cut');
  assert.match(sec, /…/);
});

test('summary-short AC-4: a summary within the limit carries no warning', () => {
  const sec = sectionOf(page(item(SUMMARY)), 'In short');
  assert.doesNotMatch(sec, /600 characters|missing/);
});

// ------------------------------------------------------------------- AC-5
for (const [label, body] of [
  ['absent', null],
  ['placeholder', '<2–4 sentences>'],
  ['over 600 characters', 'x'.repeat(601)],
]) {
  test(`summary-short AC-5: finish refuses a linked page whose ## In short is ${label}`, () => {
    const root = item(body);
    const r = run(root, 'wf.mjs', ['finish']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /In short/);
    assert.equal(run(root, 'wf.mjs', ['get']).json.item, 'item-x', 'refusing does not archive');
  });
}

test('summary-short AC-5: finish goes through with a short summary', () => {
  const r = run(item(SUMMARY), 'wf.mjs', ['finish']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.finished, 'item-x');
});

test('summary-short AC-5: finish --no-summary still passes without it', () => {
  const r = run(item(null), 'wf.mjs', ['finish', '--no-summary', 'incident']);
  assert.equal(r.status, 0, r.stderr);
});

// ------------------------------------------------------------------- AC-6
for (const t of ['feature', 'fix', 'hotfix']) {
  test(`summary-short AC-6: ${t}.md asks for ## In short with the limit, before ## What changed`, () => {
    const md = readFileSync(join(REPO, 'docs', 'templates', `${t}.md`), 'utf8');
    const i = md.search(/^## In short\s*$/m);
    assert.ok(i !== -1, `${t}.md lacks ## In short`);
    assert.ok(i < md.search(/^## What changed\s*$/m), 'In short comes first, like on the page');
    const body = md.slice(i, md.indexOf('\n## ', i + 1));
    assert.match(body, /600/);
  });
}

test('summary-short AC-6: pipeline.md and the hotfix skill name the section', () => {
  // The protocol's rule text moved word for word from pipeline.md into the
  // protocol slices (token-diet AC-9): read it from there.
  const pipeline = protocolText(REPO);
  const hotfix = readFileSync(join(REPO, '.claude', 'skills', 'hotfix', 'SKILL.md'), 'utf8');
  assert.match(pipeline, /\*\*Decision\*\*[^|]*·\s*\*\*In short\*\*[^|]*·\s*\*\*What changed\*\*/, 'contract order in the Summary row');
  assert.match(pipeline, /`## In short`/);
  assert.match(hotfix, /In short/);
});

// The smallest facts object renderPage accepts.
function baseFacts() {
  return {
    item: 'x',
    type: 'feature',
    created: '2026-09-21',
    title: 'x',
    doc: 'docs/features/x.md',
    base: { ref: 'development' },
    stamp: { branch: 'work', head: 'abc1234', dirty: false, merged: false, generatedAt: '2026-09-21T00:00:00.000Z' },
    decision: { verdict: 'MERGE', action: 'merge', reasons: [], conditions: [] },
    gate: { verdict: 'PASS', tier: 'reduced', scope: 'specific', rounds: 1, roundCap: 3, rows: [] },
    deltas: { testFilesAdded: 0, testFilesChanged: 0, testCasesAdded: 0, testCasesRemoved: 0 },
    acEvidence: [],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    readingGuide: [],
    doubts: { refuted: [], notReproduced: [], notTested: [] },
    visual: { frontendTouched: false, candidates: [] },
    prose: {
      summary: null,
      changed: [],
      visual: { images: [], declared: null },
      premortem: [],
      rollback: { signal: null, threshold: null },
      notTested: [],
      decisions: [],
    },
    diff: { files: [], totals: { files: 0 } },
    e2e: null,
    deferred: [],
    missing: [],
  };
}
