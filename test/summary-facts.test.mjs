// Feature: published pages — the FACTS behind them.
// The collector's only job is to be un-inventable: what it cannot find must
// show up in `missing`, never as a plausible blank.
// Run: node --test .claude/hooks/summary-facts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// A tiny repo with a `development` branch, so the collector resolves the same
// base it resolves in the real monorepo.
function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'wt-facts-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf and summary-facts import sibling modules; copy them all.
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  sh(root, 'git', ['init', '-q', '-b', 'development']);
  sh(root, 'git', ['config', 'user.email', 't@t']);
  sh(root, 'git', ['config', 'user.name', 't']);
  writeFileSync(join(root, 'README.md'), 'base\n');
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', 'base']);
  sh(root, 'git', ['checkout', '-qb', 'work']);
  return root;
}

function facts(root, args = []) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

function startItem(root, type = 'feature') {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', type, 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  return JSON.parse(r.stdout);
}

const FULL_DOC = `# Feature: item x

## Specifications
**Goal / user value:** publish a readable summary at the end of each item
- [x] **AC-1** — the summary is published
- [ ] **AC-2** — the link points back to the doc

**Scope:** in — pipeline · out — server

**Premises and open questions**
- pause or auto? → both

## Validation
- Scope: specific · **Gate tier: reduced** — prompt and hook only
- Result: PASS

### Gate rounds

| round | finding | lens | category | RED test | result |
|---|---|---|---|---|---|
| 1 | <file:line — defect> | <conformance> | <A–G> | <path> | <CONFIRMED> |
| 2 | wf.mjs:120 — invalid \\\\Z regex | adversarial | A | wf-pages.test.mjs › link | CONFIRMED |

## Tests changed between rounds
- _(none)_

## Equivalent mutants
- _(none)_

## Outcome and next steps
- two pages published per item
- **E2E coverage:** NO — a pipeline change, not a product one
- **Deferred work**: gate tooltip

## Published summary
- https://claude.ai/public/artifacts/xyz
`;

test('reads the item, its doc and the diff against development', () => {
  const root = makeRepo();
  const state = startItem(root);
  mkdirSync(join(root, 'docs', 'features'), { recursive: true });
  writeFileSync(join(root, state.artifacts.doc), FULL_DOC);
  writeFileSync(join(root, 'README.md'), 'base\nchanged\n');

  const f = facts(root);
  assert.equal(f.item, 'item-x');
  assert.equal(f.doc, state.artifacts.doc);
  assert.equal(f.base.ref, 'development');
  const paths = f.diff.files.map((x) => x.path);
  assert.ok(paths.includes('README.md'), 'tracked edit is counted');
  assert.ok(paths.includes(state.artifacts.doc), 'a brand new doc is counted too');
  assert.equal(f.diff.totals.files, paths.length);
});

test('parses ACs, gate, rounds, e2e and deferred work', () => {
  const root = makeRepo();
  const state = startItem(root);
  mkdirSync(join(root, 'docs', 'features'), { recursive: true });
  writeFileSync(join(root, state.artifacts.doc), FULL_DOC);

  const f = facts(root);
  assert.deepEqual(
    f.acs.map((a) => [a.id, a.done]),
    [
      ['AC-1', true],
      ['AC-2', false],
    ]
  );
  assert.match(f.gate.tier, /reduced/);
  assert.equal(f.gate.verdict, 'PASS');
  // The template's placeholder row must not be reported as a real finding.
  assert.equal(f.gate.rows.length, 1);
  assert.equal(f.gate.rows[0].category, 'A');
  assert.deepEqual(f.gate.weakenedTests, []);
  assert.match(f.e2e, /^NO — a pipeline change/);
  assert.ok(f.deferred.some((d) => /tooltip/.test(d)));
  assert.equal(f.publishedUrl, 'https://claude.ai/public/artifacts/xyz');
  assert.match(f.specs.objective, /readable summary/);
  assert.ok(f.specs.openQuestions.some((q) => /pause or auto/.test(q)));
});

test('what it cannot establish is listed in `missing`, not invented', () => {
  const root = makeRepo();
  startItem(root);
  const f = facts(root); // no doc written at all
  assert.equal(f.acs.length, 0);
  assert.equal(f.gate.verdict, null);
  assert.equal(f.publishedUrl, null);
  assert.ok(f.missing.some((m) => /item doc not found/.test(m)));
  assert.ok(f.missing.some((m) => /AC-n/.test(m)));
  assert.ok(f.missing.some((m) => /E2E coverage/.test(m)));
});

// ------------------------------------------------ published-summary-decision
// Everything below reads a fixture repo through the CLI, exactly as the page
// renderer will: the facts are the page's only source.

