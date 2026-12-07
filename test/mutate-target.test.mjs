// What is left of the targeted-hunt suite after pipeline-essentials AC-1.g:
// the directed hunt (`gate-mutate.mjs --target`), its agent and the hunt
// record on the page are gone. The text pins (no `--target` in gate-mutate.mjs
// nor in the skills) live in gate-mutate-exact-wait.test.mjs; this file pins
// the page side — an item with a sampled mutation run shows the sample's
// estimate alone, with no directed-hunt segment.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-target.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutationRepo, write, mutantAt } from './test-kit.mjs';
import { scrubEnv, killAll, join, mkdirSync } from './heavy-kit.mjs';
import { SAMPLE_FILE } from './gate-mutate.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage, visibleText } from './summary-page.mjs';

scrubEnv();
delete process.env.GATE_MUTATE_SAMPLE;
const temps = [];
after(async () => {
  await killAll();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAIN = 'server/src/plain.ts';
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';

const DOC = 'docs/fixes/2026-01-01-x.md';
const ITEM_DOC = `# Fix: x

## Specifications
- [x] **AC-1** — the estimate shows on the page · **No table:** page text · **Failure:** it disappears

## Validation
- Scope: specific · **Gate tier: reduced** — hook only
- Result: PASS

### Gate rounds

| round | finding | lens | category | RED test | result |
|---|---|---|---|---|---|

## Equivalent mutants
- _(none)_

## In short
The estimate shows on the page.

## What changed
- the page shows the sample estimate

## Findings and next steps
- no finding; next step: publish

## Pre-mortem
- small sample → wide estimate

## Rollback
- **Signal:** inflated estimate
- **Threshold:** one occurrence

## Not tested
- _(none)_

## Decisions
- only the sample goes into the estimate — none

## Outcome and next steps
- **E2E coverage:** NO — pipeline change
`;
const SAMPLE = { tree: 't1', pkg: 'server', population: 2000, sampled: 500, lines: [], mutants: 1000, killed: 880, score: 88, margin: 2 };
const ESTIMATE = '5 live mutant(s) in the sample outside a risk path — estimate of ~20 in total (sample of 500 of 2000 lines, score 88.0% ±2.0) in server';

// An item whose sampled report holds 5 survivors (lines 1–5) of plain.ts.
function pageItem() {
  const root = mutationRepo({ [PLAIN]: 'export {};\n' });
  temps.push(root);
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), join(root, 'docs', 'templates', 'artifact-page.html'));
  write(root, PLAIN, body(80));
  write(root, 'tools/a.test.mjs', "test('AC-1: estimate', () => {});\n");
  write(root, DOC, ITEM_DOC);
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } }));
  const mutants = [1, 2, 3, 4, 5].map((l, i) => mutantAt(l, 'Survived', 'ArithmeticOperator', `s${i}`));
  write(root, 'server/reports/mutation/mutation.json', JSON.stringify({ files: { 'src/plain.ts': { mutants } } }));
  write(root, `server/${SAMPLE_FILE}`, JSON.stringify(SAMPLE));
  const facts = collectFacts({ cwd: root });
  const condition = facts.decision.conditions.find((c) => c.includes('live mutant(s)'));
  return { condition, text: visibleText(renderPage(facts)) };
}

test('AC-1.g: with the directed hunt removed, a sampled item\'s condition is the sample estimate alone and the page carries no hunt text', () => {
  const p = pageItem();
  assert.equal(p.condition, ESTIMATE);
  assert.ok(!p.text.includes('directed hunt'), p.text);
});
