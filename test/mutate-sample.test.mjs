// Feature pipeline-exemplos-autonomia, part M — mutant sampling outside risk
// paths: the `mutateSample` key of the heavy-queue config (AC-56), the sampled
// mutation plan (AC-57), the estimate on FACTS and on the page and the
// highlighted survivors line (AC-58). Plus two round-1 addendum rows that live
// in the same modules: AC-52.b (the slot limit is read at each admission
// check) and the mechanic's source-text check leaving hook tests alone.
//
// Every child runs with HEAVY_SLOT_DIR pointing at a throwaway queue directory
// — never this machine's config.json.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-sample.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutationRepo, strykerEnv, strykerCalls, walkTo, write, read, mutantAt } from './test-kit.mjs';
import {
  scrubEnv,
  childEnv,
  killAll,
  gitRepo,
  tmp,
  join,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  entriesOf,
  waitFor,
  spawnOwner,
  runCli,
  sleep,
  writeConfig,
} from './heavy-kit.mjs';
import { sampleLines, sampleMargin, samplePlan, SAMPLE_FILE } from './gate-mutate.mjs';
import { summarizeMutants, sourceTextHits } from './gate-mechanic.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage, visibleText, gateLine, ACHADOS_TEXT_MAX } from './summary-page.mjs';

