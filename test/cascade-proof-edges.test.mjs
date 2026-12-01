// Item cascata-seguimento — AC-12 (a test file that does not load is proof wrong-reason),
// AC-13 (a QueueExit of go-run does not take `cascade refute` down), AC-17 (rows a–c superseded
// by pipeline-essencial AC-1.g: the directed hunt is gone, a mutant refute goes to Opus).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-proof-edges.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { scrubEnv } from './heavy-kit.mjs';
import { mutationRepo, strykerEnv, strykerCalls, wf, write, read, walkTo, openRound, mutantAt } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
scrubEnv();
const STATE = '.claude/state/current.json';
const TITLE = 'edge title';
const FAILING = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 2);\n});\n`;
const PASSING = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 1);\n});\n`;
const BROKEN = `import './does-not-exist.mjs';\nimport { test } from 'node:test';\ntest('${TITLE}', () => {});\n`;
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const unticked = (cell) => cell.replaceAll('`', '');
const reportOf = (file, line, status) => ({ FAKE_REPORTS: JSON.stringify({ server: { files: { [`src/${file}`]: { mutants: [mutantAt(line, status)] } } } }) });

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));

function item(src) {
  const root = mutationRepo({
    [`server/src/${src}`]: 'export {};\n',
    'server/package.json': '{}\n',
    [`server/src/${src.replace(/\.ts$/, '.spec.ts')}`]: "it('p', () => {});\n",
  });
  temps.push(root);
  walkTo(root, 'validation', 'feature');
  write(root, `server/src/${src}`, body(20));
  const r = openRound((args) => wf(root, args, strykerEnv(root, reportOf(src, 1, 'Killed'))));
  assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
  return root;
}

// ------------------------------------------------------------------ AC-12
for (const row of specRows('cascata-seguimento', 'AC-12')) {
  test(`AC-12.${row.ex}: ${row['`--test`']} mutant ${row['`--mutant`']} -> ${row['esperado']}`, () => {
    const root = item('alvo.ts');
    const broken = row['`--test`'].includes('quebrado');
    const file = broken ? '.claude/hooks/quebrado.test.mjs' : '.claude/hooks/ok.test.mjs';
    const named = row.ex === 'd' ? 'a title nobody wrote' : TITLE;
    write(root, file, broken ? BROKEN : row.ex === 'c' ? FAILING : PASSING);
    const withMutant = row['`--mutant`'] !== 'sem';
    const mutant = withMutant ? unticked(row['`--mutant`']) : null;
    const args = ['cascade', 'refute', 'R1', unticked(row.resposta), '--test', file, '--name', named, ...(mutant ? ['--mutant', mutant] : [])];
    const before = strykerCalls(root).length;
    const r = wf(root, args, strykerEnv(root, reportOf('alvo.ts', 3, 'Killed')));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const want = JSON.parse(unticked(row['esperado']));
    assert.deepEqual(r.json, want);
    assert.equal(stateOf(root).cascade.refute['1/R1'], want.route);
    if (broken) {
      assert.equal(strykerCalls(root).length, before, 'gate-mutate does not run for a file that does not load');
      assert.ok(!('notes' in r.json), 'no notes');
    }
  });
}

