// Fix retire-lane-llm-speedup — `retire.mjs prove <assunto>`: the coverage route (AC-15), the Stryker route
// (AC-16) and the rules R-1, R-2, R-4, R-5, R-6, R-8, R-9, over `retireCommand` in `.claude/hooks/retire.mjs`.
//
// Every AC with an example table is a runner over the approved rows (spec-rows/retire-lane-llm-speedup.json):
// the setup the prose cannot give is keyed by the row's `ex` (WORLDS below); every expected value comes
// from the row's cells. The rules are seeded properties (no fast-check at the root: mulberry32 generators).
// The command runs in-process with `retireDeps` whose `runCoverage` / `runMutation` wrap the real ones, count
// the calls and keep their arguments; the child processes are the fake jest / Stryker of the kit.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-llm-prove.test.mjs
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pidStartOf } from './heavy-slot.mjs';
import { read, write } from './test-kit.mjs';
import { SLUG, COVERAGE_TIMEOUT, buildWorld, cleanup, expectedMutate, frags, int, listFiles, mulberry32, needCommand, pick, runProve, spentLines, spentTotal, subset } from './retire-llm-prove-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG_ITEM = 'retire-lane-llm-speedup';

// ------------------------------------------------------------------ worlds
const T = (k, title, lines, extra = {}) => ({ k, title, lines, ...extra });
const TENANT = { body: ' const contaId = 1; ' };
const apagar = (n, key, risk = false) => ({ id: `P-${n}`, key, action: 'apagar', risk });
const fundir = (n, key, risk = false) => ({ id: `P-${n}`, key, action: 'fundir G-1', risk });

// AC-15 — the coverage route (demo subject, no risk candidate)
const d15 = (over = {}) => ({ kind: 'demo', tests: [T('P1', 'soma dois valores', [1, 2]), T('T3', 'soma três valores', [1, 2, 3])], plan: [apagar(1, 'P1')], removed: ['P1'], ...over });
const two15 = (over = {}) => d15({ tests: [T('P1', 'soma dois valores', [1, 2]), T('P2', 'soma quatro valores', [1]), T('T3', 'soma três valores', [1, 2, 3])], plan: [apagar(1, 'P1'), apagar(2, 'P2')], removed: ['P1', 'P2'], ...over });
const W15 = {
  a: () => d15(),
  b: () => d15({ tests: [T('P1', 'soma dois valores', [1, 2, 3]), T('T3', 'soma três valores', [1, 2])] }),
  c: () => two15({ jest: { base: { exit: 1 } } }),
  d: () => two15({ jest: { tree: { exit: 1 } } }),
  e: () => d15({ pretestExit: 1 }),
  f: () => two15({ tests: [T('P1', 'soma dois valores', [1]), T('P2', 'soma quatro valores', [2]), T('T3', 'soma três valores', [1, 2, 3])], treeLines: { T3: [1, 2] } }),
  // G-1 needs two members (AC-6.l): P-3 is the second member, and the fuse covers both (⊇)
  g: () => d15({ tests: [T('P1', 'soma dois valores', [1, 2]), T('P2', 'AC-1 b', [3, 4]), T('P3', 'AC-1 c', [3, 4]), T('T3', 'soma três valores', [1, 2])], plan: [apagar(1, 'P1'), fundir(2, 'P2'), fundir(3, 'P3')], removed: ['P1', 'P2', 'P3'], fuse: T('W', 'AC-1 W', [3, 4]) }),
  h: () => d15({ jest: { base: { exit: 76 } } }),
  i: () => d15(),
  j: () => d15({ tests: [T('P1', 'soma dois valores', [1, 2]), T('T3', 'soma três valores', [1, 2, 5])], treeLines: { T3: [1, 2] } }),
  k: () => d15(),
  l: () => two15({ jest: { base: { exit: 1 } } }),
  m: () => d15(),
  n: () => d15({ jest: { base: { sleepMs: 6000 } } }),
  o: () => d15({ jest: { tree: { sleepMs: 6000 } } }),
};

