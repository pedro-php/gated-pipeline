// Hotfix stryker-um-por-linha-e-mutante-llm, part 1: the gate runs ONE mutant
// per changed line.
//
// The break: Stryker places every mutant of every changed line (nine on one
// `if (a < b && c > 0)`), so a big item has no ceiling — 4730 mutants in one
// package, 6–9 h a lap.
//
// These tests drive the REAL instrumenter of the pinned Stryker
// (server/node_modules) through the cap, and gate-mutate over a fake Stryker
// that records the env it was given.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/stryker-line-cap.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mut, plan, staticRepo, runStatic, STATIC_STRYKER, cleanupAll } from './gate-mutate-static-kit.mjs';
import { write } from './test-kit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const MODULE = join(HERE, 'stryker-line-cap.mjs');
const OPTIONS = join(HERE, 'stryker-gate-options.mjs');
const INSTRUMENTER = join(REPO, 'server', 'node_modules', '@stryker-mutator', 'instrumenter', 'dist', 'src', 'index.js');
const PACKAGES = ['server', 'socket', 'frontend', 'mobile', 'landing', 'packages/contracts'];
const SWITCH = 'GATE_MUTATE_PER_LINE';

const temps = [];
after(() => {
  cleanupAll();
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'line-cap-'));
  temps.push(d);
  return d;
};

async function cap() {
  let mod;
  try {
    mod = await import(pathToFileURL(MODULE).href);
  } catch (e) {
    assert.fail(`NotImplemented: stryker-line-cap.mjs is not there yet (${e.code})`);
  }
  return mod;
}

// A mutant as the instrumenter hands it to Stryker's core (0-based lines).
let seq = 0;
const m = (line, column, mutatorName, replacement, extra = {}) => ({
  id: String(seq++),
  fileName: '/pkg/src/a.ts',
  mutatorName,
  replacement,
  location: { start: { line, column }, end: { line, column: column + 4 } },
  ...extra,
});
const sig = (x) => `${x.fileName}:${x.location.start.line}:${x.location.start.column}:${x.mutatorName}:${x.replacement}`;

// ------------------------------------------------------------------ the choice

test('capMutants keeps exactly one mutant per file and start line', async () => {
  const { capMutants } = await cap();
  const all = [
    m(1, 6, 'ConditionalExpression', 'true'),
    m(1, 6, 'ConditionalExpression', 'false'),
    m(1, 6, 'EqualityOperator', 'n <= lo'),
    m(1, 16, 'EqualityOperator', 'hi >= 0'),
    m(3, 9, 'ArithmeticOperator', 'n - 1'),
    m(1, 2, 'StringLiteral', '""', { fileName: '/pkg/src/b.ts' }),
    m(1, 9, 'StringLiteral', '"x"', { fileName: '/pkg/src/b.ts' }),
  ];
  const out = capMutants(all);
  const lines = out.mutants.map((x) => `${x.fileName}:${x.location.start.line}`);
  assert.deepEqual(lines.sort(), ['/pkg/src/a.ts:1', '/pkg/src/a.ts:3', '/pkg/src/b.ts:1']);
  assert.equal(out.candidates, 7);
  assert.equal(out.kept, 3);
});

test('the kept mutant is the first by operator order, then column, then replacement', async () => {
  const { capMutants, OPERATOR_ORDER } = await cap();
  assert.ok(OPERATOR_ORDER.indexOf('ConditionalExpression') < OPERATOR_ORDER.indexOf('EqualityOperator'));
  assert.ok(OPERATOR_ORDER.indexOf('EqualityOperator') < OPERATOR_ORDER.indexOf('BlockStatement'));
  assert.equal(OPERATOR_ORDER.at(-1), 'StringLiteral', 'a string literal is the last resort of a line');
  const pick = (list) => sig(capMutants(list).mutants[0]);
  // operator first: the string literal sits at the lowest column and still loses
  assert.equal(
    pick([m(5, 1, 'StringLiteral', '""'), m(5, 30, 'EqualityOperator', 'a <= b'), m(5, 40, 'BlockStatement', '{}')]),
    '/pkg/src/a.ts:5:30:EqualityOperator:a <= b',
  );
  // same operator: the lowest column
  assert.equal(pick([m(5, 16, 'EqualityOperator', 'c >= 0'), m(5, 6, 'EqualityOperator', 'a >= b')]), '/pkg/src/a.ts:5:6:EqualityOperator:a >= b');
  // same operator and column: the replacement, by code unit
  assert.equal(pick([m(5, 6, 'ConditionalExpression', 'true'), m(5, 6, 'ConditionalExpression', 'false')]), '/pkg/src/a.ts:5:6:ConditionalExpression:false');
  // a mutator the order does not name comes after every named one, by name
  assert.equal(pick([m(5, 1, 'ZzzNew', 'x'), m(5, 2, 'AaaNew', 'y'), m(5, 9, 'StringLiteral', '""')]), '/pkg/src/a.ts:5:9:StringLiteral:""');
  assert.equal(pick([m(5, 1, 'ZzzNew', 'x'), m(5, 2, 'AaaNew', 'y')]), '/pkg/src/a.ts:5:2:AaaNew:y');
});

