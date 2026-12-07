// Feature pipeline-exemplos-autonomia — the example tables of a spec, as pure
// functions: parseExamples (AC-1), checkExamples (AC-2), rowsFingerprint
// (AC-7) and the rule R-2.
// Run: node --test .claude/hooks/spec-examples.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseExamples, checkExamples, rowsFingerprint } from './spec-rows.mjs';

// --- fixtures ----------------------------------------------------------------

const ac = (n, rest = '') => `- [ ] **AC-${n}** — does thing ${n} · **Failure:** thing ${n} does not happen${rest}`;

// A markdown table indented under its AC, the way the item docs write it.
function table(header, rows) {
  return [
    `  | ${header.join(' | ')} |`,
    `  |${'---|'.repeat(header.length)}`,
    ...rows.map((r) => `  | ${r.join(' | ')} |`),
  ];
}

function doc({ specs, rules = null, iface = ['- _(none)_'], design = null, contested = null }) {
  return [
    '# Feature: x',
    '',
    '## Specifications',
    '**Acceptance criteria**',
    '',
    ...specs,
    '',
    ...(rules ? ['## Rules', ...rules, ''] : []),
    '## Interface',
    ...iface,
    '',
    ...(design ? ['## Design', ...design, ''] : []),
    '## Sample questions',
    '- _(no entries)_',
    '',
    ...(contested ? ['## Contested rows', ...contested, ''] : []),
  ].join('\n');
}

// parseExamples returns one `{ ac, columns, rows }` per AC.
const entries = (d) => {
  const r = parseExamples(d);
  return Array.isArray(r) ? r : Object.values(r);
};
const entryOf = (d, id) => entries(d).find((e) => e.ac === id);
const hasTable = (d, id) => {
  const e = entryOf(d, id);
  return Boolean(e && e.rows && e.rows.length > 0);
};

const TWO_ROWS = table(['ex', 'input', 'expected'], [
  ['a', 'one', 'yes'],
  ['b', 'naïve', 'no'],
]);

// --- AC-1: parseExamples -----------------------------------------------------

test('AC-1.a: an AC with a two-row table yields 2 rows keyed by column, ex = a and b, columns without ex', () => {
  const e = entryOf(doc({ specs: [ac(1), ...TWO_ROWS] }), 'AC-1');
  assert.ok(e, 'AC-1 has an entry');
  assert.deepEqual(e.columns, ['input', 'expected']);
  assert.deepEqual(e.rows, [
    { ex: 'a', input: 'one', expected: 'yes' },
    { ex: 'b', input: 'naïve', expected: 'no' },
  ]);
  assert.deepEqual(e.rows.map((r) => r.ex), ['a', 'b']);
});

test('AC-1.a: each AC keeps its own table, in the order of the doc', () => {
  const other = table(['ex', 'who', 'expected: status'], [['a', 'owner', '200']]);
  const d = doc({ specs: [ac(2), ...other, '', ac(1), ...TWO_ROWS] });
  const withRows = entries(d).filter((e) => e.rows.length > 0);
  assert.deepEqual(withRows.map((e) => e.ac), ['AC-2', 'AC-1']);
  assert.deepEqual(entryOf(d, 'AC-2').columns, ['who', 'expected: status']);
  assert.deepEqual(entryOf(d, 'AC-2').rows, [{ ex: 'a', who: 'owner', 'expected: status': '200' }]);
  assert.equal(entryOf(d, 'AC-1').rows.length, 2);
});

test('AC-1.b: a table with an ex column under ## Design is ignored', () => {
  const d = doc({
    specs: [ac(1), ...TWO_ROWS],
    design: ['- **AC-2** — design note', ...table(['ex', 'input', 'expected'], [['z', 'outside', 'outside']])],
  });
  assert.equal(entryOf(d, 'AC-2'), undefined, 'an AC line outside Specifications is not read');
  assert.deepEqual(entryOf(d, 'AC-1').rows.map((r) => r.ex), ['a', 'b'], 'the Design table is not appended to AC-1');
  assert.ok(!JSON.stringify(entries(d)).includes('outside'));
});

test('AC-1.c: a blank line between the AC and the table still gives the table to the AC above', () => {
  const d = doc({ specs: [ac(1), '', ...TWO_ROWS, '', ac(2), '', ...table(['ex', 'expected'], [['a', 'ok']])] });
  assert.deepEqual(entryOf(d, 'AC-1').rows.map((r) => r.ex), ['a', 'b']);
  assert.deepEqual(entryOf(d, 'AC-2').rows, [{ ex: 'a', expected: 'ok' }]);
});