function put(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
function commitAll(root, msg = 'c') {
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', msg]);
}
// Land what is on disk in `development` itself and restart `work` there, so
// those files are the BASE the item diffs against, not part of the item.
function commitToBase(root) {
  sh(root, 'git', ['checkout', '-q', 'development']);
  commitAll(root, 'base+');
  sh(root, 'git', ['checkout', '-q', '-B', 'work']);
}
function itemWithDoc(root, doc, type = 'feature') {
  const state = startItem(root, type);
  put(root, state.artifacts.doc, doc);
  return state;
}
function wfIn(root, args) {
  return spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
}

const PROSE_DOC = `# Feature: item x

## Specifications
- [x] **AC-1** — first
- [x] **AC-10** — tenth
- [ ] **AC-2** — no test

## Validation
- Scope: specific · **Gate tier: full** — money
- Result: PASS

### Gate rounds

| round | finding | lens | category | RED test | result |
|---|---|---|---|---|---|
| 1 | [major] a.ts:1 — judge was wrong | adversarial | E | — | refuted |
| 1 | [minor] b.ts:2 — did not go RED | conformance | E | — | not reproduced |
| 2 | [blocker] c.ts:3 — loses data | adversarial | A | c.spec.ts › x | CONFIRMED |

## Tests changed between rounds
- server/src/a.spec.ts — the count changed with the product (approved by the user on 09-21)

## Equivalent mutants
- \`server/src/billing/billing.service.ts:2\` — sign flip on an always-positive amount

## In short
The reviewer now sees the invoice total before sending the invoice.

## What changed
- The reviewer sees the invoice total before sending it

## Visual proof
- ![invoice screen](https://claude.ai/assets/abc.png)

## Pre-mortem
- total rounded wrong → complaint about an overcharge
- late webhook

## Rollback
- **Signal:** 5xx rate on POST /invoices
- **Threshold:** above 1% for 10 min

## Not tested
- real payment provider

## Decisions
- amounts in cents — avoids IEEE754 — old data migration stays the same

## Outcome and next steps
- **E2E coverage:** spec created in e2e/tests/invoice.spec.ts
`;

test('AC-7: each AC gets the tests that name it, AC-1 never matches AC-10, no test = not verified', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(
    root,
    'server/src/a.spec.ts',
    [
      "describe('invoice', () => {",
      "  it('AC-1: shows the total', () => {});",
      '  // AC-10 — the tenth, through the comment',
      '',
      "  it('rounds to cents', () => {});",
      '});',
      '',
    ].join('\n')
  );
  const f = facts(root);
  const by = Object.fromEntries(f.acEvidence.map((a) => [a.id, a]));
  assert.deepEqual(by['AC-1'].tests, [{ file: 'server/src/a.spec.ts', line: 2, name: 'AC-1: shows the total' }]);
  assert.equal(by['AC-1'].verified, true);
  assert.deepEqual(by['AC-10'].tests, [{ file: 'server/src/a.spec.ts', line: 3, name: 'rounds to cents' }]);
  assert.equal(by['AC-2'].verified, false);
  assert.deepEqual(by['AC-2'].tests, []);
  assert.equal(f.decision.verdict, 'DO NOT MERGE');
});

test('AC-7: a mention inside a plain string (a fixture) is not evidence; titles and comments are', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(
    root,
    'server/src/c.spec.ts',
    [
      "const doc = '- [x] **AC-2** — no test';",
      "describe('AC-1 block', () => {",
      "  it('does it', () => {});",
      '});',
      '/* AC-10 */',
      "test('tenth', () => {});",
      '',
    ].join('\n')
  );
  const f = facts(root);
  const by = Object.fromEntries(f.acEvidence.map((a) => [a.id, a]));
  assert.deepEqual(by['AC-2'].tests, [], 'a fixture string names no test');
  assert.equal(by['AC-1'].tests[0].line, 2, 'a describe title counts');
  assert.equal(by['AC-10'].tests[0].name, 'tenth', 'a block comment counts');
});

test('AC-5: the verdict is read through bold markup; a placeholder is no verdict', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC.replace('- Result: PASS', '- Scope: **specific** · Result: **PASS** (validator)'));
  assert.equal(facts(root).gate.verdict, 'PASS');

  const root2 = makeRepo();
  itemWithDoc(root2, PROSE_DOC.replace('- Result: PASS', '- Result: <PASS/FAIL>'));
  const f = facts(root2);
  assert.equal(f.gate.verdict, null);
  assert.ok(f.missing.some((m) => /Result/.test(m)));
});

