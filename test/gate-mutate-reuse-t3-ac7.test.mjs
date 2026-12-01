// Feature gate-mutate-reuse-speedup — AC-7: the round's own run reuses the
// premutate (`reused: "premutate"`, no Stryker call) when the key matches, and
// falls to the carry of the round otherwise.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t3-ac7.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  makeItem,
  recordPremutate,
  openRound,
  runRound,
  photographWithDoc,
  setInstalled,
  state,
  patchState,
  premutate,
  cleanup,
  write,
  read,
  strykerCalls,
  pathLines,
  tree,
} from './gate-mutate-reuse-t3-kit.test.mjs';
import { specRows } from './mutate-incremental-kit.test.mjs';

after(cleanup);

const rewindEntry = (i) => ({ from: 'validation', to: 'implementation', reason: `fixture ${i}`, at: '2026-10-06T00:00:00.000Z' });

// "registro do premutate" cell → what the record is made of and what is done to it.
function planRecord(cell) {
  const t = String(cell).trim();
  const p = { exit: 0, line: null, env: {}, testScope: null, installed: null, stripVersions: false, rewinds: 0, dropSurvivors: false, socket: false, otherWindow: false, none: false, roundMutate: false, incAndTiming: false, noConfigHash: false };
  let n = 0;
  if (/^nenhum\b/.test(t)) {
    p.none = true;
    n++;
  }
  const exit = /^exit (\d+)/.exec(t);
  if (exit) {
    p.exit = Number(exit[1]);
    n++;
  }
  const sv = /sobrevivente sem justificativa `server\/src\/a\.ts:(\d+)`/.exec(t);
  if (sv) {
    p.line = Number(sv[1]);
    n++;
  }
  if (/`result\.survivors` ausente/.test(t)) {
    p.dropSurvivors = true;
    p.line = 2;
    n++;
  }
  const sample = /`mutateSample` (\d+)/.exec(t);
  if (sample) {
    p.env.GATE_MUTATE_SAMPLE = sample[1];
    n++;
  }
  const scope = /`testScope` `(\w+)`/.exec(t);
  if (scope) {
    p.testScope = scope[1];
    n++;
  }
  const versions = /`strykerVersions` `(\{[^`]*\})`/.exec(t);
  if (versions) {
    p.installed = JSON.parse(versions[1]);
    p.socket = 'socket' in p.installed;
    n++;
  }
  if (/sem `strykerVersions`/.test(t)) {
    p.stripVersions = true;
    n++;
  }
  const rewinds = /`rewinds` (\d+)/.exec(t);
  if (rewinds) {
    p.rewinds = Number(rewinds[1]);
    n++;
  }
  if (/outra janela/.test(t)) {
    p.otherWindow = true;
    n++;
  }
  if (/`gate\.roundMutate`/.test(t)) {
    p.roundMutate = true;
    n++;
  }
  if (/`result` com `incremental` e `timing`/.test(t)) {
    p.incAndTiming = true;
    n++;
  }
  if (/sem `configHash`/.test(t)) {
    p.noConfigHash = true;
    n++;
  }
  if (/marca com `strykerVersion`/.test(t) || /árvore `T1`|em `T1`/.test(t)) n++;
  assert.ok(n > 0, `"registro do premutate" understood: ${cell}`);
  return p;
}

// "diferença para a rodada" cell → what is different when the round runs.
function planDiff(cell) {
  const t = String(cell).trim();
  const d = { sample: null, scope: null, installed: {}, rewinds: null, flags: [], doc: null, citedDoc: null, rewriteReport: false, dropMark: false };
  let n = 0;
  if (/^nenhuma$/.test(t)) n++;
  const sample = /`mutateSample` agora (\d+)/.exec(t);
  if (sample) {
    d.sample = sample[1];
    n++;
  }
  const scope = /`testScope` agora `(\w+)`/.exec(t);
  if (scope) {
    d.scope = scope[1];
    n++;
  }
  const inst = /^instalada `"([^"]+)"`$/.exec(t);
  if (inst) {
    d.installed.server = inst[1];
    n++;
  }
  const sock = /`socket` instalada agora `"([^"]+)"`/.exec(t);
  if (sock) {
    d.installed.socket = sock[1];
    n++;
  }
  const rw = /`rewinds` agora (\d+)/.exec(t);
  if (rw) {
    d.rewinds = Number(rw[1]);
    n++;
  }
  const target = /`--target (\S+)`/.exec(t);
  if (target) {
    d.flags.push('--target', target[1]);
    n++;
  }
  if (/`--dry-run`/.test(t)) {
    d.flags.push('--dry-run');
    n++;
  }
  const cited = /difere em `([^`]+)`, citado por `([^`]+)`/.exec(t);
  if (cited) {
    d.citedDoc = cited[1];
    n++;
  } else if (/difere de `T1` só no doc do item/.test(t)) {
    d.doc = true;
    n++;
  }
  if (/`server\/reports\/mutation\/mutation\.json` reescrito/.test(t)) {
    d.rewriteReport = true;
    n++;
  }
  if (/marca de `server` apagada/.test(t)) {
    d.dropMark = true;
    n++;
  }
  assert.ok(n > 0, `"diferença para a rodada" understood: ${cell}`);
  return d;
}

function scenario(row) {
  const rec = planRecord(row['registro do premutate']);
  const diff = planDiff(row['diferença para a rodada']);
  const ctx = makeItem({ files: [{ name: 'a', lines: 100, risk: true }], socket: rec.socket, cited: Boolean(diff.citedDoc) });
  ctx.rec = rec;
  ctx.diff = diff;
  if (rec.none) {
    // /hotfix: no premutate is ever recorded; the round opens without one.
    recordPremutate(ctx, { server: { default: 'Killed' } });
    openRound(ctx);
    patchState(ctx.root, (s) => delete s.gate.premutate);
    return afterOpen(ctx);
  }
  if (rec.testScope) patchState(ctx.root, (s) => (s.testScope = rec.testScope));
  if (rec.rewinds) patchState(ctx.root, (s) => (s.rewinds = Array.from({ length: rec.rewinds }, (_, i) => rewindEntry(i))));
  if (rec.installed) for (const [pkg, v] of Object.entries(rec.installed)) setInstalled(ctx.root, pkg, v);
  const server = rec.line ? { lines: { [rec.line]: 'Survived' }, default: 'Killed' } : { default: 'Killed' };
  recordPremutate(ctx, { server, socket: rec.socket ? { default: 'Killed' } : null, env: rec.env });
  const want = rec.exit === 2 || rec.exit === 76 ? 0 : rec.exit;
  assert.equal(premutate(ctx.root).exit, want, `fixture: the premutate recorded exit ${want}: ${JSON.stringify(premutate(ctx.root))}`);
  openRound(ctx);
  return afterOpen(ctx);
}

// What a row says was done to the record, then to the tree, after the round opened.
function afterOpen(ctx) {
  const { rec, diff } = ctx;
  const root = ctx.root;
  if (rec.exit === 2 || rec.exit === 76) patchState(root, (s) => (s.gate.premutate.exit = rec.exit));
  if (rec.stripVersions) {
    patchState(root, (s) => delete s.gate.premutate.result.strykerVersions);
    const m = read(root, 'server/reports/mutation/gate-carry.json');
    if (m !== null) {
      const j = JSON.parse(m);
      delete j.strykerVersion;
      write(root, 'server/reports/mutation/gate-carry.json', JSON.stringify(j));
    }
  }
  if (rec.noConfigHash) patchState(root, (s) => delete s.gate.premutate.result.configHash);
  if (rec.dropSurvivors) patchState(root, (s) => delete s.gate.premutate.result.survivors);
  if (rec.otherWindow) patchState(root, (s) => (s.gate.premutate.round = s.gate.round));
  if (rec.roundMutate) patchState(root, (s) => (s.gate.roundMutate = { ...structuredClone(s.gate.premutate), round: s.gate.round }));
  if (rec.incAndTiming) {
    ctx.inc = { baseTree: tree('previous'), remutated: 4, carried: 6 };
    patchState(root, (s) => {
      s.gate.premutate.result.incremental = ctx.inc;
      s.gate.premutate.result.timing = { server: { dryRunMs: 27104, mutantsMs: 200, mutants: 2, slowest: [] } };
    });
  }
  for (const [pkg, v] of Object.entries(diff.installed)) setInstalled(root, pkg, v);
  if (diff.scope) patchState(root, (s) => (s.testScope = diff.scope));
  if (diff.rewinds) patchState(root, (s) => (s.rewinds = Array.from({ length: diff.rewinds }, (_, i) => rewindEntry(i))));
  if (diff.sample) ctx.env.GATE_MUTATE_SAMPLE = diff.sample;
  ctx.flags.push(...diff.flags);
  if (diff.doc) photographWithDoc(ctx, ctx.doc, `${read(root, ctx.doc)}\nUma linha nova de prosa.\n`);
  if (diff.citedDoc) photographWithDoc(ctx, diff.citedDoc, '# Eventos\nmudou\n');
  if (diff.rewriteReport) {
    const text = read(root, 'server/reports/mutation/mutation.json');
    assert.ok(text, 'fixture: the premutate left server/reports/mutation/mutation.json');
    write(root, 'server/reports/mutation/mutation.json', `${JSON.stringify(JSON.parse(text))}\n`);
  }
  if (diff.dropMark) rmSync(join(root, 'server/reports/mutation/gate-carry.json'), { force: true });
  return ctx;
}

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

// "esperado: chamadas ao Stryker" cell.
function expectCalls(ctx, cell) {
  const t = String(cell).trim();
  const calls = strykerCalls(ctx.root);
  const num = /^`(\d+)`$/.exec(t);
  if (num) {
    assert.equal(calls.length, Number(num[1]), `Stryker calls: ${JSON.stringify(calls.map((c) => c.args))}`);
    return;
  }
  assert.match(t, /^só o Stryker do alvo$/, `calls cell understood: ${cell}`);
  // `--target` takes a prediction file and runs only with a sample recorded for the window: the
  // fixture has none, so what is pinned is that nothing but the target ever reaches Stryker.
  for (const c of calls) {
    const at = c.args.indexOf('--mutate');
    assert.ok(at >= 0 && String(c.args[at + 1]).startsWith('src/a.ts:'), `only the target is mutated: ${JSON.stringify(c.args)}`);
  }
}

// "esperado: saída" cell, clause by clause.
function expectOut(ctx, cell, res) {
  const t = String(cell);
  const out = res.json;
  assert.ok(out, `the run prints JSON: ${res.stderr}${res.stdout}`);
  let n = 0;
  if (/`reused: "premutate"`/.test(t)) {
    assert.equal(out.reused, 'premutate', `reused: ${JSON.stringify({ reused: out.reused, fullRun: out.fullRun, incremental: out.incremental })}`);
    n++;
  }
  if (/sem `reused`/.test(t)) {
    assert.equal(out.reused, undefined, 'the premutate is not reused');
    n++;
  }
  const exit = /exit (\d+)/.exec(t);
  if (exit) {
    assert.equal(res.status, Number(exit[1]), `exit: ${res.stderr}${res.stdout}`);
    n++;
  }
  const unj = /`unjustified` = `([^`]+)`/.exec(t);
  if (unj) {
    assert.deepEqual(pathLines(out.unjustified), [unj[1]], 'unjustified');
    n++;
  }
  for (const m of t.matchAll(/`(fullRun\.reason|incremental\.base)` = `"([^"]+)"`/g)) {
    assert.equal(get(out, m[1]), m[2], `${m[1]}: ${JSON.stringify({ fullRun: out.fullRun, incremental: out.incremental })}`);
    n++;
  }
  const reset = /`incremental\.reset\.(\w+)` = `"([^"]+)"`/.exec(t);
  if (reset) {
    assert.equal(out.incremental?.reset?.[reset[1]], reset[2], `incremental.reset: ${JSON.stringify({ fullRun: out.fullRun, incremental: out.incremental })}`);
    n++;
  }
  const rem = /`incremental\.remutated` `(\d+)`/.exec(t);
  if (rem) {
    assert.equal(out.incremental?.remutated, Number(rem[1]), `incremental: ${JSON.stringify({ fullRun: out.fullRun, incremental: out.incremental })}`);
    n++;
  }
  if (/`dryRun: true`/.test(t)) {
    assert.equal(out.dryRun, true, 'dryRun');
    n++;
  }
  if (/o `incremental` do premutate mantido/.test(t)) {
    assert.deepEqual(out.incremental, ctx.inc, 'the incremental of the premutate is kept as it was');
    n++;
  }
  if (/sem `timing`/.test(t)) {
    assert.equal('timing' in out, false, 'no timing in the output');
    n++;
  }
  assert.ok(n > 0, `"esperado: saída" understood: ${cell}`);
}

