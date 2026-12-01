// Item merge-approved-checa-antes, AC-4 — a refusal by a red (or not-run) check records
// { branch, sha, dev, red }; `mergeQuestionFor` asks once, citing it; the answer `Mergear mesmo assim`
// stores `checksOverride { dev, red }` only when the record is still the one the question showed; the
// merge passes over the check only for the exact dev and exact red lines. Rows are the cases (specRows).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-approved-override.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, basename } from 'node:path';

import * as M from './merge-approved.mjs';
import * as S from './state.mjs';
import { makeRepo, git, write, commitAll, wf, hook } from './test-kit.mjs';
import {
  SLUG,
  BR,
  OVERRIDE,
  need,
  CMD_A,
  CMD_B,
  cleanupKit,
  head,
  preFixture,
  moveDevelopment,
  recorder,
  runMerge,
  exitOf,
  approvalFile,
  writeApproval,
  refusalRecorded,
} from './merge-approved-pre-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanupKit);

const A_FILE = { 'a/src/x.ts': 'export const x = 2;\n' };
const AB_FILES = { ...A_FILE, 'b/src/y.ts': 'export const y = 2;\n' };
const VA = `vermelho: ${CMD_A}`;
const VB = `vermelho: ${CMD_B}`;
const NA = `não rodou: ${CMD_A} — passou do tempo`;
const COL_Q = 'esperado: `merge-question`';
const COL_M = 'esperado: merge';
const spans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const mqf = (...a) => {
  const f = M.mergeQuestionFor ?? S.mergeQuestionFor;
  if (!f) throw new Error('NotImplemented: mergeQuestionFor');
  return f(...a);
};
const today = (sha, verdict) => mqf(BR, sha, verdict);
const sha8 = (s) => s.slice(0, 8);
const verdictOf = (row) => spans(row['página'])[0];
const readRefusal = (root, sha) => need('readChecksRefusal')(root, BR, sha);
const recordRaw = (root, text) => {
  const p = need('checksRefusalPath')(root, BR);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

// runCheck of a scenario: `red` maps cmd -> 'vermelho' | the reason of a not-run check.
const runner = (red) => {
  const base = recorder((cmd) => (cmd in red ? 2 : 0));
  const runCheck = (cmd, o) => {
    const res = base.runCheck(cmd, o);
    return red[cmd] && red[cmd] !== 'vermelho' ? { ...res, reason: red[cmd] } : res;
  };
  return { calls: base.calls, runCheck };
};

const SCEN = {
  a: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA] },
  b: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], override: [VA], twoRuns: true },
  c: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], override: [VA], devMoves: true },
  d: { files: AB_FILES, red: { [CMD_A]: 'vermelho', [CMD_B]: 'vermelho' }, lines: [VA, VB], override: [VA] },
  e: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], notMerge: true },
  f: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], notMerge: true },
  g: { files: A_FILE, red: {}, lines: [] },
  h: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], override: [VA], twoRuns: true },
  i: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], noApproval: true },
  j: { files: A_FILE, red: {}, lines: [], override: [VA] },
  k: { files: AB_FILES, red: { [CMD_B]: 'vermelho' }, lines: [VB], override: [VA, VB] },
  l: { files: A_FILE, red: { [CMD_A]: 'passou do tempo' }, lines: [NA], override: [NA] },
  m: { files: A_FILE, red: { [CMD_A]: 'vermelho' }, lines: [VA], override: [NA] },
};

// The question after a run: the real record, read back through the Interface.
function questionAfter(fx, row, expDev, lines) {
  const record = readRefusal(fx.root, fx.sha);
  const verdict = verdictOf(row);
  const q = mqf(BR, fx.sha, verdict, record);
  const want = `Mergear ${BR} @ ${sha8(fx.sha)} em development? Página: ${verdict} · checagens vermelhas (development @ ${sha8(expDev)}): ${lines.join(' · ')}`;
  assert.equal(q.question, want);
  assert.equal(q.approve, 'Mergear mesmo assim');
  assert.equal(q.reject, 'Não mergear');
  assert.deepEqual(Object.keys(q).sort(), ['approve', 'question', 'reject'], 'one question only');
  const shown = spans(row[COL_Q]).find((s) => s.startsWith('Página:'));
  if (shown) assert.ok(q.question.endsWith(shown.replaceAll('<D8>', sha8(expDev))), shown);
  return q;
}

// --- p: the record rewritten between the question shown and the answer ---------------------------

