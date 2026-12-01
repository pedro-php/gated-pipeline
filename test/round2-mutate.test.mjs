// Feature pipeline-exemplos-autonomia — the "Adendo da rodada 2" rows of parts
// M and N (mutant sampling): AC-56.h, AC-57.h, AC-58.i, AC-59.k, AC-59.l, and
// no `target` segment in the mechanic's FACTS.
//
// Feature pipeline-essencial AC-1 (row g) removed the targeted hunt: no
// `gate-mutate --target`, no prediction parsing, no hunt record on the page.
// The hunt rows of AC-59.j, AC-59.l, AC-60.d and the hunt-ordering paragraph
// are superseded; the rules that outlive the hunt (one live gate-mutate run per
// worktree, `leftOut`, no `target` FACTS segment) stay pinned on plain runs.
//
// Every child runs with a throwaway queue directory, passed through its
// environment — never this machine's config.json.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/round2-mutate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutationRepo, strykerEnv, strykerCalls, walkTo, write, read, mutantAt } from './test-kit.mjs';
import { scrubEnv, childEnv, killAll, tmp, join, existsSync, readFileSync, writeFileSync, mkdirSync, writeConfig, runCli, sleep } from './heavy-kit.mjs';
import { samplePlan, SAMPLE_FILE } from './gate-mutate.mjs';
import { summarizeMutants } from './gate-mechanic.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage, visibleText } from './summary-page.mjs';
import { protocolText } from './protocol-slices.mjs';