test('the choice does not depend on the order the mutants arrive in, and the kept ones keep their order', async () => {
  const { capMutants } = await cap();
  const all = [];
  for (let line = 0; line < 6; line++) {
    for (const [col, name, rep] of [[9, 'StringLiteral', '""'], [4, 'EqualityOperator', 'a <= b'], [4, 'EqualityOperator', 'a >= b'], [4, 'ConditionalExpression', 'true'], [20, 'BlockStatement', '{}']]) {
      all.push(m(line, col, name, rep));
    }
  }
  const want = capMutants(all).mutants.map(sig);
  assert.equal(want.length, 6);
  const reversed = capMutants([...all].reverse());
  assert.deepEqual(reversed.mutants.map(sig).sort(), [...want].sort());
  // order of the survivors of the cap = their order in the input
  const kept = new Set(want);
  assert.deepEqual(capMutants(all).mutants.map(sig), all.map(sig).filter((s) => kept.has(s)));
});

// Passes 2 and 3, a phantom retry and a resume hand Stryker a narrower range that
// still holds the mutant under judgement: the cap must choose it again.
test('a narrower set that still holds the kept mutant keeps the same mutant', async () => {
  const { capMutants } = await cap();
  const line = [
    m(7, 9, 'StringLiteral', '""'),
    m(7, 4, 'EqualityOperator', 'a <= b'),
    m(7, 4, 'EqualityOperator', 'a >= b'),
    m(7, 4, 'ConditionalExpression', 'true'),
    m(7, 4, 'ConditionalExpression', 'false'),
    m(7, 20, 'BlockStatement', '{}'),
  ];
  const chosen = sig(capMutants(line).mutants[0]);
  for (let mask = 1; mask < 1 << line.length; mask++) {
    const subset = line.filter((_, i) => mask & (1 << i));
    if (!subset.some((x) => sig(x) === chosen)) continue;
    assert.equal(sig(capMutants(subset).mutants[0]), chosen, `subset ${mask}`);
  }
});

test('a mutant already Ignored (// Stryker disable) passes through and takes no line', async () => {
  const { capMutants } = await cap();
  const ignored = m(2, 4, 'ConditionalExpression', 'true', { status: 'Ignored', statusReason: 'Ignored using a comment' });
  const live = m(2, 30, 'StringLiteral', '""');
  const out = capMutants([ignored, live, m(2, 31, 'StringLiteral', '"y"')]);
  assert.deepEqual(out.mutants.map(sig), [sig(ignored), sig(live)]);
  assert.equal(out.candidates, 2, 'an Ignored mutant is no candidate');
  assert.equal(out.kept, 1);
});

// ------------------------------------------------------------------ the real instrumenter

const SRC = [
  'export function clamp(n: number, lo: number, hi: number): number {',
  '  if (n < lo && hi > 0) return lo;',
  '  // Stryker disable next-line all',
  "  const label = 'x' + n;",
  '  return n > hi ? hi : n + 1;',
  '}',
  '',
].join('\n');
const LOGGER = { debug() {}, info() {}, warn() {}, error() {}, trace() {}, isDebugEnabled: () => false, isTraceEnabled: () => false };
const instrumentOptions = { plugins: null, excludedMutations: [], ignorers: [] };

