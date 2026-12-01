// Feature mutate-so-o-que-mudou — what surrounds the incremental premutate:
// `wf round premutate` recording `rewinds` (AC-10), the FACTS `Mutants:`
// segment (AC-11, R-8), the page fact and line (AC-12), the diff parser fix
// (AC-13), the docs (AC-14) and the never-throw rule for the readers (R-10).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-facts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { mutationRepo, makeRepo, walkTo, mutantAt } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import {
  REPO,
  specRows,
  code,
  json,
  spans,
  fn,
  call,
  mechanicLib,
  factsLib,
  pageLib,
  diffLib,
  mulberry32,
  int,
  pick,
  temps,
  cleanup,
  wfRun,
  ok,
  state,
  patchState,
  premutate,
  write,
  read,
  readFileSync,
  existsSync,
  writeFileSync,
  join,
  git,
  SAMPLE_PATH,
  REPORT_PATH,
} from './mutate-incremental-kit.test.mjs';
import { protocolText } from './protocol-slices.mjs';

const PROTOCOL_FILES = new Set(['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md']);

after(cleanup);

// --------------------------------------------------------------------- AC-10

const NUMBERS = { uma: 1, duas: 2, 'três': 3 };
const rewindEntry = (i) => ({ from: 'validation', to: 'implementation', reason: `fixture ${i}`, at: '2026-10-06T00:00:00.000Z' });

// An item in `implementation` whose tree changed only in docs: the premutate
// is quick (nothing to mutate) and records like any other.
function plainItem() {
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': "it('a', () => {});\n" });
  temps.push(root);
  walkTo(root, 'implementation');
  write(root, 'docs/nota.md', 'texto\n');
  return root;
}

for (const row of specRows('mutate-so-o-que-mudou', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row['situação']} → ${row['esperado']}`, () => {
    const root = plainItem();
    const situation = row['situação'];
    const want = /`gate\.premutate\.rewinds` = `(\d+)`/.exec(row['esperado']);
    if (want) {
      const count = /com (uma|duas|três|\d+) entradas?/.exec(situation);
      if (/ausente/.test(situation)) patchState(root, (s) => delete s.rewinds);
      else if (count) {
        const n = NUMBERS[count[1]] ?? Number(count[1]);
        patchState(root, (s) => (s.rewinds = Array.from({ length: n }, (_, i) => rewindEntry(i))));
      } else {
        const value = /= `([^`]+)`/.exec(situation);
        assert.ok(value, `situation understood: ${situation}`);
        patchState(root, (s) => (s.rewinds = JSON.parse(value[1])));
      }
      const r = wfRun(root, ['round', 'premutate']);
      assert.ok(r.status === 0 || r.status === 1, `wf round premutate: ${r.stderr}${r.stdout}`);
      assert.equal(premutate(root)?.rewinds, Number(want[1]), `gate.premutate: ${JSON.stringify(premutate(root))}`);
      return;
    }
    // A record written before this item (no `rewinds`), same round and tree:
    // `stage validation` accepts it.
    assert.match(situation, /sem `rewinds`.*`stage validation`/, `situation understood: ${situation}`);
    assert.match(row['esperado'], /aceito/, `expectation understood: ${row['esperado']}`);
    ok(wfRun(root, ['round', 'premutate']), 'round premutate');
    patchState(root, (s) => delete s.gate.premutate.rewinds);
    ok(wfRun(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
    const v = wfRun(root, ['stage', 'validation']);
    assert.equal(v.status, 0, `stage validation accepts the old record: ${v.stderr}`);
    assert.equal(state(root)?.stage, 'validation');
  });
}

// --------------------------------------------------------------------- AC-11

for (const row of specRows('mutate-so-o-que-mudou', 'AC-11')) {
  test(`AC-11.${row.ex}: summarizeMutants → ${code(row['esperado'])}`, async () => {
    const summarizeMutants = await fn(mechanicLib, 'summarizeMutants');
    assert.equal(call('summarizeMutants', summarizeMutants, json(row['`res`'])), code(row['esperado']));
  });
}

