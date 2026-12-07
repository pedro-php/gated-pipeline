// Item token-ledger — defects found against the real repo and real transcripts (merge subject, unpriced total,
// hotfix start stage, stage token, mergeCost doc choice).
// Run: node --test .claude/hooks/token-ledger-real.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withWorld, callLine, docText, iso } from './token-ledger-kit.mjs';
import { inferEvents, mergeCost, parseSection, renderSection } from './token-ledger.mjs';
import { renderPage } from './summary-page.mjs';
import { decide } from './summary-facts.mjs';

const gitIn = (repo, args, date) =>
  execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', ...args], {
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: 'pipe',
  });

// The merge subject merge-approved.mjs really writes: `Merge branch '<branch>' into <current>`.
function mergeInto(repo, slug, date) {
  gitIn(repo, ['checkout', '-q', '-b', `worktree-${slug}`], date);
  writeFileSync(join(repo, `w-${slug}.txt`), 'w\n');
  gitIn(repo, ['add', '-A'], date);
  gitIn(repo, ['commit', '-q', '-m', `work ${slug}`], date);
  gitIn(repo, ['checkout', '-q', 'development'], date);
  gitIn(repo, ['merge', '-q', '--no-ff', '-m', `Merge branch 'worktree-${slug}' into development`, `worktree-${slug}`], date);
}

test('token-ledger real merge subject with "into development" gives the merge cut, exact slug only', () => {
  const path = 'docs/features/2026-10-20-alpha.md';
  withWorld({ docs: { [path]: docText() } }, (w) => {
    mergeInto(w.repo, 'alpha', '2026-10-21T12:00:00Z');
    mergeInto(w.repo, 'alpha-2', '2026-10-22T12:00:00Z');
    w.transcripts([callLine({ id: 'a1', ts: iso('2026-10-20'), branch: 'worktree-alpha', usage: { input_tokens: 1000 } })]);
    const r = w.run(['backfill', '--write']);
    assert.equal(r.status, 0, r.stderr);
    const line = w.read(path).split('\n').find((l) => l.startsWith('- **Total:**'));
    assert.match(line, /cut 2026-10-21T12:00:00(?:\.000)?Z \(merge\)$/);
  });
});

const bash = (command) => [
  { type: 'assistant', timestamp: '2026-11-10T10:00:00.000Z', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] } },
  { type: 'user', timestamp: '2026-11-10T10:00:01.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] } },
];

test('token-ledger real inferred hotfix start opens at tests, feature start at specs', () => {
  assert.equal(inferEvents(bash('node .claude/hooks/wf.mjs start alpha hotfix small'), 'alpha')[0].stage, 'tests');
  assert.equal(inferEvents(bash('node .claude/hooks/wf.mjs start alpha hotfix incident'), 'alpha')[0].stage, 'tests');
  assert.equal(inferEvents(bash('node .claude/hooks/wf.mjs start alpha feature'), 'alpha')[0].stage, 'specs');
});

test('token-ledger real inferred stage accepts only the five stages', () => {
  for (const s of ['specs', 'tests', 'implementation', 'validation', 'docs']) {
    assert.equal(inferEvents(bash(`node .claude/hooks/wf.mjs stage ${s}`), 'alpha')[0].stage, s);
  }
  for (const bad of ['tests`', '<stage>', 'foo']) {
    assert.deepEqual(inferEvents(bash(`node .claude/hooks/wf.mjs stage ${bad}`), 'alpha'), [], bad);
  }
});

const baseFacts = () => {
  const f = { type: 'fix', base: { ref: 'development' }, gate: { verdict: 'PASS', scope: 'all', rows: [] }, acEvidence: [], missing: [], testLock: { blocked: 0, unlocks: [], appends: [] } };
  return { ...f, item: 'x', flow: 2, decision: decide(f), prose: { summary: 'summary', changed: ['something changed'], findings: ['a finding'] }, integrity: {} };
};
const ledger = (unpriced, cutLabel) => ({
  total: 3000,
  usdExact: 12.34,
  unpriced,
  cut: '2026-11-11T12:00:00.000Z',
  cutLabel,
  stages: [{ stage: 'specs', input: 3000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, usdExact: 12.34, unpriced: unpriced.length > 0, roles: [{ role: 'main', calls: 1, tokens: 3000, usdExact: 12.34, unpriced: unpriced.length > 0 }] }],
});
const totalOf = (html) => /<p>Total:[^<]*<\/p>/.exec(html)?.[0] ?? '';

test('token-ledger real page total shows ≥ only when there are unpriced calls', () => {
  const unp = renderPage({ ...baseFacts(), tokens: parseSection(renderSection(ledger(['model-x'], 'page'))) }, '');
  assert.match(totalOf(unp), /≥ US\$ 12,34 \(unpriced: model-x\)/);
  assert.ok(!totalOf(unp).includes('US$ ?'));
  const partial = renderPage({ ...baseFacts(), tokens: parseSection(renderSection(ledger([], 'merge, partial'))) }, '');
  assert.ok(!totalOf(partial).includes('≥'), totalOf(partial));
  assert.match(totalOf(partial), /US\$ 12,34/);
});

test('token-ledger real mergeCost picks the doc of the greatest date <= today and returns at once without a doc', () => {
  const old = 'docs/features/2026-10-01-alpha.md';
  const cur = 'docs/fixes/2026-11-11-alpha.md';
  const future = 'docs/hotfixes/2026-12-01-alpha.md';
  withWorld({ docs: { [old]: docText(), [cur]: docText(), [future]: docText() } }, (w) => {
    w.transcripts([callLine({ id: 'a1', ts: iso('2026-11-11', '10:00'), branch: 'worktree-alpha', usage: { input_tokens: 1000 } })]);
    const keep = { ...process.env };
    Object.assign(process.env, { GATE_STATS_DIR: w.stats, TOKEN_LEDGER_ROOT: w.root, TOKEN_LEDGER_NOW: '2026-11-11T12:00:00.000Z', HOME: w.home });
    try {
      assert.equal(mergeCost(w.repo, 'alpha').docPath, cur);
      process.env.TOKEN_LEDGER_ROOT = '/nonexistent-root-must-not-be-read';
      assert.deepEqual(mergeCost(w.repo, 'no-doc'), { error: 'item doc missing' });
    } finally {
      for (const k of ['GATE_STATS_DIR', 'TOKEN_LEDGER_ROOT', 'TOKEN_LEDGER_NOW', 'HOME']) {
        if (keep[k] === undefined) delete process.env[k];
        else process.env[k] = keep[k];
      }
    }
  });
});