const ANSWER_LABEL = 'Mergear mesmo assim';
function answerHook(root, question) {
  const questions = [{ question, header: 'Merge', multiSelect: false, options: [{ label: ANSWER_LABEL, description: 'mergeia' }, { label: 'Não mergear', description: 'não' }] }];
  return hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    cwd: root,
    tool_input: { questions },
    tool_response: { questions, answers: { [question]: ANSWER_LABEL } },
  });
}
function itemRepoNoPage() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  git(root, ['checkout', '-q', 'development']);
  git(root, ['checkout', '-q', '-b', BR]);
  write(root, 'a.txt', 'item change\n');
  commitAll(root, 'item change');
  git(root, ['checkout', '-q', 'development']);
  return root;
}

for (const row of specRows('merge-approved-checa-antes', 'AC-4')) {
  test(`${SLUG} AC-4.${row.ex}: ${row['situação desta execução']} / ${row['aprovação gravada']} → ${row[COL_M]}`, () => {
    if (row.ex === 'p') return rowP();
    if (row.ex === 'n' || row.ex === 'o') return rowNO(row);
    const sc = SCEN[row.ex];
    assert.ok(sc, `scenario of row ${row.ex}`);
    const decision = sc.notMerge || verdictOf(row) !== 'MERGE' ? 'NÃO MERGEAR' : 'MERGE';
    const fx = preFixture({
      branchFiles: sc.files,
      decision,
      override: decision === 'MERGE' ? null : OVERRIDE,
      checksOverride: sc.override && !sc.twoRuns ? (f) => ({ dev: f.devBefore, red: sc.override }) : undefined,
    });
    const D = fx.devBefore;
    if (sc.noApproval) rmSync(approvalFile(fx.root), { force: true });
    const devNow = sc.devMoves ? moveDevelopment(fx.root) : D;
    const { calls, runCheck } = runner(sc.red);
    const { r, threw } = runMerge(fx, { runCheck });
    assert.ok(r, `mergeApproved returned: ${threw?.message}`);

    if (sc.twoRuns) {
      assert.equal(exitOf(r), 1, 'first run: the red refuses');
      assert.deepEqual(readRefusal(fx.root, fx.sha), { branch: BR, sha: fx.sha, dev: D, red: sc.lines });
      writeApproval(fx.root, { sha: fx.sha, decision, checksOverride: { dev: D, red: sc.override } });
      const second = runMerge(fx, { runCheck: runner(sc.red).runCheck });
      assert.ok(second.r, `second run returned: ${second.threw?.message}`);
      assert.equal(exitOf(second.r), 3);
      assert.notEqual(head(fx.root), D, 'the merge commit is made');
      if (row.ex === 'b') {
        const c = second.r.checks.find((x) => x.cmd === CMD_A);
        assert.ok(c, JSON.stringify(second.r.checks));
        assert.notEqual(c.status, 0, 'the red stays in checks');
        assert.equal(c.override, true);
        assert.equal(refusalRecorded(fx.root, fx.sha), false, 'merge done deletes the record');
      }
      return;
    }

    const exitRow = row.ex === 'g' || row.ex === 'j' ? 0 : row.ex === 'l' ? 3 : 1;
    assert.equal(exitOf(r), exitRow, String(r.reason));

    if (row.ex === 'i') {
      assert.equal(head(fx.root), D, 'nothing happens');
      assert.equal(calls.length, 0);
      assert.equal(refusalRecorded(fx.root, fx.sha), false);
      return;
    }
    if (exitRow === 0 || exitRow === 3) {
      assert.notEqual(head(fx.root), D, 'the merge commit is made');
      if (row.ex === 'j') assert.ok(!(r.checks ?? []).some((c) => c.override), 'the override does not show');
      if (row.ex === 'g') {
        assert.equal(refusalRecorded(fx.root, fx.sha), false);
        const q = today(fx.sha, 'MERGE');
        assert.equal(q.question, `Mergear ${BR} @ ${sha8(fx.sha)} em development? Página: MERGE`);
        assert.equal(q.approve, 'Mergear');
        assert.deepEqual(mqf(BR, fx.sha, 'MERGE', null), q);
      }
      if (row.ex === 'l') assert.equal(r.checks.find((c) => c.cmd === CMD_A)?.override, true);
      return;
    }
    assert.equal(head(fx.root), devNow, 'development does not move');
    assert.deepEqual(readRefusal(fx.root, fx.sha), { branch: BR, sha: fx.sha, dev: devNow, red: sc.lines });
    const path = need('checksRefusalPath')(fx.root, BR);
    const names = readdirSync(dirname(path));
    assert.ok(names.includes(basename(path)));
    assert.ok(!names.some((n) => /\.tmp|\.part|~$/.test(n)), `atomic write leaves no temp: ${names}`);
    questionAfter(fx, row, devNow, sc.lines);
  });
}