test('the real Stryker instrumenter, capped, returns one mutant per line and leaves the instrumented code alone', async () => {
  const { installLineCap, isCapped, CAP_FILE } = await cap();
  const { Instrumenter } = await import(pathToFileURL(INSTRUMENTER).href);
  const cwd = dir();
  const files = () => [{ name: join(cwd, 'src', 'a.ts'), content: SRC, mutate: true }];
  const before = await new Instrumenter(LOGGER).instrument(files(), instrumentOptions);
  const live = before.mutants.filter((x) => x.status !== 'Ignored');
  const perLine = new Map();
  for (const x of live) perLine.set(x.location.start.line, (perLine.get(x.location.start.line) ?? 0) + 1);
  assert.ok(Math.max(...perLine.values()) >= 5, `fixture: some line holds several mutants (${[...perLine.values()]})`);

  assert.equal(isCapped(Instrumenter), false);
  installLineCap(Instrumenter, { cwd });
  installLineCap(Instrumenter, { cwd }); // a second install does not wrap twice
  assert.equal(isCapped(Instrumenter), true);
  const capped = await new Instrumenter(LOGGER).instrument(files(), instrumentOptions);

  const keptLive = capped.mutants.filter((x) => x.status !== 'Ignored');
  assert.deepEqual(
    keptLive.map((x) => x.location.start.line).sort((a, b) => a - b),
    [...perLine.keys()].sort((a, b) => a - b),
    'every line that had a mutant keeps exactly one',
  );
  const known = new Set(before.mutants.map((x) => `${x.id}:${sig(x)}`));
  for (const x of capped.mutants) assert.ok(known.has(`${x.id}:${sig(x)}`), `kept mutant ${x.id} is one of the stock ones, same id`);
  assert.deepEqual(
    capped.mutants.filter((x) => x.status === 'Ignored').map(sig),
    before.mutants.filter((x) => x.status === 'Ignored').map(sig),
    'the Ignored ones are all still reported',
  );
  // The ids inside the instrumented code are the stock ones: a dropped mutant is a switch nobody turns on.
  assert.equal(capped.files[0].content, before.files[0].content);

  // What the cap dropped is written down beside the report, for gate-mutate.
  const side = JSON.parse(readFileSync(join(cwd, CAP_FILE), 'utf8'));
  assert.deepEqual(side, { candidates: live.length, kept: perLine.size });
});

test('isStrykerWorker tells a Stryker child process by the script it runs', async () => {
  const { isStrykerWorker } = await cap();
  assert.equal(isStrykerWorker(['/usr/bin/node', '/x/node_modules/@stryker-mutator/core/dist/src/child-proxy/child-process-proxy-worker.js']), true);
  assert.equal(isStrykerWorker(['/usr/bin/node', '/x/node_modules/@stryker-mutator/core/bin/stryker.js', 'run']), false);
  assert.equal(isStrykerWorker(['/usr/bin/node']), false);
});

// Imported by Stryker (the switch is `on`) in a package, the module caps the very class the core instruments with.
test('loaded with the switch on in a package, the plugin caps the Instrumenter the Stryker core imports', async () => {
  await cap();
  const src = `
const plugin = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
const { Instrumenter } = await import('@stryker-mutator/instrumenter');
process.stdout.write(JSON.stringify({ capped: plugin.isCapped(Instrumenter), plugins: plugin.strykerPlugins }));
`;
  const run = (value) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env[SWITCH];
    if (value !== undefined) env[SWITCH] = value;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: join(REPO, 'server'), encoding: 'utf8', env, timeout: 120_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(run('on'), { capped: true, plugins: [] });
  assert.deepEqual(run(undefined), { capped: false, plugins: [] });
  assert.deepEqual(run('off'), { capped: false, plugins: [] });
});

// ------------------------------------------------------------------ the options every stryker.config.mjs shares

test('gateReporterOptions appends the cap plugin only for the exact value `on`', async () => {
  const { gateReporterOptions, gateJestOptions } = await import(pathToFileURL(OPTIONS).href);
  const has = (o) => (o.appendPlugins ?? []).includes(MODULE);
  assert.equal(has(gateReporterOptions({ [SWITCH]: 'on' })), true);
  for (const value of [undefined, 'off', '1', 'ON', '']) {
    assert.equal(has(gateReporterOptions(value === undefined ? {} : { [SWITCH]: value })), false, `value ${JSON.stringify(value)}`);
  }
  // with the progress reporter, both plugins load
  const both = gateReporterOptions({ [SWITCH]: 'on', GATE_MUTATE_PROGRESS: '/tmp/p.json' });
  assert.equal(both.appendPlugins.length, 2);
  assert.deepEqual(both.reporters, ['json', 'clear-text', 'gate-progress']);
  // a Jest package keeps its per-file runner
  const jest = gateJestOptions({ [SWITCH]: 'on' });
  assert.equal(jest.testRunner, 'gate-jest');
  assert.equal(has(jest), true);
  assert.equal(jest.appendPlugins.length, 2);
});

for (const pkg of PACKAGES) {
  test(`${pkg}/stryker.config.mjs loads the cap plugin with the switch on, and not without it`, () => {
    const cfg = pathToFileURL(join(REPO, pkg, 'stryker.config.mjs')).href;
    const src = `const c = (await import(${JSON.stringify(cfg)})).default; process.stdout.write(JSON.stringify(c.appendPlugins ?? []));`;
    const load = (value) => {
      const env = { ...process.env, HEAVY_SLOT_DIR: dir() };
      for (const k of ['NODE_TEST_CONTEXT', 'GATE_MUTATE_FILES', 'GATE_MUTATE_TESTS', 'GATE_MUTATE_PROGRESS', 'GATE_MUTATE_STATIC', SWITCH]) delete env[k];
      if (value !== undefined) env[SWITCH] = value;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: join(REPO, pkg), encoding: 'utf8', env, timeout: 120_000 });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    assert.equal(load('on').includes(MODULE), true);
    assert.equal(load(undefined).some((p) => p.endsWith('stryker-line-cap.mjs')), false);
  });
}