// AC-16 — the Stryker route
const PIX3 = [T('P1', 'estorna cobrança', [3, 4, 5, 9]), T('T2', 'cobra com sucesso', [3, 4, 5, 9]), T('T3', 'lista cobranças', [3, 4, 5, 9])];
const pix = (over = {}) => ({ kind: 'pix', tests: PIX3, plan: [apagar(1, 'P1', true)], removed: ['P1'], killsBase: { m1: ['P1', 'T2', 'T3'] }, mutLine: 4, ...over });
const fused = (over = {}) => ({
  kind: 'pix',
  tests: [T('P1', 'AC-1 estorna', [3, 4, 5]), T('P2', 'AC-1 reembolsa', [9]), T('T3', 'lista cobranças', [3, 4, 5, 9])],
  plan: [fundir(1, 'P1', true), fundir(2, 'P2', true)],
  removed: ['P1', 'P2'],
  fuse: T('W', 'AC-1 W', [3, 4, 5, 9]),
  killsBase: { m1: ['P1', 'P2'] },
  killsTree: { m1: [] },
  mutLine: 4,
  ...over,
});
const fusedKills = { killsTree: { m1: ['W', 'T3'] } };
const demoPlain = [T('T2', 'soma dois valores', [1, 2, 3, 4]), T('T3', 'soma três valores', [1, 2, 3, 4])];
const W16 = {
  a: () => pix(),
  b: () => pix({ killsBase: { m1: ['P1'] } }),
  c: () => pix({ killsBase: { m1: ['P1', 'T2'] } }),
  d: () => pix({ tests: [T('P1', 'estorna cobrança', [3, 4, 5]), T('P2', 'reembolsa cobrança', [9, 10]), T('T3', 'lista cobranças', [3, 4, 5, 9, 10])], plan: [apagar(1, 'P1', true), apagar(2, 'P2', true)], removed: ['P1', 'P2'], killsBase: { m1: ['P1', 'P2', 'T3'] } }),
  e: () => pix({ spent: { [SLUG]: 1800 } }),
  f: () => pix({ spent: { 'outro-retire': 1800, [SLUG]: 0 } }),
  g: () => ({ kind: 'demo', tests: [T('P1', 'recusa outra conta', [3, 4], TENANT), T('P2', 'soma dois valores', [1, 2]), T('T2', 'soma três valores', [1, 2, 3, 4]), T('T3', 'multiplica valores', [1, 2, 3, 4])], plan: [apagar(1, 'P1', true), apagar(2, 'P2', false)], removed: ['P1', 'P2'], killsBase: { m1: ['P1', 'T2', 'T3'] }, mutLine: 3 }),
  h: () => pix({ textReader: true }),
  i: () => ({ kind: 'demo', tests: [T('P1', 'recusa outra conta', [3, 4], TENANT), ...demoPlain], plan: [apagar(1, 'P1', true)], removed: ['P1'], killsBase: { m1: ['P1', 'T2', 'T3'] }, mutLine: 3 }),
  j: () => pix({ stryker: [{ exit: 1 }] }),
  k: () => pix(),
  l: () => pix({ spent: { [SLUG]: 1790 }, stryker: [{ minutes: 40 }] }),
  m: () => pix(),
  n: () => fused(),
  o: () => fused(fusedKills),
  p: () => ({ kind: 'demo', tests: [T('P1', 'recusa outra conta', [3, 4], TENANT), ...demoPlain, T('E1', 'estende valores', [5, 6], { file: 'extra' })], plan: [apagar(1, 'P1', true)], harness: { id: 'P-2', path: 'server/src/demo/extra.harness.ts', forFile: 'extra', risk: false }, removed: ['P1'], killsBase: { m1: ['P1', 'T2', 'T3'] }, killsTree: { m1: ['T2', 'T3'] }, mutLine: 3 }),
  q: () => ({ kind: 'demo', tests: [T('P1', 'recusa outra conta', [3, 4], TENANT), T('P2', 'AC-1 soma a', [1, 2]), T('P3', 'AC-1 soma b', [5, 6]), T('T2', 'soma dois valores', [1, 2, 3, 4, 5, 6]), T('T3', 'soma três valores', [1, 2, 3, 4, 5, 6])], plan: [apagar(1, 'P1', true), fundir(2, 'P2'), fundir(3, 'P3')], removed: ['P1', 'P2', 'P3'], fuse: T('W', 'AC-1 W', [1, 2, 5, 6]), killsBase: { m1: ['P1', 'T2', 'T3'] }, killsTree: { m1: ['T2', 'T3'] }, mutLine: 3 }),
  r: () => fused({ spent: { [SLUG]: 1790 }, stryker: [{ minutes: 40 }] }),
  s: () => fused({ stryker: [{}, { exit: 1 }] }),
  t: () => pix(),
  u: () => fused(fusedKills),
  v: () => pix({ tests: [T('P1', 'estorna cobrança', []), PIX3[1], PIX3[2]] }),
  w: () => pix({ tests: [T('P1', 'estorna cobrança', []), T('P2', 'reembolsa cobrança', [3, 4, 5]), PIX3[1], PIX3[2]], plan: [apagar(1, 'P1', true), apagar(2, 'P2', true)], removed: ['P1', 'P2'], killsBase: { m1: ['P2', 'T2', 'T3'] } }),
  x: () => ({ kind: 'demo', tests: [T('P1', 'AC-1 recusa outra conta', [3], TENANT), T('P2', 'AC-1 soma a', [7]), T('T3', 'soma três valores', [1, 2, 3, 7])], plan: [fundir(1, 'P1', true), fundir(2, 'P2', false)], removed: ['P1', 'P2'], fuse: T('W', 'AC-1 W', [3, 7]), killsBase: { m1: ['P1', 'P2'] }, killsTree: { m1: ['W', 'T3'] }, mutLine: 3 }),
  y: () => ({ kind: 'demo', tests: [T('T1', 'soma um', [1, 2, 3, 4, 5, 6, 7, 8, 9]), T('T2', 'soma dois', [1, 2, 3, 4, 5, 6, 7, 8, 9]), T('T3', 'soma três', [1, 2, 3, 4, 5, 6, 7, 8, 9])], plan: [], harness: { id: 'P-1', path: 'server/src/pix/pix.harness.ts', forFile: 'main', risk: true }, removed: [], killsBase: { m1: ['T1', 'T2', 'T3'] }, killsTree: { m1: ['T1', 'T2', 'T3'] }, mutLine: 5 }),
  z: () => fused({ ...fusedKills, stryker: [{ minutes: 3 }] }),
  aa: () => fused({ ...fusedKills, stryker: [{ minutes: 8 }] }),
  ab: () => fused({ ...fusedKills, stryker: [{}, { sleepMs: 6000 }] }),
  ac: () => pix({ jest: { owner: { sleepMs: 6000 } } }),
};

