// Feature specs-ask-many-questions — pure logic of the interview lock.
//   AC-6  parseNovas      (runner over the approved rows)
//   AC-7  interviewStatus (runner over the approved rows)
//   R-5   passes never decrease when a run is appended (seeded randomized property)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { INTERVIEW_CHECKLISTS, parseNovas, interviewStatus } from './interview.mjs';
import { specsRepo, currentState, cleanup, CHECKLISTS } from './specs-ask-many-questions-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

after(cleanup);

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const numOrNull = (cell) => {
  const v = spans(cell)[0];
  return v === 'null' ? null : Number(v);
};

// Decode the "final message text" cell into the message text.
function textOf(cell) {
  const c = String(cell);
  const s = spans(c);
  if (c === '`""`') return '';
  if (/^text with no /.test(c)) return 'some text\nwith no marker at all\n';
  if (/with a space and `\\r` at the end/.test(c)) return `${s[0]} \r`;
  if (/ on one line and | followed by the line /.test(c)) return s.join('\n');
  assert.equal(s.length, 1, `unreadable text cell: ${c}`);
  return s[0];
}

// Row AC-6.n is replaced by interview-minors AC-3.h (docs/fixes/2026-11-12-interview-minors.md › ## Substitui).
const REPLACED_AC6 = new Set(['n']);
for (const row of specRows('specs-ask-many-questions', 'AC-6')) {
  if (REPLACED_AC6.has(row.ex)) continue;
  test(`specs-ask-many-questions AC-6.${row.ex}: parseNovas(${row['final message text']})`, () => {
    assert.equal(parseNovas(textOf(row['final message text'])), numOrNull(row['expected']));
  });
}

const NAMES = { scope: 'interview-scope', edges: 'interview-edges', tenancy: 'interview-tenancy' };
function runsOf(cell) {
  const c = String(cell);
  const s = spans(c);
  const parts = /^three passes, each with /.test(c) ? [s[0], s[0], s[0]] : s;
  const runs = [];
  for (const part of parts) {
    for (const tok of part.split(/\s+/).filter((t) => t && t !== '[]')) {
      const m = /^(scope|edges|tenancy):(\d+|null)(\*)?$/.exec(tok);
      assert.ok(m, `unreadable run token: ${tok}`);
      runs.push({ checklist: NAMES[m[1]], newCount: m[2] === 'null' ? null : Number(m[2]), specWritten: Boolean(m[3]), at: '2026-11-11T10:00:00Z' });
    }
  }
  return runs;
}

for (const row of specRows('specs-ask-many-questions', 'AC-7')) {
  test(`specs-ask-many-questions AC-7.${row.ex}: interviewStatus(${row['runs, in order']})`, () => {
    const got = interviewStatus(runsOf(row['runs, in order']));
    assert.deepEqual(got, {
      passes: Number(spans(row['expected: `passes`'])[0]),
      dry: spans(row['expected: `dry`'])[0] === 'true',
      late: Number(spans(row['expected: `late`'])[0]),
      invalid: Number(spans(row['expected: `invalid`'])[0]),
    });
  });
}

// mulberry32: fixed-seed PRNG (fast-check is not resolvable from the repo root).
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('specs-ask-many-questions R-5: appending a run never lowers passes (seeded property, 400 cases)', () => {
  const rnd = mulberry32(20261111);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const anyRun = () => ({ checklist: pick(INTERVIEW_CHECKLISTS), newCount: pick([0, 0, 1, 3, null]), specWritten: rnd() < 0.2, at: '2026-11-11T10:00:00Z' });
  for (let i = 0; i < 400; i++) {
    const runs = Array.from({ length: Math.floor(rnd() * 14) }, anyRun);
    const extra = anyRun();
    const before = interviewStatus(runs).passes;
    const after2 = interviewStatus([...runs, extra]).passes;
    assert.ok(after2 >= before, `case ${i}: passes ${before} -> ${after2} on ${JSON.stringify([...runs, extra])}`);
    // every prefix is also monotone
    let prev = 0;
    for (let k = 0; k <= runs.length; k++) {
      const p = interviewStatus(runs.slice(0, k)).passes;
      assert.ok(p >= prev, `case ${i}: prefix ${k} dropped passes ${prev} -> ${p}`);
      prev = p;
    }
  }
});

// Kit sanity: must stay green against the current code.
test('specs-ask-many-questions kit: specsRepo builds an item in specs carrying interview 1', async () => {
  const { state } = await specsRepo({ type: 'feature' });
  assert.equal(state.stage, 'specs');
  assert.equal(currentState((await specsRepo({ type: 'fix', marked: false })).root).interview, undefined);
  assert.equal(state.interview, 1);
  assert.equal(CHECKLISTS.length, 3);
});

// ---- interview-minors AC-3 / R-3: parseNovas looks only at the last non-empty line ----
function minorsTextOf(cell) {
  const c = String(cell).replace(/⏎/g, '\n');
  const s = [...c.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
  if (c === '`""`') return '';
  if (/an empty line and by a line of only spaces/.test(c)) return `${s[0]}\n\n   `;
  if (/with a space and `\\r` at the end/.test(c)) return `${s[0]} \r`;
  if (/on one line and/.test(c)) return `${s[0]}\n${s[1]}`;
  if (/code-fence line/.test(c)) return `${s[0]}\n\`\`\``;
  if (/a line of only a tab/.test(c)) return `${s[0]}\n\t`;
  if (/a line of only U\+00A0/.test(c)) return `${s[0]}\n `;
  if (/followed by the line/.test(c)) return `${s[0]}\n${s[1]}`;
  assert.ok(s.length >= 1, `unreadable text cell: ${c}`);
  return s[0];
}

for (const row of specRows('interview-minors', 'AC-3')) {
  test(`interview-minors AC-3.${row.ex}: parseNovas(${row.text})`, () => {
    const v = [...String(row.expected).matchAll(/`([^`]*)`/g)][0][1];
    assert.equal(parseNovas(minorsTextOf(row.text)), v === 'null' ? null : Number(v));
  });
}

test('interview-minors R-3: a last real line decides; trailing blank/star lines change nothing (seeded property, 600 cases)', () => {
  const rnd = mulberry32(20261112);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const WS = [' ', '\t', '\r', ' '];
  const real = () => pick(['NEW: 0', 'NEW: 2', 'new: 3', '**NEW: 1**', 'NEW:7.', 'NEW: 2 (two)', 'thanks', 'MODEL: m', '- NEW: 2', 'NEW: 1000', '```']);
  const blank = () => Array.from({ length: Math.floor(rnd() * 4) }, () => pick([...WS, '*'])).join('');
  const anyText = () => Array.from({ length: Math.floor(rnd() * 4) }, () => pick([real(), blank(), 'NEW: 0', 'question?'])).join('\n');
  for (let i = 0; i < 600; i++) {
    const t = anyText();
    const L = `${blank()}${real()}${blank()}`;
    assert.equal(parseNovas(`${t}\n${L}`), parseNovas(L), `case ${i}: prefix ${JSON.stringify(t)} line ${JSON.stringify(L)}`);
    const B = blank();
    assert.equal(parseNovas(`${t}\n${B}`), parseNovas(t), `case ${i}: blank tail ${JSON.stringify(B)} on ${JSON.stringify(t)}`);
  }
});
