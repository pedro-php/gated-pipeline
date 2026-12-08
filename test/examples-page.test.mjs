// Feature: pipeline-examples-autonomy — the summary page, parts G and H.
//   AC-37  two warning sections after Findings: Cap warnings, Weakened tests
//   AC-38  summary-facts computes integrity.weakening by itself
//   AC-39  wf finish refuses a mandatory section left empty (flow 2 only)
//   AC-40  the new decision conditions
//   AC-42  survivors outside a risk axis are a warning condition
// Everything goes through the CLIs on a fixture repo, as the docs stage does.
// Run: node --test .claude/hooks/examples-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mutationRepo, mutantAt, write, read, HOOKS } from './test-kit.mjs';
import { snapshotTree, weakenedHits } from './gate-diff.mjs';
import { riskAxes } from './risk-paths.mjs';

const REPO = join(HOOKS, '..', '..');
const LINK = 'https://claude.ai/artifact/Fx7exampleLinkFixture0';
const STATE = '.claude/state/current.json';
const HISTORY = '.claude/state/unlock-history.jsonl';
const UNLOCKS = '.claude/state/unlocks.json';
const FINDINGS = 'Findings and next steps';
const CAP = 'Cap warnings';
const WEAK = 'Weakened tests';
const FOUR = ['Decision', 'In short', 'What changed', FINDINGS];
// token-ledger AC-8: Token cost is always painted right after Findings, before the optional warnings.
const COST = 'Token cost';
const BASE = [...FOUR, COST];
const SPEC = 'server/src/x.spec.ts';
const SPEC_BASE = "it('sum', () => {\n  expect(1 + 2).toBe(3);\n  expect(2 + 2).toBe(4);\n});\n";
const SPEC_WEAK = "it('sum', () => {\n  expect(1 + 2).toBe(3);\n});\n";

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
    /* failures print to stderr */
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const state = (root) => JSON.parse(read(root, STATE) ?? 'null');
function patchState(root, fn) {
  const s = state(root);
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
}

// A fixture repo with the page shell and one test file on `development`.
function repo(files = {}) {
  const root = mutationRepo({ [SPEC]: SPEC_BASE, ...files });
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), join(root, 'docs', 'templates', 'artifact-page.html'));
  return root;
}

// Starts item `x` and returns its doc path. `flow: 2` is what the new
// `wf start` records; `flow: null` is an item started before this feature
// (its state has no `flow` and still carries `mode`). A hotfix has no spec
// stage, so nothing about the spec approval stands between it and `finish`.
function item(root, { type = 'hotfix', flow = 2 } = {}) {
  const started = node(root, 'wf.mjs', type === 'hotfix' ? ['start', 'x', 'hotfix', 'small'] : ['start', 'x', type, 'auto']);
  assert.equal(started.status, 0, `wf start: ${started.stderr}`);
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  patchState(root, (s) => {
    // defect-origin-trace AC-5.e: an item without the `origin` mark finishes as
    // before; the `## Origin` check is not what this file pins (wf.test.mjs does).
    delete s.origin;
    if (flow) {
      s.flow = flow;
      delete s.mode;
    } else {
      delete s.flow;
      s.mode = 'auto';
    }
  });
  return doc;
}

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

## ${FINDINGS}
- measure Stryker in CI
`;
const ROW3 = '| 3 | [major] a.ts:1 — still failing | adversarial | A | a.spec.ts › x | open |';

// An item doc whose prose is complete. `cap` / `weakened`: the body of the
// section, or undefined to leave the section out of the doc altogether.
function docWith({ verdict = 'PASS', rows = [], cap, weakened } = {}) {
  const section = (title, body) => (body === undefined ? '' : `\n## ${title}\n${body}\n`);
  return [
    '# Hotfix: x',
    '',
    '## Validation',
    `- Result: ${verdict}`,
    '',
    '### Gate rounds',
    '',
    '| round | finding | lens | category | RED test | result |',
    '|---|---|---|---|---|---|',
    ...rows,
    PROSE,
    section(CAP, cap),
    section(WEAK, weakened),
    '## Published summary',
    `- ${LINK}`,
    '',
  ].join('\n');
}

