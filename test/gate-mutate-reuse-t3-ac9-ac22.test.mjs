// Feature gate-mutate-reuse-speedup — AC-9 (`round start` / `stage validation`
// and the survivors waiver, with the new refusal text) and AC-22 (the
// `Mutants:` line of the mechanic shows the carry of the round's own run and
// never the timing).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t3-ac9-ac22.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mutationRepo, strykerEnv, mutantAt, wf, walkTo, write, read } from './test-kit.mjs';
import { specRows } from './mutate-incremental-kit.test.mjs';

const roots = [];
after(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-9

const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));
function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// A survivor in a file with a risk axis: no test guards it (`NoTest`), so the premutate exits 1.
const NO_TEST = { 'server/src/a.ts': 'export const a = 1; // accountId\n', 'notes.txt': 'one\n' };
// A guarded file: the fake Stryker report decides.
const GUARDED = { ...NO_TEST, 'server/src/a.spec.ts': "it('a', () => {});\n", 'server/package.json': '{}\n' };
const A2 = 'export const a = 1; // accountId\nexport const z = 2;\n';
const KILLED_A2 = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } });

const WAIVER_PHRASE = '(the round reuses this premutate and still fails on the survivor)';

// "command" cell → the argv of wf.
function planCommand(cell) {
  const t = /^`([^`]*)`$/.exec(String(cell).trim())?.[1];
  assert.ok(t, `command cell understood: ${cell}`);
  const m = /^(round start|stage validation)(?: --survivors "([^"]*)")?$/.exec(t);
  assert.ok(m, `command understood: ${t}`);
  return { argv: [...m[1].split(' '), ...(m[2] === undefined ? [] : ['--survivors', m[2]])], stage: m[1] === 'stage validation' };
}

// "premutate" cell → { exit, waived }.
function planPremutate(cell) {
  const t = String(cell).trim();
  const m = /^exit (\d+)(?:, (no waiver|waiver of the same window and tree))?$/.exec(t);
  assert.ok(m, `premutate cell understood: ${cell}`);
  return { exit: Number(m[1]), waived: m[2] !== undefined && m[2].startsWith('waiver') };
}

// Puts the item where the command runs: `stage validation` at implementation with
// the premutate recorded; `round start` at validation with the premutate of the
// window recorded (round 0, tree not photographed before).
function arrange({ exit, waived }, { stage }) {
  const root = mutationRepo(exit === 2 ? GUARDED : NO_TEST);
  roots.push(root);
  walkTo(root, 'implementation');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  if (exit === 0 && !stage) {
    ok(w(root, ['round', 'premutate']), 'round premutate');
    ok(w(root, ['stage', 'validation']), 'stage validation');
    return root;
  }
  if (!stage && !waived) {
    // The window is open before the survivor is written.
    ok(w(root, ['round', 'premutate']), 'round premutate (clean)');
    ok(w(root, ['stage', 'validation']), 'stage validation');
  }
  write(root, 'server/src/a.ts', A2);
  const env = exit === 2 ? { FAKE_REPORTS: KILLED_A2, FAKE_EXIT: '1' } : {};
  const pre = w(root, ['round', 'premutate'], env);
  assert.equal(pre.status, exit, `fixture: round premutate exited ${exit}: ${pre.stderr}${pre.stdout}`);
  if (waived) ok(w(root, ['stage', 'validation', '--survivors', 'waived at opening']), 'stage validation --survivors');
  return root;
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row.command} · ${row.premutate} → ${row['expected: status']}`, () => {
    const cmd = planCommand(row.command);
    const pre = planPremutate(row.premutate);
    const root = arrange(pre, cmd);
    const before = state(root)?.gate?.premutateWaivers ?? [];
    const r = w(root, cmd.argv);

    const wantStatus = String(row['expected: status']).trim();
    if (wantStatus === 'non-zero') assert.notEqual(r.status, 0, `refused: ${r.stdout}`);
    else {
      assert.match(wantStatus, /^`0`$/, `status cell understood: ${wantStatus}`);
      assert.equal(r.status, 0, `${r.stderr}${r.stdout}`);
    }

    const want = String(row['expected: stderr']);
    let n = 0;
    if (/^empty/.test(want.trim())) {
      assert.equal(r.stderr.trim(), '', 'stderr is empty');
      n++;
    }
    if (/no new waiver/.test(want)) {
      assert.deepEqual(state(root)?.gate?.premutateWaivers ?? [], before, 'no waiver recorded');
      n++;
    }
    const waiver = /`premutateWaivers` gains `\{round, tree, reason: "([^"]*)"\}`/.exec(want);
    if (waiver) {
      const p = state(root)?.gate?.premutate;
      assert.deepEqual(
        state(root)?.gate?.premutateWaivers,
        [...before, { round: p.round, tree: p.tree, reason: waiver[1] }],
        'premutateWaivers gains the waiver of this window and tree'
      );
      n++;
    }
    const contains = /contains (.+?)(?:, does not contain|$)/.exec(want);
    if (contains) {
      for (const m of contains[1].matchAll(/`([^`]+)`/g)) {
        assert.ok(r.stderr.includes(m[1]), `stderr contains ${m[1]}: ${r.stderr}`);
        n++;
      }
    }
    for (const m of (/does not contain (.+)$/.exec(want)?.[1] ?? '').matchAll(/`([^`]+)`/g)) {
      assert.ok(!r.stderr.includes(m[1]), `stderr does not contain ${m[1]}: ${r.stderr}`);
      n++;
    }
    assert.ok(n > 0, `"expected: stderr" understood: ${want}`);
  });
}

