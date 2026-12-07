// Item cascata-modelo-barato-primeiro — pure routing functions of cascade.mjs.
//   AC-1 refuteFirst · AC-2 refuteRoute · AC-3 fixRoute · AC-4 runnerModel
//   R-1 only strict answers are accepted · R-2 round 3 has no Sonnet · R-3 runner falls back to Opus
// Table cells are strings; `cell` parses them as JSON (null, 1, 1.5, -1, "1" quoted string),
// falling back to the raw text for bare words (feature, stands, ...).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-route.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { refuteFirst, refuteRoute, fixRoute, runnerModel } from './cascade.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

function cell(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
function check(row, call) {
  if (row['expected'] === 'error') assert.throws(call);
  else assert.equal(call(), row['expected']);
}

for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-1')) {
  test(`AC-1 ${row.ex}: ${row.lane} round ${row.round} -> ${row.expected}`, () => {
    check(row, () => refuteFirst({ lane: cell(row.lane), round: cell(row.round) }));
  });
}
for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-2')) {
  test(`AC-2 ${row.ex}: ${row.kind}/${row.answer}/${row.proof} -> ${row.expected}`, () => {
    check(row, () => refuteRoute({ kind: row.kind, answer: row.answer, proof: row.proof }));
  });
}
for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-3')) {
  test(`AC-3 ${row.ex}: ${row.kind} r${row.round} ${row.sonnet} -> ${row.expected}`, () => {
    check(row, () => fixRoute({ kind: row.kind, round: cell(row.round), sonnet: row.sonnet }));
  });
}
for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-4')) {
  test(`AC-4 ${row.ex}: ${row.lane}/${row.stage}/${row.launches} -> ${row.expected}`, () => {
    check(row, () => runnerModel({ lane: row.lane, stage: row.stage, launches: cell(row.launches) }));
  });
}

const FP = { answer: ['stands', 'refuted', 'real-not-reproduced', 'missing'], proof: ['red', 'wrong-reason', 'mutant-only', 'none'] };
const VOCAB = {
  finding: FP,
  mutant: FP,
  witness: { answer: ['found', 'none', 'missing'], proof: ['confirmed', 'rejected', 'none'] },
};

test('R-1 accept only for the three strict triples (exhaustive)', () => {
  const strict = new Set(['finding|stands|red', 'mutant|refuted|mutant-only', 'witness|found|confirmed']);
  let accepted = 0;
  for (const [kind, v] of Object.entries(VOCAB)) {
    for (const answer of v.answer) {
      for (const proof of v.proof) {
        const got = refuteRoute({ kind, answer, proof });
        assert.ok(got === 'accept' || got === 'opus', `${kind}/${answer}/${proof} -> ${got}`);
        const key = `${kind}|${answer}|${proof}`;
        if (got === 'accept') accepted++;
        assert.equal(got === 'accept', strict.has(key), key);
      }
    }
  }
  assert.equal(accepted, 3);
});

test('R-2 round 3 has no Sonnet (refuteFirst opus, fixRoute none)', () => {
  for (const lane of ['feature', 'fix']) assert.equal(refuteFirst({ lane, round: 3 }), 'opus');
  for (const kind of ['survivor', 'C', 'A', 'B', 'G']) {
    for (const sonnet of ['untried', 'passed', 'failed']) {
      assert.equal(fixRoute({ kind, round: 3, sonnet }), 'none', `${kind}/${sonnet}`);
    }
  }
});

test('R-3 validation is always opus and relaunches (launches >= 1) go to opus', () => {
  const stages = { feature: ['tests', 'implementation', 'docs'], fix: ['tests', 'implementation', 'docs'], retire: ['tests', 'docs'] };
  for (const [lane, list] of Object.entries(stages)) {
    for (let launches = 0; launches <= 6; launches++) {
      assert.equal(runnerModel({ lane, stage: 'validation', launches }), 'opus', `${lane} validation ${launches}`);
      if (launches >= 1) {
        for (const stage of list) assert.equal(runnerModel({ lane, stage, launches }), 'opus', `${lane} ${stage} ${launches}`);
      }
    }
  }
});
