// Fix: gate-convergence-v2 — what reaches the summary page: arid survivors,
// retries and waivers as conditions, and the fourth section
// `Findings and next steps` with its own budget.
// Feature: pipeline-examples-autonomy — AC-36 doubles the budgets (2000 for
// the three first sections, 1000 for Findings); AC-42 keeps `without justification`
// for survivors in a risk-axis file only, so the fixtures here name `accountId`.
// Run: node --test .claude/hooks/gate-conv-v2-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, mutationRepo, strykerEnv, mutantAt, wf, write, read, featureDoc, HOOKS } from './test-kit.mjs';
import { renderPage, PAGE_TEXT_MAX } from './summary-page.mjs';
import { missingProse } from './state.mjs';

const REPO = join(HOOKS, '..', '..');
const LINK = 'https://claude.ai/artifact/Fx7exampleLinkFixture0';
const FINDINGS = 'Findings and next steps';
const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

const STATE = '.claude/state/current.json';
function patchState(root, fn) {
  const s = JSON.parse(read(root, STATE));
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
}
// pipeline-examples-autonomy: the spec stages are not what this suite pins.
// Its fixture items are old-flow ones (no `flow` in the state); `stage` puts
// one straight at a later stage without walking specs → tests.
function oldFlow(root, stage = null) {
  patchState(root, (s) => {
    delete s.flow;
    // defect-origin-trace AC-5.e: an old item has no `origin` mark either, so
    // finish skips the `## Origin` check (pinned in wf.test.mjs, not here).
    delete s.origin;
    if (stage) {
      s.stage = stage;
      s.redCheckWaived = 'fixture';
    }
  });
}

function node(root, script, args = []) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON output */
  }
  return { ...r, json };
}

function facts(root) {
  const r = node(root, 'summary-facts.mjs');
  assert.equal(r.status, 0, r.stderr);
  return r.json;
}

function withShell(root) {
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), join(root, 'docs', 'templates', 'artifact-page.html'));
  return root;
}

function page(root) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-conv2-out-')), 'summary.html');
  const r = node(root, 'summary-page.mjs', ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  return { json: r.json, html: readFileSync(out, 'utf8') };
}