// ------------------------------------------------------------------ cells
const REASONS = ['mutante deixou de morrer', 'piso de risco', 'perdeu cobertura', 'perda sem dono', 'medição falhou', 'verificação falhou', 'orçamento esgotado'];
const isId = (c) => /^[PG]-\d+$/.test(c);

// What a "restaurados" cell claims: null (nothing about restored), { none }, or { ids, reason }.
function restoredClaim(cell, allIds) {
  const text = String(cell).trim();
  if (/^nenhum/.test(text)) return { none: true };
  const codes = frags(text);
  const reason = codes.find((c) => REASONS.some((r) => c.startsWith(r)));
  if (!reason) return null;
  const ids = codes.filter(isId);
  if (ids.length) return { ids, reason };
  if (/todos os candidatos/.test(text)) return { ids: allIds, reason };
  return null;
}

function assertRestored(r, claim, label) {
  assert.ok(Array.isArray(r.json?.restored), `${label}: prove prints { subject, route, restored, strykerRuns }: ${r.res.stdout}${r.res.stderr}`);
  if (claim.none) return assert.deepEqual(r.json.restored, [], `${label}: nothing restored`);
  assert.deepEqual(r.json.restored.map((x) => x.id).sort(), [...claim.ids].sort(), `${label}: who goes back`);
  for (const item of r.json.restored) assert.ok(String(item.reason).includes(claim.reason), `${label}: reason ${item.reason} has ${claim.reason}`);
}

