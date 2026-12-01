// Item cascata-modelo-barato-primeiro — AC-6 (`wf.mjs cascade refute`: the wf
// measures the proof itself), and R-1 / R-2 seen through that CLI.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-refute.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { scrubEnv } from './heavy-kit.mjs';
import { mutationRepo, strykerEnv, strykerCalls, wf, write, read, walkTo, openRound, mutantAt } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
scrubEnv();
const STATE = '.claude/state/current.json';
const SRC = 'server/src/plain.ts';
// Inside the mutated `server/` package: a killed mutant proves something only
// when the named test belongs to a mutated package (else AC-17 fallback, proof none).
const TEST_FILE = 'server/proof.test.mjs';
const TITLE = 'proof title';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));
const patch = (root, fn) => {
  const s = stateOf(root);
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
};
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';

// A repo with a plain source (changed in the tree, so the mutant line is in
// the window) and a fake Stryker, walked to `validation` with round `round` open.
function item({ type = 'feature', round = 1, stage = 'validation' }) {
  const root = mutationRepo({ [SRC]: 'export {};\n', 'server/package.json': '{}\n', 'server/src/plain.spec.ts': "it('p', () => {});\n" });
  temps.push(root);
  walkTo(root, stage, type);
  if (stage === 'validation') {
    write(root, SRC, body(20));
    const killed = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: [mutantAt(1, 'Killed')] } } } }) };
    const r = openRound((args) => wf(root, args, strykerEnv(root, killed)));
    assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
    if (round > 1) patch(root, (s) => (s.gate.round = round));
  }
  return root;
}

// The test file (`t`) of the `teste` column.
const TESTS = {
  assertion: `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 2);\n});\n`,
  passes: `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 1);\n});\n`,
  import: `import './does-not-exist.mjs';\nimport { test } from 'node:test';\ntest('${TITLE}', () => {});\n`,
};
const testKind = (teste) => (teste.includes('asserção') ? 'assertion' : teste.includes('import') ? 'import' : teste.startsWith('passa') ? 'passes' : null);

// `estado` column -> fixture options.
function setupOf(estado) {
  const type = estado.startsWith('hotfix') ? 'hotfix' : 'feature';
  if (estado.includes('implementation')) return { type, stage: 'implementation' };
  const round = Number(/rodada (\d)/.exec(estado)[1]);
  return { type, round };
}

// Placeholders of the `comando` column: `t` -> the test file, `n` -> its
// title, `p:9` -> the changed source line. Everything else is literal.
function argvOf(comando) {
  const swap = { t: TEST_FILE, n: TITLE, 'p:9': `${SRC}:9` };
  const flags = ['--test', '--name', '--mutant'];
  return comando
    .trim()
    .split(/\s+/)
    .map((tok, i, all) => (flags.includes(all[i - 1]) ? (swap[tok] ?? tok) : tok));
}

const mutantEnv = (status) => ({ FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: [mutantAt(9, status)] } } } }) });
function run(root, comando, teste) {
  const kind = testKind(teste);
  if (kind) write(root, TEST_FILE, TESTS[kind]);
  const env = teste.includes('mutante morto') ? mutantEnv('Killed') : teste.includes('mutante vivo') ? mutantEnv('Survived') : {};
  return wf(root, ['cascade', ...argvOf(comando)], strykerEnv(root, env));
}

