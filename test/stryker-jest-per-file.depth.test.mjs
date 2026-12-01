// Hotfix stryker-jest-teste-por-arquivo, findings of the depth judge:
//  1. the per-file runner must run the SAME tests the stock runner runs — Jest
//     reads the name pattern unanchored and case-insensitive, so a test of
//     another file whose name contains a covering id runs under stock too;
//  2. a test named like a member of Object.prototype must not break the map;
//  3. the path Stryker really takes (the plugin factory, the map keyed by the
//     parent pid, a stale map never outliving a dry run) is pinned.
// Drives the REAL JestTestRunner and JestTestAdapter of the pinned Stryker
// (server/node_modules); only the Jest CLI is fake.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/stryker-jest-per-file.depth.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mapPath, patchRunner } from './stryker-jest-per-file.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const MODULE = join(HERE, 'stryker-jest-per-file.mjs');
const RUNNER_DIST = join(REPO, 'server', 'node_modules', '@stryker-mutator', 'jest-runner', 'dist', 'src');

const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'gate-jest-depth-'));
  temps.push(d);
  return d;
};
const pattern = (file) => `^${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

// A Jest CLI that answers like Jest: path patterns select files (none = all),
// the name pattern is read as jest-circus reads it — unanchored, flag `i`.
// `failing` names the tests that fail while a mutant is active.
function fakeJest(suite, failing = []) {
  const calls = [];
  return {
    calls,
    getVersion: () => '30.4.2',
    runCLI: async (argv) => {
      calls.push(argv);
      const paths = argv._.map((p) => new RegExp(p, 'i'));
      const name = argv.testNamePattern ? new RegExp(argv.testNamePattern, 'i') : null;
      const testResults = Object.entries(suite)
        .filter(([file]) => !paths.length || paths.some((p) => p.test(file)))
        .map(([file, names]) => ({
          testFilePath: file.startsWith('/nofile') ? '' : file,
          testResults: names
            .filter((n) => !name || name.test(n))
            .map((n) => (name && failing.includes(n) ? { fullName: n, status: 'failed', duration: 1, failureMessages: ['boom'] } : { fullName: n, status: 'passed', duration: 1, failureMessages: [] })),
        }));
      return { results: { numRuntimeErrorTestSuites: 0, testResults } };
    },
  };
}

const logger = { debug() {}, info() {}, warn() {}, error() {}, trace() {}, isTraceEnabled: () => false, isDebugEnabled: () => false };

async function stockRunner(jest) {
  const { JestTestRunner } = await import(pathToFileURL(join(RUNNER_DIST, 'jest-test-runner.js')).href);
  const { JestTestAdapter } = await import(pathToFileURL(join(RUNNER_DIST, 'jest-test-adapters', 'jest-test-adapter.js')).href);
  const runner = new JestTestRunner(logger, { jest: { enableFindRelatedTests: false, config: {} } }, new JestTestAdapter(jest), { loadConfig: async () => ({ rootDir: '/pkg' }) }, jest, '__stryker__');
  await runner.init();
  return runner;
}

const mutant = (testFilter) => ({ activeMutant: { id: '7' }, sandboxFileName: '/pkg/src/x.ts', testFilter, disableBail: true, hitLimit: undefined });
const dryRunOptions = { coverageAnalysis: 'off', files: ['/pkg/src/x.ts'] };
const last = (jest) => jest.calls.at(-1);
const verdict = (r) => ({ status: r.status, killedBy: [...(r.killedBy ?? [])].sort(), nrOfTests: r.nrOfTests });

test('a test of another file whose name contains a covering id runs as it does under the stock runner: same verdict, same tests', async () => {
  const suite = {
    '/pkg/src/a.spec.ts': ['AC-1'],
    '/pkg/src/b.spec.ts': ['AC-2', 'unrelated'],
    '/pkg/src/c.spec.ts': ['AC-1.b'],
    '/pkg/src/d.spec.ts': ['lower ac-1 case'],
  };
  const failing = ['AC-1.b'];
  const stockJest = fakeJest(suite, failing);
  const stock = await stockRunner(stockJest);
  await stock.dryRun(dryRunOptions);
  const expected = verdict(await stock.mutantRun(mutant(['AC-1'])));
  assert.deepEqual(expected, { status: 'killed', killedBy: ['AC-1.b'], nrOfTests: 3 }, 'control: what the stock runner says');

  const jest = fakeJest(suite, failing);
  const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
  await runner.dryRun(dryRunOptions);
  const actual = verdict(await runner.mutantRun(mutant(['AC-1'])));
  assert.deepEqual(actual, expected);
  assert.deepEqual([...last(jest)._].sort(), ['/pkg/src/a.spec.ts', '/pkg/src/c.spec.ts', '/pkg/src/d.spec.ts'].map(pattern), 'every file where the name pattern selects a test — and only those');
});

test('tests named like members of Object.prototype are mapped like any other, in the same process and across processes', async () => {
  const suite = {
    '/pkg/src/a.spec.ts': ['constructor', 'plain'],
    '/pkg/src/b.spec.ts': ['__proto__'],
    '/pkg/src/c.spec.ts': ['toString', 'hasOwnProperty'],
  };
  const file = join(dir(), 'map.json');
  const jest = fakeJest(suite);
  const runner = patchRunner(await stockRunner(jest), file);
  const dry = await runner.dryRun(dryRunOptions);
  assert.equal(dry.status, 'complete');
  for (const [id, owner] of [['constructor', '/pkg/src/a.spec.ts'], ['__proto__', '/pkg/src/b.spec.ts'], ['toString', '/pkg/src/c.spec.ts'], ['hasOwnProperty', '/pkg/src/c.spec.ts']]) {
    await runner.mutantRun(mutant([id]));
    assert.deepEqual(last(jest)._, [pattern(owner)], `${id}, runner of the dry run`);
    const otherJest = fakeJest(suite);
    await patchRunner(await stockRunner(otherJest), file).mutantRun(mutant([id]));
    assert.deepEqual(last(otherJest)._, [pattern(owner)], `${id}, another runner process`);
  }
  // A name the suite never declared is still unknown, whatever Object.prototype holds.
  await runner.mutantRun(mutant(['valueOf']));
  assert.deepEqual(last(jest)._, []);
});

test('a map left by an earlier run never outlives a dry run that cannot replace it', async (t) => {
  const stale = JSON.stringify({ 'a one': ['/pkg/src/b.spec.ts'] });
  await t.test('the dry run fails', async () => {
    const file = join(dir(), 'map.json');
    writeFileSync(file, stale);
    const jest = fakeJest({});
    jest.runCLI = async () => ({ results: { numRuntimeErrorTestSuites: 1, testResults: [{ testExecError: { message: 'boom', stack: '' }, testResults: [] }] } });
    const result = await patchRunner(await stockRunner(jest), file).dryRun(dryRunOptions);
    assert.equal(result.status, 'error');
    assert.ok(!existsSync(file), 'the stale map is gone');
  });
  await t.test('the dry run reports a test without its file', async () => {
    const file = join(dir(), 'map.json');
    writeFileSync(file, stale);
    const jest = fakeJest({ '/pkg/src/a.spec.ts': ['a one'], '/nofile/x.spec.ts': ['orphan'] });
    const runner = patchRunner(await stockRunner(jest), file);
    const result = await runner.dryRun(dryRunOptions);
    assert.equal(result.status, 'complete');
    assert.ok(!existsSync(file), 'the stale map is gone and no partial one took its place');
    await runner.mutantRun(mutant(['a one']));
    assert.deepEqual(last(jest)._, [], 'without a whole map the mutant runs every file');
  });
});

test('the default map of a runner process is the one keyed by its PARENT pid (the Stryker main process)', () => {
  assert.equal(mapPath({}), join(tmpdir(), `gate-jest-map-${process.ppid}.json`));
  assert.notEqual(mapPath({}), mapPath({}, process.pid));
});

// Runs `src` as an ES module in a child whose cwd is `cwd`, GATE_JEST_MAP = `map`.
function child(src, cwd, map) {
  const env = { ...process.env, GATE_JEST_MAP: map };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd, encoding: 'utf8', env });
}

test('the plugin factory — the path Stryker takes — hands back the stock runner narrowed per file', () => {
  const map = join(dir(), 'map.json');
  writeFileSync(map, JSON.stringify({ 'a one': ['/pkg/src/a.spec.ts'], 'b one': ['/pkg/src/b.spec.ts'] }));
  // The injector gives a runner shaped like the stock one: mutantRun goes through this.run.
  const src = `