// ------------------------------------------- gate round 1 regressions
test('AC-5 (F1, F9): verdict and scope come from ## Validation, not from earlier prose', () => {
  const root = makeRepo();
  const doc = PROSE_DOC.replace(
    '- [x] **AC-1** — first',
    '- [x] **AC-1** — first; example: `Result: **PASS**` and **Scope:** in — pipeline'
  ).replace('- Result: PASS', '- Result: FAIL');
  itemWithDoc(root, doc);
  const f = facts(root);
  assert.equal(f.gate.verdict, 'FAIL');
  assert.equal(f.gate.scope, 'specific');
  assert.equal(f.decision.verdict, 'DO NOT MERGE');
});

test('AC-11 (F4): a renamed test file keeps its path, and its added .only is caught', () => {
  const root = makeRepo();
  put(root, 'server/src/old.spec.ts', "test('a', () => {});\ntest('b', () => {});\ntest('c', () => {});\n");
  commitToBase(root);
  itemWithDoc(root, PROSE_DOC);
  sh(root, 'git', ['mv', 'server/src/old.spec.ts', 'server/src/new.spec.ts']);
  put(root, 'server/src/new.spec.ts', "test.only('a', () => {});\ntest('b', () => {});\ntest('c', () => {});\n");
  commitAll(root, 'rename');
  const f = facts(root);
  assert.ok(f.diff.files.every((x) => !x.path.includes('=>')), JSON.stringify(f.diff.files.map((x) => x.path)));
  assert.ok(f.integrity.focusSkips.some((s) => s.file === 'server/src/new.spec.ts' && s.kind === 'only'));
});

test('AC-8 (F5): Playwright and Jest focus forms are caught', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(
    root,
    'e2e/tests/flow.spec.ts',
    [
      "test.describe.only('focus', () => {});",
      "test.describe.skip('skipped', () => {});",
      "fit('jest focus', () => {});",
      "fdescribe('jest focus', () => {});",
      '',
    ].join('\n')
  );
  const kinds = facts(root).integrity.focusSkips.map((s) => [s.line, s.kind]);
  assert.deepEqual(kinds, [
    [1, 'only'],
    [2, 'skip'],
    [3, 'only'],
    [4, 'only'],
  ]);
});

test('AC-8 (C1): a test that only MENTIONS it.only( in a string is not focused', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(root, 'server/src/d.spec.ts', "const s = 'use it.only( only to debug';\nit('x', () => {});\n");
  assert.deepEqual(facts(root).integrity.focusSkips, []);
});

test('AC-5 (F6): a gate row with an escaped pipe keeps its blocker', () => {
  const root = makeRepo();
  itemWithDoc(
    root,
    PROSE_DOC.replace(
      '| 2 | [blocker] c.ts:3 — loses data | adversarial | A | c.spec.ts › x | CONFIRMED |',
      '| 2 | [blocker] a.ts:3 — `x \\|\\| y` fails open | adversarial | C | — | deferred |'
    )
  );
  const f = facts(root);
  const row = f.gate.rows.find((r) => r.round === 2);
  assert.ok(row, JSON.stringify(f.gate.rows));
  assert.match(row.finding, /x \|\| y/);
  assert.equal(row.result, 'deferred');
  assert.equal(f.decision.verdict, 'DO NOT MERGE');
});

test('AC-7 (F7): suffixed and titled AC ids are collected and checked', () => {
  const root = makeRepo();
  itemWithDoc(
    root,
    PROSE_DOC.replace(
      '- [ ] **AC-2** — no test',
      '- [ ] **AC-2** — no test\n- [ ] **AC-7b** — suffix without a test\n- [ ] **AC-8 — Title.** body'
    )
  );
  put(root, 'server/src/e.spec.ts', "it('AC-8: title', () => {});\n");
  const f = facts(root);
  const by = Object.fromEntries(f.acEvidence.map((a) => [a.id, a]));
  assert.ok(by['AC-7b'], JSON.stringify(Object.keys(by)));
  assert.equal(by['AC-7b'].verified, false);
  assert.ok(by['AC-8']?.verified);
  assert.ok(f.decision.reasons.some((r) => /AC-7b/.test(r)));
});

test('AC-16 (F8): deleting a test file counts its cases as removed', () => {
  const root = makeRepo();
  put(root, 'server/src/gone.spec.ts', "test('a', () => {});\ntest('b', () => {});\ntest('c', () => {});\n");
  commitToBase(root);
  itemWithDoc(root, PROSE_DOC);
  sh(root, 'git', ['rm', '-q', 'server/src/gone.spec.ts']);
  assert.equal(facts(root).deltas.testCasesRemoved, 3);
});

test('AC-17 (F3): a dirty tree on the base tip is not "merged"', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC); // work == development, doc uncommitted
  const f = facts(root);
  assert.equal(f.stamp.dirty, true);
  assert.equal(f.stamp.merged, false);
});