test('AC-1.d: an AC after a ### subtitle inside Specifications is read like the others', () => {
  const d = doc({
    specs: [ac(1), ...TWO_ROWS, '', '### Part B — another part', '', ac(2), '', ...table(['ex', 'expected'], [['a', 'ok']])],
  });
  assert.deepEqual(entryOf(d, 'AC-1').rows.map((r) => r.ex), ['a', 'b']);
  assert.ok(entryOf(d, 'AC-2'), 'the ### did not end the section');
  assert.deepEqual(entryOf(d, 'AC-2').rows, [{ ex: 'a', expected: 'ok' }]);
});

test('AC-1.e: a table under the AC whose first column is not ex is not an example table', () => {
  const d = doc({ specs: [ac(1), ...table(['case', 'input', 'expected'], [['a', 'one', 'yes']])] });
  assert.equal(hasTable(d, 'AC-1'), false);
  assert.ok(!JSON.stringify(entries(d)).includes('"case"'));
  // The header must be exactly `ex`.
  const d2 = doc({ specs: [ac(1), ...table(['example', 'input', 'expected'], [['a', 'one', 'yes']])] });
  assert.equal(hasTable(d2, 'AC-1'), false);
});

test('AC-1.f: an escaped \\| stays inside its cell as a plain |', () => {
  const d = doc({ specs: [ac(1), ...table(['ex', 'input', 'expected'], [['a', 'x \\| y', '`a\\|b`']])] });
  const e = entryOf(d, 'AC-1');
  assert.deepEqual(e.columns, ['input', 'expected']);
  assert.deepEqual(e.rows, [{ ex: 'a', input: 'x | y', expected: '`a|b`' }]);
});

test('AC-1: cells are trimmed and backticks are kept', () => {
  const d = doc({ specs: [ac(1), '  |  ex  |   input   | expected |', '  |---|---|---|', '  |  a |   `one`   |    yes  |'] });
  assert.deepEqual(entryOf(d, 'AC-1').rows, [{ ex: 'a', input: '`one`', expected: 'yes' }]);
});

// --- AC-2: checkExamples -----------------------------------------------------

const problems = (specs, extra = {}) => checkExamples(doc({ specs, ...extra }));
const VALID = [ac(9), ...table(['ex', 'input', 'expected'], [['a', 'one', 'yes']])];

test('AC-2.a: an AC with no table and no No table marker is a problem naming the AC', () => {
  assert.deepEqual(problems([...VALID, '', ac(1)]), [{ ac: 'AC-1', problem: 'no-table' }]);
});

test('AC-2.b: an AC with no table but `**No table:** UI text` on its line is fine', () => {
  assert.deepEqual(problems([...VALID, '', ac(1, ' · **No table:** UI text')]), []);
});

test('AC-2.c: an empty or placeholder-only No table is a problem', () => {
  assert.deepEqual(problems([ac(1, ' · **No table:**')]), [{ ac: 'AC-1', problem: 'empty-reason' }]);
  assert.deepEqual(problems([ac(1, ' · **No table:**   ')]), [{ ac: 'AC-1', problem: 'empty-reason' }]);
  assert.deepEqual(problems([ac(1, ' · **No table:** <why it does not fit a table>')]), [
    { ac: 'AC-1', problem: 'empty-reason' },
  ]);
});

test('AC-2.d: a table with two equal ex ids is a problem', () => {
  const t = table(['ex', 'input', 'expected'], [
    ['a', 'one', 'yes'],
    ['a', 'two', 'no'],
  ]);
  assert.deepEqual(problems([...VALID, '', ac(1), ...t]), [{ ac: 'AC-1', problem: 'duplicate-ex' }]);
});

test('AC-2.e: a table with no column starting with expected is a problem', () => {
  const t = table(['ex', 'input', 'result'], [['a', 'one', 'yes']]);
  assert.deepEqual(problems([ac(1), ...t]), [{ ac: 'AC-1', problem: 'no-expected' }]);
  // `expected: status` starts with expected.
  const ok = table(['ex', 'input', 'expected: status'], [['a', 'one', '200']]);
  assert.deepEqual(problems([ac(1), ...ok]), []);
});