scrubEnv();
delete process.env.GATE_MUTATE_SAMPLE;
const temps = [];
after(async () => {
  await killAll();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAIN = 'server/src/plain.ts';
const RISK = 'server/src/risk.ts';
const BACKUP = 'server/.stryker-tmp/gate-backup.json';
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
const text = (file) => readFileSync(file, 'utf8');

// The queue directory variable, named here once (a child's environment only).
const SLOT_DIR = ['HEAVY', 'SLOT', 'DIR'].join('_');
const queueEnv = (dir) => ({ [SLOT_DIR]: dir, GATE_MUTATE_SAMPLE: undefined });

// ------------------------------------------------------------------ AC-56.h

function sampleConfig(file, env = {}) {
  const dir = tmp('heavy-r2-');
  if (file !== undefined) writeConfig(dir, file);
  const r = runCli(['config'], { env: { ...queueEnv(dir), ...env } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  return { value: out.mutateSample, origin: out.origins?.mutateSample, invalid: JSON.stringify(out.invalid) };
}

test('AC-56.h: mutateSample 1 in the file is invalid — 1000, origin `default`, `invalid` cites mutateSample and the range 0 or 2–20000', () => {
  const c = sampleConfig({ mutateSample: 1 });
  assert.equal(c.value, 1000);
  assert.equal(c.origin, 'default');
  assert.ok(c.invalid.includes('mutateSample'), c.invalid);
  assert.ok(c.invalid.includes('0 or 2–20000'), c.invalid);
});

test('AC-56.h: GATE_MUTATE_SAMPLE=1 is invalid — the value stays, `invalid` cites the variable', () => {
  const c = sampleConfig(undefined, { GATE_MUTATE_SAMPLE: '1' });
  assert.equal(c.value, 1000);
  assert.equal(c.origin, 'default');
  assert.ok(c.invalid.includes('GATE_MUTATE_SAMPLE=1'), c.invalid);
  const overFile = sampleConfig({ mutateSample: 2400 }, { GATE_MUTATE_SAMPLE: '1' });
  assert.equal(overFile.value, 2400);
  assert.equal(overFile.origin, 'file');
});

test('AC-56.h: mutateSample 2 is the smallest sample — valid in the file, by the variable and in `config-question`; 1 is refused there', () => {
  assert.deepEqual([sampleConfig({ mutateSample: 2 }).value, sampleConfig({ mutateSample: 2 }).origin], [2, 'file']);
  assert.deepEqual([sampleConfig(undefined, { GATE_MUTATE_SAMPLE: '2' }).value, sampleConfig(undefined, { GATE_MUTATE_SAMPLE: '2' }).origin], [2, 'env']);
  const dir = tmp('heavy-r2-');
  const ask = (v) => runCli(['config-question', 'mutateSample', v], { env: queueEnv(dir) });
  assert.equal(ask('2').status, 0);
  assert.equal(ask('0').status, 0);
  const one = ask('1');
  assert.equal(one.status, 1, 'mutateSample 1 is refused');
  assert.equal(one.stdout, '');
  assert.match(one.stderr, /0 or 2–20000/);
});

// ------------------------------------------------------------------ AC-57.h

test('AC-57.h: a draw never yields zero lines — a size that rounds down to nothing still hands Stryker a line', () => {
  for (const mutateSample of [1, 2, 3]) {
    const p = samplePlan(['src/a.ts:1-40', 'src/b.ts:5-9'], { mutateSample, seed: 'tree:server', hasAxis: () => false });
    assert.notDeepEqual(p.ranges, [], `mutateSample ${mutateSample}: the mutate list is never empty`);
    assert.ok(p.sampling === null || p.sampling.sampled >= 1, `mutateSample ${mutateSample}: ${JSON.stringify(p.sampling)}`);
    assert.ok(p.sampling === null || p.sampling.lines.length === p.sampling.sampled);
  }
});

// --------------------------------------------- fixtures: gate-mutate, the page

// The fake Stryker: logs its argv; with FAKE_HOLD it instruments the target,
// says it started and keeps the run alive until the hold file is removed;
// writes the report FAKE_REPORTS_FILE holds for its package; exits FAKE_EXIT.
const FAKE = [
  "import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');",
  "const reports = process.env.FAKE_REPORTS_FILE ? JSON.parse(readFileSync(process.env.FAKE_REPORTS_FILE, 'utf8')) : {};",
  "const pkg = process.cwd().split('/').pop();",
  'const hold = process.env.FAKE_HOLD;',
  'if (hold && existsSync(hold)) {',
  "  const orig = readFileSync('src/plain.ts', 'utf8');",
  "  writeFileSync('src/plain.ts', orig + '// stryMutAct_0\\n');",
  "  writeFileSync(hold + '.started', 'x');",
  '  const end = Date.now() + 20000;',
  '  while (existsSync(hold) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);',
  "  writeFileSync('src/plain.ts', orig);",
  '}',
  'if (reports[pkg]) {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  '}',
  'process.exit(Number(process.env.FAKE_EXIT || 0));',
  '',
].join('\n');

function mutateRepo(plainLines = 2000) {
  const root = mutationRepo({
    [PLAIN]: 'export {};\n',
    [RISK]: '// contaId: scoped by conta\n',
    'server/src/plain.spec.ts': "it('plain', () => {});\n",
    'server/src/risk.spec.ts': "it('risk', () => {});\n",
  });
  temps.push(root);
  write(root, 'fake-stryker.mjs', FAKE);
  walkTo(root, 'implementation');
  write(root, PLAIN, body(plainLines));
  write(root, RISK, '// contaId: scoped by conta\n' + body(20));
  return root;
}

const report = (mutants) => ({ server: { files: { 'src/plain.ts': { mutants } } } });
const killedAt = (lines) => lines.map((l) => mutantAt(l, 'Killed', 'ArithmeticOperator', `k${l}`));

function mutateEnv(root, reports, env = {}) {
  const file = join(tmp('fake-reports-'), 'reports.json');
  writeFileSync(file, JSON.stringify(reports));
  return childEnv({ ...queueEnv(tmp('heavy-r2-')), CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root), FAKE_REPORTS_FILE: file, ...env });
}
const CLI = (root) => join(root, '.claude', 'hooks', 'gate-mutate.mjs');

function gateMutate(root, args, { reports = report([]), env = {} } = {}) {
  const r = spawnSync(process.execPath, [CLI(root), ...args], { cwd: root, encoding: 'utf8', env: mutateEnv(root, reports, env) });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// A sampled run: 500 of the 2000 plain lines are drawn.
function sampledRun(root) {
  const res = gateMutate(root, ['--pending'], { reports: report([...killedAt([1, 2, 3]), mutantAt(4, 'Survived')]) });
  assert.equal(res.status, 0, `fixture: the sampled run: ${res.stdout}${res.stderr}`);
  const saved = JSON.parse(read(root, `server/${SAMPLE_FILE}`));
  const inDraw = new Set(saved.lines.map((l) => Number(l.slice(l.lastIndexOf(':') + 1))));
  const left = Array.from({ length: saved.population }, (_, i) => i + 1).filter((n) => !inDraw.has(n));
  rmSync(join(root, 'fake.log'), { force: true });
  return { saved, left };
}

const DOC = 'docs/fixes/2026-01-01-x.md';
const ITEM_DOC = `# Fix: x

## Especificações
- [x] **AC-1** — o aviso aparece na página · **Sem tabela:** texto de página · **Falha:** some

## Validação
- Escopo: specific · **Nível do gate: reduced** — só hook
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|

## Mutantes equivalentes
- _(nenhum)_

## Em resumo
O aviso aparece na página.

## O que mudou
- a página mostra os mutantes vivos

## Achados e próximos passos
- nenhum achado; próximo passo: publicar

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
const SAMPLE = { tree: 't1', pkg: 'server', population: 2000, sampled: 500, lines: [], mutants: 1000, killed: 880, score: 88, margin: 2 };
const at = (n) => `${PLAIN}:${n}`;

// Where the removed hunt used to write its record, in a package.
const OLD_HUNT_FILE = 'reports/mutation/gate-target.json';

// A finished-looking item whose sampled report holds one survivor per entry of
// `lines`; `target` is the raw content of a leftover hunt record, when given.
function pageItem({ lines, target }) {
  const root = mutationRepo({ [PLAIN]: 'export {};\n' });
  temps.push(root);
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  write(root, PLAIN, body(80));
  write(root, 'tools/a.test.mjs', "test('AC-1: aviso', () => {});\n");
  write(root, DOC, ITEM_DOC);
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc: DOC } }));
  const mutants = lines.map((l, i) => mutantAt(l, 'Survived', 'ArithmeticOperator', `s${i}`));
  write(root, 'server/reports/mutation/mutation.json', JSON.stringify({ files: { 'src/plain.ts': { mutants } } }));
  write(root, `server/${SAMPLE_FILE}`, JSON.stringify(SAMPLE));
  if (target !== undefined) write(root, `server/${OLD_HUNT_FILE}`, typeof target === 'string' ? target : JSON.stringify(target));
  const facts = collectFacts({ cwd: root });
  return { facts, condition: facts.decision.conditions.find((c) => c.includes('mutante(s) vivo(s)')), text: visibleText(renderPage(facts)) };
}

// ------------------------------------------------------------------ AC-58.i

test('AC-58.i: 8 live mutants on 6 lines — the highlighted line shows 5 and `(+3)`: `(+K)` counts mutants', () => {
  const p = pageItem({ lines: [1, 1, 2, 2, 3, 4, 5, 6] });
  assert.ok(p.condition.startsWith('8 mutante(s) vivo(s) na amostra'), p.condition);
  assert.ok(p.text.includes(`Mutantes vivos (aviso): ${[1, 2, 3, 4, 5].map(at).join(', ')} (+3)`), p.text);
});

// pipeline-essencial AC-1.g: the page no longer records a hunt — a hunt record
// left in the package (well-formed or not) adds nothing: `(+K)` counts only the
// sampled report's mutants, no `busca dirigida` text, no gap in `missing`.
for (const [what, target] of [
  ['well-formed', { tree: 't1', pkg: 'server', predicted: 9, accepted: [], mutants: 9, killed: 6, survivors: [{ path: PLAIN, line: 11, column: 1, status: 'Survived', mutator: 'ArithmeticOperator', replacement: 'a - b' }] }],
  ['wrong shape', { tree: 't1', pkg: 'server', predicted: 40, accepted: 7, mutants: 9, killed: 9, survivors: 'none' }],
]) {
  test(`AC-58.i (pipeline-essencial AC-1.g): a leftover hunt record (${what}) changes nothing on the page — \`(+K)\` counts the sampled mutants only`, () => {
    const lines = [1, 2, 3, 4, 5, 6];
    const plain = pageItem({ lines });
    const p = pageItem({ lines, target });
    assert.ok(p.text.includes(`${at(5)} (+1)`), p.text);
    assert.equal(p.condition, plain.condition);
    assert.ok(!p.condition.includes('busca dirigida'), p.condition);
    assert.ok(!p.text.includes('busca dirigida'), p.text);
    assert.deepEqual(p.facts.missing, plain.facts.missing);
    assert.equal(p.facts.integrity?.mutation?.server?.target, undefined);
  });
}

// ------------------------------------------------------------------ AC-59.k

const waitFile = async (file, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (existsSync(file)) return true;
    await sleep(40);
  }
  return false;
};