const proofOf = (r, x) => r.evidence?.subjects?.[x.subject]?.proof;
const allPlanIds = (x) => [...x.w.plan.map((e) => e.id), ...(x.w.harness ? [x.w.harness.id] : [])];

const tidy = [];
async function withWorld(world, fn, opts) {
  needCommand();
  const x = buildWorld(world);
  tidy.push(x);
  const r = await runProve(x, opts);
  return fn(x, r);
}

// ------------------------------------------------------------------ AC-15
const rows15 = specRows('retire-lane-llm-speedup', 'AC-15');
for (const row of rows15) {
  test(`retire-lane-llm-speedup AC-15.${row.ex}: ${row['situação']}`, async () => {
    needCommand();
    const x = buildWorld(W15[row.ex]());
    tidy.push(x);
    if (row.ex === 'i') write(x.root, 'server/.stryker-tmp/gate-run.json', JSON.stringify({ pid: process.pid, pidStart: pidStartOf(process.pid) }));
    const r = await runProve(x);
    const out = String(row['esperado: saída']);
    const restoredCell = String(row['esperado: restaurados']);

    assert.equal(r.mutCalls.length, Number(row['esperado: chamadas de `runMutation`']), 'runMutation is never called on the coverage route');
    const exit = /exit (\d+)/.exec(out)?.[1];
    if (exit !== undefined) assert.equal(r.res.code, Number(exit), `exit: ${r.res.stdout}${r.res.stderr}`);

    if (row.ex !== 'h') {
      const claim = restoredClaim(restoredCell, allPlanIds(x));
      if (claim && r.res.code === 0) assertRestored(r, claim, `AC-15.${row.ex}`);
    }
    const route = /`route` = `(\w+)`/.exec(out)?.[1];
    if (route) {
      assert.equal(r.json?.route, route);
      assert.equal(r.json?.subject, x.subject);
      assert.equal(proofOf(r, x)?.route, route, 'proof.route in the evidence');
      assert.match(String(proofOf(r, x)?.tree), /^[0-9a-f]{64}$/, 'proof.tree is the current tree');
    }
    const runs = /`strykerRuns` = (\d+)/.exec(out)?.[1];
    if (runs !== undefined) {
      assert.equal(r.json?.strykerRuns, Number(runs));
      assert.equal(proofOf(r, x)?.strykerRuns, Number(runs));
    }
    if (/sem `proof`/.test(out)) assert.equal(proofOf(r, x), undefined, 'no proof is written');
    const named = frags(out).find((c) => /^outra execução/.test(c));
    if (named) assert.ok(`${r.res.stdout}${r.res.stderr}`.includes(named), `the refusal names: ${named}`);
    const calls = /`runCoverage` chamado (?:exatamente )?(\d+) vez/.exec(out)?.[1];
    if (calls !== undefined) assert.equal(r.covCalls.length, Number(calls), `runCoverage calls: ${JSON.stringify(r.covCalls)}`);
    if (/nenhuma repetição/.test(out)) {
      const keys = r.covCalls.map((c) => JSON.stringify([c.tests, c.pattern]));
      assert.equal(new Set(keys).size, keys.length, 'no coverage run repeated');
    }
    const timeout = /`timeoutMs` = (\d+)/.exec(out)?.[1];
    if (timeout !== undefined) {
      assert.ok(r.covCalls.length > 0, 'the coverage ran');
      for (const c of r.covCalls) assert.equal(c.timeoutMs, Number(timeout), 'every coverage run has the fixed limit');
    }
    if (/nenhuma cópia/.test(out)) assert.deepEqual(listFiles(x.root, (f) => f.includes('.retire-base.')), [], 'no base copy is left');
    if (row.ex === 'a') {
      assert.equal(r.log.filter((l) => l.kind === 'pretest').length, 1, 'the pretest of the package runs once');
      assert.equal(r.covCalls.length, 2, 'base + tree');
      for (const c of r.covCalls) assert.equal(c.timeoutMs, COVERAGE_TIMEOUT);
    }
  });
}