test('AC-2.f: a header-only table is a problem', () => {
  assert.deepEqual(problems([ac(1), ...table(['ex', 'input', 'expected'], [])]), [{ ac: 'AC-1', problem: 'empty-table' }]);
});

test('AC-2.g: a valid table has no problem', () => {
  assert.deepEqual(problems([ac(1), ...TWO_ROWS, '', ac(2), '', ...table(['ex', 'expected'], [['a', 'ok']])]), []);
});

test('AC-2: an empty ex cell and a row with the wrong number of cells are problems', () => {
  const emptyEx = table(['ex', 'input', 'expected'], [
    ['a', 'one', 'yes'],
    ['', 'two', 'no'],
  ]);
  assert.deepEqual(problems([ac(1), ...emptyEx]), [{ ac: 'AC-1', problem: 'empty-ex' }]);
  const ragged = [...table(['ex', 'input', 'expected'], [['a', 'one', 'yes']]), '  | b | two |'];
  assert.deepEqual(problems([ac(1), ...ragged]), [{ ac: 'AC-1', problem: 'cells' }]);
});

test('AC-2: every problem names its own AC, and an AC past a ### subtitle is checked too', () => {
  const got = problems([ac(1), '', ac(2), ...TWO_ROWS, '', '### Part B', '', ac(3)]);
  assert.deepEqual(got, [
    { ac: 'AC-1', problem: 'no-table' },
    { ac: 'AC-3', problem: 'no-table' },
  ]);
});

// --- AC-7: rowsFingerprint ---------------------------------------------------

const BASE_SPECS = [ac(1), '', ...TWO_ROWS, '', ac(2, ' · **No table:** UI text')];
const BASE_RULES = ['- **R-1** — ∀ x: f(x) = x'];
const base = (over = {}) => doc({ specs: BASE_SPECS, rules: BASE_RULES, ...over });

test('AC-7: the fingerprint is a sha256 in hex', () => {
  assert.match(rowsFingerprint(base()), /^[0-9a-f]{64}$/);
});

test('AC-7.a: ticking an AC checkbox keeps the fingerprint', () => {
  const fp = rowsFingerprint(base());
  assert.equal(rowsFingerprint(base().replace('- [ ] **AC-1**', '- [x] **AC-1**')), fp);
  assert.equal(rowsFingerprint(base().replace('- [ ] **AC-2**', '- [X] **AC-2**')), fp);
});

test('AC-7.b: trailing spaces keep the fingerprint', () => {
  const spaced = base()
    .split('\n')
    .map((l, i) => (i % 2 ? `${l}   ` : `${l}\t`))
    .join('\n');
  assert.notEqual(spaced, base());
  assert.equal(rowsFingerprint(spaced), rowsFingerprint(base()));
});

test('AC-7.c: a changed table cell changes the fingerprint', () => {
  const changed = base().replace('| a | one | yes |', '| a | one | maybe |');
  assert.notEqual(changed, base());
  assert.notEqual(rowsFingerprint(changed), rowsFingerprint(base()));
});

test('AC-7.d: an added example row changes the fingerprint', () => {
  const added = base().replace('  | b | naïve | no |', '  | b | naïve | no |\n  | c | three | yes |');
  assert.notEqual(added, base());
  assert.notEqual(rowsFingerprint(added), rowsFingerprint(base()));
});

test('AC-7.e: a changed AC text changes the fingerprint', () => {
  const changed = base().replace('does thing 1', 'does another thing');
  assert.notEqual(changed, base());
  assert.notEqual(rowsFingerprint(changed), rowsFingerprint(base()));
});

test('AC-7.f: a changed ## Interface keeps the fingerprint', () => {
  assert.equal(rowsFingerprint(base({ iface: ['- new: `otherName`', '- existing: `wf.mjs`'] })), rowsFingerprint(base()));
});

test('AC-7.g: a new bullet under ## Contested rows keeps the fingerprint', () => {
  const one = base({ contested: ['- _(no entries)_'] });
  const two = base({ contested: ['- `AC-1.b` — the example contradicts the AC'] });
  assert.equal(rowsFingerprint(one), rowsFingerprint(base()));
  assert.equal(rowsFingerprint(two), rowsFingerprint(base()));
});