// One line of the unlock history, in the shape unlock-record.mjs writes.
function unlockLine(file, reason = 'assertion changed on purpose') {
  return { file, at: '2026-09-30T00:00:00.000Z', session: 's-1', via: 'test-owner', reason };
}
function recordUnlock(root, file, { current = false } = {}) {
  write(root, HISTORY, `${JSON.stringify(unlockLine(file))}\n`);
  if (current) write(root, UNLOCKS, JSON.stringify([unlockLine(file)]));
}

function facts(root) {
  const r = node(root, 'summary-facts.mjs');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.json, `summary-facts printed JSON: ${r.stdout}`);
  return r.json;
}
function page(root) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-examples-out-')), 'summary.html');
  const r = node(root, 'summary-page.mjs', ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  return { json: r.json, html: readFileSync(out, 'utf8') };
}
const finish = (root) => node(root, 'wf.mjs', ['finish']);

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
  assert.ok(i !== -1, `section ${title} not found in ${JSON.stringify(h2s(html))}`);
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i + 1, next === -1 ? undefined : next);
}

// ---------------------------------------------------------------------- AC-37

const CAP_BULLETS = '- `AC-4` was left without proof: the test is still RED\n- concurrency finding still open in round 3';
const WEAK_BULLETS = `- \`${SPEC}\`: the sum assertion was changed because the rule changed`;

test('AC-37: WARN_TEXT_MAX is 500', async () => {
  const m = await import(join(HOOKS, 'summary-page.mjs'));
  assert.equal(m.WARN_TEXT_MAX, 500);
});

test('AC-37.a: no cap, no weakening → Decision, In short, What changed, Findings plus Token cost (token-ledger AC-8) and nothing else; the JSON still reports both lengths', () => {
  const root = repo();
  write(root, item(root), docWith({ cap: '- _(none)_', weakened: '- _(none)_' }));
  const { json, html } = page(root);
  assert.deepEqual(h2s(html), BASE);
  assert.ok(json && 'capTextLength' in json, `capTextLength in ${Object.keys(json ?? {})}`);
  assert.ok('weakenedTextLength' in json, `weakenedTextLength in ${Object.keys(json)}`);

  // Bullets written under a section that does not apply never reach the page.
  const filled = repo();
  write(filled, item(filled), docWith({ cap: CAP_BULLETS, weakened: WEAK_BULLETS }));
  const other = page(filled);
  assert.deepEqual(h2s(other.html), BASE);
  assert.ok(!visible(other.html).includes('still RED'), 'no cap was reached: its prose stays in the doc');
  rmSync(root, { recursive: true, force: true });
  rmSync(filled, { recursive: true, force: true });
});

test('AC-37.b: cap reached → the four sections and Token cost (token-ledger AC-8), plus Cap warnings, with the doc bullets and capTextLength', () => {
  const root = repo();
  write(root, item(root), docWith({ verdict: 'ROUND CAP REACHED', cap: CAP_BULLETS, weakened: '- _(none)_' }));
  const { json, html } = page(root);
  assert.deepEqual(h2s(html), [...BASE, CAP]);
  const sec = visible(sectionOf(html, CAP));
  assert.match(sec, /^Cap warnings /);
  assert.ok(sec.includes('AC-4 was left without proof: the test is still RED'), sec);
  assert.ok(sec.includes('concurrency finding still open in round 3'), sec);
  assert.ok(!sec.includes('…'), `text that fits is not cut: ${sec}`);
  assert.equal(json?.capTextLength, len(sec));
  rmSync(root, { recursive: true, force: true });
});

test('AC-37.c: weakening → the four sections and Token cost (token-ledger AC-8), plus Weakened tests, with the doc summary and weakenedTextLength', () => {
  const root = repo();
  write(root, item(root), docWith({ cap: '- _(none)_', weakened: WEAK_BULLETS }));
  recordUnlock(root, SPEC);
  const { json, html } = page(root);
  assert.deepEqual(h2s(html), [...BASE, WEAK]);
  const sec = visible(sectionOf(html, WEAK));
  assert.match(sec, /^Weakened tests /);
  assert.ok(sec.includes('the sum assertion was changed because the rule changed'), sec);
  assert.equal(json?.weakenedTextLength, len(sec));
  rmSync(root, { recursive: true, force: true });
});