test('AC-59.k: another gate-mutate starting in the worktree while a run is alive refuses with `a gate-mutate run is live` and restores nothing', async () => {
  const root = mutateRepo();
  sampledRun(root);
  const hold = join(tmp('hold-'), 'hold');
  writeFileSync(hold, 'x');
  const child = spawn(process.execPath, [CLI(root), '--pending'], {
    cwd: root,
    env: mutateEnv(root, report(killedAt([1])), { FAKE_HOLD: hold }),
  });
  let liveOut = '';
  child.stdout.on('data', (d) => (liveOut += d));
  child.stderr.resume();
  const closed = new Promise((res) => child.on('close', res));
  try {
    assert.ok(await waitFile(`${hold}.started`, 30000), 'fixture: the live run reached Stryker');
    const underStryker = read(root, PLAIN);
    assert.ok(underStryker.includes('stryMutAct_'), 'fixture: the source is instrumented while the live run runs');
    // The draw on disk as the live run left it before Stryker.
    const sampleBefore = read(root, `server/${SAMPLE_FILE}`);
    const second = gateMutate(root, ['--pending'], { reports: report(killedAt([1])) });
    assert.equal(second.status, 2, second.stdout + second.stderr);
    assert.match(JSON.stringify(second.json.errors), /a gate-mutate run is live/);
    assert.ok(!/died mid-Stryker/.test(JSON.stringify(second.json.errors)), 'it is not taken for a dead run');
    assert.equal(read(root, PLAIN), underStryker, 'the file under Stryker is not rewritten');
    assert.ok(existsSync(join(root, BACKUP)), 'the live run keeps its backup');
    assert.equal(read(root, `server/${SAMPLE_FILE}`), sampleBefore, 'the draw on disk is left alone by the refused run');
    assert.deepEqual(strykerCalls(root).length, 1, 'the second run never reaches Stryker');
    const again = gateMutate(root, ['--pending'], { reports: report(killedAt([1])) });
    assert.equal(again.status, 2, 'a third run is refused the same way');
    assert.match(JSON.stringify(again.json.errors), /a gate-mutate run is live/);
  } finally {
    rmSync(hold, { force: true });
  }
  assert.equal(await closed, 0, `the live run finishes untouched: ${liveOut}`);
  assert.deepEqual(JSON.parse(liveOut).errors, [], 'the live run reports no error');
  assert.equal(read(root, PLAIN), body(2000), 'the source is back as it was');
  const after = gateMutate(root, ['--pending'], { reports: report(killedAt([1])) });
  assert.equal(after.status, 0, `once the live run is over a run goes through: ${after.stdout}${after.stderr}`);
});

