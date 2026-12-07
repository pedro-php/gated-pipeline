// Fix a1-a2-follow-ups — AC-4, the page side: the condition
// `test removed by the spec: <path> — <reason>` goes through the same HTML
// escape as every other condition of the page. The reason is spec prose, so a
// tag in it is text, never an element.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/summary-page-remove.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read, wf } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage } from './summary-page.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = '.claude/state/current.json';
const LOCKED = 'a.spec.ts';
const REASON = '<img src=x onerror=alert(1)> obsolete & retired';

function doc() {
  return [
    '# Fix: x',
    '',
    '## Specifications',
    '**Acceptance criteria**',
    '- [ ] **AC-1** — the button says Save · **No table:** UI text · **Failure:** the button has no label',
    '',
    '## Rules',
    `- **Remove** \`${LOCKED}\` — ${REASON}`,
    '',
    '## Interface',
    '- _(none)_',
    '',
  ].join('\n');
}

test('AC-4: the removal condition is HTML-escaped on the page, like every other condition', () => {
  const root = makeRepo({ [LOCKED]: "it('AC-9: old', () => {});\n" });
  temps.push(root);
  const s = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(s.status, 0, `fixture: wf start: ${s.stderr}`);
  const state = JSON.parse(read(root, STATE));
  write(root, state.artifacts.doc, doc());
  state.stage = 'docs';
  state.testLock = { files: [LOCKED], snapshot: snapshotTree(root) };
  write(root, STATE, JSON.stringify(state, null, 2) + '\n');
  unlinkSync(join(root, LOCKED));

  const facts = collectFacts({ cwd: root });
  const condition = `test removed by the spec: ${LOCKED} — ${REASON}`;
  assert.ok(facts.decision.conditions.includes(condition), JSON.stringify(facts.decision.conditions));

  const html = renderPage(facts);
  assert.ok(!html.includes('<img'), 'the reason never becomes an element');
  assert.ok(
    html.includes(`test removed by the spec: ${LOCKED} — &lt;img src=x onerror=alert(1)&gt; obsolete &amp; retired`),
    'the condition is on the page, escaped'
  );
});