test('AC-17 (F3): committed work merged into the base reads as merged', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  commitAll(root, 'item');
  sh(root, 'git', ['checkout', '-q', 'development']);
  sh(root, 'git', ['merge', '-q', '--no-ff', '-m', 'merge', 'work']);
  sh(root, 'git', ['checkout', '-q', 'work']);
  assert.equal(facts(root).stamp.merged, true);
});

// ------------------------------------------- gate round 2 regressions
test('AC-17 (round 2, F3 survivors): each half of the merged guard is pinned on its own', () => {
  // Clean tree, HEAD on the base tip: nothing merged — pins `HEAD !== tip`.
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  commitToBase(root);
  let f = facts(root);
  assert.equal(f.stamp.dirty, false);
  assert.equal(f.stamp.merged, false, 'clean HEAD on the tip merged nothing');

  // Merged, then more uncommitted work: that work is not merged — pins `!dirty`.
  const root2 = makeRepo();
  itemWithDoc(root2, PROSE_DOC);
  commitAll(root2, 'item');
  sh(root2, 'git', ['checkout', '-q', 'development']);
  sh(root2, 'git', ['merge', '-q', '--no-ff', '-m', 'merge', 'work']);
  sh(root2, 'git', ['checkout', '-q', 'work']);
  put(root2, 'server/src/later.ts', 'export const later = 1;\n');
  f = facts(root2);
  assert.equal(f.stamp.dirty, true);
  assert.equal(f.stamp.merged, false, 'uncommitted work after the merge is not merged');
});

test('AC-8 (F10): Playwright serial/parallel .only and fixme are caught', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(
    root,
    'e2e/tests/serial.spec.ts',
    [
      "test.describe.serial.only('a', () => {});",
      "test.describe.parallel.only('b', () => {});",
      "test.fixme('c', async () => {});",
      "test.describe.fixme('d', () => {});",
      '',
    ].join('\n')
  );
  const f = facts(root);
  assert.deepEqual(
    f.integrity.focusSkips.map((s) => [s.line, s.kind]),
    [
      [1, 'only'],
      [2, 'only'],
      [3, 'skip'],
      [4, 'skip'],
    ]
  );
  assert.equal(f.decision.verdict, 'DO NOT MERGE');
});

test('AC-5 (F11): with ## Validation present, its verdict never falls back to earlier prose', () => {
  const root = makeRepo();
  const doc = PROSE_DOC.replace(
    '- [x] **AC-1** — first',
    '- [x] **AC-1** — first; example: `Result: **PASS**`'
  ).replace('- Result: PASS', '- **Result**: FAIL');
  itemWithDoc(root, doc);
  const f = facts(root);
  assert.notEqual(f.gate.verdict, 'PASS');
  assert.equal(f.decision.verdict, 'DO NOT MERGE');
});

test('AC-14 (F13): a removed SQL comment line is counted in its hunk', () => {
  const root = makeRepo();
  put(root, 'server/src/q.ts', 'export const a = 1;\n-- old note\nexport const b = 2;\n');
  commitToBase(root);
  itemWithDoc(root, PROSE_DOC);
  put(root, 'server/src/q.ts', 'export const a = 1;\nexport const b = 2;\n');
  const h = facts(root).readingGuide.find((x) => x.file === 'server/src/q.ts');
  assert.ok(h, 'the hunk is in the guide');
  assert.equal(h.removed, 1);
});

test('AC-15 (A1): only https images count as visual proof, for the page and the decision alike', () => {
  const root = makeRepo();
  itemWithDoc(
    root,
    PROSE_DOC.replace('- ![invoice screen](https://claude.ai/assets/abc.png)', '- ![x](javascript:alert(1))\n- ![y](http://insecure/y.png)')
  );
  put(root, 'frontend/src/Invoice.tsx', 'export const Invoice = () => null;\n');
  const f = facts(root);
  assert.deepEqual(f.prose.visual.images, []);
  assert.ok(f.decision.conditions.some((c) => /visual proof/.test(c)));
});