// ------------------------------------------------------------------ AC-16
const rows16 = specRows('retire-lane-llm-speedup', 'AC-16');
const mutateCell = (row) => {
  const cell = String(row['esperado: `mutate`']);
  const same = /^igual a (\w+)/.exec(cell);
  return same ? mutateCell(rows16.find((x) => x.ex === same[1])) : cell;
};
for (const row of rows16) {
  test(`retire-lane-llm-speedup AC-16.${row.ex}: ${row['situação']}`, async () => {
    needCommand();
    const x = buildWorld(W16[row.ex]());
    tidy.push(x);
    const srcBefore = read(x.root, 'server/src/pix/pix.service.ts');
    const r = await runProve(x, { clobber: row.ex === 'k', leakEnv: row.ex === 'm' });
    const calls = Number(row['esperado: chamadas de `runMutation`']);
    const restoredCell = String(row['esperado: restaurados']);
    assert.equal(r.mutCalls.length, calls, `runMutation calls: ${r.res.stdout}${r.res.stderr}`);

    const cell = mutateCell(row);
    if (calls > 0) {
      const literal = frags(cell).filter((c) => /^src\/.+:\d+-\d+$/.test(c));
      const want = (literal.length ? literal : expectedMutate(x.w)).slice().sort();
      for (const c of r.mutCalls) assert.deepEqual(c.mutate.slice().sort(), want, 'the lines the risk candidates cover, as ranges');
      assert.equal(spentLines(x.root).filter((l) => l.command === 'prove').length, calls, 'one @spent.json line `prove` per run');
      assert.ok(r.mutCalls[0].reportRel.includes(`reports/mutation/dedupe/${SLUG}/`), 'the report goes to dedupe/<slug>/');
    }
    const claim = restoredClaim(restoredCell, allPlanIds(x));
    if (claim) assertRestored(r, claim, `AC-16.${row.ex}`);
    const strykerRuns = /`proof\.strykerRuns` = (\d+)/.exec(restoredCell)?.[1];
    if (strykerRuns !== undefined) assert.equal(proofOf(r, x)?.strykerRuns, Number(strykerRuns), 'proof.strykerRuns');
    const spent = /gasto = (\d+)/.exec(restoredCell)?.[1];
    if (spent !== undefined) assert.equal(spentTotal(x.root), Number(spent), 'the spent of the item');
    if (row.ex === 'k') assert.equal(read(x.root, 'server/src/pix/pix.service.ts'), srcBefore, 'pix.service.ts is byte for byte the same');
    if (row.ex === 'm') {
      const runs = r.log.filter((l) => l.kind === 'stryker');
      assert.ok(runs.length >= 1, 'the Stryker ran');
      for (const l of runs) assert.deepEqual([l.staticSet, l.progressSet], [false, false], 'the child gets neither GATE_MUTATE_STATIC nor GATE_MUTATE_PROGRESS');
    }
    const treeLimit = /a (?:da árvore) com `timeoutMs` = (\d+)/.exec(restoredCell)?.[1];
    if (treeLimit !== undefined) assert.equal(r.mutCalls[1]?.timeoutMs, Number(treeLimit), 'the tree run limit');
    if (/sem `timeoutMs`/.test(restoredCell)) assert.equal(r.mutCalls[0]?.has, false, 'the base run has no timeoutMs');
    if (row.ex === 'a') assert.equal(proofOf(r, x)?.strykerRuns, 1);
  });
}

// ------------------------------------------------------------------ properties (seeded)
const SEEDS = [11, 23, 37, 41];
const REASON_LIST = ['mutante deixou de morrer', 'piso de risco', 'perdeu cobertura', 'testemunha', 'id de critério deixaria de ser nomeado', 'skip adicionado', 'only adicionado', 'verificação falhou', 'perda sem dono', 'portão', 'plano velho', 'medição falhou', 'testemunha falhou', 'orçamento esgotado'];
const lineSet = (rng, max = 30) => subset(rng, Array.from({ length: max }, (_, i) => i + 1), 1).sort((a, b) => a - b);