// `{1/R1: sonnet, 2/R2: opus}` -> object.
const parseMap = (cell) =>
  Object.fromEntries(
    cell
      .replace(/^\{|\}$/g, '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => p.split(/:\s*/)),
  );

// Rows of cascata-modelo-barato-primeiro AC-6 superseded by pipeline-essencial AC-1.g: the directed
// hunt (`gate-mutate --target … --exact`) is removed, so a killed mutant is no mutant-only proof.
const SUPERSEDED_AC6 = new Set([
  'd', // pipeline-essencial AC-1.g — no mutant-only proof, so no Sonnet route
]);
const ac6 = specRows('cascata-modelo-barato-primeiro', 'AC-6');

for (const row of ac6.filter((x) => !SUPERSEDED_AC6.has(x.ex))) {
  test(`AC-6 ${row.ex}: ${row.comando} (${row.estado}; teste: ${row.teste})`, () => {
    const root = item(setupOf(row.estado));
    if (row.estado.includes('{1/R1: sonnet}')) patch(root, (s) => (s.cascade = { ...(s.cascade ?? {}), refute: { '1/R1': 'sonnet' } }));
    const before = JSON.stringify(stateOf(root).cascade ?? null);
    const r = run(root, row.comando, row.teste);
    assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}${r.stdout}`);
    const after = stateOf(root).cascade ?? null;
    const expected = row['esperado: state.cascade.refute'];
    if (expected === 'inalterado') assert.equal(JSON.stringify(after), before, 'state.cascade untouched');
    else assert.deepEqual(after?.refute, parseMap(expected));
  });
}

// pipeline-essencial AC-1.g: with the directed hunt gone, a refute with --mutant whose named test
// passes goes to Opus with proof none and starts no Stryker run, even when the mutant is killed.
for (const row of ac6.filter((x) => SUPERSEDED_AC6.has(x.ex))) {
  test(`pipeline-essencial AC-1.g: cascata-modelo-barato-primeiro AC-6 ${row.ex} inputs (${row.comando}; teste: ${row.teste}) -> opus, proof none, no hunt`, () => {
    const root = item(setupOf(row.estado));
    const before = strykerCalls(root).length;
    const r = run(root, row.comando, row.teste);
    assert.equal(r.status, 0, `exit: ${r.stderr}${r.stdout}`);
    assert.deepEqual(r.json, { route: 'opus', proof: 'none' });
    const key = `${stateOf(root).gate.round}/${argvOf(row.comando)[1]}`;
    assert.deepEqual(stateOf(root).cascade?.refute, { [key]: 'opus' });
    assert.equal(strykerCalls(root).length, before, 'no directed mutant hunt runs');
  });
}

test('AC-6 output: a successful run prints JSON with exactly route and proof', () => {
  const root = item({});
  write(root, TEST_FILE, TESTS.assertion);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', TEST_FILE, '--name', TITLE], strykerEnv(root));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(Object.keys(r.json ?? {}).sort(), ['proof', 'route']);
  assert.equal(r.json.route, 'sonnet');
});

test('AC-6 last record of the same key wins', () => {
  const root = item({});
  const call = () => wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', TEST_FILE, '--name', TITLE], strykerEnv(root));
  write(root, TEST_FILE, TESTS.assertion);
  assert.equal(call().status, 0);
  write(root, TEST_FILE, TESTS.passes);
  assert.equal(call().status, 0);
  assert.deepEqual(stateOf(root).cascade?.refute, { '1/R1': 'opus' });
});

test('R-1 through the CLI: sonnet is recorded only with a measured strict proof', () => {
  const answers = ['stands', 'refuted', 'found', 'missing'];
  const tests = [null, 'assertion', 'passes', 'import'];
  let sonnets = 0;
  for (const answer of answers) {
    for (const kind of tests) {
      const root = item({});
      if (kind) write(root, TEST_FILE, TESTS[kind]);
      const args = ['cascade', 'refute', 'R1', answer, ...(kind ? ['--test', TEST_FILE, '--name', TITLE] : [])];
      const r = wf(root, args, strykerEnv(root));
      const rec = stateOf(root).cascade?.refute?.['1/R1'];
      if (rec === 'sonnet') {
        sonnets++;
        assert.deepEqual([answer, kind], ['stands', 'assertion'], `sonnet only for stands + assertion failure (${r.stdout})`);
      }
    }
  }
  assert.equal(sonnets, 1, 'the strict pair is accepted');
});

test('R-2 through the CLI: round 3 never records sonnet, in any answer', () => {
  for (const answer of ['stands', 'refuted', 'found', 'missing']) {
    const root = item({ round: 3 });
    write(root, TEST_FILE, TESTS.assertion);
    const before = JSON.stringify(stateOf(root).cascade ?? null);
    const r = wf(root, ['cascade', 'refute', 'R1', answer, '--test', TEST_FILE, '--name', TITLE], strykerEnv(root));
    assert.equal(r.status, 1, `${answer}: ${r.stdout}`);
    assert.equal(JSON.stringify(stateOf(root).cascade ?? null), before);
  }
});

test('cascata-modelo-barato-primeiro AC-6 cascade refute outside validation (round >= 1, rewound to implementation) exits 1 and writes nothing', () => {
  const root = item({});
  write(root, TEST_FILE, TESTS.assertion);
  patch(root, (s) => (s.stage = 'implementation'));
  const before = JSON.stringify(stateOf(root).cascade ?? null);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', TEST_FILE, '--name', TITLE], strykerEnv(root));
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.equal(JSON.stringify(stateOf(root).cascade ?? null), before);
});

test('cascata-modelo-barato-primeiro AC-6 cascade refute --test pointing to an existing file outside the tree exits 1 and writes nothing', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const outside = mkdtempSync(join(tmpdir(), 'cascade-outside-'));
  temps.push(outside);
  const abs = join(outside, 'proof.test.mjs');
  writeFileSync(abs, TESTS.assertion);
  const root = item({});
  const before = JSON.stringify(stateOf(root).cascade ?? null);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', abs, '--name', TITLE], strykerEnv(root));
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stderr + r.stdout, /not found inside the tree/);
  assert.equal(JSON.stringify(stateOf(root).cascade ?? null), before);
});
