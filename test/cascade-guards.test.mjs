// Item cascata-seguimento (run guards) — AC-1, AC-2, AC-8, AC-9, AC-18: the guards of `wf.mjs cascade`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-guards.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { scrubEnv } from './heavy-kit.mjs';
import { mutationRepo, strykerEnv, makeRepo, wf, write, read, walkTo, openRound, mutantAt } from './test-kit.mjs';
import { retireRepo, walkRetireTo } from './retire-lane-kit.mjs';
import { refuteFirst } from './cascade.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
scrubEnv();
const SLUG = 'cascata-seguimento';
const STATE = '.claude/state/current.json';
const EVIDENCE = '.claude/state/retire-evidence.json';
const SRC = 'server/src/plain.ts';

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
const span = (cell) => /`([^`]*)`/.exec(cell)?.[1] ?? null;
const cascadeOf = (root) => JSON.stringify(stateOf(root).cascade ?? null);
const parseMap = (cell) =>
  Object.fromEntries(
    cell
      .replace(/^\w+:\s*/, '')
      .replace(/^\{|\}$/g, '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => p.split(/:\s*/)),
  );
function checkState(root, before, expected) {
  const after = stateOf(root).cascade ?? null;
  if (expected === 'inalterado') assert.equal(JSON.stringify(after), before, 'state.cascade untouched');
  else assert.deepEqual(after?.[expected.split(':')[0]], parseMap(expected));
}
const stderrOf = (cell) => (cell === 'vazio' ? '' : span(cell));

// Feature/fix/hotfix item in validation with round `round` open.
function item({ type = 'feature', round = 1, stage = 'validation' } = {}) {
  const root = mutationRepo({ [SRC]: 'export {};\n', 'server/package.json': '{}\n', 'server/src/plain.spec.ts': "it('p', () => {});\n" });
  temps.push(root);
  walkTo(root, stage, type);
  if (stage === 'validation') {
    if (type !== 'hotfix') {
      write(root, SRC, body(20));
      const killed = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: [mutantAt(1, 'Killed')] } } } }) };
      const r = openRound((args) => wf(root, args, strykerEnv(root, killed)));
      assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
    }
    patch(root, (s) => {
      s.gate = { ...(s.gate ?? {}), round };
    });
  }
  return root;
}
function retire(stage, { round = 1 } = {}) {
  const root = retireRepo();
  temps.push(root);
  walkRetireTo(root, stage);
  if (stage === 'validation') patch(root, (s) => (s.gate = { ...(s.gate ?? {}), round }));
  return root;
}

// ---- AC-1 / AC-2: lane guards ----
function laneSetup(estado) {
  const round = Number(/rodada (\d)/.exec(estado)?.[1] ?? 1);
  if (estado.startsWith('retire')) return retire('validation', { round });
  const type = estado.startsWith('hotfix') ? 'hotfix' : estado.startsWith('fix') ? 'fix' : 'feature';
  if (estado.includes('tests')) {
    const root = makeRepo({ 'server/package.json': '{}\n' });
    temps.push(root);
    walkTo(root, 'tests', type);
    return root;
  }
  return item({ type, round });
}
function laneRow(row) {
  const root = laneSetup(row.estado);
  const before = cascadeOf(root);
  const r = wf(root, ['cascade', ...row.comando.trim().split(/\s+/)]);
  assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}${r.stdout}`);
  const expectedErr = stderrOf(row['esperado: stderr']);
  if (expectedErr === '') assert.equal(r.stderr.trim(), '', 'stderr empty');
  else assert.ok(r.stderr.includes(expectedErr), `stderr: ${r.stderr}`);
  checkState(root, before, row['esperado: state.cascade']);
}

for (const row of specRows('cascata-seguimento', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.comando} (${row.estado})`, () => {
    if (row.ex === 'a') {
      assert.equal(refuteFirst({ lane: 'hotfix', round: 2 }), span(row['esperado: exit']));
      assert.equal(row['esperado: stderr'], 'vazio');
      assert.equal(row['esperado: state.cascade'], 'inalterado');
      return;
    }
    laneRow(row);
  });
}

for (const row of specRows('cascata-seguimento', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.comando} (${row.estado})`, () => laneRow(row));
}