test('AC-8: integrity lists added focus/skip lines, weakened tests, mutation scores and escapes', () => {
  const root = makeRepo();
  put(root, 'server/src/b.spec.ts', "it.only('old', () => {});\n");
  commitToBase(root);
  const state = startItem(root);
  put(root, state.artifacts.doc, PROSE_DOC);
  // The base already had an `.only` on line 1: only what the item ADDS counts.
  put(root, 'server/src/b.spec.ts', "it.only('old', () => {});\nit.only('new', () => {});\ndescribe.skip('x', () => {});\n");
  put(
    root,
    'server/reports/mutation/mutation.json',
    JSON.stringify({
      files: {
        'src/billing/billing.service.ts': {
          mutants: [
            { id: '1', mutatorName: 'EqualityOperator', replacement: '<=', status: 'Survived', location: { start: { line: 2 } } },
            { id: '2', mutatorName: 'BooleanLiteral', replacement: 'false', status: 'Survived', location: { start: { line: 7 } } },
            { id: '3', mutatorName: 'StringLiteral', replacement: '""', status: 'Killed', location: { start: { line: 3 } } },
            { id: '4', mutatorName: 'StringLiteral', replacement: '""', status: 'Timeout', location: { start: { line: 4 } } },
            { id: '5', mutatorName: 'StringLiteral', replacement: '""', status: 'NoCoverage', location: { start: { line: 5 } } },
          ],
        },
      },
    })
  );
  const f = facts(root);
  const fs = f.integrity.focusSkips.map((x) => [x.file, x.line, x.kind]);
  assert.deepEqual(fs, [
    ['server/src/b.spec.ts', 2, 'only'],
    ['server/src/b.spec.ts', 3, 'skip'],
  ]);
  assert.ok(f.integrity.weakenedTests.some((w) => /approved by the user/.test(w)));
  const m = f.integrity.mutation.server;
  assert.equal(m.killed, 1);
  assert.equal(m.timeout, 1);
  assert.equal(m.survived, 2);
  assert.equal(m.noCoverage, 1);
  // Timeout counts as killed for the score, as gate-mutate counts it.
  assert.equal(m.scoreCovered, 2 / 4);
  assert.equal(m.scoreTotal, 2 / 5);
  const surv = Object.fromEntries(m.survivors.map((s) => [s.line, s]));
  assert.equal(surv[2].file, 'server/src/billing/billing.service.ts');
  assert.equal(surv[2].justified, true);
  assert.equal(surv[7].justified, false);
  assert.equal(surv[7].mutator, 'BooleanLiteral');
  assert.ok(m.reportDate);
  assert.equal(f.integrity.escapes.specPageWaived, null);
});

test('AC-8: no mutation report means mutation null; the spec-page escape is read from state', () => {
  const root = makeRepo();
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'feature', 'pause'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  const state = JSON.parse(r.stdout);
  // pipeline-pl-1-33: leaving specs also checks Failure per AC, the Interface and
  // the sample questions; the spec-page escape is still what this test pins.
  const spec = PROSE_DOC.replace(/(\*\*AC-\d+\*\* — [^\n]*)/g, '$1 · **Failure:** x') +
    '\n## Interface\n- _(none)_\n\n## Sample questions\n- _(none)_\n';
  put(root, state.artifacts.doc, spec);
  // pipeline-examples-autonomy: `--no-spec-page` no longer waives (AC-10); an
  // item in flight still carries the escape in its state (AC-50), and that is
  // what the page reads. The state is the old-flow one, written as wf left it.
  const statePath = join(root, '.claude', 'state', 'current.json');
  const old = JSON.parse(readFileSync(statePath, 'utf8'));
  delete old.flow;
  writeFileSync(statePath, JSON.stringify({ ...old, stage: 'tests', specPageWaived: 'one-line spec' }, null, 2));
  const f = facts(root);
  assert.equal(f.integrity.mutation, null);
  assert.equal(f.integrity.escapes.specPageWaived, 'one-line spec');
});

test('AC-9: residual doubts split refuted, not reproduced and not tested', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  const f = facts(root);
  assert.equal(f.doubts.refuted.length, 1);
  assert.match(f.doubts.refuted[0].finding, /judge was wrong/);
  assert.equal(f.doubts.notReproduced.length, 1);
  assert.match(f.doubts.notReproduced[0].finding, /did not go RED/);
  assert.deepEqual(f.doubts.notTested, ['real payment provider']);
});