// A pix (risk) world: candidates mixed apagar/fundir G-1 (one group), survivors, random kills.
// `mode`: 'apagar' | 'fundir' | 'mix'.
function randomRiskWorld(rng, { mode = 'mix', extra = {} } = {}) {
  const n = int(rng, 1, 3);
  const cand = Array.from({ length: n }, (_, i) => ({ k: `C${i + 1}`, fuse: mode === 'fundir' || (mode === 'mix' && (i === 0 ? rng() < 0.5 : rng() < 0.5)) }));
  if (mode === 'mix' && cand.every((c) => !c.fuse) && rng() < 0.5) cand[0].fuse = true;
  // a fundir group has at least two members (AC-6.l): a lone fused candidate gets a second member
  if (cand.filter((c) => c.fuse).length === 1) cand.push({ k: `C${cand.length + 1}`, fuse: true });
  const tests = [...cand.map((c, i) => T(c.k, c.fuse ? `AC-1 cand ${i + 1}` : `cand ${i + 1}`, lineSet(rng))), T('S1', 'sobra um', lineSet(rng)), T('S2', 'sobra dois', lineSet(rng))];
  const plan = cand.map((c, i) => ({ id: `P-${i + 1}`, key: c.k, action: c.fuse ? 'fundir G-1' : 'apagar', risk: true }));
  const hasFuse = cand.some((c) => c.fuse);
  const fuse = hasFuse ? T('W', 'AC-1 W', [...new Set(cand.filter((c) => c.fuse).flatMap((c) => tests.find((t) => t.k === c.k).lines))].sort((a, b) => a - b)) : null;
  const baseKeys = tests.map((t) => t.k);
  const treeKeys = [...tests.filter((t) => !cand.some((c) => c.k === t.k)).map((t) => t.k), ...(fuse ? ['W'] : [])];
  const killsBase = {};
  const killsTree = {};
  for (const m of ['m1', 'm2']) {
    killsBase[m] = [pick(rng, cand).k, ...subset(rng, baseKeys)].filter((k, i, a) => a.indexOf(k) === i);
    killsTree[m] = subset(rng, treeKeys);
  }
  const mutLine = Math.min(...plan.flatMap((e) => tests.find((t) => t.k === e.key).lines));
  return { kind: 'pix', tests, plan, removed: cand.map((c) => c.k), fuse, killsBase, killsTree, mutLine, _cand: cand, ...extra };
}

test('retire-lane-llm-speedup R-1 a subject with no risk candidate never reaches the Stryker and adds no line to @spent.json', async () => {
  needCommand();
  for (const seed of SEEDS) {
    const rng = mulberry32(seed);
    const n = int(rng, 1, 3);
    const tests = [...Array.from({ length: n }, (_, i) => T(`P${i + 1}`, `soma ${i + 1} valores`, lineSet(rng, 8))), T('T9', 'soma nove valores', lineSet(rng, 8))];
    const spent = { [SLUG]: int(rng, 0, 1790) };
    const w = { kind: 'demo', tests, plan: tests.slice(0, n).map((t, i) => apagar(i + 1, t.k)), removed: tests.slice(0, n).map((t) => t.k), spent, treeLines: rng() < 0.5 ? { T9: [1] } : {} };
    await withWorld(w, (x, r) => {
      assert.equal(r.mutCalls.length, 0, `seed ${seed}: runMutation 0 times`);
      assert.equal(r.log.filter((l) => l.kind === 'stryker').length, 0, `seed ${seed}: the Stryker did not start`);
      assert.deepEqual(spentLines(x.root), [{ subject: 'L-0', command: 'measure', minutes: spent[SLUG] }], `seed ${seed}: @spent.json has no new line`);
    });
  }
});

