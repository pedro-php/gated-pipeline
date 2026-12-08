// Fix: summary-placeholder-residual — a template placeholder line left next to
// real prose in `## In short` must not survive into the summary.
// Run: node --test .claude/hooks/summary-placeholder.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summaryText, missingProse, SUMMARY_TOO_LONG } from './state.mjs';
import { HOOK_MODULES } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };

// `summary` is the raw body of `## In short`.
function doc(summary) {
  return [
    '# Fix: item x',
    '',
    '## In short',
    summary,
    '',
    '## What changed',
    '- something',
    '',
    '## Pre-mortem',
    '- a → b',
    '',
    '## Rollback',
    '- **Signal:** 5xx',
    '',
    // gate-convergence-v2 AC-15: finish also asks for this section.
    '## Findings and next steps',
    '- something to follow',
    '',
    '## Published summary',
    '- https://claude.ai/artifact/Fx7exampleLinkFixture0',
    '',
  ].join('\n');
}

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// A throwaway repo with an active item whose doc is `text`.
function item(text) {
  const root = mkdtempSync(join(tmpdir(), 'wt-placeholder-'));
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
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'fix', 'auto'], { cwd: root, encoding: 'utf8', env: ENV });
  const path = join(root, JSON.parse(r.stdout).artifacts.doc);
  // defect-origin-trace AC-5.e: without the `origin` mark finish skips the
  // `## Origin` check, which is not what this file pins (wf.test.mjs does).
  const statePath = join(root, '.claude', 'state', 'current.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  delete state.origin;
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return root;
}
const run = (root, script, args = []) =>
  spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], { cwd: root, encoding: 'utf8', env: ENV });

test('summary-placeholder AC-1: a <…> line above the prose is dropped', () => {
  assert.equal(summaryText(doc('<…>\nDid X for real.')), 'Did X for real.');
  assert.ok(!missingProse(doc('<…>\nDid X for real.')).some((m) => /In short/.test(m)));
});

test('summary-placeholder AC-1: the published page does not show the placeholder', () => {
  const root = item(doc('<2–4 sentences: what was done>\nDid X for real.'));
  const out = join(mkdtempSync(join(tmpdir(), 'wt-placeholder-out-')), 'summary.html');
  const r = run(root, 'summary-page.mjs', ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(out, 'utf8');
  const i = html.indexOf('>In short</h2>');
  const sec = html.slice(i, html.indexOf('<h2', i + 1));
  assert.match(sec, /<p>Did X for real\.<\/p>/);
  assert.doesNotMatch(sec, /2–4 sentences/);
});

for (const [label, body] of [
  ['below the prose', 'Did X for real.\n<…>'],
  ['between two prose lines', 'Did X\n<…>\nfor real.'],
  ['in the _(…)_ form', '_(write the summary)_\nDid X for real.'],
]) {
  test(`summary-placeholder AC-2: a placeholder ${label} is dropped`, () => {
    assert.equal(summaryText(doc(body)), 'Did X for real.');
  });
}

test('summary-placeholder AC-3: only placeholder lines → null, gap, finish refuses', () => {
  // Ends in `_(…)_` on purpose: joined, `<…> <another> _(…)_` is neither `<…>` nor
  // `_(…)_` as a whole, so only a per-line check catches it.
  const text = doc('<…>\n<another instruction>\n_(write the summary)_');
  assert.equal(summaryText(text), null);
  assert.ok(missingProse(text).includes('## In short'));
  const r = run(item(text), 'wf.mjs', ['finish']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /In short/);
});

test('summary-placeholder AC-4: a dropped placeholder does not count toward the 600 limit', () => {
  const prose = 'a'.repeat(590);
  const text = doc(`<2–4 sentences, one paragraph, up to 600 characters>\n${prose}`);
  assert.equal(summaryText(text), prose);
  assert.ok(!missingProse(text).includes(SUMMARY_TOO_LONG));
});