test('AC-59.k: a backup whose owner is gone is still a dead run — restored, exit 2', () => {
  const root = mutateRepo(20);
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  write(root, PLAIN, body(20) + '// stryMutAct_0\n');
  write(root, BACKUP, JSON.stringify({ 'src/plain.ts': body(20) }));
  write(root, 'server/.stryker-tmp/gate-run.json', JSON.stringify({ pid: Number(dead.stdout), pidStart: 1 }));
  const res = gateMutate(root, ['--pending'], { reports: report(killedAt([1])) });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(JSON.stringify(res.json.errors), /died mid-Stryker — restored server\/src\/plain\.ts/);
  assert.equal(read(root, PLAIN), body(20));
  assert.ok(!existsSync(join(root, 'server/.stryker-tmp/gate-run.json')), 'the dead mark is removed');
});

test('AC-59.k: a finished run leaves no liveness mark behind', () => {
  const root = mutateRepo();
  sampledRun(root);
  assert.ok(!existsSync(join(root, 'server/.stryker-tmp/gate-run.json')), 'after the round run');
  assert.equal(gateMutate(root, ['--pending'], { reports: report(killedAt([1])) }).status, 0);
  assert.ok(!existsSync(join(root, 'server/.stryker-tmp/gate-run.json')), 'after a second run');
});