scrubEnv();
delete process.env.GATE_MUTATE_SAMPLE;
const temps = [];
after(async () => {
  await killAll();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function queueDir(config) {
  const dir = tmp('heavy-sample-');
  if (config !== undefined) writeConfig(dir, config);
  return dir;
}

// `heavy-slot.mjs config` → the value, the origin and `invalid` of mutateSample.
function sampleConfig(file, env = {}) {
  const r = runCli(['config'], { env: { HEAVY_SLOT_DIR: queueDir(file), GATE_MUTATE_SAMPLE: undefined, ...env } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  return { value: out.mutateSample, origin: out.origins?.mutateSample, invalid: JSON.stringify(out.invalid) };
}

// ------------------------------------------------------------------- AC-56

test('AC-56.a: no file and an empty environment — mutateSample 1000, origin `default`', () => {
  const c = sampleConfig(undefined);
  assert.equal(c.value, 1000);
  assert.equal(c.origin, 'default');
  assert.ok(!/mutateSample|GATE_MUTATE_SAMPLE/.test(c.invalid), c.invalid);
});

test('AC-56.b: a file with mutateSample 2400 — 2400, origin `file`', () => {
  const c = sampleConfig({ mutateSample: 2400 });
  assert.equal(c.value, 2400);
  assert.equal(c.origin, 'file');
});

test('AC-56.c: a file with 2400 and GATE_MUTATE_SAMPLE=500 — 500, origin `env`', () => {
  const c = sampleConfig({ mutateSample: 2400 }, { GATE_MUTATE_SAMPLE: '500' });
  assert.equal(c.value, 500);
  assert.equal(c.origin, 'env');
});

test('AC-56.d: no file and GATE_MUTATE_SAMPLE=5000 — 1000, origin `default`, `invalid` cites the variable', () => {
  const c = sampleConfig(undefined, { GATE_MUTATE_SAMPLE: '5000' });
  assert.equal(c.value, 1000);
  assert.equal(c.origin, 'default');
  assert.ok(c.invalid.includes('GATE_MUTATE_SAMPLE'), c.invalid);
});

test('AC-56.e: no file and GATE_MUTATE_SAMPLE=0 — 1000, origin `default`, `invalid` cites the variable (the environment never turns sampling off)', () => {
  const c = sampleConfig(undefined, { GATE_MUTATE_SAMPLE: '0' });
  assert.equal(c.value, 1000);
  assert.equal(c.origin, 'default');
  assert.ok(c.invalid.includes('GATE_MUTATE_SAMPLE'), c.invalid);
  const overFile = sampleConfig({ mutateSample: 2400 }, { GATE_MUTATE_SAMPLE: '0' });
  assert.equal(overFile.value, 2400, 'over a file value too');
  assert.equal(overFile.origin, 'file');
});

test('AC-56.f: a file with mutateSample 0 — 0, origin `file` (sampling off)', () => {
  const c = sampleConfig({ mutateSample: 0 });
  assert.equal(c.value, 0);
  assert.equal(c.origin, 'file');
  assert.ok(!c.invalid.includes('mutateSample'), c.invalid);
});

test('AC-56.g: a file with mutateSample 30000 — 1000, origin `default`, `invalid` cites mutateSample', () => {
  const c = sampleConfig({ mutateSample: 30000 });
  assert.equal(c.value, 1000);
  assert.equal(c.origin, 'default');
  assert.ok(c.invalid.includes('mutateSample'), c.invalid);
});

test('AC-56: `config-question` accepts mutateSample inside 0–20000 and refuses outside it', () => {
  const dir = queueDir();
  const ask = (v) => runCli(['config-question', 'mutateSample', v], { env: { HEAVY_SLOT_DIR: dir, GATE_MUTATE_SAMPLE: undefined } });
  const ok = ask('2400');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), {
    question: 'Definir mutateSample = 2400 na fila pesada desta máquina? (atual: 1000)',
    approve: 'Definir',
    reject: 'Manter',
  });
  assert.equal(ask('0').status, 0, 'turning sampling off is the user\'s call');
  assert.equal(ask('20000').status, 0);
  for (const bad of ['20001', '-1', '1.5', 'abc']) {
    const r = ask(bad);
    assert.equal(r.status, 1, `mutateSample ${bad} is refused`);
    assert.equal(r.stdout, '');
  }
});

// ------------------------------------------------------------------- AC-57

const AXIS = (rel) => rel.startsWith('src/risk');
// Every `file:line` a list of `--mutate` ranges covers.
function linesOf(ranges) {
  const out = [];
  for (const r of ranges) {
    const cut = r.lastIndexOf(':');
    const [a, b] = r.slice(cut + 1).split('-').map(Number);
    for (let n = a; n <= (b ?? a); n++) out.push(`${r.slice(0, cut)}:${n}`);
  }
  return out;
}
const plan = (ranges, mutateSample, seed = 'tree-1:server') => samplePlan(ranges, { mutateSample, seed, hasAxis: AXIS });
const under = (ranges, prefix) => linesOf(ranges).filter((l) => l.startsWith(prefix));

test('AC-57.a: 300 changed lines without an axis, mutateSample 1000 — all 300 are mutated, no sampling', () => {
  const p = plan(['src/plain.ts:1-300'], 1000);
  assert.deepEqual(p.ranges, ['src/plain.ts:1-300']);
  assert.equal(p.sampling, null);
});

test('AC-57.b: 2000 changed lines without an axis, mutateSample 1000 — 500 of them are drawn', () => {
  const p = plan(['src/plain.ts:1-1200', 'src/other.ts:1-800'], 1000);
  const drawn = linesOf(p.ranges);
  assert.equal(drawn.length, 500);
  assert.equal(new Set(drawn).size, 500, 'no line twice');
  const population = new Set(linesOf(['src/plain.ts:1-1200', 'src/other.ts:1-800']));
  assert.ok(drawn.every((l) => population.has(l)), 'only changed lines are drawn');
  assert.equal(p.sampling.population, 2000);
  assert.equal(p.sampling.sampled, 500);
  assert.deepEqual([...p.sampling.lines].sort(), [...drawn].sort(), 'the drawn lines are recorded');
  assert.ok(under(p.ranges, 'src/other.ts').length > 0 && under(p.ranges, 'src/plain.ts').length > 0, 'the draw spans the files');
});

test('AC-57.b: an odd mutateSample rounds the draw down — 1001 draws 500', () => {
  assert.equal(linesOf(plan(['src/plain.ts:1-2000'], 1001).ranges).length, 500);
});

test('AC-57.c: 2000 changed lines in a risk-axis file — all 2000, never sampled', () => {
  const p = plan(['src/risk.ts:1-2000'], 1000);
  assert.deepEqual(p.ranges, ['src/risk.ts:1-2000']);
  assert.equal(p.sampling, null);
});

test('AC-57.d: 100 risk-axis lines + 2000 without an axis — the 100 whole, plus 500 drawn', () => {
  const p = plan(['src/risk.ts:1-100', 'src/plain.ts:1-2000'], 1000);
  assert.equal(under(p.ranges, 'src/risk.ts').length, 100);
  assert.ok(p.ranges.includes('src/risk.ts:1-100'), 'the risk range is kept as it was');
  assert.equal(under(p.ranges, 'src/plain.ts').length, 500);
  assert.equal(p.sampling.population, 2000, 'the population counts only the lines without an axis');
  assert.ok(p.sampling.lines.every((l) => l.startsWith('src/plain.ts:')), 'a risk line is never part of the sample');
});

test('AC-57.e: mutateSample 0 turns sampling off — all 2000 lines', () => {
  const p = plan(['src/plain.ts:1-2000'], 0);
  assert.deepEqual(p.ranges, ['src/plain.ts:1-2000']);
  assert.equal(p.sampling, null);
});

test('AC-57.f: the same tree and package draw the same 500 lines twice; another tree or package draws others', () => {
  const ranges = ['src/plain.ts:1-2000'];
  const one = plan(ranges, 1000, 'tree-1:server');
  assert.deepEqual(plan(ranges, 1000, 'tree-1:server'), one);
  assert.notDeepEqual(plan(ranges, 1000, 'tree-2:server').ranges, one.ranges);
  assert.notDeepEqual(plan(ranges, 1000, 'tree-1:socket').ranges, one.ranges);
});

test('AC-57.g: 500 changed lines, exactly the limit — all 500, no sampling', () => {
  const p = plan(['src/plain.ts:1-500'], 1000);
  assert.deepEqual(p.ranges, ['src/plain.ts:1-500']);
  assert.equal(p.sampling, null);
  assert.equal(linesOf(plan(['src/plain.ts:1-501'], 1000).ranges).length, 500, '501 is over the limit');
});

test('AC-57: sampleLines(lines, size, seed) is a deterministic draw without repetition, in the order of the input', () => {
  const lines = Array.from({ length: 50 }, (_, i) => `l${i}`);
  const got = sampleLines(lines, 10, 's');
  assert.equal(got.length, 10);
  assert.equal(new Set(got).size, 10);
  assert.deepEqual(got, [...got].sort((a, b) => lines.indexOf(a) - lines.indexOf(b)));
  assert.deepEqual(sampleLines(lines, 10, 's'), got);
  assert.notDeepEqual(sampleLines(lines, 10, 't'), got);
  assert.deepEqual(sampleLines(lines, 50, 's'), lines, 'a size that covers the list returns it whole');
  assert.deepEqual(sampleLines(lines, 80, 's'), lines);
});

// --- through gate-mutate, with the fake Stryker -------------------------------

const PLAIN = 'server/src/plain.ts';
const RISK = 'server/src/risk.ts';
const body = (n, tail = '') => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};${tail}`).join('\n') + '\n';

// An item in `implementation` whose change is `files` (uncommitted, like a
// fixer's tree): `--pending` diffs it from the fork point.
function mutateRepo(files) {
  const root = mutationRepo({
    [PLAIN]: 'export {};\n',
    [RISK]: '// contaId: scoped by conta\n',
    'server/src/plain.spec.ts': "it('plain', () => {});\n",
    'server/src/risk.spec.ts': "it('risk', () => {});\n",
  });
  temps.push(root);
  // The kit's fake Stryker takes its reports from the environment; a report of
  // a thousand mutants does not fit there, so this one reads them from a file.
  write(root, 'fake-stryker.mjs', FAKE_FROM_FILE);
  walkTo(root, 'implementation');
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  return root;
}
const FAKE_FROM_FILE = [
  "import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');",
  "const reports = process.env.FAKE_REPORTS_FILE ? JSON.parse(readFileSync(process.env.FAKE_REPORTS_FILE, 'utf8')) : {};",
  "const pkg = process.cwd().split('/').pop();",
  'if (reports[pkg]) {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  '}',
  '',
].join('\n');

function gateMutate(root, args, { config, env = {} } = {}) {
  const dir = queueDir(config);
  if (env.FAKE_REPORTS) {
    const file = join(tmp('fake-reports-'), 'reports.json');
    writeFileSync(file, env.FAKE_REPORTS);
    env = { ...env, FAKE_REPORTS: undefined, FAKE_REPORTS_FILE: file };
  }
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: childEnv({ HEAVY_SLOT_DIR: dir, GATE_MUTATE_SAMPLE: undefined, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root), ...env }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const mutated = (root) => {
  const calls = strykerCalls(root);
  assert.equal(calls.length, 1, `one Stryker run: ${JSON.stringify(calls).slice(0, 400)}`);
  return linesOf(calls[0].args[calls[0].args.indexOf('--mutate') + 1].split(','));
};
const report = (mutants) => JSON.stringify({ server: { files: { 'src/plain.ts': { mutants } } } });
const killed = (n) => Array.from({ length: n }, (_, i) => mutantAt(i + 1, 'Killed', 'ArithmeticOperator', `k${i}`));

test('AC-57.b: gate-mutate hands Stryker 500 of 2000 changed lines of a file without an axis', () => {
  const root = mutateRepo({ [PLAIN]: body(2000) });
  const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report(killed(4)) } });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const lines = mutated(root);
  assert.equal(lines.length, 500);
  assert.ok(lines.every((l) => l.startsWith('src/plain.ts:')));
});

test('AC-57.d: gate-mutate mutates the risk-axis file whole and samples only the file without an axis', () => {
  const root = mutateRepo({ [PLAIN]: body(2000), [RISK]: '// contaId: scoped by conta\n' + body(99) });
  const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report(killed(4)) } });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const lines = mutated(root);
  assert.equal(lines.filter((l) => l.startsWith('src/risk.ts:')).length, 99, 'every changed line of the risk file');
  assert.equal(lines.filter((l) => l.startsWith('src/plain.ts:')).length, 500);
});

test('AC-57.e: with mutateSample 0 in the config file gate-mutate mutates all 2000 lines and reports no sampling', () => {
  const root = mutateRepo({ [PLAIN]: body(2000) });
  const res = gateMutate(root, ['--pending'], { config: { mutateSample: 0 }, env: { FAKE_REPORTS: report(killed(4)) } });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(mutated(root).length, 2000);
  assert.ok(!res.json.sampling?.length, 'no sampling entry');
  assert.ok(!existsSync(join(root, 'server', SAMPLE_FILE)), 'no sample is recorded');
});

test('AC-57.f: two runs over the same tree draw the same lines; the config value sets the size', () => {
  const root = mutateRepo({ [PLAIN]: body(2000) });
  const one = gateMutate(root, ['--pending', '--dry-run']);
  const two = gateMutate(root, ['--pending', '--dry-run']);
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.equal(linesOf(one.json.packages.server).length, 500);
  assert.deepEqual(two.json.packages, one.json.packages);
  const small = gateMutate(root, ['--pending', '--dry-run'], { config: { mutateSample: 200 } });
  assert.equal(linesOf(small.json.packages.server).length, 100);
  const env = gateMutate(root, ['--pending', '--dry-run'], { env: { GATE_MUTATE_SAMPLE: '400' } });
  assert.equal(linesOf(env.json.packages.server).length, 200, 'the variable lowers it');
});

// ------------------------------------------------------------------- AC-58

for (const [ex, total, dead, score, margin] of [
  ['a', 1000, 880, 88.0, 2.0],
  ['b', 100, 50, 50.0, 9.8],
  ['c', 400, 400, 100.0, 0.0],
]) {
  test(`AC-58.${ex}: ${dead} of ${total} sample mutants killed — score ${score.toFixed(1)}, margin ${margin.toFixed(1)}`, () => {
    assert.equal(sampleMargin(dead, total), margin);
    const root = mutateRepo({ [PLAIN]: body(2000) });
    const alive = Array.from({ length: total - dead }, (_, i) => mutantAt(i + 1, 'Survived', 'ArithmeticOperator', `s${i}`));
    const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report([...killed(dead), ...alive]) } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.json.sampling.length, 1);
    const s = res.json.sampling[0];
    assert.deepEqual(
      { pkg: s.pkg, population: s.population, sampled: s.sampled, mutants: s.mutants, killed: s.killed, score: s.score, margin: s.margin },
      { pkg: 'server', population: 2000, sampled: 500, mutants: total, killed: dead, score, margin }
    );
    assert.equal(s.estimated, (total - dead) * 4, 'survivors × population ÷ sample');
  });
}

test('AC-58.d: a sample with no mutant at all has no entry in `sampling`', () => {
  assert.equal(sampleMargin(0, 0), null);
  const root = mutateRepo({ [PLAIN]: body(2000) });
  const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report([]) } });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(res.json.sampling, []);
});

test('AC-58: without a draw the output has no sampling entry and nothing is recorded beside the report', () => {
  const root = mutateRepo({ [PLAIN]: body(300) });
  const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report([mutantAt(3, 'Survived')]) } });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(res.json.sampling, []);
  assert.equal(res.json.warnings.length, 1);
  assert.ok(!existsSync(join(root, 'server', SAMPLE_FILE)));
  assert.ok(!summarizeMutants({ exit: 0, json: res.json }).includes('sample '), 'FACTS carry no sample segment');
});

test('AC-58: the draw is recorded beside the report — tree, population, the drawn lines and the score; a later run without a draw removes it', () => {
  const root = mutateRepo({ [PLAIN]: body(2000) });
  const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report([...killed(8), mutantAt(3, 'Survived'), mutantAt(4, 'Survived')]) } });
  assert.equal(res.status, 0, res.stderr);
  const saved = JSON.parse(read(root, `server/${SAMPLE_FILE}`));
  assert.equal(saved.tree, res.json.tree, 'keyed by the window tree');
  assert.equal(saved.population, 2000);
  assert.equal(saved.sampled, 500);
  assert.equal(saved.lines.length, 500);
  assert.deepEqual([saved.mutants, saved.killed, saved.score, saved.margin], [10, 8, 80, 24.8]);
  rmSync(join(root, 'fake.log'), { force: true });
  write(root, PLAIN, body(20));
  const again = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report(killed(2)) } });
  assert.equal(again.status, 0, again.stderr);
  assert.ok(!existsSync(join(root, 'server', SAMPLE_FILE)), 'a stale sample never outlives its report');
});

test('AC-58: FACTS — `summarizeMutants` writes `sample <pkg>: <sampled>/<population> lines, <mutants> mutants, score <nota>% ±<margem>` after the warnings', () => {
  const json = {
    warnings: [{ path: PLAIN, line: 3, mutator: 'ArithmeticOperator', replacement: 'a - b' }],
    notMutated: [{ path: 'server/x.json', reason: 'non-code' }],
    sampling: [{ pkg: 'server', population: 2000, sampled: 500, mutants: 1000, killed: 880, score: 88, margin: 2, estimated: 4 }],
  };
  const line = summarizeMutants({ exit: 0, json });
  const seg = 'sample server: 500/2000 lines, 1000 mutants, score 88.0% ±2.0';
  assert.ok(line.includes(seg), line);
  assert.ok(line.indexOf('warning ') < line.indexOf(seg) && line.indexOf(seg) < line.indexOf('notMutated '), line);
  assert.equal(summarizeMutants({ exit: 0, json: { sampling: json.sampling } }), seg, 'a clean sampled run still says it was a sample');
});

// --- the page ---------------------------------------------------------------

const DOC = 'docs/fixes/2026-01-01-x.md';
const ITEM_DOC = `# Fix: x

## Especificações
- [x] **AC-1** — a amostra aparece na página · **Sem tabela:** texto de página · **Falha:** some

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
A amostra aparece na página.

## O que mudou
- a página mostra a estimativa

## Achados e próximos passos
- BULLETS

## Pré-mortem
- amostra pequena → margem larga

## Reversão
- **Sinal:** estimativa errada
- **Limiar:** uma ocorrência

## Não testado
- _(nenhum)_

## Decisões
- amostra por linha — Stryker não conta antes — nenhuma

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — mudança de pipeline
`;

// A finished-looking item whose server report holds survivors at `lines` of a
// file without a risk axis; `sample` / `target` are what gate-mutate records
// beside the report.
function pageItem({ lines, sample = null, bullets = 'nenhum achado; próximo passo: publicar' }) {
  const root = mutationRepo({ [PLAIN]: 'export {};\n' });
  temps.push(root);
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  write(root, PLAIN, body(40));
  write(root, 'tools/a.test.mjs', "test('AC-1: amostra', () => {});\n");
  write(root, DOC, ITEM_DOC.replace('- BULLETS', bullets.split('\n').map((b) => `- ${b}`).join('\n')));
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } }));
  const mutants = lines.map((l, i) => mutantAt(l, 'Survived', 'ArithmeticOperator', `s${i}`));
  write(root, 'server/reports/mutation/mutation.json', JSON.stringify({ files: { 'src/plain.ts': { mutants: [...killed(3), ...mutants] } } }));
  if (sample) write(root, `server/${SAMPLE_FILE}`, JSON.stringify({ tree: 't1', pkg: 'server', lines: [], ...sample }));
  const facts = collectFacts({ cwd: root });
  const html = renderPage(facts);
  const m = html.match(/<section[^>]*><h2>Achados e próximos passos<\/h2>[\s\S]*?<\/section>/);
  assert.ok(m, 'the page has the findings section');
  return { facts, html, achados: visibleText(m[0]), conditions: facts.decision.conditions };
}
const SAMPLE = { population: 2000, sampled: 500, mutants: 1000, killed: 880, score: 88, margin: 2 };
const at = (n) => `${PLAIN}:${n}`;

test('AC-58.e: 5 survivors in a sample of 500 of 2000 lines — the condition estimates ~20 and the findings list the 5 paths', () => {
  const p = pageItem({ lines: [1, 2, 3, 4, 5], sample: SAMPLE });
  assert.ok(
    p.conditions.includes(
      '5 mutante(s) vivo(s) na amostra fora de caminho de risco — estimativa de ~20 no total (amostra de 500 de 2000 linhas, nota 88.0% ±2.0) em server'
    ),
    JSON.stringify(p.conditions)
  );
  assert.ok(!p.conditions.some((c) => c.includes('(aviso) em server')), 'the plain count is replaced by the estimate');
  assert.ok(p.achados.includes(`Mutantes vivos (aviso): ${[1, 2, 3, 4, 5].map(at).join(', ')}`), p.achados);
  assert.ok(!p.achados.includes('(+'), p.achados);
});

test('AC-58.f: 8 survivors in the sample — ~32, and the line lists 5 paths and `(+3)`', () => {
  const p = pageItem({ lines: [1, 2, 3, 4, 5, 6, 7, 8], sample: SAMPLE });
  assert.ok(p.conditions.some((c) => c.startsWith('8 mutante(s) vivo(s) na amostra') && c.includes('estimativa de ~32 no total')), JSON.stringify(p.conditions));
  assert.ok(p.achados.includes(`Mutantes vivos (aviso): ${[1, 2, 3, 4, 5].map(at).join(', ')} (+3)`), p.achados);
  assert.ok(!p.achados.includes(at(6)), p.achados);
});

test('AC-58.g: 3 survivors with no draw — the AC-42 condition without an estimate, and the 3 paths highlighted', () => {
  const p = pageItem({ lines: [1, 2, 3] });
  assert.ok(p.conditions.includes('3 mutante(s) vivo(s) fora de caminho de risco (aviso) em server'), JSON.stringify(p.conditions));
  assert.ok(!p.conditions.some((c) => /estimativa|amostra/.test(c)), JSON.stringify(p.conditions));
  assert.ok(p.achados.includes(`Mutantes vivos (aviso): ${[1, 2, 3].map(at).join(', ')}`), p.achados);
});

test('AC-58.h: no survivor in the sample — no condition and no highlighted line', () => {
  const p = pageItem({ lines: [], sample: SAMPLE });
  assert.ok(!p.conditions.some((c) => /mutante/.test(c)), JSON.stringify(p.conditions));
  assert.ok(!p.html.includes('Mutantes vivos'), 'no line');
});

test('AC-58: the highlighted line comes right after the gate line, is never cut, and counts in the section limit', () => {
  const long = Array.from({ length: 12 }, (_, i) => `achado ${i} ${'texto longo do achado '.repeat(6).trim()}`).join('\n');
  const p = pageItem({ lines: [1, 2, 3, 4, 5, 6, 7, 8], sample: SAMPLE, bullets: long });
  const line = `Mutantes vivos (aviso): ${[1, 2, 3, 4, 5].map(at).join(', ')} (+3)`;
  const gate = gateLine(p.facts);
  assert.ok(p.achados.includes(`${gate} ${line} achado 0`), p.achados);
  assert.ok(p.achados.endsWith('…'), 'the agent bullets are what gets cut');
  assert.ok(Array.from(p.achados).length <= ACHADOS_TEXT_MAX, `the section stays within ${ACHADOS_TEXT_MAX}: ${Array.from(p.achados).length}`);
  const short = pageItem({ lines: [1], sample: SAMPLE, bullets: long });
  assert.ok(Array.from(short.achados).length <= ACHADOS_TEXT_MAX);
  assert.ok(short.achados.includes(`Mutantes vivos (aviso): ${at(1)} achado 0`), short.achados);
});

test('AC-58: a survivor in a risk-axis file, a justified one and an arid one are not in the highlighted line', () => {
  const root = mutationRepo({ [PLAIN]: 'export {};\n', [RISK]: '// contaId\n' });
  temps.push(root);
  write(root, PLAIN, 'export const a = 1;\nexport const b = 2;\nconsole.log(a + b);\nexport const c = 3;\n');
  write(root, RISK, '// contaId\nexport const r = 1;\n');
  write(root, 'tools/a.test.mjs', "test('AC-1: amostra', () => {});\n");
  write(root, DOC, ITEM_DOC.replace('- BULLETS', '- nenhum').replace('## Mutantes equivalentes\n- _(nenhum)_', `## Mutantes equivalentes\n- \`${at(2)}\` — equivalente: constante não lida`));
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } }));
  const arid = { ...mutantAt(3, 'Survived'), location: { start: { line: 3, column: 13 }, end: { line: 3, column: 18 } } };
  write(
    root,
    'server/reports/mutation/mutation.json',
    JSON.stringify({ files: { 'src/plain.ts': { mutants: [mutantAt(1, 'Survived'), mutantAt(2, 'Survived'), arid, mutantAt(4, 'Survived')] }, 'src/risk.ts': { mutants: [mutantAt(2, 'Survived')] } } })
  );
  const text = visibleText(renderPage(collectFacts({ cwd: root })));
  assert.ok(text.includes(`Mutantes vivos (aviso): ${at(1)}, ${at(4)}`), text);
  assert.ok(!text.includes(`${at(2)},`) && !text.includes(at(3)) && !text.includes(`${RISK}:2`), text);
});