function rowNO(row) {
  const fx = preFixture({ branchFiles: A_FILE });
  const verdict = verdictOf(row);
  if (row.ex === 'n') {
    const other = 'f'.repeat(40);
    assert.notEqual(other, fx.sha);
    recordRaw(fx.root, JSON.stringify({ branch: BR, sha: other, dev: fx.devBefore, red: [VA] }));
  } else {
    recordRaw(fx.root, `{"branch":"${BR}","sha":"${fx.sha}","dev":"${fx.devBefore}","red":["${VA}`);
  }
  const rec = readRefusal(fx.root, fx.sha);
  assert.equal(rec, null);
  const q = mqf(BR, fx.sha, verdict, rec);
  assert.deepEqual(q, today(fx.sha, verdict));
  assert.equal(q.question, `Mergear ${BR} @ ${sha8(fx.sha)} em development? Página: ${verdict}`);
  assert.ok(!q.question.includes('checagens vermelhas'));
}

function rowP() {
  const root = itemRepoNoPage();
  const sha = head(root, BR);
  const D = head(root);
  const asked = () => wf(root, ['merge-question', BR]);
  recordRaw(root, JSON.stringify({ branch: BR, sha, dev: D, red: [VA] }));
  const q = asked();
  assert.equal(q.status, 0, q.stderr);
  assert.ok(q.json.question.includes(`checagens vermelhas (development @ ${sha8(D)}): ${VA}`), q.json.question);
  assert.equal(q.json.approve, ANSWER_LABEL);
  // development moves, the refusal record is rewritten with D2
  write(root, 'other.txt', 'dev moved\n');
  commitAll(root, 'another merge');
  const D2 = head(root);
  recordRaw(root, JSON.stringify({ branch: BR, sha, dev: D2, red: [VA] }));
  const r = answerHook(root, q.json.question);
  assert.equal(r.status, 0, r.stderr);
  const a = M.readApproval(root, BR);
  assert.ok(a, 'the approval is recorded');
  assert.equal(a.sha, sha);
  assert.equal(a.checksOverride, undefined, 'no checksOverride: the record is not the one shown');
  assert.equal(need('checksOverrideMatches')(a, { dev: D2, red: [VA] }), false);
  assert.equal(need('checksOverrideMatches')(a, { dev: D, red: [VA] }), false);
  // the next question cites D2
  assert.ok(asked().json.question.includes(`(development @ ${sha8(D2)})`));
  // control: with the record as shown, the same answer stores the override
  rmSync(approvalFile(root), { force: true });
  const shown = asked();
  const r2 = answerHook(root, shown.json.question);
  assert.equal(r2.status, 0, r2.stderr);
  const b = M.readApproval(root, BR);
  assert.deepEqual(b?.checksOverride, { dev: D2, red: [VA] });
  assert.equal(need('checksOverrideMatches')(b, { dev: D2, red: [VA] }), true);
  assert.equal(need('checksOverrideMatches')(b, { dev: D2, red: [VB] }), false);
  assert.equal(need('checksOverrideMatches')(b, { dev: D2, red: [VA, VB] }), false);
  assert.equal(existsSync(M.approvalPath(root, BR)), true);
}

test(`${SLUG} AC-4.p: a record rewritten with the same development but other red lines leaves the approval without checksOverride`, () => {
  const root = itemRepoNoPage();
  const sha = head(root, BR);
  const D = head(root);
  recordRaw(root, JSON.stringify({ branch: BR, sha, dev: D, red: [VA] }));
  const q = wf(root, ['merge-question', BR]);
  assert.equal(q.status, 0, q.stderr);
  assert.ok(q.json.question.includes(`(development @ ${sha8(D)}): ${VA}`), q.json.question);
  recordRaw(root, JSON.stringify({ branch: BR, sha, dev: D, red: [VB] }));
  const r = answerHook(root, q.json.question);
  assert.equal(r.status, 0, r.stderr);
  const a = M.readApproval(root, BR);
  assert.ok(a, 'the approval is recorded');
  assert.equal(a.sha, sha);
  assert.equal(a.checksOverride, undefined, 'no checksOverride: the red lines differ from the ones shown');
});

test('merge-approved-checa-antes AC-4.b: the report over a red check says fail (override)', () => {
  const fx = preFixture({ branchFiles: { 'a/src/x.ts': 'export const x = 2;\n' }, checksOverride: (f) => ({ dev: f.devBefore, red: ['vermelho: ' + CMD_A] }) });
  const { runCheck } = recorder((cmd) => (cmd === CMD_A ? 2 : 0));
  const { r } = runMerge(fx, { runCheck });
  assert.equal(exitOf(r), 3, r.reason);
  const report = JSON.stringify(r, null, 2);
  assert.ok(report.includes('fail (override)'), 'report: ' + report);
});