// ---- AC-8: the <P-n> rule ----
for (const row of specRows('cascata-seguimento', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row['`<P-n>`']}`, () => {
    const root = retire('tests');
    const id = span(row['`<P-n>`']);
    const before = cascadeOf(root);
    const args = id === null ? ['cascade', 'witness', 'missing'] : ['cascade', 'witness', id, 'missing'];
    const r = wf(root, args);
    assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}${r.stdout}`);
    const out = row['esperado: saída'];
    if (out === 'vazia') {
      assert.equal(r.stdout.trim(), '', 'no stdout');
      assert.ok(r.stderr.includes('wf: usage: cascade witness <P-n> <found|none|missing>'), `usage: ${r.stderr}`);
    } else assert.deepEqual(JSON.parse(r.stdout), JSON.parse(span(out)));
    checkState(root, before, row['esperado: state.cascade']);
  });
}

// ---- AC-9: evidence slug ----
for (const row of specRows('cascata-seguimento', 'AC-9')) {
  const slugCell = row['`slug` da evidência'];
  const verdict = span(row['veredito gravado de `P-2`']);
  test(`AC-9.${row.ex}: ${slugCell} (verdict ${verdict ?? 'none'})`, () => {
    const root = retire('tests');
    const verdicts = verdict ? { 'P-2': { verdict, batch: 'L-1' } } : {};
    const base = { batches: {}, verdicts, kept: [], testLines: { before: 0, after: 0 } };
    if (slugCell.startsWith('arquivo com JSON')) write(root, EVIDENCE, '{not json');
    else if (slugCell !== 'sem arquivo') {
      const ev = slugCell === 'campo ausente' ? base : { slug: JSON.parse(span(slugCell)), ...base };
      write(root, EVIDENCE, JSON.stringify(ev));
    }
    const before = cascadeOf(root);
    const r = wf(root, ['cascade', 'witness', 'P-2', 'found']);
    assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}${r.stdout}`);
    const out = row['esperado: saída'];
    if (out === 'vazia') assert.equal(r.stdout.trim(), '');
    else assert.deepEqual(JSON.parse(r.stdout), JSON.parse(span(out)));
    checkState(root, before, row['esperado: state.cascade']);
  });
}

// ---- AC-18: --test is a file inside the tree ----
const TITLE = 'soma';
const FAILING = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 2);\n});\n`;
const PATH_KEY = '`<caminho>`';
for (const row of specRows('cascata-seguimento', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row[PATH_KEY]}`, () => {
    const root = item({});
    const cell = row[PATH_KEY];
    const outsideDir = mkdtempSync(join(tmpdir(), 'cascade-guards-out-'));
    temps.push(outsideDir);
    const outsideFile = join(outsideDir, 'fora.test.mjs');
    writeFileSync(outsideFile, FAILING);
    const sibling = join(dirname(root), 'fora.test.mjs');
    let given = span(cell);
    if (given === '""') given = '';
    if (cell.startsWith('caminho absoluto de um arquivo fora')) given = outsideFile;
    else if (cell.startsWith('caminho absoluto de')) given = join(root, given);
    write(root, '..x/a.test.mjs', FAILING);
    write(root, '.claude/hooks/a.test.mjs', FAILING);
    if (given.includes('fora.test.mjs') && given !== outsideFile) writeFileSync(sibling, FAILING);
    try {
      const before = cascadeOf(root);
      const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', given, '--name', TITLE], strykerEnv(root));
      assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}${r.stdout}`);
      const out = row['esperado: saída'];
      if (out === 'vazia') {
        assert.equal(r.stdout.trim(), '', 'no stdout');
        assert.ok(r.stderr.includes(`wf: cascade refute: test file ${given} not found inside the tree`), `stderr: ${r.stderr}`);
        assert.equal(cascadeOf(root), before, 'nothing recorded');
      } else assert.deepEqual(JSON.parse(r.stdout), JSON.parse(span(out)));
    } finally {
      rmSync(sibling, { force: true });
    }
  });
}

// The lane is checked before the stage: a retire item that is also at the wrong stage gets the lane message.
test('cascata-seguimento AC-2: an item in the wrong lane and at the wrong stage gets the lane message', () => {
  const root = retire('tests');
  const before = cascadeOf(root);
  const r = wf(root, ['cascade', 'fix', 'S-1', 'survivor', 'passed']);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.ok(r.stderr.includes('wf: cascade fix only runs in the feature and fix lanes (item is retire)'), r.stderr);
  assert.ok(!r.stderr.includes("only runs at stage 'validation'"), r.stderr);
  assert.equal(cascadeOf(root), before, 'nothing recorded');
});