test('AC-7: ## Rules is part of the fingerprint', () => {
  const changed = base({ rules: ['- **R-1** — ∀ x: f(x) = x + 1'] });
  assert.notEqual(rowsFingerprint(changed), rowsFingerprint(base()));
  const added = base({ rules: [...BASE_RULES, '- **R-2** — ∀ x: g(x) ≥ 0'] });
  assert.notEqual(rowsFingerprint(added), rowsFingerprint(base()));
});

test('AC-7: CRLF and blank lines around the section are normalised away; nothing else is', () => {
  const fp = rowsFingerprint(base());
  assert.equal(rowsFingerprint(base().replace(/\n/g, '\r\n')), fp, 'CRLF becomes LF');
  const padded = base().replace('## Specifications\n', '## Specifications\n\n\n').replace('\n## Rules', '\n\n\n## Rules');
  assert.notEqual(padded, base());
  assert.equal(rowsFingerprint(padded), fp, 'blank lines at the start and end of the section');

  const inner = base().replace('| a | one | yes |', '| a |  one | yes |');
  assert.notEqual(rowsFingerprint(inner), fp, 'inner spacing counts');
  const swapped = base().replace('  | a | one | yes |\n  | b | naïve | no |', '  | b | naïve | no |\n  | a | one | yes |');
  assert.notEqual(swapped, base());
  assert.notEqual(rowsFingerprint(swapped), fp, 'row order counts');
  const nfd = base().replace('na\u00efve |', 'nai\u0308ve |');
  assert.notEqual(nfd, base());
  assert.notEqual(rowsFingerprint(nfd), fp, 'unicode form counts');
});

// --- R-2: neutral edits never move the fingerprint ---------------------------
// fast-check is not installed at the repo root: a seeded generator stands in.

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const WORDS = ['one', 'two', 'item A', 'empty', '`null`', 'x \\| y', 'no permission', '200', 'refuses', 'no'];

function randomDoc(rand) {
  const specs = [];
  const nAcs = 1 + Math.floor(rand() * 4);
  for (let n = 1; n <= nAcs; n++) {
    if (rand() < 0.25) {
      specs.push(ac(n, ' · **No table:** UI text'), '');
      continue;
    }
    const cols = ['ex', ...['input', 'who', 'state'].slice(0, 1 + Math.floor(rand() * 3)), 'expected'];
    const nRows = 1 + Math.floor(rand() * 4);
    const rows = [];
    for (let r = 0; r < nRows; r++) rows.push([String.fromCharCode(97 + r), ...cols.slice(1).map(() => pick(rand, WORDS))]);
    if (rand() < 0.3) specs.push(`### Part ${n}`, '');
    specs.push(ac(n), '', ...table(cols, rows), '');
  }
  const rules = rand() < 0.6 ? [`- **R-1** — ∀ x: f(x) = ${pick(rand, WORDS)}`] : null;
  return { specs, rules };
}

// The four edits R-2 calls neutral; each returns doc() options or a text edit.
function neutralVariant(rand, parts) {
  const opts = { ...parts };
  if (rand() < 0.5) opts.iface = ['- new: `' + pick(rand, ['a', 'b', 'c']) + 'Name`', '- existing: `wf.mjs`'];
  if (rand() < 0.5) opts.contested = [`- \`AC-1.${pick(rand, ['a', 'b'])}\` — ${pick(rand, WORDS)}`];
  let text = doc(opts);
  if (rand() < 0.5) text = text.replace(/- \[ \] \*\*AC-/g, () => (rand() < 0.5 ? '- [x] **AC-' : rand() < 0.5 ? '- [X] **AC-' : '- [ ] **AC-'));
  if (rand() < 0.5)
    text = text
      .split('\n')
      .map((l) => (rand() < 0.4 ? l + ' '.repeat(1 + Math.floor(rand() * 3)) : l))
      .join('\n');
  return text;
}

test('R-2: docs that differ only in checkbox state, trailing spaces, ## Interface or ## Contested rows share a fingerprint', () => {
  const rand = rng(20260930);
  const seen = new Set();
  for (let i = 0; i < 150; i++) {
    const parts = randomDoc(rand);
    const d1 = doc(parts);
    const fp = rowsFingerprint(d1);
    seen.add(fp);
    for (let v = 0; v < 4; v++) {
      const d2 = neutralVariant(rand, parts);
      assert.equal(rowsFingerprint(d2), fp, `case ${i}.${v}:\n${d2}`);
    }
  }
  assert.ok(seen.size > 100, `the generated docs are not all the same fingerprint (${seen.size} distinct)`);
});