// --target removed by pipeline-essencial AC-1.g: row AC-7.k ran `--target`, which no longer exists.
for (const row of specRows('gate-mutate-reuse-speedup', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row['registro do premutate']} · ${row['diferença para a rodada']}`, { skip: row.ex === 'k' ? '--target removed by pipeline-essencial AC-1.g' : false }, () => {
    const ctx = scenario(row);
    const res = runRound(ctx);
    expectCalls(ctx, row['esperado: chamadas ao Stryker']);
    expectOut(ctx, row['esperado: saída'], res);
  });
}

// The key of the reuse: `configHash` is the sha256 of the sample and the scope.
test('AC-7: the premutate record carries the configHash of { mutateSample, testScope }', () => {
  const ctx = makeItem({ files: [{ name: 'a', lines: 100, risk: true }] });
  patchState(ctx.root, (s) => (s.testScope = 'specific'));
  recordPremutate(ctx, { server: { default: 'Killed' }, env: { GATE_MUTATE_SAMPLE: '1000' } });
  const result = premutate(ctx.root)?.result;
  const want = createHash('sha256').update(JSON.stringify({ mutateSample: 1000, testScope: 'specific' })).digest('hex');
  assert.equal(result?.configHash, want, `gate.premutate.result.configHash: ${JSON.stringify(result?.configHash)}`);
  assert.equal(state(ctx.root)?.gate?.premutate?.result?.configHash, want);
});

test('AC-7: with no testScope in the state the configHash is of { mutateSample, testScope: null }', () => {
  const ctx = makeItem({ files: [{ name: 'a', lines: 100, risk: true }] });
  recordPremutate(ctx, { server: { default: 'Killed' }, env: { GATE_MUTATE_SAMPLE: '700' } });
  const want = createHash('sha256').update(JSON.stringify({ mutateSample: 700, testScope: null })).digest('hex');
  assert.equal(premutate(ctx.root)?.result?.configHash, want);
});