// ---------------------------------------------------------------------- R-8
// The module as it was before this item: every hook module at the fork point
// with `development`, copied out and imported from there.
let oldMechanic = null;
async function beforeItem() {
  if (oldMechanic) return oldMechanic;
  let base;
  try {
    base = git(REPO, ['merge-base', 'HEAD', 'development']);
  } catch {
    base = git(REPO, ['rev-parse', 'HEAD']);
  }
  const dir = mkdtempSync(join(tmpdir(), 'mutate-incr-old-'));
  temps.push(dir);
  const hooks = join(dir, '.claude', 'hooks');
  mkdirSync(hooks, { recursive: true });
  const names = git(REPO, ['ls-tree', '--name-only', `${base}:.claude/hooks`]).split('\n');
  for (const name of names.filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'))) {
    const r = spawnSync('git', ['show', `${base}:.claude/hooks/${name}`], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    writeFileSync(join(hooks, name), r.stdout);
  }
  oldMechanic = await import(pathToFileURL(join(hooks, 'gate-mechanic.mjs')).href);
  return oldMechanic;
}

const PATHS = ['server/src/a.ts', 'frontend/src/b.tsx', 'socket/src/c.ts'];
function genRes(rnd) {
  const s = () => ({ path: pick(rnd, PATHS), line: int(rnd, 1, 90), mutator: pick(rnd, ['BooleanLiteral', 'EqualityOperator']), replacement: pick(rnd, ['true', 'a !== b']), status: pick(rnd, ['Survived', 'NoCoverage']) });
  const list = (max) => Array.from({ length: int(rnd, 0, max) }, s);
  const exit = pick(rnd, [0, 0, 1, 2]);
  const out = {
    unjustified: list(2),
    justified: list(1).map((x) => ({ ...x, doc: 'equivalente' })),
    arid: list(1),
    warnings: list(2),
    notMutated: rnd() < 0.5 ? [{ path: 'lib/tool.mjs', reason: 'outside-packages' }] : [],
    errors: exit === 2 ? [{ reason: 'stryker exited 1' }] : [],
  };
  if (rnd() < 0.3) out.reused = 'premutate';
  if (rnd() < 0.3) out.sampling = [{ pkg: 'server', population: 2000, sampled: 500, mutants: 100, killed: 90, score: 90, margin: 5.8, estimated: 40 }];
  return { exit, json: out };
}

test('R-8: without `incremental` and `fullRun`, summarizeMutants prints what it printed before this item — and a valid segment only appends to it', async () => {
  const summarizeMutants = await fn(mechanicLib, 'summarizeMutants');
  const old = await beforeItem();
  assert.equal(typeof old.summarizeMutants, 'function', 'the module before this item exports summarizeMutants');
  const rnd = mulberry32(8);
  for (let i = 0; i < 150; i++) {
    const res = genRes(rnd);
    const before = old.summarizeMutants(structuredClone(res));
    assert.equal(call('summarizeMutants', summarizeMutants, structuredClone(res)), before, `case ${i}: ${JSON.stringify(res)}`);
    if (res.exit === 2) continue;
    const withSeg = structuredClone(res);
    if (rnd() < 0.5) withSeg.json.fullRun = { reason: 'no-record' };
    else withSeg.json.incremental = { baseTree: 'abcdef1234567890', remutated: int(rnd, 0, 9), carried: int(rnd, 0, 99) };
    const now = call('summarizeMutants', summarizeMutants, withSeg);
    assert.ok(now.startsWith(before) && now.length > before.length, `case ${i}: the segment is appended after what was there: ${JSON.stringify(before)} → ${JSON.stringify(now)}`);
  }
});

// --------------------------------------------------------------------- AC-12

const ITEM_DOC = `# Fix: x

## Especificações
- [x] **AC-1** — a prova carregada aparece na página · **Sem tabela:** texto de página · **Falha:** some

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
A prova carregada aparece na página.

## O que mudou
- a página diz que a prova é carregada

## Achados e próximos passos
- nenhum achado; próximo passo: publicar

## Pré-mortem
- carga esconde regressão → linha na página

## Reversão
- **Sinal:** mutante carregado volta a viver
- **Limiar:** uma ocorrência

## Não testado
- _(nenhum)_

## Decisões
- carga incremental — prova da janela é soma — nenhuma

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline
`;
const DOC = 'docs/fixes/2026-01-01-x.md';
const PLAIN = 'server/src/plain.ts';

// A finished-looking item whose state carries `premutate` (or none); with
// `sample`, the server report was a sample and gate-mutate recorded it.
function factsItem({ premutate: pre, sample = false, survivors = [] }) {
  const root = mutationRepo({ [PLAIN]: 'export {};\n' });
  temps.push(root);
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  write(root, PLAIN, Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n');
  write(root, 'tools/a.test.mjs', "test('AC-1: carga', () => {});\n");
  write(root, DOC, ITEM_DOC);
  const st = { item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } };
  if (pre !== undefined) st.gate = { premutate: pre };
  write(root, '.claude/state/current.json', JSON.stringify(st));
  const killed = [1, 2, 3].map((l) => mutantAt(l, 'Killed', 'ArithmeticOperator', `k${l}`));
  const alive = survivors.map((l) => mutantAt(l, 'Survived', 'ArithmeticOperator', `s${l}`));
  write(root, `server/${REPORT_PATH}`, JSON.stringify({ files: { 'src/plain.ts': { mutants: [...killed, ...alive] } } }));
  if (sample) {
    const tree = (pre && typeof pre === 'object' && pre.tree) || 't1';
    write(root, `server/${SAMPLE_PATH}`, JSON.stringify({ tree, pkg: 'server', lines: [], population: 2000, sampled: 500, mutants: 1000, killed: 880, score: 88, margin: 2 }));
  }
  return root;
}

for (const row of specRows('mutate-so-o-que-mudou', 'AC-12')) {
  test(`AC-12.${row.ex}: gate.premutateCarry → ${code(row['esperado: `gate.premutateCarry`'])}`, async () => {
    const { collectFacts } = await factsLib();
    const cell = row['`state.gate.premutate`'].trim();
    const pre = cell === 'ausente' ? undefined : json(cell);
    const sampleCell = row['amostra nos fatos'].trim();
    assert.ok(/^(não|sim, em `server`)$/.test(sampleCell), `sample cell understood: ${sampleCell}`);
    const root = factsItem({ premutate: pre, sample: sampleCell.startsWith('sim') });
    const f = call('collectFacts', collectFacts, { cwd: root });
    assert.ok(f?.gate && 'premutateCarry' in f.gate, `facts carry gate.premutateCarry: ${Object.keys(f?.gate ?? {})}`);
    assert.deepEqual(f.gate.premutateCarry, json(row['esperado: `gate.premutateCarry`']), 'gate.premutateCarry');
    const carryLine = await fn(pageLib, 'carryLine');
    const line = code(row['esperado: `carryLine`']);
    assert.equal(call('carryLine', carryLine, f), line === 'null' ? null : line, 'carryLine');
  });
}

test('AC-12: the carry line comes right after the gate line and before `Mutantes vivos (aviso)`, and is not a decision condition', async () => {
  const { collectFacts } = await factsLib();
  const { renderPage, visibleText, gateLine } = await pageLib();
  const carryLine = await fn(pageLib, 'carryLine');
  const incremental = specRows('mutate-so-o-que-mudou', 'AC-12').find((r) => /"incremental"/.test(r['esperado: `gate.premutateCarry`']) && !/"fullRun"/.test(r['`state.gate.premutate`']));
  assert.ok(incremental, 'an AC-12 row with an incremental record');
  const root = factsItem({ premutate: json(incremental['`state.gate.premutate`']), survivors: [7, 9] });
  const f = call('collectFacts', collectFacts, { cwd: root });
  const line = call('carryLine', carryLine, f);
  assert.ok(typeof line === 'string' && line.length > 0, `carryLine gives the line: ${line}`);
  const html = renderPage(f);
  const m = html.match(/<section[^>]*><h2>Achados e próximos passos<\/h2>[\s\S]*?<\/section>/);
  assert.ok(m, 'the page has the findings section');
  const achados = visibleText(m[0]);
  assert.ok(achados.includes(`${gateLine(f)} ${line}`), `right after the gate line: ${achados}`);
  const vivos = achados.indexOf('Mutantes vivos (aviso)');
  assert.ok(vivos > achados.indexOf(line), `before the survivors line: ${achados}`);
  assert.ok(!(f.decision?.conditions ?? []).some((c) => c.includes('Prova de mutação incremental')), 'not a decision condition');
  assert.ok(!/server\/src|\.ts\b|\.spec\./.test(line), 'only counts and a tree prefix');
});

// --------------------------------------------------------------------- R-10

test('R-10: summarizeMutants never throws, and a malformed `incremental`/`fullRun` adds no segment', async () => {
  const summarizeMutants = await fn(mechanicLib, 'summarizeMutants');
  const rnd = mulberry32(101);
  const BAD = [null, 'x', 3, [], {}, { baseTree: 5, remutated: 1, carried: 1 }, { baseTree: 'ab', remutated: '1', carried: 1 }, { baseTree: 'ab', remutated: -1, carried: 1 }, { baseTree: 'ab', remutated: 1, carried: 1.5 }, { baseTree: 'ab', remutated: 1, carried: 1, reset: 'x' }, { baseTree: 'ab', remutated: 1, carried: 1, reset: { s: 3 } }, { reason: 5 }, { reason: null }];
  for (let i = 0; i < 150; i++) {
    const res = genRes(rnd);
    if (rnd() < 0.5) res.json.incremental = pick(rnd, BAD);
    else res.json.fullRun = pick(rnd, [...BAD.filter((b) => !(b && typeof b === 'object' && typeof b.reason === 'string')), { baseTree: 'ab' }]);
    const got = call('summarizeMutants', summarizeMutants, res);
    assert.equal(typeof got, 'string', `case ${i}`);
    assert.ok(!/incremental:|full run:/.test(got), `case ${i}: no segment for ${JSON.stringify(res.json.incremental ?? res.json.fullRun)} → ${got}`);
  }
});

test('R-10: carryLine never throws on facts of any shape', async () => {
  const carryLine = await fn(pageLib, 'carryLine');
  const rnd = mulberry32(102);
  const SHAPES = [null, 'x', 3, [], { mode: 'incremental' }, { mode: 'incremental', baseTree: 5, remutated: 'a', carried: null }, { mode: 'full' }, { mode: 'full', reason: 7 }, { mode: 'outro' }];
  for (let i = 0; i < 100; i++) {
    const f = rnd() < 0.2 ? pick(rnd, [null, undefined, {}, 'x']) : { gate: rnd() < 0.2 ? pick(rnd, [null, 'x', 4]) : { premutateCarry: pick(rnd, SHAPES) } };
    const got = call('carryLine', carryLine, f);
    assert.ok(got === null || typeof got === 'string', `case ${i}: ${JSON.stringify(f)} → ${JSON.stringify(got)}`);
  }
});

test('R-10: collectFacts never throws on a malformed premutate record, and the fact is null for it', async () => {
  const { collectFacts } = await factsLib();
  const RECORDS = [
    'x',
    7,
    [],
    { result: 'texto' },
    { result: [] },
    { result: { incremental: 'x' } },
    { result: { incremental: { baseTree: 1, remutated: 2, carried: 3 } } },
    { result: { incremental: { baseTree: 'ab', remutated: 2, carried: '3' } } },
    { result: { fullRun: 'no-record' } },
    { result: { fullRun: { reason: 4 } } },
  ];
  for (const pre of RECORDS) {
    const root = factsItem({ premutate: pre });
    const f = call('collectFacts', collectFacts, { cwd: root });
    assert.ok(f?.gate && 'premutateCarry' in f.gate, `the fact exists for ${JSON.stringify(pre)}: ${JSON.stringify(f?.gate)}`);
    assert.equal(f.gate.premutateCarry, null, `malformed ${JSON.stringify(pre)} → null`);
  }
});

// --------------------------------------------------------------------- AC-13

// A cell of AC-13 → { file: content } (content null = absent). A JSON list is
// the file's lines, each ending in a newline; a JSON string is the bytes as is.
function filesOf(cell, names) {
  const text = cell.trim();
  if (/^ausente/.test(text)) return Object.fromEntries(names.map((n) => [n, null]));
  const pair = /^`([\w.]+)` e `([\w.]+)` = `([^`]+)`$/.exec(text);
  const both = /^os dois = `([^`]+)`$/.exec(text);
  const value = pair ? JSON.parse(pair[3]) : both ? JSON.parse(both[1]) : JSON.parse(spans(text)[0]);
  const content = Array.isArray(value) ? value.join('\n') + '\n' : String(value);
  return Object.fromEntries(names.map((n) => [n, content]));
}

for (const row of specRows('mutate-so-o-que-mudou', 'AC-13')) {
  test(`AC-13.${row.ex}: diffLines over ${row['arquivo na base']} → ${row['arquivo na árvore']}: ${row['esperado: faixas']}`, () => {
    const pair = /^`([\w.]+)` e `([\w.]+)`/.exec(row['arquivo na base'].trim());
    const names = (pair ? [pair[1], pair[2]] : ['a.ts']).map((n) => `server/src/${n}`);
    const base = filesOf(row['arquivo na base'], names);
    const now = filesOf(row['arquivo na árvore'], names);
    const root = makeRepo(Object.fromEntries(Object.entries(base).filter(([, c]) => c !== null)));
    temps.push(root);
    const from = snapshotTree(root);
    for (const [rel, c] of Object.entries(now)) {
      if (c === null) spawnSync('rm', ['-f', join(root, rel)]);
      else write(root, rel, c);
    }
    const to = snapshotTree(root);
    return diffLib().then(({ diffLines }) => {
      const byPath = Object.fromEntries(call('diffLines', diffLines, root, from, to).map((f) => [f.path, f]));
      const want = row['esperado: faixas'].trim();
      for (const p of names) {
        if (want === 'arquivo fora da lista') {
          assert.ok(!(p in byPath), `${p} is not in the list: ${JSON.stringify(byPath)}`);
          continue;
        }
        assert.ok(byPath[p], `${p} is in the list: ${JSON.stringify(Object.keys(byPath))}`);
        assert.deepEqual(byPath[p].ranges, JSON.parse(spans(want)[0]), `${p} ranges`);
        const status = /com `status` `(\w+)`/.exec(want);
        if (status) assert.equal(byPath[p].status, status[1]);
      }
    });
  });
}

// --------------------------------------------------------------------- AC-14

// "Contém" holds inside the named section (from its heading to the next
// heading of the same or a higher level), or inside the named line.
function region(text, cell) {
  const where = cell.trim();
  const lines = text.split('\n');
  const heading = /^`(#+) (.+)`$/.exec(where);
  if (heading) {
    const level = heading[1].length;
    const start = lines.findIndex((l) => l === `${heading[1]} ${heading[2]}`);
    assert.ok(start >= 0, `heading present: ${where}`);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      const h = /^(#+) /.exec(lines[i]);
      if (h && h[1].length <= level) {
        end = i;
        break;
      }
    }
    return lines.slice(start, end).join('\n');
  }
  const starts = /^a linha que começa com `([^`]+)`$/.exec(where);
  if (starts) {
    const line = lines.find((l) => l.startsWith(starts[1]));
    assert.ok(line !== undefined, `a line starting with ${starts[1]}`);
    return line;
  }
  const comment = /^comentário antes do primeiro `import`$/.exec(where);
  assert.ok(comment, `section cell understood: ${where}`);
  const first = lines.findIndex((l) => l.startsWith('import '));
  return lines.slice(0, first < 0 ? lines.length : first).join('\n');
}

// Superseded by pipeline-essencial AC-7: the card `docs/knowledge/pipeline.md`
// was cut to a summary and lost its `### validation — …` section; the rule
// those rows pinned (a carried mutant, the window proven by the sum of the
// runs, `fullRun` with its reason) now lives in the premutate step of
// `.claude/skills/_pipeline/stages/implementation.md`, pinned below.
const SUPERSEDED = new Set(['e', 'f']);