test('retire-lane-llm-speedup R-2 every mutate item is <file>:<a>-<b>, both runs get the same, and the ranges are exactly the lines the risk candidates cover', async () => {
  needCommand();
  for (const seed of SEEDS) {
    const rng = mulberry32(seed + 100);
    const w = randomRiskWorld(rng, { mode: pick(rng, ['apagar', 'fundir', 'mix']) });
    await withWorld(w, (x, r) => {
      assert.ok(r.mutCalls.length >= 1, `seed ${seed}: the Stryker ran: ${r.res.stdout}${r.res.stderr}`);
      const lines = new Set();
      for (const item of r.mutCalls[0].mutate) {
        const m = /^(.+):(\d+)-(\d+)$/.exec(item);
        assert.ok(m, `${item} is <file>:<a>-<b>`);
        assert.ok(Number(m[2]) >= 1 && Number(m[2]) <= Number(m[3]), `${item}: 1 <= a <= b`);
        for (let l = Number(m[2]); l <= Number(m[3]); l++) lines.add(`${m[1]}:${l}`);
      }
      const want = new Set(expectedMutate(x.w).flatMap((it) => {
        const m = /^(.+):(\d+)-(\d+)$/.exec(it);
        return Array.from({ length: Number(m[3]) - Number(m[2]) + 1 }, (_, i) => `${m[1]}:${Number(m[2]) + i}`);
      }));
      assert.deepEqual([...lines].sort(), [...want].sort(), `seed ${seed}: the union of the ranges`);
      for (const c of r.mutCalls) assert.deepEqual(c.mutate, r.mutCalls[0].mutate, `seed ${seed}: the same mutate in every run`);
    });
  }
});

test('retire-lane-llm-speedup R-4 a mutant with killers in the base and no owner back has min(2, |K|) killers after', async () => {
  needCommand();
  for (const seed of SEEDS) {
    const rng = mulberry32(seed + 200);
    const mode = seed % 2 ? 'apagar' : 'fundir';
    const w = randomRiskWorld(rng, { mode });
    await withWorld(w, (x, r) => {
      assert.ok(Array.isArray(r.json?.restored), `seed ${seed}: restored printed: ${r.res.stdout}${r.res.stderr}`);
      const back = new Set(r.json.restored.map((i) => i.id));
      const restoreId = (key) => {
        const e = x.w.plan.find((p) => p.key === key);
        return /^fundir (\S+)/.exec(e.action)?.[1] ?? e.id;
      };
      for (const [m, K] of Object.entries(x.w.killsBase)) {
        const owners = K.filter((k) => x.w.plan.some((p) => p.key === k)).map(restoreId);
        if (owners.some((o) => back.has(o))) continue;
        const D = mode === 'apagar' ? K.filter((k) => !x.w.removed.includes(k)) : (x.w.killsTree[m] ?? []);
        assert.ok(D.length >= Math.min(2, K.length), `seed ${seed}: ${m} K=${K} D=${D} and no owner came back (${[...back]})`);
      }
    });
  }
});

test('retire-lane-llm-speedup R-5 proof.tree is the current tree of the subject and every kept reason is on the closed list', async () => {
  needCommand();
  for (const seed of SEEDS.slice(0, 2)) {
    const rng = mulberry32(seed + 300);
    const tests = [T('P1', 'soma um valores', [1, 2]), T('T2', 'soma dois valores', lineSet(rng, 6).concat([1, 2]))];
    const w = { kind: 'demo', tests, plan: [apagar(1, 'P1')], removed: ['P1'] };
    const x = buildWorld(w);
    tidy.push(x);
    const first = await runProve(x);
    const again = await runProve(x);
    const tree = (r) => r.evidence?.subjects?.[x.subject]?.proof?.tree;
    assert.match(String(tree(first)), /^[0-9a-f]{64}$/, `seed ${seed}: a tree hash`);
    assert.equal(tree(again), tree(first), `seed ${seed}: the same tree gives the same proof.tree`);
    write(x.root, x.mainSpec, `${read(x.root, x.mainSpec)}\n// ${seed}\n`);
    const changed = await runProve(x);
    assert.notEqual(tree(changed), tree(first), `seed ${seed}: proof.tree follows the tree`);
    for (const k of changed.evidence?.kept ?? []) assert.ok(REASON_LIST.some((r) => String(k.reason).startsWith(r)), `seed ${seed}: kept reason ${k.reason} on the closed list`);
  }
});

