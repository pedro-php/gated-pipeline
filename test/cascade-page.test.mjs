// Item cascata-modelo-barato-primeiro — AC-8: the cascade line on the summary page.
//   cascadeLine(cascade)  table runner over the approved rows
//   collectFacts          exposes `cascade` = the raw state.cascade, or null
//   summary-page          adds the line to the generated lines of Achados e próximos passos
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-page.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { makeRepo, wf, write, read, featureDoc } from './test-kit.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage, ACHADOS_TEXT_MAX } from './summary-page.mjs';
import { cascadeLine } from './cascade.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// Parser of the table's `cascade` cell into the state object.
//   cell   := 'null' | object | block ('; ' block)*
//   block  := name ' ' object          (name = refute | fix | witness | runner)
//   object := '{' (key ': ' value (', ' key ': ' value)*)? '}'
//   value  := object | '[' (scalar (', ' scalar)*)? ']' | scalar
function parseValue(s, i) {
  while (s[i] === ' ') i++;
  if (s[i] === '{') {
    const obj = {};
    i++;
    while (s[i] === ' ') i++;
    while (s[i] !== '}') {
      const colon = s.indexOf(':', i);
      const key = s.slice(i, colon).trim();
      const [v, next] = parseValue(s, colon + 1);
      obj[key] = v;
      i = next;
      if (s[i] === ',') i++;
      while (s[i] === ' ') i++;
    }
    return [obj, i + 1];
  }
  if (s[i] === '[') {
    const end = s.indexOf(']', i);
    const inner = s.slice(i + 1, end).trim();
    return [inner ? inner.split(',').map((x) => x.trim()) : [], end + 1];
  }
  let j = i;
  while (j < s.length && s[j] !== ',' && s[j] !== '}') j++;
  return [s.slice(i, j).trim(), j];
}
function parseCascade(cell) {
  const text = cell.trim();
  if (text === 'null') return null;
  if (text.startsWith('{')) return parseValue(text, 0)[0];
  const out = {};
  for (const block of text.split('; ')) {
    const sp = block.indexOf(' ');
    out[block.slice(0, sp)] = parseValue(block, sp + 1)[0];
  }
  return out;
}

for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-8')) {
  test(`AC-8 ${row.ex}: cascadeLine renders ${row['esperado: linha']}`, () => {
    const expected = row['esperado: linha'] === 'sem linha' ? null : row['esperado: linha'];
    assert.equal(cascadeLine(parseCascade(row.cascade)), expected);
  });
}

const STATE = '.claude/state/current.json';
const CASCADE = {
  refute: { '1/R1': 'sonnet', '1/R2': 'opus' },
  fix: { '1/S-1': 'sonnet' },
  witness: { 'P-1': 'sonnet' },
  runner: { tests: ['sonnet'], implementation: ['sonnet', 'opus'] },
};
// What the line must be for CASCADE, built from names, not from the table.
const LINE_OF_CASCADE = 'Cascata: refutações 1 no Sonnet, 1 ao Opus · correções 1 no Sonnet, 0 no implementer-deep · testemunhas 1 no Sonnet, 0 ao Opus · runner tests sonnet, implementation sonnet→opus';

function repoWith(cascade) {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  const s = wf(root, ['start', 'x', 'fix'], { CLAUDE_CODE_SESSION_ID: 's1', CLAUDE_SESSION_ID: '' });
  assert.equal(s.status, 0, `fixture: wf start: ${s.stderr}`);
  const state = JSON.parse(read(root, STATE));
  write(root, state.artifacts.doc, featureDoc());
  if (cascade !== undefined) {
    state.cascade = cascade;
    write(root, STATE, JSON.stringify(state, null, 2) + '\n');
  }
  return root;
}
const achados = (html) => {
  const i = html.indexOf('>Achados e próximos passos</h2>');
  assert.ok(i !== -1, 'Achados section missing');
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i, next === -1 ? undefined : next);
};

test('AC-8 collectFacts: `cascade` is the raw state.cascade', () => {
  const facts = collectFacts({ cwd: repoWith(CASCADE) });
  assert.deepEqual(facts.cascade, CASCADE);
});

test('AC-8 collectFacts: `cascade` is null when the state has none', () => {
  const facts = collectFacts({ cwd: repoWith(undefined) });
  assert.equal(facts.cascade, null);
});

test('AC-8 page: the cascade line is inside Achados e próximos passos when the state has a cascade', () => {
  const facts = collectFacts({ cwd: repoWith(CASCADE) });
  assert.ok(achados(renderPage(facts)).includes(LINE_OF_CASCADE));
});

test('AC-8 page: no cascade line when the state has no cascade', () => {
  const facts = collectFacts({ cwd: repoWith(undefined) });
  assert.equal(facts.cascade, null);
  assert.ok(!renderPage(facts).includes('Cascata:'));
});

test('AC-8 page: the cascade line carries only counts and names — no ids', () => {
  const facts = collectFacts({ cwd: repoWith(CASCADE) });
  const sec = achados(renderPage(facts));
  const line = sec.match(/Cascata: [^<]*/)?.[0] ?? '';
  assert.ok(line.length > 0, 'cascade line present');
  for (const id of ['R1', 'R2', 'S-1', 'P-1', '1/R1']) assert.ok(!line.includes(id), id);
});

test('AC-8 page: with a long doc Achados list the cascade line is still present (priority within ACHADOS_TEXT_MAX)', () => {
  const facts = collectFacts({ cwd: repoWith(CASCADE) });
  const long = Array.from({ length: 40 }, (_, n) => `bullet longo número ${n} ${'x'.repeat(60)}`);
  const html = renderPage({ ...facts, prose: { ...facts.prose, findings: long } });
  const sec = achados(html);
  assert.ok(sec.includes(LINE_OF_CASCADE), 'cascade line kept');
  const text = sec.replace(/<[^>]+>/g, '');
  assert.ok([...text].length <= ACHADOS_TEXT_MAX + 80, 'section stays near its cap');
});