for (const row of specRows('mutate-so-o-que-mudou', 'AC-14').filter((r) => !SUPERSEDED.has(r.ex))) {
  test(`AC-14.${row.ex}: ${code(row.arquivo)} › ${row['seção']} contains ${row['esperado: contém']}`, () => {
    const file = join(REPO, code(row.arquivo));
    assert.ok(existsSync(file), `${file} exists`);
    // token-diet AC-9: the rule text of pipeline.md and gate.md moved word for
    // word into the protocol slices; a row naming either reads protocolText.
    const text = PROTOCOL_FILES.has(code(row.arquivo)) ? protocolText(REPO) : readFileSync(file, 'utf8');
    const part = region(text, row['seção']);
    assert.ok(part.includes(code(row['esperado: contém'])), `${row['seção']} contains ${row['esperado: contém']}`);
  });
}

test('AC-14 (re-anchored by pipeline-essencial AC-7): the premutate step of the implementation slice says verdicts are carried, the window is the sum of the runs, and a full run is `fullRun`', () => {
  const lines = readFileSync(join(REPO, '.claude/skills/_pipeline/stages/implementation.md'), 'utf8').split('\n');
  const start = lines.findIndex((l) => /^\d+\. \*\*Premutate\*\*/.test(l.trim()));
  assert.ok(start >= 0, 'the implementation slice has a Premutate step');
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\d+\. \*\*/.test(lines[i].trim()) || /^#+ /.test(lines[i])) {
      end = i;
      break;
    }
  }
  const step = lines.slice(start, end).join(' ').replace(/\s+/g, ' ');
  assert.ok(step.includes('fullRun'), `the step names fullRun: ${step}`);
  assert.match(step, /\bcarried\b/, 'the step says verdicts are carried');
  assert.match(step, /proven by the sum of the runs/, 'a carried proof is the sum of the runs, not one run over the window');
});