test('AC-58: end to end — the sample gate-mutate records is what the page estimates from', () => {
  const root = mutateRepo({ [PLAIN]: body(2000) });
  const alive = [mutantAt(3, 'Survived'), mutantAt(9, 'Survived')];
  const res = gateMutate(root, ['--pending'], { env: { FAKE_REPORTS: report([...killed(8), ...alive]) } });
  assert.equal(res.status, 0, res.stderr);
  const conditions = collectFacts({ cwd: root }).decision.conditions;
  assert.ok(
    conditions.includes('2 mutante(s) vivo(s) na amostra fora de caminho de risco — estimativa de ~8 no total (amostra de 500 de 2000 linhas, nota 80.0% ±24.8) em server'),
    JSON.stringify(conditions)
  );
});

// ------------------------------------------------ AC-52.b (round 1 addendum)

test('AC-52.b: `slots` lowered in the config file while a step waits — the waiter obeys the new value at its next admission check', async () => {
  const dir = queueDir({ slots: 2 });
  const root = gitRepo('cfg-live-slots');
  const ctl = tmp('heavy-live-ctl-');
  const env = (n) => ({ HEAVY_SLOT_DIR: dir, OWNER_HOLD: join(ctl, `release-${n}`) });
  const a = spawnOwner('a', { cwd: root, env: env('a') });
  const b = spawnOwner('b', { cwd: root, env: env('b') });
  await waitFor(() => a.ev('start') && b.ev('start'), { owners: [a, b], what: 'two slots: a and b run' });
  const c = spawnOwner('c', { cwd: root, env: env('c') });
  await waitFor(() => entriesOf(dir).find((e) => e.pid === c.pid)?.state === 'waiting', { owners: [a, b, c], what: 'c waits' });
  await sleep(200);
  writeConfig(dir, { slots: 1 });
  writeFileSync(join(ctl, 'release-a'), '');
  await a.exited;
  await sleep(600);
  assert.equal(c.ev('start'), undefined, 'one slot now, and b still runs: c keeps waiting');
  assert.equal(entriesOf(dir).find((e) => e.pid === c.pid)?.state, 'waiting');
  writeFileSync(join(ctl, 'release-b'), '');
  await waitFor(() => c.ev('start'), { owners: [c], what: 'c starts once b is done' });
  writeFileSync(join(ctl, 'release-c'), '');
  await Promise.all([b.exited, c.exited]);
});