// ------------------------------------------------------------------ AC-13
const NDJSON = (pkg) =>
  [
    { Action: 'run', Package: pkg, Test: 'TestSoma' },
    { Action: 'output', Package: pkg, Test: 'TestSoma', Output: 'x_test.go:12: got 1, want 2\n' },
    { Action: 'fail', Package: pkg, Test: 'TestSoma' },
    { Action: 'fail', Package: pkg },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n');
const GO_FILE = 'gateway-go/pkg/a/x_test.go';
const GO_RUN_STUB = [
  `if (process.env.GO_STUB_JSON) process.stdout.write(process.env.GO_STUB_JSON + '\\n');`,
  `if (process.env.GO_STUB_EXIT === '75' || process.env.GO_STUB_EXIT === '76') process.stderr.write('heavy: stub queue line\\n');`,
  'process.exit(Number(process.env.GO_STUB_EXIT));',
  '',
].join('\n');

for (const row of specRows('cascata-seguimento', 'AC-13')) {
  test(`AC-13.${row.ex}: go-run exit ${row['exit do `go-run.mjs`']} -> ${row['esperado: saída']}`, () => {
    const root = item('plain.ts');
    mkdirSync(join(root, 'gateway-go', 'pkg', 'a'), { recursive: true });
    writeFileSync(join(root, 'gateway-go', 'pkg', 'a', 'x.go'), 'package a\n');
    writeFileSync(join(root, GO_FILE), 'package a\n\n// AC-1\nfunc TestSoma(t *testing.T) {\n}\n');
    writeFileSync(join(root, '.claude', 'hooks', 'go-run.mjs'), GO_RUN_STUB);
    const exit = row['exit do `go-run.mjs`'].split(',')[0].trim();
    const env = { ...strykerEnv(root), GO_STUB_EXIT: exit };
    if (exit === '1') env.GO_STUB_JSON = NDJSON('example.com/mod/pkg/a');
    const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', GO_FILE, '--name', 'TestSoma'], env);
    assert.equal(r.status, Number(row['esperado: exit']), r.stderr + r.stdout);
    assert.equal(r.stdout.trim(), unticked(row['esperado: saída']));
    const route = JSON.parse(unticked(row['esperado: saída'])).route;
    assert.equal(stateOf(root).cascade?.refute?.['1/R1'], route, row['esperado: state.cascade']);
    if (exit === '75' || exit === '76') assert.match(r.stderr, /^heavy:/m, 'the heavy: lines of the exception reach stderr');
  });
}

// ------------------------------------------------------------------ AC-17
// A fake `npx` so a Jest spec of the mutated package "runs" without Jest: it writes the --json
// report with one passing test named TITLE.
function fakeNpx(root) {
  const bin = join(root, 'fake-bin');
  mkdirSync(bin, { recursive: true });
  const p = join(bin, 'npx');
  writeFileSync(
    p,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const o = process.argv.find((a) => a.startsWith('--outputFile='));",
      'if (!o) process.exit(1);',
      `fs.writeFileSync(o.slice('--outputFile='.length), JSON.stringify({ testResults: [{ name: process.cwd() + '/src/a.spec.ts', status: 'passed', assertionResults: [{ title: '${TITLE}', fullName: '${TITLE}', ancestorTitles: [], status: 'passed', failureMessages: [] }] }] }));`,
      '',
    ].join('\n'),
  );
  chmodSync(p, 0o755);
  return bin;
}

// Rows of cascata-seguimento AC-17 superseded by pipeline-essencial AC-1.g: the directed hunt
// (`gate-mutate --target … --exact --with-test`) is removed, so a mutant refute has no
// mutant-only proof and no hunt notes any more.
const SUPERSEDED_AC17 = new Set([
  'a', // pipeline-essencial AC-1.g — no hunt, so no `--with-test` note
  'b', // pipeline-essencial AC-1.g — no hunt, so no `--with-test` note
  'c', // pipeline-essencial AC-1.g — no mutant-only proof, so no Sonnet route
]);
const ac17 = specRows('cascata-seguimento', 'AC-17');
const runAc17 = (row) => {
  const root = item('a.ts');
  const testFile = unticked(row['`--test`']).split(' ')[0];
  if (testFile.endsWith('.mjs')) write(root, 'scripts/z.test.mjs', PASSING);
  const withMutant = row['`--mutant`'] !== 'sem';
  const args = ['cascade', 'refute', 'R1', unticked(row.resposta), '--test', testFile, '--name', TITLE, ...(withMutant ? ['--mutant', unticked(row['`--mutant`'])] : [])];
  const env = strykerEnv(root, { ...reportOf('a.ts', 3, 'Killed'), PATH: `${fakeNpx(root)}:${process.env.PATH}` });
  const before = strykerCalls(root).length;
  const r = wf(root, args, env);
  return { root, r, before };
};

for (const row of ac17.filter((x) => !SUPERSEDED_AC17.has(x.ex))) {
  test(`AC-17.${row.ex}: ${row['`--test`']} mutant ${row['`--mutant`']} -> ${row['esperado: saída']}`, () => {
    const { r } = runAc17(row);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(r.stdout.trim(), unticked(row['esperado: saída']));
  });
}