// ------------------------------------------------------------------ AC-59.l

test('AC-59.l: after a draw gate-sample.json also holds the lines left out (`leftOut`), as repo-relative paths', () => {
  const root = mutateRepo();
  const { saved } = sampledRun(root);
  assert.ok(Array.isArray(saved.leftOut), 'leftOut is recorded');
  assert.equal(saved.leftOut.length, saved.population - saved.sampled);
  assert.ok(saved.leftOut.every((l) => /^server\/src\/plain\.ts:\d+$/.test(l)), saved.leftOut.slice(0, 3).join(' '));
  const drawn = new Set(saved.lines.map((l) => `server/${l}`));
  assert.ok(saved.leftOut.every((l) => !drawn.has(l)), 'no drawn line is left out');
  assert.equal(new Set([...drawn, ...saved.leftOut]).size, saved.population, 'drawn + left out = the population');
  assert.ok(!saved.leftOut.some((l) => l.startsWith(RISK)), 'a risk-axis line is never in the population');
});

// ------------------------------------------------------------------ AC-60.d
// With the hunt record gone from the page (pipeline-essencial AC-1.g), the
// sampled condition carries only the sample's estimate, never hunt text.

test('AC-60.d (pipeline-essencial AC-1.g): the sampled condition ends at the package — no hunt text', () => {
  const p = pageItem({ lines: [1, 2, 3, 4, 5] });
  assert.ok(p.condition.endsWith('em server'), p.condition);
  assert.ok(p.condition.includes('estimativa de ~20 no total'), p.condition);
});

// --------------------------------------- text changes after the Adendo table

// The gate's rule text lives in the protocol slices (token-diet AC-9).
const gateText = () => protocolText(REPO);

test('Adendo 2: the mechanic\'s FACTS never carry a `target <pkg>: …` segment — the hunt runs after them', () => {
  const json = { target: { predicted: 40, packages: [{ pkg: 'server', predicted: 40, accepted: 38, mutants: 90, killed: 83, survived: 7 }] }, errors: [] };
  assert.equal(summarizeMutants({ exit: 0, json }), 'clean');
  const gate = gateText();
  assert.doesNotMatch(gate, /target <pkg>:/);
  assert.doesNotMatch(text(join(REPO, '.claude', 'hooks', 'gate-mechanic.mjs')), /target <pkg>:/);
});

test('Adendo 2 (pipeline-essencial AC-1.g): the targeted hunt is gone — the gate text never orders `--target`, and gate-mutate.mjs has no `--target` flag', () => {
  assert.doesNotMatch(gateText(), /--target/);
  assert.doesNotMatch(text(join(REPO, '.claude', 'hooks', 'gate-mutate.mjs')), /--target/);
});