test('retire-lane-llm-speedup R-6 a Stryker run starts only with the item spent under 1800, and another slug spent does not count', async () => {
  needCommand();
  for (const seed of SEEDS) {
    const rng = mulberry32(seed + 400);
    const own = pick(rng, [0, int(rng, 1, 1799), 1799, 1800, int(rng, 1800, 2400)]);
    const other = pick(rng, [0, 1800, 5000]);
    const base = int(rng, 1, 40);
    const w = randomRiskWorld(rng, { mode: 'fundir', extra: { spent: { [SLUG]: own, 'outro-retire': other }, stryker: [{ minutes: base }] } });
    await withWorld(w, (x, r) => {
      for (const c of r.mutCalls) assert.ok(c.spentBefore < 1800, `seed ${seed}: a run started with ${c.spentBefore} spent`);
      if (own >= 1800) assert.equal(r.mutCalls.length, 0, `seed ${seed}: spent ${own}, no run`);
      else assert.ok(r.mutCalls.length >= 1, `seed ${seed}: own ${own} < 1800 and other ${other} does not count: ${r.res.stdout}${r.res.stderr}`);
      if (own < 1800 && own + base >= 1800) assert.equal(r.mutCalls.length, 1, `seed ${seed}: the budget is checked between the two runs`);
    });
  }
});

test('retire-lane-llm-speedup R-8 prove runs the Stryker once when every line is apagar and twice when one is fundir', async () => {
  needCommand();
  for (const seed of SEEDS) {
    const rng = mulberry32(seed + 500);
    const mode = seed % 3 === 0 ? 'apagar' : seed % 3 === 1 ? 'fundir' : 'mix';
    const w = randomRiskWorld(rng, { mode });
    w.killsBase = { m1: [w.tests[0].k, 'S1', 'S2'] };
    w.killsTree = { m1: ['S1', 'S2'] };
    const hasFuse = w.plan.some((e) => e.action.startsWith('fundir'));
    await withWorld(w, (x, r) => {
      assert.equal(r.mutCalls.length, hasFuse ? 2 : 1, `seed ${seed} mode ${mode}: ${r.res.stdout}${r.res.stderr}`);
    });
  }
});

test('retire-lane-llm-speedup R-9 every coverage run has the 20 min limit, the tree Stryker run has max(10, 2 x base minutes) min, the base run none, and nothing is repeated after a failure', async () => {
  needCommand();
  for (const seed of SEEDS) {
    const rng = mulberry32(seed + 600);
    const base = int(rng, 1, 30);
    const w = randomRiskWorld(rng, { mode: 'fundir', extra: { stryker: [{ minutes: base }] } });
    w.killsTree = { m1: ['S1', 'S2'], m2: ['S1', 'S2'] };
    await withWorld(w, (x, r) => {
      assert.equal(r.mutCalls.length, 2, `seed ${seed}: two runs: ${r.res.stdout}${r.res.stderr}`);
      assert.equal(r.mutCalls[0].has, false, `seed ${seed}: the base run has no timeoutMs`);
      assert.equal(r.mutCalls[1].timeoutMs, Math.max(10, 2 * base) * 60000, `seed ${seed}: tree limit for a base of ${base} min`);
      for (const c of r.covCalls) assert.equal(c.timeoutMs, COVERAGE_TIMEOUT, `seed ${seed}: coverage limit`);
    });
  }
  // a failed run is not repeated: base Stryker red -> 1 run; tree red -> 2; base coverage red -> 1 coverage run
  const rngF = mulberry32(777);
  await withWorld(randomRiskWorld(rngF, { mode: 'fundir', extra: { stryker: [{ exit: 1 }] } }), (x, r) => assert.equal(r.mutCalls.length, 1, 'base red: one run'));
  await withWorld(randomRiskWorld(rngF, { mode: 'fundir', extra: { stryker: [{}, { exit: 1 }] } }), (x, r) => assert.equal(r.mutCalls.length, 2, 'tree red: two runs, none repeated'));
  const plain = { kind: 'demo', tests: [T('P1', 'soma um valores', [1, 2]), T('T2', 'soma dois valores', [1, 2])], plan: [apagar(1, 'P1')], removed: ['P1'], jest: { base: { exit: 1 } } };
  await withWorld(plain, (x, r) => {
    assert.equal(r.covCalls.length, 1, 'base coverage red: one coverage run');
    assert.equal(r.covCalls[0].timeoutMs, COVERAGE_TIMEOUT);
  });
});

after(() => {
  for (const x of tidy) cleanup(x);
});
