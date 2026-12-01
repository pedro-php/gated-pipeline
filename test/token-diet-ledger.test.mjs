// Feature token-diet — the lens ledger: `wf.mjs model <lens role> <id>`
// appends one JSON line `{slug, round, lens, tier, at}` to
// `<git-common-dir>/gated-gate/lens-runs.jsonl` (AC-13), and every line it
// writes has exactly those keys, a slug of `[a-z0-9-]` and a known lens (R-7).
//
// Fixtures: git repos in os.tmpdir() (test-kit makeRepo); their
// git-common-dir is `<root>/.git`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-ledger.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanup, fixtureRepo, ledgerFile, ledgerLines, none, ok, patchState, pick, rng, scratch, spans, wfx } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const LENSES = ['tenancy-perms', 'concurrency', 'input-validation', 'contract', 'depth', 'spec-blind'];
const KEYS = ['at', 'lens', 'round', 'slug', 'tier'];
const isIso = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s;

// "estado do item": `item-a`, rodada n, tier `t` | sem rodada, sem tier | sem item ativo.
function setItem(root, cell) {
  const c = String(cell).trim();
  if (c === 'sem item ativo') return null;
  const [slug] = spans(c);
  assert.ok(slug, `estado understood: ${c}`);
  ok(wfx(root, ['start', slug, 'feature']), `wf start ${slug}`);
  const round = /rodada (\d+)/.exec(c);
  const tier = /tier `(\w+)`/.exec(c);
  patchState(root, (s) => {
    s.gate = { ...(s.gate ?? {}) };
    if (round) s.gate.round = Number(round[1]);
    else delete s.gate.round;
    if (tier) s.gate.tier = tier[1];
    else delete s.gate.tier;
  });
  return slug;
}

// "ledger" → { env, file (where a line would land), others (where it must not) }.
function setLedger(root, cell) {
  const c = String(cell).trim();
  const def = ledgerFile(root);
  if (c === 'diretório padrão inexistente') {
    // token-ledger AC-4: `wf start` (in setItem) now creates this dir for stage-events.jsonl.
    rmSync(dirname(def), { recursive: true, force: true });
    assert.ok(!existsSync(dirname(def)), 'fixture: the default ledger dir does not exist');
    return { env: {}, file: def, others: [] };
  }
  if (c === 'gravável') return { env: {}, file: def, others: [] };
  if (c === 'diretório não gravável') {
    mkdirSync(dirname(def), { recursive: true });
    chmodSync(dirname(def), 0o500);
    return { env: {}, file: def, others: [] };
  }
  const relDir = /^`GATE_STATS_DIR` relativo \(`([^`]+)`\)$/.exec(c);
  if (relDir) return { env: { GATE_STATS_DIR: relDir[1] }, file: def, others: [join(root, relDir[1], 'lens-runs.jsonl')] };
  if (c === '`GATE_STATS_DIR` dentro do repo') {
    const inside = join(root, 'ledger-in-repo');
    return { env: { GATE_STATS_DIR: inside }, file: def, others: [join(inside, 'lens-runs.jsonl')] };
  }
  return assert.fail(`ledger understood: ${c}`);
}

for (const row of specRows('token-diet', 'AC-13')) {
  test(`AC-13.${row.ex}: wf model ${row.papel} m-1 (${row['estado do item']}; ledger ${row.ledger}) → exit ${row['esperado: exit']}, linha ${row['esperado: linha nova no ledger']}`, () => {
    const root = fixtureRepo({}, { protocol: false, mutation: false });
    const slug = setItem(root, row['estado do item']);
    const ledger = setLedger(root, row.ledger);
    const before = ledgerLines(ledger.file).length;
    try {
      const r = wfx(root, ['model', spans(row.papel)[0], 'm-1'], ledger.env);
      assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}`);
      if (!none(row['esperado: stderr contém'])) assert.ok(r.stderr.includes(spans(row['esperado: stderr contém'])[0] ?? row['esperado: stderr contém']), `stderr: ${r.stderr}`);
      for (const other of ledger.others) assert.ok(!existsSync(other), `no ledger written at ${other}`);
      const fresh = ledgerLines(ledger.file).slice(before);
      const want = row['esperado: linha nova no ledger'];
      if (String(want).trim() === 'ausente') {
        assert.deepEqual(fresh, [], 'no new ledger line');
        return;
      }
      assert.equal(fresh.length, 1, `one new line in ${ledger.file}`);
      const line = JSON.parse(fresh[0]);
      const expected = JSON.parse(spans(want)[0]);
      assert.deepEqual(Object.keys(line).sort(), KEYS, 'exactly slug, round, lens, tier, at');
      const { at, ...rest } = line;
      assert.deepEqual(rest, expected);
      assert.ok(isIso(at), `at is ISO: ${at}`);
      assert.equal(line.slug, slug);
      assert.equal(statSync(ledger.file).mode & 0o777, 0o600, 'ledger file mode 0600');
    } finally {
      if (existsSync(dirname(ledger.file))) chmodSync(dirname(ledger.file), 0o700);
    }
  });
}

// ------------------------------------------------------------------- R-7

test('R-7: every ledger line has exactly {slug, round, lens, tier, at}, a [a-z0-9-] slug and a known lens (or preflight)', () => {
  const r = rng(0x7e7);
  const dir = scratch('token-diet-r7-ledger-');
  const roles = [...LENSES, 'preflight', 'implementer', 'test-writer', 'spec-writer', 'e2e-lane', 'test-owner'];
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789-';
  let lensRuns = 0;
  for (let i = 0; i < 10; i++) {
    const root = fixtureRepo({}, { protocol: false, mutation: false });
    const len = 2 + Math.floor(r() * 10);
    const slug = `s${Array.from({ length: len }, () => pick(r, [...alphabet])).join('')}`.replace(/-+$/, '') || `s${i}`;
    ok(wfx(root, ['start', slug, pick(r, ['feature', 'fix'])]), `wf start ${slug}`);
    patchState(root, (s) => {
      s.gate = { ...(s.gate ?? {}) };
      const round = pick(r, [null, 0, 1, 2, 3]);
      if (round !== null) s.gate.round = round;
      const tier = pick(r, [null, 'reduced', 'full']);
      if (tier) s.gate.tier = tier;
    });
    const role = i === 0 ? 'contract' : pick(r, roles);
    if (LENSES.includes(role) || role === 'preflight') lensRuns++;
    ok(wfx(root, ['model', role, `m-${i}`], { GATE_STATS_DIR: dir }), `wf model ${role}`);
  }
  const lines = ledgerLines(join(dir, 'lens-runs.jsonl'));
  assert.equal(lines.length, lensRuns, 'one line per lens role run, none for other roles');
  for (const l of lines) {
    const o = JSON.parse(l);
    assert.deepEqual(Object.keys(o).sort(), KEYS, l);
    assert.match(o.slug, /^[a-z0-9-]+$/, l);
    assert.ok([...LENSES, 'preflight'].includes(o.lens), l);
  }
});