// --------------------------------------------------------------------- AC-22

const mechanicLib = () => import('./gate-mechanic.mjs');
const tree = (name) => createHash('sha1').update(`tree:${name}`).digest('hex');
const EMPTY = { unjustified: [], justified: [], arid: [], warnings: [], notMutated: [], errors: [], phantomRetry: [] };
const survivor = (path, line) => ({ path, line, column: 1, status: 'Survived', mutator: 'ConditionalExpression', replacement: 'true' });

// "output of the round's gate-mutate.mjs" cell → { exit, json }.
function planOutput(cell) {
  const t = String(cell);
  const res = { exit: 0, json: structuredClone(EMPTY) };
  let n = 0;
  const inc = /`incremental` with `remutated` (\d+), `carried` (\d+), `baseTree` `(T\d)`, `base` `"([^"]+)"`/.exec(t);
  if (inc) {
    res.json.incremental = { baseTree: tree(inc[3]), remutated: Number(inc[1]), carried: Number(inc[2]), base: inc[4] };
    n++;
  }
  const full = /`fullRun\.reason` `"([^"]+)"`/.exec(t);
  if (full) {
    res.json.fullRun = { reason: full[1] };
    n++;
  }
  if (/`reused: "premutate"`/.test(t)) {
    res.json.reused = 'premutate';
    n++;
  }
  const exit = /with exit (\d)/.exec(t);
  if (exit) res.exit = Number(exit[1]);
  const un = /`unjustified` `([^`:]+):(\d+)`/.exec(t);
  if (un) res.json.unjustified = [survivor(un[1], Number(un[2]))];
  const timing = /`timing\.server` `\{ dryRunMs: (\d+), mutantsMs: (\d+), mutants: (\d+), slowest: \[\] \}`/.exec(t);
  if (timing) {
    res.json.incremental = { baseTree: tree('T1'), remutated: 2, carried: 5, base: 'premutate' };
    res.json.timing = { server: { dryRunMs: Number(timing[1]), mutantsMs: Number(timing[2]), mutants: Number(timing[3]), slowest: [] } };
    n++;
  }
  if (/^exit 2 with `incremental`$/.test(t.trim())) {
    res.exit = 2;
    res.json.errors = [{ reason: 'stryker exited 1' }];
    res.json.incremental = { baseTree: tree('T1'), remutated: 1, carried: 2, base: 'premutate' };
    n++;
  }
  assert.ok(n > 0, `"output of the round's gate-mutate.mjs" understood: ${cell}`);
  return res;
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-22')) {
  test(`AC-22.${row.ex}: ${row["output of the round's `gate-mutate.mjs`"]} → ${row['expected: end of the `Mutants:` line']}`, async () => {
    const { summarizeMutants } = await mechanicLib();
    assert.equal(typeof summarizeMutants, 'function', 'summarizeMutants is exported');
    const res = planOutput(row["output of the round's `gate-mutate.mjs`"]);
    const line = summarizeMutants(res);
    assert.equal(typeof line, 'string', 'summarizeMutants gives a line');
    const want = String(row['expected: end of the `Mutants:` line']).trim();
    let n = 0;
    const carry = /^`incremental: (\d+) remutated, (\d+) carried, base <first 8 of (T\d)>`$/.exec(want);
    if (carry) {
      assert.ok(line.endsWith(`incremental: ${carry[1]} remutated, ${carry[2]} carried, base ${tree(carry[3]).slice(0, 8)}`), line);
      n++;
    }
    const full = /^`full run: ([\w-]+)`$/.exec(want);
    if (full) {
      assert.ok(line.endsWith(`full run: ${full[1]}`), line);
      n++;
    }
    if (/^`reused premutate` and the survivor listed before$/.test(want)) {
      const at = line.indexOf('server/src/a.ts:2');
      assert.ok(at !== -1 && at < line.indexOf('reused premutate'), line);
      n++;
    }
    if (/^no `timing`, `dryRunMs` nor `mutantsMs`$/.test(want)) {
      for (const word of ['timing', 'dryRunMs', 'mutantsMs']) assert.ok(!line.includes(word), `${word} not in: ${line}`);
      assert.ok(/incremental: \d+ remutated, \d+ carried, base [0-9a-f]{8}/.test(line), `the carry segment stays: ${line}`);
      n++;
    }
    if (/^only `exit 2 …` \(no carry segment\)$/.test(want)) {
      assert.ok(line.startsWith('exit 2'), line);
      assert.ok(!/incremental:|full run:/.test(line), line);
      n++;
    }
    if (/^the whole line is `reused premutate`/.test(want)) {
      assert.equal(line, 'reused premutate');
      n++;
    }
    assert.ok(n > 0, `"expected: end of the line" understood: ${want}`);
  });
}
