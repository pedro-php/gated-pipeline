// Feature: published-summary-decision — the page renderer.
// The page is generated, not hand-filled: these tests read the HTML that
// `summary-page.mjs` writes for a fixture repo and pin its shape.
// Run: node --test .claude/hooks/summary-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_MODULES } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };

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
  const root = mkdtempSync(join(tmpdir(), 'wt-page-'));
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

function start(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'feature', 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  return JSON.parse(r.stdout);
}

// Outside the repo, like the scratchpad: a page written inside it would be a
// new untracked file in the next render's facts.
function render(root, extra = []) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-page-out-')), 'summary.html');
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-page.mjs'), '--out', out, ...extra], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  assert.equal(r.status, 0, r.stderr);
  return readFileSync(out, 'utf8');
}

const DOC = `# Feature: item x

## Specifications
- [x] **AC-1** — first
- [ ] **AC-2** — no test

## Validation
- Scope: specific · **Gate tier: reduced** — UI only
- Result: PASS

### Gate rounds

| round | finding | lens | category | RED test | result |
|---|---|---|---|---|---|
| 1 | [major] a.ts:1 — something | adversarial | A | a.spec.ts › x | CONFIRMED |

## In short
The reviewer now sees the total before sending.

## What changed
- The reviewer sees <script>alert(1)</script> the total

## Visual proof
- no visual proof — e2e did not run on this machine

## Pre-mortem
- wrong total → complaint
- late webhook

## Rollback
- **Signal:** 5xx on /invoices
- **Threshold:** 1% for 10 min

## Not tested
- real payment provider

## Decisions
- cents — avoids IEEE754 — nothing changes in the data

## Outcome and next steps
- **E2E coverage:** NO — UI only
- **Deferred work**: tooltip
`;

function fixture({ frontend = false } = {}) {
  const root = makeRepo();
  const state = start(root);
  put(root, state.artifacts.doc, DOC);
  put(root, 'server/src/a.spec.ts', "it('AC-1: first', () => {});\n");
  if (frontend) put(root, 'frontend/src/Invoice.tsx', 'export const Invoice = () => null;\n');
  return root;
}

// Text between two <h2> headings, for "is X inside section Y" checks.
function h2s(html) {
  return [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
}
function sectionOf(html, title) {
  const i = html.indexOf(`>${title}</h2>`);
  assert.ok(i !== -1, `section ${title} not found`);
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i, next === -1 ? undefined : next);
}

test('AC-1: renders a whole page to --out, the same bytes for the same facts except the time stamp', () => {
  const root = fixture();
  const strip = (h) => h.replace(/<time[^>]*>[\s\S]*?<\/time>/g, '<time/>');
  const a = render(root);
  const b = render(root);
  // Post-cap, user decision of 09-21: the Artifact service wraps the page in its
  // own doctype/html/head/body — the page brings only <title>, <style>, content.
  assert.match(a, /^<title>/);
  assert.ok(!/<\/?(html|head|body)\b/i.test(a), 'no document wrapper of its own');
  assert.equal(strip(a), strip(b));
});

test('AC-2: doc text is escaped — a <script> in the prose is text, never an element', () => {
  const html = render(fixture());
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('AC-3: no HTML comments, one doctype, and the shell stylesheet is reused', () => {
  const html = render(fixture());
  assert.ok(!html.includes('<!--'), 'no comment may reach the published page');
  assert.equal(html.match(/<!doctype/gi), null, 'the service adds the one doctype');
  const shell = readFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), 'utf8');
  const css = shell.match(/<style>([\s\S]*?)<\/style>/)[1].trim();
  assert.ok(html.includes(css), 'the stylesheet is the shell one, byte for byte');
});

// summary-three-sections (user decision of 09-22): only the first three sections stay.
// gate-convergence-v2 (user decision of 09-24): plus Findings and next steps.
// token-ledger AC-8: Token cost always follows Findings and next steps.
test('AC-4: sections come in contract order — Decision, In short, What changed, Findings and next steps, then Token cost (token-ledger AC-8) and nothing else', () => {
  const html = render(fixture({ frontend: true }));
  assert.deepEqual(h2s(html), ['Decision', 'In short', 'What changed', 'Findings and next steps', 'Token cost']);
});

test('AC-5 AC-6: the decision block shows the computed verdict, its reasons and the action', () => {
  const html = render(fixture());
  const sec = sectionOf(html, 'Decision');
  assert.match(sec, /DO NOT MERGE/);
  assert.match(sec, /AC-2/);
});