test('AC-10 AC-11: risk tags by path and content; migrations flagged reversible or not', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  // `price` is one of the words of the engine's content-based money heuristic.
  put(root, 'server/src/billing/billing.service.ts', 'export const price = 1;\n');
  put(root, 'socket/src/hub.ts', 'export const x = 1;\n');
  put(root, 'server/src/plain.ts', 'export const y = 2;\n');
  put(root, 'server/prisma/migrations/2026_a/migration.sql', 'ALTER TYPE "message_type" ADD VALUE \'product\';\nDROP TABLE "legacy";\n');
  put(root, 'server/prisma/migrations/2026_b/migration.sql', 'CREATE TABLE "fresh" (id int);\n');
  const f = facts(root);
  const tags = Object.fromEntries(f.risk.tags.map((t) => [t.tag, t.files]));
  assert.ok(tags.money?.includes('server/src/billing/billing.service.ts'), JSON.stringify(tags));
  assert.ok(tags.socket?.includes('socket/src/hub.ts'));
  assert.ok(tags.schema?.includes('server/prisma/migrations/2026_a/migration.sql'));
  assert.ok(!Object.values(tags).some((files) => files.includes('server/src/plain.ts')));
  const mig = Object.fromEntries(f.risk.migrations.map((m) => [m.path, m]));
  const a = mig['server/prisma/migrations/2026_a/migration.sql'];
  assert.equal(a.irreversible, true);
  assert.equal(a.statements.length, 2);
  assert.ok(a.statements.some((s) => /ADD VALUE/.test(s)));
  assert.ok(a.statements.some((s) => /DROP TABLE/.test(s)));
  assert.equal(mig['server/prisma/migrations/2026_b/migration.sql'].irreversible, false);
});

test('AC-12: rollback reads Signal and Threshold; a missing Signal is a gap', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  let f = facts(root);
  assert.equal(f.prose.rollback.signal, '5xx rate on POST /invoices');
  assert.equal(f.prose.rollback.threshold, 'above 1% for 10 min');
  assert.equal(f.stamp.branch, 'work');

  const root2 = makeRepo();
  itemWithDoc(root2, PROSE_DOC.replace('- **Signal:** 5xx rate on POST /invoices\n', ''));
  f = facts(root2);
  assert.equal(f.prose.rollback.signal, null);
  assert.ok(f.missing.some((m) => /Signal/.test(m)), JSON.stringify(f.missing));
});

test('AC-13: pre-mortem bullets split on the arrow; a bullet without one keeps a null signal', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  const f = facts(root);
  assert.deepEqual(f.prose.premortem, [
    { cause: 'total rounded wrong', signal: 'complaint about an overcharge' },
    { cause: 'late webhook', signal: null },
  ]);
});

test('AC-14: the reading guide ranks code hunks by risk, never tests or docs, at most 5', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(root, 'server/src/plain.ts', Array.from({ length: 40 }, (_, i) => `export const p${i} = ${i};`).join('\n') + '\n');
  put(root, 'server/src/billing/billing.service.ts', 'export const price = 1;\n');
  put(root, 'server/src/billing/billing.service.spec.ts', "it('total', () => {});\n");
  for (let i = 0; i < 6; i++) put(root, `server/src/m${i}.ts`, `export const m = ${i};\n`);
  const f = facts(root);
  const files = f.readingGuide.map((h) => h.file);
  assert.ok(files.length <= 5 && files.length >= 3, JSON.stringify(files));
  assert.equal(files[0], 'server/src/billing/billing.service.ts', 'money outranks a bigger plain hunk');
  assert.ok(f.readingGuide[0].tags.includes('money'));
  assert.equal(files[1], 'server/src/plain.ts', 'untagged ties break by hunk size');
  assert.ok(!files.some((p) => /\.spec\.|^docs\//.test(p)));
  assert.equal(typeof f.readingGuide[0].line, 'number');
  assert.equal(f.readingGuide[0].added, 1);
});

test('AC-15: visual candidates come from e2e/evidence/<slug>; images parse from the doc', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  put(root, 'frontend/src/Invoice.tsx', 'export const Invoice = () => null;\n');
  put(root, 'e2e/evidence/item-x/invoice-before.png', 'png');
  put(root, 'e2e/evidence/other-item/no.png', 'png');
  const f = facts(root);
  assert.equal(f.visual.frontendTouched, true);
  assert.deepEqual(f.visual.candidates, ['e2e/evidence/item-x/invoice-before.png']);
  assert.deepEqual(f.prose.visual.images, [{ caption: 'invoice screen', url: 'https://claude.ai/assets/abc.png' }]);
});

test('AC-16: deltas count test files and test cases added or removed by the item', () => {
  const root = makeRepo();
  put(root, 'server/src/old.spec.ts', "it('one', () => {});\nit('two', () => {});\n");
  commitToBase(root);
  itemWithDoc(root, PROSE_DOC);
  put(root, 'server/src/old.spec.ts', "it('one', () => {});\ntest.each([1])('three %i', () => {});\nit('four', () => {});\n");
  put(root, 'server/src/new.spec.ts', "test('five', () => {});\n");
  const f = facts(root);
  assert.deepEqual(f.deltas, { testFilesAdded: 1, testFilesChanged: 1, testCasesAdded: 3, testCasesRemoved: 1 });
});