test('AC-37.d: cap and weakening → the four sections and Token cost (token-ledger AC-8), then Cap warnings, then Weakened tests', () => {
  const root = repo();
  write(root, item(root), docWith({ verdict: 'ROUND CAP REACHED', cap: CAP_BULLETS, weakened: WEAK_BULLETS }));
  recordUnlock(root, SPEC);
  const { json, html } = page(root);
  assert.deepEqual(h2s(html), [...BASE, CAP, WEAK]);
  assert.equal(json?.capTextLength, len(visible(sectionOf(html, CAP))));
  assert.equal(json?.weakenedTextLength, len(visible(sectionOf(html, WEAK))));
  rmSync(root, { recursive: true, force: true });
});

test('AC-37.e: 900 characters of cap prose are cut at 500 with …, measured after the cut; the other sections do not move', () => {
  const long = `- ${'alert '.repeat(150).trim()}`;
  assert.equal(len(long), 901);
  const cutRoot = repo();
  write(cutRoot, item(cutRoot), docWith({ verdict: 'ROUND CAP REACHED', cap: long }));
  const cut = page(cutRoot);
  assert.deepEqual(h2s(cut.html), [...BASE, CAP]);
  const sec = visible(sectionOf(cut.html, CAP));
  assert.ok(len(sec) <= 500, `${len(sec)} > 500`);
  assert.ok(len(sec) > 450, `cut at 500, not earlier: ${len(sec)}`);
  assert.match(sec, /…$/);
  assert.equal(cut.json?.capTextLength, len(sec), 'the length is measured after the cut, … included');

  const shortRoot = repo();
  write(shortRoot, item(shortRoot), docWith({ verdict: 'ROUND CAP REACHED', cap: '- short alert' }));
  const short = page(shortRoot);
  const upTo = (html) => html.slice(0, html.indexOf(`>${CAP}</h2>`)).replace(/<time[^>]*>[\s\S]*?<\/time>/g, '<time/>');
  assert.equal(upTo(cut.html), upTo(short.html), 'the warning never eats the budget of the sections above it');
  rmSync(cutRoot, { recursive: true, force: true });
  rmSync(shortRoot, { recursive: true, force: true });
});