// pipeline-essencial AC-1.g: with the directed hunt gone, a refute with --mutant whose named test
// passes has no proof — it goes to Opus, starts no Stryker run and carries no hunt notes.
for (const row of ac17.filter((x) => SUPERSEDED_AC17.has(x.ex))) {
  test(`pipeline-essencial AC-1.g: cascata-seguimento AC-17.${row.ex} inputs (${row['`--test`']}, mutant ${row['`--mutant`']}) -> opus, no proof, no hunt`, () => {
    const { root, r, before } = runAc17(row);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(r.stdout.trim(), '{"route":"opus","proof":"none"}');
    assert.equal(stateOf(root).cascade.refute['1/R1'], 'opus');
    assert.equal(strykerCalls(root).length, before, 'no directed mutant hunt runs');
  });
}

// ------------------------------------------------------------------ AC-7
// The gate's hooks step runs its tests with NODE_OPTIONS=--test-reporter=tap
// (AC-7). A measure inside such a run inherits it, and a nested
// `node --test --test-reporter=tap` with the reporter in NODE_OPTIONS too
// crashes before any test runs. The measure is the same as without it.
test('cascata-seguimento AC-7: with NODE_OPTIONS=--test-reporter=tap inherited, a named failing test still measures red', () => {
  const root = item('alvo.ts');
  const file = '.claude/hooks/ok.test.mjs';
  write(root, file, FAILING);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', file, '--name', TITLE], { ...strykerEnv(root), NODE_OPTIONS: '--test-reporter=tap' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'sonnet', proof: 'red' });
  assert.equal(stateOf(root).cascade.refute['1/R1'], 'sonnet');
});

// Jest and Vitest report a spec that does not load under its absolute name.
test('cascata-seguimento AC-12: a Jest spec that fails to load, reported under its absolute name, is wrong-reason', () => {
  const root = item('a.ts');
  const bin = join(root, 'fake-bin-load');
  mkdirSync(bin, { recursive: true });
  const p = join(bin, 'npx');
  writeFileSync(
    p,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const o = process.argv.find((a) => a.startsWith('--outputFile='));",
      'if (!o) process.exit(1);',
      "fs.writeFileSync(o.slice('--outputFile='.length), JSON.stringify({ testResults: [{ name: process.env.FAKE_ABS, status: 'failed', message: 'Test suite failed to run', assertionResults: [] }] }));",
      '',
    ].join('\n'),
  );
  chmodSync(p, 0o755);
  const env = strykerEnv(root, { PATH: `${bin}:${process.env.PATH}`, FAKE_ABS: join(root, 'server', 'src', 'a.spec.ts') });
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', 'server/src/a.spec.ts', '--name', TITLE], env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'opus', proof: 'wrong-reason' });
  assert.equal(stateOf(root).cascade.refute['1/R1'], 'opus');
});

// A queued measure (go-run exit 75) measures nothing: with --mutant no mutant hunt starts.
test('cascata-seguimento AC-13: a queued measure with --mutant starts no mutant hunt', () => {
  const root = item('plain.ts');
  mkdirSync(join(root, 'gateway-go', 'pkg', 'a'), { recursive: true });
  writeFileSync(join(root, 'gateway-go', 'pkg', 'a', 'x.go'), 'package a\n');
  writeFileSync(join(root, GO_FILE), 'package a\n\n// AC-1\nfunc TestSoma(t *testing.T) {\n}\n');
  writeFileSync(join(root, '.claude', 'hooks', 'go-run.mjs'), GO_RUN_STUB);
  const before = strykerCalls(root).length;
  const env = { ...strykerEnv(root, reportOf('plain.ts', 3, 'Killed')), GO_STUB_EXIT: '75' };
  const r = wf(root, ['cascade', 'refute', 'M1', 'refuted', '--test', GO_FILE, '--name', 'TestSoma', '--mutant', 'server/src/plain.ts:3'], env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.stdout.trim(), '{"route":"opus","proof":"none"}');
  assert.equal(strykerCalls(root).length, before, 'gate-mutate did not run');
});