// What a reader sees (same rule as summary-three-sections.test.mjs).
function visible(html) {
  return html
    .replace(/<title>[\s\S]*?<\/title>/g, ' ')
    .replace(/<style>[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
const len = (s) => Array.from(s).length;
const h2s = (html) => [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
function sectionOf(html, title) {
  const i = html.indexOf(`>${title}</h2>`);
  assert.ok(i !== -1, `section ${title} not found`);
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i + 1, next === -1 ? undefined : next);
}
// Everything before the Findings heading: the three sections under PAGE_TEXT_MAX.
function firstThree(html) {
  const i = html.indexOf(`>${FINDINGS}</h2>`);
  assert.ok(i !== -1, `section ${FINDINGS} not found`);
  return html.slice(0, html.lastIndexOf('<h2', i));
}
const stripTime = (h) => h.replace(/<time[^>]*>[\s\S]*?<\/time>/g, '<time/>');

const PROSE = `
## In short
The gate now proves the fix before the round.

## What changed
- the fixer runs Stryker before opening the round

## Pre-mortem
- slow premutate → the round is late

## Rollback
- **Signal:** ROUND CAP on small items
- **Threshold:** 2 in a row
`;

// ---------------------------------------------------------------------- AC-9

const SERVICE = [
  'export class S {', // 1
  '  constructor(private readonly logger: { debug: (m: object) => void }) {}', // 2
  '  run(a: number, accountId?: string) {', // 3 — `accountId`: axis perms (AC-42)
  '    this.logger.debug({', // 4
  '      msg: "run",', // 5
  '      big: a > 10,', // 6
  '    });', // 7
  '    return a > 10;', // 8
  '  }', // 9
  '}', // 10
  '',
].join('\n');

test('gate-conv-v2 AC-9: a survivor on an arid line is not "without justification"; one on a plain line is', () => {
  const root = makeRepo({ 'server/src/s.ts': 'export {};\n' });
  const started = ok(node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']), 'start');
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', `# Fix: x\n\n## Validation\n- Result: PASS\n${PROSE}`);
  write(root, 'server/src/s.ts', SERVICE);
  const report = (line) =>
    JSON.stringify({ files: { 'src/s.ts': { mutants: [mutantAt(line, 'Survived', 'EqualityOperator', 'a >= 10')] } } });

  write(root, 'server/reports/mutation/mutation.json', report(6));
  const arid = facts(root);
  assert.ok(!(arid.decision?.conditions ?? []).some((c) => /without justification/.test(c)), JSON.stringify(arid.decision));

  write(root, 'server/reports/mutation/mutation.json', report(8));
  const plain = facts(root);
  assert.ok((plain.decision?.conditions ?? []).some((c) => /without justification/.test(c)), JSON.stringify(plain.decision));
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-11

test('gate-conv-v2 AC-11: each retry and each premutate waiver becomes its own page condition', () => {
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1; // accountId\n' });
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', featureDoc());
  oldFlow(root, 'implementation');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');

  // No test guards a.ts: every premutate has a NoTest survivor (exit 1).
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\n');
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  ok(w(root, ['stage', 'validation', '--survivors', 'test comes in round 1']), 'stage validation --survivors');
  ok(w(root, ['round', 'start']), 'round 1');
  ok(w(root, ['round', 'retry', 'registry down']), 'round retry');
  write(root, 'server/src/a.ts', 'export const a = 1; // accountId\nexport const z = 2;\nexport const y = 3;\n');
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  ok(w(root, ['round', 'start', '--survivors', 'UI survivor in round 2']), 'round 2');

  const conditions = facts(root).decision?.conditions ?? [];
  const want = [
    'round 1 re-run after an infrastructure failure: registry down',
    'surviving mutants accepted at the opening of round 1: test comes in round 1',
    'surviving mutants accepted at the opening of round 2: UI survivor in round 2',
  ];
  for (const c of want) assert.ok(conditions.includes(c), `${c} not in ${JSON.stringify(conditions)}`);
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-14

function baseFacts(over = {}) {
  const base = {
    item: 'x',
    type: 'fix',
    created: '2026-09-24',
    title: 'x',
    doc: 'docs/fixes/x.md',
    base: { ref: 'development' },
    stamp: { branch: 'work', head: 'abc1234', dirty: false, merged: false, generatedAt: '2026-09-24T00:00:00.000Z' },
    decision: { verdict: 'MERGE', action: 'merge into `development`', reasons: [], conditions: [] },
    gate: { verdict: 'PASS', tier: 'reduced', scope: 'specific', rounds: 1, roundCap: 3, rows: [] },
    deltas: { testFilesAdded: 1, testFilesChanged: 0, testCasesAdded: 1, testCasesRemoved: 0 },
    acEvidence: [],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    readingGuide: [],
    doubts: { refuted: [], notReproduced: [], notTested: [] },
    visual: { frontendTouched: false, candidates: [] },
    prose: {
      summary: 'Short summary of the item.',
      changed: ['First change'],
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
  return { ...base, ...over, decision: { ...base.decision, ...(over.decision ?? {}) }, prose: { ...base.prose, ...(over.prose ?? {}) } };
}

test('gate-conv-v2 AC-14: the page has a fourth section, Findings and next steps, after What changed', () => {
  const html = renderPage(baseFacts(), '');
  assert.deepEqual(h2s(html), ['Decision', 'In short', 'What changed', FINDINGS]);
});

test('AC-36: ACHADOS_TEXT_MAX is 1000 and the three first sections get PAGE_TEXT_MAX 2000', async () => {
  const m = await import(join(HOOKS, 'summary-page.mjs'));
  assert.equal(m.ACHADOS_TEXT_MAX, 1000);
  assert.equal(PAGE_TEXT_MAX, 2000);
  const huge = baseFacts({
    decision: {
      verdict: 'MERGE WITH CONDITIONS',
      action: `check: ${'step '.repeat(80)}`,
      reasons: Array.from({ length: 12 }, (_, i) => `reason ${i} ${'x'.repeat(80)}`),
      conditions: Array.from({ length: 12 }, (_, i) => `condition ${i} ${'y'.repeat(80)}`),
    },
    prose: { summary: 'summary '.repeat(150).trim(), changed: Array.from({ length: 10 }, (_, i) => `change ${i} ${'z'.repeat(120)}`) },
  });
  const html = renderPage(huge, '');
  const three = len(visible(firstThree(html)));
  assert.ok(three <= 2000, String(three));
  assert.ok(three > 1000, `the doubled budget is real room, not only a constant: ${three}`);
  assert.ok(len(visible(sectionOf(html, FINDINGS))) <= 1000);
});

const TABLE = `
## Validation
- Result: PASS

### Gate rounds

| round | finding | lens | category | RED test | result |
|---|---|---|---|---|---|
| 1 | [major] a.ts:1 — loses data | adversarial | A | a.spec.ts › x | CONFIRMED |
| 1 | [minor] b.ts:2 — wording | contract | G | — | deferred |
| 1 | [major] c.ts:3 — race | concurrency | A | — | open |
| 1 | [major] d.ts:4 — judge was wrong | adversarial | E | — | refuted |
`;

test('gate-conv-v2 AC-14: the first item is the generated gate line, then the doc bullets; the CLI reports findingsTextLength', () => {
  const root = withShell(mutationRepo({ 'notes.txt': 'one\n' }));
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  const findings = `\n## ${FINDINGS}\n- run premutate before opening round 2\n- measure the Stryker time in CI\n`;
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', featureDoc({ extra: `${TABLE}${PROSE}${findings}` }));
  oldFlow(root, 'implementation');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(w(root, ['round', 'premutate']), 'round premutate');
  ok(w(root, ['stage', 'validation']), 'stage validation');
  ok(w(root, ['round', 'start']), 'round start');
  ok(w(root, ['round', 'retry', 'registry timeout']), 'round retry');

  const { json, html } = page(root);
  const sec = sectionOf(html, FINDINGS);
  assert.equal(
    visible(sec),
    `${FINDINGS} Gate: round 1/3 · 1 confirmed · 2 deferred · 1 retry(s) ` +
      'run premutate before opening round 2 measure the Stryker time in CI'
  );
  assert.equal(json?.findingsTextLength, len(visible(sec)));
  assert.ok(!(json?.truncated ?? []).includes(FINDINGS), JSON.stringify(json?.truncated));
  assert.equal(json?.textLength, len(visible(firstThree(html))), 'textLength still measures the three first sections');
  rmSync(root, { recursive: true, force: true });
});

function itemWithFindings(bullets) {
  const root = withShell(makeRepo());
  const started = ok(node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']), 'start');
  const section = bullets.length ? `\n## ${FINDINGS}\n${bullets.map((b) => `- ${b}`).join('\n')}\n` : '';
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', `# Fix: x\n\n## Validation\n- Result: PASS\n${PROSE}${section}`);
  return root;
}

test('AC-36: long Findings are cut by priority to 1000 characters with …, and the three first sections do not move', () => {
  const long = Array.from({ length: 20 }, (_, i) => `finding ${i} ${'w'.repeat(90)}`);
  const cutRoot = itemWithFindings(long);
  const cut = page(cutRoot);
  const sec = sectionOf(cut.html, FINDINGS);
  assert.ok(len(visible(sec)) <= 1000, String(len(visible(sec))));
  assert.ok(len(visible(sec)) > 500, `Findings past the old 500 are shown: ${len(visible(sec))}`);
  assert.ok(visible(sec).includes('finding 5 w'), 'a bullet the 500 budget used to drop is on the page');
  assert.match(visible(sec), /…$/);
  // The gate line whole, then the first bullet still with text.
  assert.match(visible(sec), /^Findings and next steps Gate: round \S+\/3 · 0 confirmed · 0 deferred · 0 retry\(s\) finding 0 w/);
  assert.ok((cut.json?.truncated ?? []).includes(FINDINGS), JSON.stringify(cut.json?.truncated));
  assert.equal(cut.json?.findingsTextLength, len(visible(sec)));

  const shortRoot = itemWithFindings(['one short finding']);
  const short = page(shortRoot);
  assert.equal(stripTime(firstThree(cut.html)), stripTime(firstThree(short.html)), 'Findings never eat the budget of the decision');
  rmSync(cutRoot, { recursive: true, force: true });
  rmSync(shortRoot, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-15

const DOC_WITH = (findings) => `# Fix: x\n${PROSE}${findings}\n## Published summary\n- ${LINK}\n`;

test('gate-conv-v2 AC-15: missingProse asks for Findings and next steps bullets; placeholders do not count', () => {
  const label = `## ${FINDINGS}`;
  assert.ok(missingProse(DOC_WITH('')).includes(label), JSON.stringify(missingProse(DOC_WITH(''))));
  const placeholders = `\n## ${FINDINGS}\n<!-- up to 500 characters -->\n- <finding or next step>\n- _(none)_\n`;
  assert.ok(missingProse(DOC_WITH(placeholders)).includes(label), JSON.stringify(missingProse(DOC_WITH(placeholders))));
  assert.ok(!missingProse(DOC_WITH(`\n## ${FINDINGS}\n- measure Stryker in CI\n`)).includes(label));
});

test('gate-conv-v2 AC-15: finish refuses without Findings bullets, naming the section; the page shows missing', () => {
  const root = withShell(makeRepo());
  const started = ok(node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']), 'start');
  const doc = started.json?.artifacts?.doc ?? 'docs/fixes/x.md';
  oldFlow(root);
  write(root, doc, DOC_WITH(''));
  const { html } = page(root);
  assert.match(sectionOf(html, FINDINGS), /missing/);

  const refused = node(root, 'wf.mjs', ['finish']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.ok(refused.stderr.includes(`## ${FINDINGS}`), refused.stderr);
  assert.equal(state(root)?.item, 'x', 'refusing does not archive');

  write(root, doc, DOC_WITH(`\n## ${FINDINGS}\n- measure Stryker in CI\n`));
  const done = node(root, 'wf.mjs', ['finish']);
  assert.equal(done.status, 0, done.stderr);
  rmSync(root, { recursive: true, force: true });
});