test('AC-37.e: 900 characters of weakening prose are cut at 500 with … too', () => {
  const root = repo();
  write(root, item(root), docWith({ weakened: `- ${'swaps '.repeat(150).trim()}` }));
  recordUnlock(root, SPEC);
  const { json, html } = page(root);
  const sec = visible(sectionOf(html, WEAK));
  assert.ok(len(sec) <= 500 && len(sec) > 450, String(len(sec)));
  assert.match(sec, /…$/);
  assert.equal(json?.weakenedTextLength, len(sec));
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-38

// Puts the item at `implementation` with the lock photograph of the tree as it is.
function lock(root) {
  const snapshot = snapshotTree(root);
  patchState(root, (s) => {
    s.stage = 'implementation';
    s.testLock = { files: [SPEC], snapshot };
  });
  return snapshot;
}

test('AC-38: a test weakened after the lock photograph is counted without anyone telling — applies, hits, files', () => {
  const root = repo({ 'frontend/src/y.test.tsx': "it('y', () => { expect(1).toBe(1); });\n" });
  write(root, item(root), docWith());
  const snap = lock(root);
  write(root, SPEC, SPEC_WEAK);
  rmSync(join(root, 'frontend/src/y.test.tsx'));
  const expected = weakenedHits(root, snap, snapshotTree(root));
  assert.ok(expected.length >= 2, 'fixture: a removed assertion and a deleted test file');

  const w = facts(root).integrity?.weakening;
  assert.ok(w, 'integrity.weakening is in the facts');
  assert.equal(w.applies, true);
  assert.equal(w.hits, expected.length);
  assert.deepEqual([...w.files].sort(), ['frontend/src/y.test.tsx', SPEC]);
  assert.deepEqual(w.unlocked, []);
  rmSync(root, { recursive: true, force: true });
});

test('AC-38: an unlock in the history applies by itself, with no hit', () => {
  const root = repo();
  write(root, item(root), docWith());
  lock(root);
  recordUnlock(root, SPEC);

  const w = facts(root).integrity?.weakening;
  assert.ok(w, 'integrity.weakening is in the facts');
  assert.equal(w.applies, true);
  assert.equal(w.hits, 0);
  assert.deepEqual(w.files, []);
  assert.equal(w.unlocked.length, 1);
  assert.ok(JSON.stringify(w.unlocked[0]).includes(SPEC), JSON.stringify(w.unlocked));
  rmSync(root, { recursive: true, force: true });
});

test('AC-38: a locked tree that only gained tests, and no unlock, does not apply', () => {
  const root = repo();
  write(root, item(root), docWith());
  lock(root);
  write(root, 'server/src/new.spec.ts', "it('new', () => { expect(1).toBe(1); });\n");
  write(root, SPEC, `${SPEC_BASE}it('more', () => {\n  expect(3).toBe(3);\n});\n`);

  assert.deepEqual(facts(root).integrity?.weakening, { applies: false, hits: 0, files: [], unlocked: [] });
  rmSync(root, { recursive: true, force: true });
});

test('AC-38: without a lock photograph hits is 0 and only the history counts', () => {
  const root = repo();
  write(root, item(root), docWith());
  write(root, SPEC, SPEC_WEAK);
  assert.deepEqual(facts(root).integrity?.weakening, { applies: false, hits: 0, files: [], unlocked: [] });

  recordUnlock(root, SPEC);
  const w = facts(root).integrity?.weakening;
  assert.equal(w?.applies, true);
  assert.equal(w?.hits, 0);
  assert.equal(w?.unlocked?.length, 1);
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-39

const missingNames = (root, title) => (facts(root).missing ?? []).some((m) => m.includes(title));

function refuses(root, title) {
  const r = finish(root);
  assert.equal(r.status, 1, `finish must refuse: ${r.stdout}${r.stderr}`);
  assert.ok(r.stderr.includes(`## ${title}`), `the refusal names the section: ${r.stderr}`);
  assert.equal(state(root)?.item, 'x', 'refusing does not archive the item');
  assert.ok(missingNames(root, title), `\`missing\` records the empty section: ${JSON.stringify(facts(root).missing)}`);
  return r;
}
function accepts(root) {
  const gaps = facts(root).missing ?? [];
  assert.ok(!gaps.some((m) => m.includes(CAP) || m.includes(WEAK)), JSON.stringify(gaps));
  const r = finish(root);
  assert.equal(r.status, 0, `finish must conclude: ${r.stderr}`);
}

test('AC-39.a AC-39.c: verdict ROUND CAP REACHED — an empty Cap warnings refuses finish; with bullets it concludes', () => {
  const root = repo();
  const doc = item(root);
  write(root, doc, docWith({ verdict: 'ROUND CAP REACHED', cap: '- <what was left unproven and why>' }));
  refuses(root, CAP);

  write(root, doc, docWith({ verdict: 'ROUND CAP REACHED', cap: CAP_BULLETS }));
  accepts(root);
  rmSync(root, { recursive: true, force: true });
});

test('AC-39.b: round = cap with a verdict that is not PASS — an empty Cap warnings refuses finish', () => {
  const root = repo();
  const doc = item(root);
  patchState(root, (s) => {
    s.stage = 'docs';
    s.gate = { round: 3, snapshots: [] };
  });
  write(root, doc, docWith({ verdict: 'FAIL', rows: [ROW3], cap: '' }));
  refuses(root, CAP);

  // The same round with PASS is not a cap: nothing to explain.
  write(root, doc, docWith({ verdict: 'PASS', rows: [ROW3], cap: '' }));
  accepts(root);
  rmSync(root, { recursive: true, force: true });
});

test('AC-39.d AC-39.e: weakening applies — an empty Weakened tests refuses finish; with a summary it concludes', () => {
  const root = repo();
  const doc = item(root);
  recordUnlock(root, SPEC);
  write(root, doc, docWith({ weakened: '' }));
  const r = refuses(root, WEAK);
  assert.ok(!r.stderr.includes(`## ${CAP}`), `no cap was reached, only the weakening section is asked for: ${r.stderr}`);

  write(root, doc, docWith({ weakened: WEAK_BULLETS }));
  accepts(root);
  rmSync(root, { recursive: true, force: true });
});

test('AC-39.d: a test weakened after the lock photograph asks for the section too, with no unlock on record', () => {
  const root = repo();
  const doc = item(root);
  lock(root);
  write(root, SPEC, SPEC_WEAK);
  write(root, doc, docWith({}));
  refuses(root, WEAK);
  rmSync(root, { recursive: true, force: true });
});

test('AC-39.g AC-39.f: `_(none)_` is empty when the cap was reached, and is accepted in both sections when nothing applies', () => {
  const root = repo();
  const doc = item(root);
  const none = { cap: '- _(none)_', weakened: '- _(none)_' };
  write(root, doc, docWith({ verdict: 'ROUND CAP REACHED', ...none }));
  const r = refuses(root, CAP);
  assert.ok(!r.stderr.includes(`## ${WEAK}`), `nothing was weakened, only the cap section is asked for: ${r.stderr}`);

  write(root, doc, docWith({ verdict: 'PASS', ...none }));
  accepts(root);
  rmSync(root, { recursive: true, force: true });
});

test('AC-39.h: the cap was reached and the doc has no such section — a flow 2 item is refused, an old item (no `flow`) concludes', () => {
  const current = repo();
  write(current, item(current), docWith({ verdict: 'ROUND CAP REACHED' }));
  refuses(current, CAP);

  const old = repo();
  write(old, item(old, { flow: null }), docWith({ verdict: 'ROUND CAP REACHED' }));
  recordUnlock(old, SPEC);
  accepts(old);
  rmSync(current, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
});

test('AC-39: `missing` records the empty mandatory section of a flow 2 /fix too, and not of an old one', () => {
  const root = repo();
  write(root, item(root, { type: 'fix' }), docWith({ verdict: 'ROUND CAP REACHED', cap: '- _(none)_' }));
  assert.ok(missingNames(root, CAP), JSON.stringify(facts(root).missing));
  assert.ok(!missingNames(root, WEAK), JSON.stringify(facts(root).missing));

  const old = repo();
  write(old, item(old, { type: 'fix', flow: null }), docWith({ verdict: 'ROUND CAP REACHED', cap: '- _(none)_' }));
  assert.ok(!missingNames(old, CAP), JSON.stringify(facts(old).missing));
  rmSync(root, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-40

const conditions = (root) => facts(root).decision?.conditions ?? [];
const TABLE_AC = [
  '- [ ] **AC-1** — adds two numbers · **Failure:** wrong sum',
  '',
  '  | ex | a | b | expected |',
  '  |---|---|---|---|',
  '  | a | 1 | 2 | 3 |',
  '',
];
function specDoc(acs) {
  return ['# Fix: x', '', '## Specifications', '**Acceptance criteria**', '', ...acs, '', '## Interface', '- _(none)_', ''].join('\n');
}

test('AC-40: ACs without an example table become the condition `N AC(s) without an example table`', () => {
  const root = repo();
  const doc = item(root, { type: 'fix' });
  write(
    root,
    doc,
    specDoc([
      ...TABLE_AC,
      '- [ ] **AC-2** — button text · **No table:** UI text · **Failure:** button without a label',
      '- [ ] **AC-3** — warning color · **No table:** style only · **Failure:** invisible warning',
    ])
  );
  assert.ok(conditions(root).includes('2 AC(s) without an example table'), JSON.stringify(conditions(root)));

  write(root, doc, specDoc([...TABLE_AC, '- [ ] **AC-2** — button text · **No table:** UI text · **Failure:** button without a label']));
  assert.ok(conditions(root).includes('1 AC(s) without an example table'), JSON.stringify(conditions(root)));

  // N = 0: a table under every AC, no such condition.
  write(root, doc, specDoc(TABLE_AC));
  const none = conditions(root);
  assert.ok(!none.some((c) => /without an example table/.test(c)), JSON.stringify(none));
  rmSync(root, { recursive: true, force: true });
});

test('AC-40: an Interface hash different from the one recorded at approval is the condition `Interface changed after the spec approval`', () => {
  const root = repo();
  write(root, item(root, { type: 'fix' }), specDoc(TABLE_AC));
  const without = conditions(root);
  assert.ok(!without.some((c) => /Interface changed/.test(c)), `no approval recorded, nothing to compare: ${JSON.stringify(without)}`);

  patchState(root, (s) => {
    s.specApproved = { fingerprint: 'f'.repeat(64), interface: '0'.repeat(64) };
  });
  assert.ok(conditions(root).includes('Interface changed after the spec approval'), JSON.stringify(conditions(root)));
  rmSync(root, { recursive: true, force: true });
});

test('AC-40: the unlock condition reads `test changed by the test owner: <file>`', () => {
  const root = repo();
  write(root, item(root), docWith({ weakened: WEAK_BULLETS }));
  lock(root);
  recordUnlock(root, SPEC, { current: true });
  assert.ok(conditions(root).includes(`test changed by the test owner: ${SPEC}`), JSON.stringify(conditions(root)));
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-42
// `x.service.ts` names `accountId` (axis perms); `plain.ts` and `b.tsx` have no axis.

const X = 'server/src/x/x.service.ts';
const PLAIN = 'server/src/plain.ts';
const B = 'frontend/src/b.tsx';
const SRC = {
  [X]: '// accountId: every query is scoped by account\nexport const r1 = 1;\nexport const lim = (accountId: string, n: number) => n > 3;\n',
  [PLAIN]: 'export const p1 = (n: number) => n > 1;\nexport const p2 = (n: number) => n > 2;\n',
  [B]: 'export const b = 1;\nexport const b2 = (n: number) => n > 3;\n',
};
const WARN = (n, pkg) => `${n} live mutant(s) outside a risk path (warning) in ${pkg}`;
const RISK = (n, pkg) => `${n} surviving mutant(s) without justification in ${pkg}`;

function mutationItem(byPkg) {
  const root = repo({ [X]: 'export {};\n', [PLAIN]: 'export {};\n', [B]: 'export {};\n' });
  write(root, item(root), docWith());
  for (const [path, text] of Object.entries(SRC)) write(root, path, text);
  assert.deepEqual(riskAxes([X], (p) => read(root, p) ?? ''), ['perms'], 'fixture: x.service.ts is on the perms axis');
  assert.deepEqual(riskAxes([PLAIN, B], (p) => read(root, p) ?? ''), [], 'fixture: plain.ts and b.tsx have no axis');
  for (const [pkg, files] of Object.entries(byPkg)) {
    const report = { files: Object.fromEntries(Object.entries(files).map(([file, lines]) => [file, { mutants: lines.map((l) => mutantAt(l, 'Survived')) }])) };
    write(root, `${pkg}/reports/mutation/mutation.json`, JSON.stringify(report));
  }
  return root;
}

test('AC-42: survivors in files without a risk axis are the warning condition, counted per package, and never "without justification"', () => {
  const root = mutationItem({ frontend: { 'src/b.tsx': [2] }, server: { 'src/plain.ts': [1, 2] } });
  const got = conditions(root);
  assert.ok(got.includes(WARN(1, 'frontend')), JSON.stringify(got));
  assert.ok(got.includes(WARN(2, 'server')), JSON.stringify(got));
  assert.ok(!got.some((c) => /without justification/.test(c)), JSON.stringify(got));
  rmSync(root, { recursive: true, force: true });
});

test('AC-42: a risk-axis survivor keeps `N surviving mutant(s) without justification in <package>`; in one package the two kinds are counted apart, and the page shows the warning as a count', () => {
  const risky = mutationItem({ server: { 'src/x/x.service.ts': [3] } });
  const only = conditions(risky);
  assert.ok(only.includes(RISK(1, 'server')), JSON.stringify(only));
  assert.ok(!only.some((c) => /outside a risk path/.test(c)), JSON.stringify(only));
  rmSync(risky, { recursive: true, force: true });

  const root = mutationItem({ server: { 'src/x/x.service.ts': [3], 'src/plain.ts': [1, 2] } });
  const got = conditions(root);
  assert.ok(got.includes(RISK(1, 'server')), JSON.stringify(got));
  assert.ok(got.includes(WARN(2, 'server')), JSON.stringify(got));
  const { html } = page(root);
  assert.ok(visible(sectionOf(html, 'Decision')).includes('2 live mutant(s) outside a risk path (warning) in server'), visible(sectionOf(html, 'Decision')));
  // AC-58: the warning survivors are highlighted in the findings section, the risk-axis one is not.
  const findings = visible(sectionOf(html, FINDINGS));
  const line = /Live mutants \(warning\): ([^\n]*)/.exec(findings);
  assert.ok(line, `no "Live mutants (warning):" line in ${JSON.stringify(findings)}`);
  assert.ok(line[1].includes('src/plain.ts:1'), line[1]);
  assert.ok(line[1].includes('src/plain.ts:2'), line[1]);
  assert.ok(!line[1].includes('x.service.ts'), `the risk-axis survivor is not a warning: ${line[1]}`);
  assert.ok(!/\(\+\d+\)/.test(line[1]), `2 survivors fit, no "(+K)": ${line[1]}`);
  rmSync(root, { recursive: true, force: true });
});