test('AC-17: the stamp carries HEAD, dirty and whether HEAD is already merged into the base', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  let f = facts(root);
  // Gate round 1, F3 (user decision of 09-21): uncommitted work on the base tip is
  // NOT merged — the docs stage runs exactly in this state.
  assert.equal(f.stamp.merged, false, 'dirty work on the base tip is not merged');
  assert.equal(f.stamp.dirty, true, 'the doc is uncommitted');
  assert.match(f.stamp.head, /^[0-9a-f]{7,}$/);
  assert.ok(!Number.isNaN(Date.parse(f.stamp.generatedAt)));
  commitAll(root, 'item');
  f = facts(root);
  assert.equal(f.stamp.merged, false);
  assert.equal(f.stamp.dirty, false);
});

test('AC-18: prose comes from the doc; missing or placeholder sections become gaps', () => {
  const root = makeRepo();
  itemWithDoc(root, PROSE_DOC);
  let f = facts(root);
  assert.deepEqual(f.prose.changed, ['The reviewer sees the invoice total before sending it']);
  assert.deepEqual(f.prose.decisions, [
    { decision: 'amounts in cents', why: 'avoids IEEE754', consequence: 'old data migration stays the same' },
  ]);
  assert.ok(!f.missing.some((m) => /What changed|Pre-mortem/.test(m)));

  const root2 = makeRepo();
  itemWithDoc(
    root2,
    PROSE_DOC.replace('- The reviewer sees the invoice total before sending it', '- <visible change, in product terms>').replace(
      /## Pre-mortem[\s\S]*?(?=## Rollback)/,
      ''
    )
  );
  f = facts(root2);
  assert.deepEqual(f.prose.changed, []);
  assert.ok(f.missing.some((m) => /What changed/.test(m)), JSON.stringify(f.missing));
  assert.ok(f.missing.some((m) => /Pre-mortem/.test(m)));
});

// Fix visual-proof-asset-artifact: the pipeline says to upload the e2e
// screenshots as assets of the summary Artifact and paste their url — and the
// asset store hands back a RELATIVE `/_blob/<id>`, to be used verbatim. The
// https-only guard turned every such proof into `missing`.
const BLOB = '/_blob/4252b89ccb0d51713bdf8172332b0f06';

test('visual-proof AC-1: an Artifact asset url (/_blob/<32 hex>) is visual proof', () => {
  const root = makeRepo();
  itemWithDoc(
    root,
    PROSE_DOC.replace('- ![invoice screen](https://claude.ai/assets/abc.png)', `- ![new section](${BLOB})`)
  );
  put(root, 'frontend/src/Invoice.tsx', 'export const Invoice = () => null;\n');
  const f = facts(root);
  assert.deepEqual(f.prose.visual.images, [{ caption: 'new section', url: BLOB }]);
  assert.ok(!f.missing.some((m) => /Visual proof/.test(m)), JSON.stringify(f.missing));
  assert.ok(!f.decision.conditions.some((c) => /visual proof/.test(c)), JSON.stringify(f.decision.conditions));
});

test('visual-proof AC-3: anything that only LOOKS like an asset is still refused', () => {
  const ruins = [
    '/etc/x.png',
    '/_blob/../x',
    '/_blob/4252b89ccb0d51713bdf8172332b0f0', // 31 hex
    '/_blob/4252b89ccb0d51713bdf8172332b0f066', // 33 hex
    '/_blob/4252B89CCB0D51713BDF8172332B0F06', // upper case: not what the store issues
    '/_blob/4252b89ccb0d51713bdf8172332b0fzz',
    '//evil.example/_blob/4252b89ccb0d51713bdf8172332b0f06',
    '_blob/4252b89ccb0d51713bdf8172332b0f06',
    'http://insecure/_blob/4252b89ccb0d51713bdf8172332b0f06',
  ];
  const root = makeRepo();
  itemWithDoc(
    root,
    PROSE_DOC.replace(
      '- ![invoice screen](https://claude.ai/assets/abc.png)',
      ruins.map((u, i) => `- ![r${i}](${u})`).join('\n')
    )
  );
  put(root, 'frontend/src/Invoice.tsx', 'export const Invoice = () => null;\n');
  const f = facts(root);
  assert.deepEqual(f.prose.visual.images, []);
  for (const u of ruins) {
    assert.ok(f.missing.some((m) => m.includes(u)), `${u} must be reported: ${JSON.stringify(f.missing)}`);
  }
  assert.ok(f.decision.conditions.some((c) => /visual proof/.test(c)));
});

// ---------------------------------------------------------------------------
// defect-origin-trace AC-7 — origin conditions in decide(), and the facts.
// Contract: `facts.origin = { final, divergences, problems }` (final = an entry
// as parseOrigin returns it: { source, class, origins: [slugs], confidence,
// evidence: [], reason }, or null) and `facts.kind` = raw text of `**Kind:**`.
import { createRequire as originCreateRequire } from 'node:module';
import { decide as originDecide } from './summary-facts.mjs';