test('AC-52.b: `slots` raised in the config file while a step waits — the waiter is admitted without restarting', async () => {
  const dir = queueDir({ slots: 1 });
  const root = gitRepo('cfg-live-raise');
  const ctl = tmp('heavy-live-ctl-');
  const env = (n) => ({ HEAVY_SLOT_DIR: dir, OWNER_HOLD: join(ctl, `release-${n}`) });
  const a = spawnOwner('a', { cwd: root, env: env('a') });
  await waitFor(() => a.ev('start'), { owners: [a], what: 'a runs' });
  const b = spawnOwner('b', { cwd: root, env: env('b') });
  await waitFor(() => entriesOf(dir).find((e) => e.pid === b.pid)?.state === 'waiting', { owners: [a, b], what: 'b waits' });
  await sleep(300);
  assert.equal(b.ev('start'), undefined, 'fixture: one slot, b waits');
  writeConfig(dir, { slots: 2 });
  await waitFor(() => b.ev('start'), { owners: [a, b], what: 'b starts beside a' });
  for (const n of ['a', 'b']) writeFileSync(join(ctl, `release-${n}`), '');
  await Promise.all([a.exited, b.exited]);
});

// ------------------------------- the mechanic's source-text check (addendum)

test('addendum: the mechanic\'s "test reads src/ as text" check does not look at .claude/hooks/*.test.mjs', () => {
  const text = "  assert.equal(readFileSync(join(root, 'server/src/a.ts'), 'utf8'), 'export const a = 2;');";
  assert.deepEqual(sourceTextHits([{ file: '.claude/hooks/gate-mutate.test.mjs', line: 374, text }]), []);
  const stillCaught = sourceTextHits([
    { file: 'server/src/a.spec.ts', line: 3, text },
    { file: 'tools/.claude/hooks/x.test.mjs', line: 4, text },
    { file: '.claude/hooks/nested/x.test.mjs', line: 5, text },
  ]);
  assert.deepEqual(stillCaught.map((h) => h.file), ['server/src/a.spec.ts', 'tools/.claude/hooks/x.test.mjs', '.claude/hooks/nested/x.test.mjs']);
});