// test-dedupe and /retire prove a test by the mutants only it kills: a capped run would hide them.
test('strykerChildEnv never hands the cap switch to the Stryker of test-dedupe and /retire', async () => {
  const { strykerChildEnv } = await import(pathToFileURL(OPTIONS).href);
  const out = strykerChildEnv({ [SWITCH]: 'on', KEEP: '1' }, { [SWITCH]: 'on', GATE_MUTATE_TESTS: '[]' });
  assert.equal(SWITCH in out, false);
  assert.equal(out.KEEP, '1');
  assert.equal(out.GATE_MUTATE_TESTS, '[]');
});

// ------------------------------------------------------------------ gate-mutate

// The static fake, wrapped: it records the switch it was given and writes the cap's side file.
const WRAPPED = `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
const e = process.env;
appendFileSync(e.CAP_LOG, JSON.stringify({ value: e.${SWITCH} ?? null }) + '\\n');
if (e.CAP_SIDE) { mkdirSync('reports/mutation', { recursive: true }); writeFileSync('reports/mutation/gate-line-cap.json', e.CAP_SIDE); }
await import(new URL('./fake-static.mjs', import.meta.url).href);
`;

function gateRun(parent, side) {
  const { root } = staticRepo([{ rel: 'src/a.ts' }]);
  write(root, 'fake-static.mjs', STATIC_STRYKER);
  write(root, 'fake-stryker.mjs', WRAPPED);
  const log = join(root, 'cap-log.jsonl');
  const killed = mut({ line: 3, p1: { status: 'Killed', testsCompleted: 1, killedBy: ['src/a.spec.ts › tag'], coveredBy: ['src/a.spec.ts › tag'] } });
  const res = runStatic(root, plan({ mutants: { 'src/a.ts': [killed] }, tests: { 'src/a.spec.ts': ['tag'] } }), {
    env: { CAP_LOG: log, CAP_SIDE: side, [SWITCH]: parent },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { res, calls };
}

test('gate-mutate turns the cap on for its Stryker and reports what the cap dropped', () => {
  const { res, calls } = gateRun(undefined, JSON.stringify({ candidates: 9, kept: 2 }));
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.ok(calls.length >= 1, 'the fake Stryker ran');
  assert.deepEqual([...new Set(calls.map((c) => c.value))], ['on']);
  assert.deepEqual(res.json?.lineCap, { mode: 'on', packages: { server: { candidates: 9, kept: 2 } } });
});

test('GATE_MUTATE_PER_LINE=off reaches the Stryker of gate-mutate as `off` and the output says so', () => {
  const { res, calls } = gateRun('off', undefined);
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.deepEqual([...new Set(calls.map((c) => c.value))], ['off']);
  assert.deepEqual(res.json?.lineCap, { mode: 'off', packages: {} });
});

test('a capped run whose Stryker left no count says so: the package is listed with null', () => {
  const { res } = gateRun(undefined, undefined);
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.deepEqual(res.json?.lineCap, { mode: 'on', packages: { server: null } });
});

test('the FACTS `Mutants:` line says how many mutants the cap kept, and when the cap was off', async () => {
  const { summarizeMutants } = await import(pathToFileURL(join(HERE, 'gate-mechanic.mjs')).href);
  const line = (lineCap) => summarizeMutants({ exit: 0, json: { lineCap }, stderr: '' });
  assert.equal(line({ mode: 'on', packages: { server: { candidates: 9, kept: 2 }, frontend: { candidates: 40, kept: 31 } } }), 'clean · line cap frontend: 31/40 mutants · line cap server: 2/9 mutants');
  assert.equal(line({ mode: 'off', packages: {} }), 'clean · line cap off (GATE_MUTATE_PER_LINE=off)');
  // a Stryker that left no count adds nothing: the line of a run without the field stays as it was
  assert.equal(line({ mode: 'on', packages: { server: null } }), 'clean');
  assert.equal(line(undefined), 'clean');
});

test('configHashOf: the capped run keeps the old key, an uncapped run has a key of its own', async () => {
  const { configHashOf } = await import(pathToFileURL(join(HERE, 'gate-mutate.mjs')).href);
  assert.equal(configHashOf(1000, 'specific', 'on'), configHashOf(1000, 'specific'));
  assert.notEqual(configHashOf(1000, 'specific', 'off'), configHashOf(1000, 'specific'));
});