const { strykerPlugins } = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
const seen = [];
let injected;
const stock = {
  run(settings) { seen.push(settings); return { dryRunResult: {} }; },
  async dryRun() { return { status: 'error' }; },
  async mutantRun(options) { return this.run({ testNamePattern: '(' + options.testFilter[0] + ')' }); },
};
const runner = strykerPlugins[0].factory({ injectFunction(fn) { injected = fn; return stock; } });
await runner.mutantRun({ testFilter: ['a one'] });
process.stdout.write(JSON.stringify({ same: runner === stock, injected: typeof injected, inject: injected.inject, seen }));
`;
  const r = child(src, join(REPO, 'server'), map);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.same, true);
  assert.equal(out.injected, 'function', 'the stock factory of the package is what the injector builds');
  assert.deepEqual(out.inject, ['$injector']);
  assert.deepEqual(out.seen, [{ testNamePattern: '(a one)', testFiles: ['^/pkg/src/a\\.spec\\.ts$'] }]);
});

test('where the stock Jest runner cannot be loaded the factory fails naming the runner and the directory', () => {
  const cwd = dir();
  const src = `
const { strykerPlugins } = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
try {
  strykerPlugins[0].factory({ injectFunction() { return {}; } });
  process.stdout.write('no error');
} catch (e) {
  process.stdout.write(e.message);
}
`;
  const r = child(src, cwd, join(cwd, 'map.json'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^gate-jest: cannot load @stryker-mutator\/jest-runner from /);
  assert.ok(r.stdout.includes(cwd));
});