const specRows = originCreateRequire(import.meta.url)('../../spec-rows/load.cjs').specRows;
const ORIGIN_REASON = 'the tracer did not find the origin item';

function originGreen() {
  return {
    type: 'fix',
    gate: { verdict: 'PASS', rows: [] },
    acEvidence: [{ id: 'AC-1', text: 'something', tests: [{ file: 'a.spec.ts', line: 3, name: 'AC-1: something' }], verified: true }],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    visual: { frontendTouched: false, candidates: [] },
    prose: { visual: { images: [], declared: null }, notTested: [] },
    missing: [],
  };
}
function originFacts(row) {
  const f = originGreen();
  const lf = row['final line'];
  const kind = row.Kind;
  if (!/^(—|absent)/.test(kind)) f.kind = kind;
  if (lf === 'no section') {
    f.origin = { final: null, divergences: [], problems: [] };
  } else {
    const [cls, confidence = 'high'] = lf === 'any' ? ['undetermined', 'low'] : lf.split(', ');
    f.origin = {
      final: { source: 'docs', class: cls, origins: ['item-a'], confidence, evidence: [], reason: ORIGIN_REASON },
      divergences: [],
      problems: [],
    };
  }
  return f;
}
const originOnly = (list) => list.filter((c) => /^origin /i.test(c));

for (const row of specRows('defect-origin-trace', 'AC-7')) {
  test(`defect-origin-trace AC-7.${row.ex}: origin condition for "${row['final line']}" / Kind ${row.Kind}`, () => {
    const d = originDecide(originFacts(row));
    const want = row['expected: condition'];
    assert.ok(!d.reasons.some((r) => /origin/i.test(r)), `origin never blocks: ${JSON.stringify(d.reasons)}`);
    if (/^(none|no origin condition)/.test(want)) {
      assert.deepEqual(originOnly(d.conditions), []);
      assert.equal(d.verdict, 'MERGE');
    } else if (/reasons/.test(want)) {
      // a weak line adds a condition, never a reason — whatever the line is
      assert.equal(d.verdict, 'MERGE WITH CONDITIONS');
      assert.equal(d.reasons.length, 0);
      assert.equal(originOnly(d.conditions).length, 1);
    } else {
      const expected = want.replace(/^only /, '').replace(/^"|"$/g, '').replace('<reason>', ORIGIN_REASON);
      assert.deepEqual(originOnly(d.conditions), [expected]);
      assert.equal(d.verdict, 'MERGE WITH CONDITIONS');
    }
  });
}

test('defect-origin-trace AC-7.m: collectFacts exposes origin { final, divergences, problems } and the raw kind', () => {
  const root = makeRepo();
  const state = startItem(root);
  mkdirSync(join(root, 'docs', 'features'), { recursive: true });
  const doc = FULL_DOC.replace('## Specifications\n', '**Kind:** bug\n\n## Specifications\n').replace(
    '## Validation\n',
    '## Origin\n- **docs:** regression · origin: `item-a` · confidence: medium · evidence: — · reason: item a broke the old criterion of item b\n\n## Validation\n',
  );
  writeFileSync(join(root, state.artifacts.doc), doc);
  const f = facts(root);
  assert.ok(f.origin && typeof f.origin === 'object', 'facts carry origin');
  assert.deepEqual(Object.keys(f.origin).sort(), ['divergences', 'final', 'problems']);
  assert.equal(f.origin.final.class, 'regression');
  assert.deepEqual(f.origin.final.origins, ['item-a']);
  assert.deepEqual(f.origin.divergences, []);
  assert.ok(Array.isArray(f.origin.problems));
  assert.match(f.kind, /bug/);
});

test('defect-origin-trace AC-7 reads the template bulleted "- **Kind:** refactor": kind is refactor, no not-applicable condition', () => {
  const root = makeRepo();
  const NA = '- **docs:** not-applicable · origin: — · confidence: high · evidence: — · reason: a pure refactor, no defect fixed in this item';
  itemWithDoc(
    root,
    `# Fix: item x\n\n- **Date:** 2026-12-01\n- **Kind:** refactor\n\n## Specifications\n- [x] **AC-1** — something\n\n## Origin\n${NA}\n\n## Validation\n- Result: PASS\n`,
    'fix',
  );
  const f = facts(root);
  assert.equal(f.origin.final.class, 'not-applicable');
  assert.equal(f.kind, 'refactor');
  assert.ok(!f.decision.conditions.includes('origin not applicable in a bug fix'), JSON.stringify(f.decision.conditions));
});
