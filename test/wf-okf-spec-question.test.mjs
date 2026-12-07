// Feature pipeline-escreve-okf — `wf.mjs spec-question` refuses a spec whose
// doc the validator, in structure mode, flags with a SPEC_BLOCKING_RULES rule
// (AC-14). Fixtures: a git repository with a valid bundle (unless the row
// drops it), the hooks copied in, an item `x` in specs.
// Run: node --test .claude/hooks/wf-okf-spec-question.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitFixture, okDoc, phoneInCell, provisional, put, rm, specRows, spans, stripFm, get, wf } from './okf-pipeline2-kit.test.mjs';

// The spec doc of item x: the AC passes the existing checks; `spec`, `rules`
// and `notes` add lines to their sections.
function specBody({ spec = [], rules = [], notes = [], acTable = null } = {}) {
  return [
    '# Feature: x',
    '',
    '## Specifications',
    acTable ? '- [ ] **AC-1** — does X · **Failure:** X does not happen' : '- [ ] **AC-1** — does X · **No table:** fixture without examples · **Failure:** X does not happen',
    ...(acTable ? ['', ...acTable] : []),
    ...spec,
    '',
    '## Rules',
    '- **R-1** — always holds.',
    ...rules,
    '',
    '## Interface',
    '- _(none)_',
    '',
    '## Sample questions',
    '- _(none)_',
    '',
    ...(notes.length ? ['## Notes', ...notes, ''] : []),
    '## Published spec',
    '- https://claude.ai/public/artifacts/fixture-spec',
    '',
  ].join('\n');
}

const AC14 = specRows('pipeline-escreve-okf', 'AC-14');

for (const row of AC14) {
  const docCell = row['item doc'];
  const rest = row['rest of the bundle'];
  const want = row['expected'];
  test(`AC-14.${row.ex}: doc ${docCell}, rest ${rest} → ${want}`, async () => {
    const fx = await gitFixture({ hooks: true, bundle: !/without `docs\/index\.md`/.test(rest) });
    try {
      const { dir, root } = fx;
      const started = wf(dir, ['start', 'x', 'feature']);
      assert.equal(started.status, 0, `fixture: start x feature: ${started.stderr}`);
      const docRel = started.json.artifacts.doc;
      const rel = docRel.slice('docs/'.length);
      const link = spans(docCell).find((x) => x.startsWith('['));
      const parts = {};
      if (link && /`## Rules`/.test(docCell)) parts.rules = [`- See ${link} here.`];
      else if (link) parts.spec = [`See ${link} here.`];
      if (/phone number in a table/.test(docCell)) parts.notes = ['| case | contact |', '|---|---|', `| a | ${phoneInCell(docCell)} |`];
      if (/example table with no `expected` column/.test(docCell)) parts.acTable = ['| ex | input |', '|---|---|', '| a | 1 |'];
      let text = okDoc(rel, { title: 'x', description: 'Makes the scheduled job pick the right time.', body: specBody(parts) });
      if (/the provisional text/.test(docCell)) text = okDoc(rel, { title: 'x', description: await provisional(), body: specBody(parts) });
      if (/^no frontmatter/.test(docCell)) text = stripFm(text);
      if (/ending in `\\r`/.test(docCell)) text = text.replace('\ntitle: "x"\n', '\ntitle: "x"\r\n');
      put(dir, docRel, text);
      if (/`knowledge\/a\.md` without frontmatter/.test(rest)) put(root, 'knowledge/a.md', stripFm(get(root, 'knowledge/a.md')));

      const r = wf(dir, ['spec-question']);
      if (/question printed/.test(want)) {
        assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `spec-question: ${r.stderr.slice(0, 400)}`);
        assert.equal(typeof r.json?.question, 'string', 'the question is printed');
        return;
      }
      assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `refused: ${r.stdout.slice(0, 300)}`);
      const [pos, neg = ''] = (/stderr with (.*)$/.exec(want)?.[1] ?? '').split(/ and without /);
      for (const s of spans(pos)) assert.ok(r.stderr.includes(s), `stderr has ${s}: ${r.stderr}`);
      for (const s of spans(neg)) assert.ok(!r.stderr.includes(s), `stderr lacks ${s}: ${r.stderr}`);
      if (/the tables refusal/.test(pos)) assert.match(r.stderr, /example tables/, 'the refusal of the example tables');
    } finally {
      rm(fx.dir);
    }
  });
}

test('AC-14: SPEC_BLOCKING_RULES lists the rules that block the spec question', async () => {
  const m = await import('./okf-check.mjs');
  assert.deepEqual(m.SPEC_BLOCKING_RULES, ['frontmatter-missing', 'frontmatter-invalid', 'link-relative', 'link-broken', 'pii-suspect']);
});
