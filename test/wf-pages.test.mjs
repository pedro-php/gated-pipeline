// Feature: published pages — the closing summary page.
// The guard exists because this step is the one an agent silently skips, so
// each test here must fail when its guard is reverted.
// Run: node --test .claude/hooks/wf-pages.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const LINK = 'https://claude.ai/public/artifacts/abc-123';
// The prose the summary page is rendered from (summary-published-decision AC-19):
// `finish` refuses a linked page whose doc has none of it (gate-convergence-v2
// AC-15: Findings and next steps included).
const PROSE = `
## In short
Users see the size of an export before they start the download.

## What changed
- users see the size before they start

## Pre-mortem
- wrong size → support tickets about exports

## Rollback
- **Signal:** 5xx on /export
- **Threshold:** 1% for 10 min

## Findings and next steps
- measure export completion after the merge
`;

function makeTree() {
  const root = mkdtempSync(join(tmpdir(), 'wt-pages-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf imports its sibling check modules, so copy them all.
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  return root;
}

function wf(root, args) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { ...r, json };
}

// defect-origin-trace AC-5.e: a fix started here drops the `origin` mark, so
// finish skips the `## Origin` check (pinned in wf.test.mjs) and these tests keep
// pinning the summary page.
function startFix(root) {
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  const statePath = join(root, '.claude', 'state', 'current.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  delete state.origin;
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  return started;
}

// The doc the guards read. `body` is appended after the skeleton so each test
// controls exactly which published section exists.
function writeDoc(root, docPath, body = '') {
  const abs = join(root, docPath);
  mkdirSync(dirname(abs), { recursive: true });
  // pipeline-pl-1-33: a spec that passes the specs→tests checks (Failure per AC,
  // Interface, answered sample questions), so these tests keep pinning pages.
  writeFileSync(
    abs,
    `# Item\n\n## Specifications\n- [ ] **AC-1** — something · **Failure:** nothing happens\n\n## Interface\n- _(none)_\n\n## Sample questions\n- _(none)_\n${body}\n`,
  );
  return abs;
}

// pipeline-examples-autonomy: the spec page is no longer gated by a mode —
// it is always published and approved by a question. Those guards (AC-8 to
// AC-11) are pinned in spec-approval.test.mjs; this file keeps the summary page.

test('the URL shape the Artifact tool actually returns is accepted', () => {
  const root = makeTree();
  const { json } = startFix(root);
  writeDoc(root, json.artifacts.doc, `${PROSE}\n## Published summary\n- https://claude.ai/artifact/Fx7exampleLinkFixture0\n`);
  assert.equal(wf(root, ['finish']).status, 0);
});

test('finish refuses while no summary page is linked', () => {
  const root = makeTree();
  const { json } = startFix(root);
  writeDoc(root, json.artifacts.doc);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /page summary <url>/);
  // Refusing must not archive: `get` still finds the item to fix.
  assert.equal(wf(root, ['get']).json.item, 'x');
});

test('finish goes through once the summary link is in the doc', () => {
  const root = makeTree();
  const { json } = startFix(root);
  writeDoc(root, json.artifacts.doc, `${PROSE}\n## Published summary\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 0);
  assert.equal(r.json.finished, 'x');
});

test('finish --no-summary needs a reason, and the waiver is archived with the item', () => {
  const root = makeTree();
  const { json } = startFix(root);
  writeDoc(root, json.artifacts.doc);
  assert.equal(wf(root, ['finish', '--no-summary']).status, 1);
  const r = wf(root, ['finish', '--no-summary', 'no network']);
  assert.equal(r.status, 0);
  assert.equal(r.json.summaryWaived, 'no network');
  const archived = readFileSync(
    join(root, '.claude', 'state', 'archive', `${json.created}-x.json`),
    'utf8'
  );
  assert.match(archived, /no network/);
});

test('AC-19: finish refuses a linked page whose doc lacks the prose sections, naming each one', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  writeDoc(root, json.artifacts.doc, `\n## Published summary\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /What changed/);
  assert.match(r.stderr, /Pre-mortem/);
  assert.match(r.stderr, /Signal/);
  assert.equal(wf(root, ['get']).json.item, 'x', 'refusing must not archive');
});

test('AC-19: template placeholders do not count as prose', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  const placeholders = `
## What changed
<!-- 3–6 lines in product terms -->
- <visible change, in product terms>

## Pre-mortem
- <likely cause → signal that gives it away>

## Rollback
- **Signal:** <metric, log or symptom that calls for a rollback>
- **Threshold:** <from how much, for how long>
`;
  writeDoc(root, json.artifacts.doc, `${placeholders}\n## Published summary\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /What changed/);
  assert.match(r.stderr, /Pre-mortem/);
  assert.match(r.stderr, /Signal/);
});

test('AC-19: only the missing sections are named', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  const noSignal = PROSE.replace('- **Signal:** 5xx on /export\n', '');
  writeDoc(root, json.artifacts.doc, `${noSignal}\n## Published summary\n- ${LINK}\n`);
  const r = wf(root, ['finish']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Signal/);
  assert.doesNotMatch(r.stderr, /What changed|Pre-mortem/);
});

test('AC-19: --no-summary still finishes without any prose', () => {
  const root = makeTree();
  const { json } = wf(root, ['start', 'x', 'feature', 'auto']);
  writeDoc(root, json.artifacts.doc);
  assert.equal(wf(root, ['finish', '--no-summary', 'incident']).status, 0);
});
