// Hotfix stryker-jest-teste-por-arquivo: a mutant of a Jest package loads only
// the test FILES that cover it.
//
// The break (premutate of 2026-11-17, server): @stryker-mutator/jest-runner
// narrows a mutant run by test NAME only. With enableFindRelatedTests off (the
// gate passes GATE_MUTATE_TESTS) Jest loads every guarding test file for every
// mutant — 1064 mutants covered by 4.7 tests each took 158 min, because each one
// imported 260 test files.
//
// These tests drive the REAL JestTestRunner and JestTestAdapter of the pinned
// Stryker (server/node_modules) through the wrapper; only the Jest CLI is fake,
// and it records what Jest was asked to run.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/stryker-jest-per-file.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const MODULE = join(HERE, 'stryker-jest-per-file.mjs');
const RUNNER_DIST = join(REPO, 'server', 'node_modules', '@stryker-mutator', 'jest-runner', 'dist', 'src');
const JEST_PACKAGES = ['server', 'socket', 'mobile', 'packages/contracts'];

const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'gate-jest-'));
  temps.push(d);
  return d;
};

async function wrapper() {
  let mod;
  try {
    mod = await import(pathToFileURL(MODULE).href);
  } catch (e) {
    assert.fail(`NotImplemented: stryker-jest-per-file.mjs is not there yet (${e.code})`);
  }
  return mod;
}

// The three guarding test files of the fake package, and the tests each declares.
const SUITE = {
  '/pkg/src/a.spec.ts': ['a one', 'a two'],
  '/pkg/src/b.spec.ts': ['b one'],
  '/pkg/src/c (x)+[y].spec.ts': ['c one'],
};
const pattern = (file) => `^${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;

// A Jest CLI that answers like Jest would for `suite`: the files its path
// patterns select (none = every file), the tests its name pattern selects.
function fakeJest(suite = SUITE) {
  const calls = [];
  return {
    calls,
    getVersion: () => '30.4.2',
    runCLI: async (argv) => {
      calls.push(argv);
      const paths = argv._.map((p) => new RegExp(p, 'i'));
      const name = argv.testNamePattern ? new RegExp(argv.testNamePattern) : null;
      const testResults = Object.entries(suite)
        .filter(([file]) => !paths.length || paths.some((p) => p.test(file)))
        .map(([file, names]) => ({
          testFilePath: file,
          testResults: names
            .filter((n) => !name || name.test(n))
            .map((n) => ({ fullName: n, status: 'passed', duration: 1, failureMessages: [] })),
        }));
      return { results: { numRuntimeErrorTestSuites: 0, testResults } };
    },
  };
}

const logger = { debug() {}, info() {}, warn() {}, error() {}, trace() {}, isTraceEnabled: () => false, isDebugEnabled: () => false };

// The stock runner of the pinned Stryker, as the gate configures it (related-tests lookup off).
async function stockRunner(jest) {
  const runnerFile = join(RUNNER_DIST, 'jest-test-runner.js');
  assert.ok(existsSync(runnerFile), 'server: Stryker must be installed (npm install) to drive its Jest runner');
  const { JestTestRunner } = await import(pathToFileURL(runnerFile).href);
  const { JestTestAdapter } = await import(pathToFileURL(join(RUNNER_DIST, 'jest-test-adapters', 'jest-test-adapter.js')).href);
  const runner = new JestTestRunner(
    logger,
    { jest: { enableFindRelatedTests: false, config: {} } },
    new JestTestAdapter(jest),
    { loadConfig: async () => ({ rootDir: '/pkg' }) },
    jest,
    '__stryker__',
  );
  await runner.init();
  return runner;
}

const mutant = (testFilter) => ({ activeMutant: { id: '7' }, sandboxFileName: '/pkg/src/x.ts', testFilter, disableBail: true, hitLimit: undefined });
const dryRunOptions = { coverageAnalysis: 'off', files: ['/pkg/src/x.ts'] };
const last = (jest) => jest.calls.at(-1);

test('the break: the stock runner hands Jest no file for a mutant covered by one test — every guarding file is loaded', async () => {
  const jest = fakeJest();
  const runner = await stockRunner(jest);
  await runner.dryRun(dryRunOptions);
  const result = await runner.mutantRun(mutant(['b one']));
  assert.deepEqual(last(jest)._, [], 'no path pattern: Jest loads the three files and filters by name');
  assert.equal(last(jest).testNamePattern, '(b one)');
  assert.equal(result.status, 'survived');
  assert.equal(result.nrOfTests, 1);
});

test('a mutant loads only the test file that covers it, with the same name filter and the same verdict', async () => {
  const { patchRunner } = await wrapper();
  const jest = fakeJest();
  const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
  await runner.dryRun(dryRunOptions);
  const result = await runner.mutantRun(mutant(['b one']));
  assert.deepEqual(last(jest)._, [pattern('/pkg/src/b.spec.ts')]);
  assert.equal(last(jest).findRelatedTests, false, 'the files are the test files themselves, not sources to find tests of');
  assert.equal(last(jest).testNamePattern, '(b one)');
  assert.equal(result.status, 'survived');
  assert.equal(result.nrOfTests, 1);
});

test('covering tests of two files load exactly those two; a file name with regex characters is matched literally', async () => {
  const { patchRunner } = await wrapper();
  const jest = fakeJest();
  const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
  await runner.dryRun(dryRunOptions);
  const result = await runner.mutantRun(mutant(['a two', 'c one']));
  assert.deepEqual([...last(jest)._].sort(), [pattern('/pkg/src/a.spec.ts'), pattern('/pkg/src/c (x)+[y].spec.ts')].sort());
  assert.equal(result.nrOfTests, 2, 'both covering tests ran: the escaped pattern selected its file');
});

test('a test name two files declare loads both files', async () => {
  const { patchRunner } = await wrapper();
  const jest = fakeJest({ '/pkg/src/a.spec.ts': ['same name'], '/pkg/src/b.spec.ts': ['same name'], '/pkg/src/c.spec.ts': ['other'] });
  const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
  await runner.dryRun(dryRunOptions);
  const result = await runner.mutantRun(mutant(['same name']));
  assert.deepEqual([...last(jest)._].sort(), [pattern('/pkg/src/a.spec.ts'), pattern('/pkg/src/b.spec.ts')]);
  assert.equal(result.nrOfTests, 2);
});

test('the map crosses processes: a runner that never did the dry run narrows from the file another one wrote', async () => {
  const { patchRunner } = await wrapper();
  const file = join(dir(), 'map.json');
  await patchRunner(await stockRunner(fakeJest()), file).dryRun(dryRunOptions);
  assert.deepEqual(readdirSync(dirname(file)), ['map.json'], 'written whole (temp copy + rename), nothing left beside it');
  const jest = fakeJest();
  const worker = patchRunner(await stockRunner(jest), file);
  await worker.mutantRun(mutant(['a one']));
  assert.deepEqual(last(jest)._, [pattern('/pkg/src/a.spec.ts')]);
});

test('whenever the covering files are not certain the mutant runs as the stock runner does: every file', async (t) => {
  const { patchRunner } = await wrapper();
  await t.test('static mutant (no test filter)', async () => {
    const jest = fakeJest();
    const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
    await runner.dryRun(dryRunOptions);
    const result = await runner.mutantRun(mutant(undefined));
    assert.deepEqual(last(jest)._, []);
    assert.equal(last(jest).testNamePattern, undefined);
    assert.equal(result.nrOfTests, 4);
  });
  await t.test('a covering test the map does not know', async () => {
    const jest = fakeJest();
    const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
    await runner.dryRun(dryRunOptions);
    await runner.mutantRun(mutant(['a one', 'never seen in the dry run']));
    assert.deepEqual(last(jest)._, []);
  });
  await t.test('no map file yet', async () => {
    const jest = fakeJest();
    const runner = patchRunner(await stockRunner(jest), join(dir(), 'absent.json'));
    await runner.mutantRun(mutant(['a one']));
    assert.deepEqual(last(jest)._, []);
  });
  await t.test('a map file that is not a map', async () => {
    for (const text of ['{ broken', '[]', 'null', '{"a one":"/pkg/src/a.spec.ts"}', '{"a one":[]}']) {
      const file = join(dir(), 'map.json');
      writeFileSync(file, text);
      const jest = fakeJest();
      await patchRunner(await stockRunner(jest), file).mutantRun(mutant(['a one']));
      assert.deepEqual(last(jest)._, [], text);
    }
  });
});

test('one mutant never leaks its files into the next run', async () => {
  const { patchRunner } = await wrapper();
  const jest = fakeJest();
  const runner = patchRunner(await stockRunner(jest), join(dir(), 'map.json'));
  await runner.dryRun(dryRunOptions);
  await runner.mutantRun(mutant(['b one']));
  await runner.mutantRun(mutant(undefined));
  assert.deepEqual(last(jest)._, [], 'the static mutant after it sees every file');
  await runner.mutantRun(mutant(['a one']));
  await runner.dryRun(dryRunOptions);
  assert.deepEqual(last(jest)._, [], 'a later dry run sees every file');
});

test('a dry run that fails writes no map', async () => {
  const { patchRunner } = await wrapper();
  const jest = fakeJest();
  jest.runCLI = async () => ({ results: { numRuntimeErrorTestSuites: 1, testResults: [{ testExecError: { message: 'boom', stack: '' }, testResults: [] }] } });
  const file = join(dir(), 'map.json');
  const result = await patchRunner(await stockRunner(jest), file).dryRun(dryRunOptions);
  assert.equal(result.status, 'error');
  assert.ok(!existsSync(file));
});

test('the map of a Stryker run lives in the temp directory under the pid of its main process, and goes away with it', async () => {
  const { mapPath } = await wrapper();
  assert.equal(mapPath({}, 4242), join(tmpdir(), 'gate-jest-map-4242.json'));
  assert.equal(mapPath({ GATE_JEST_MAP: '/x/map.json' }, 4242), '/x/map.json');
  // A process that loaded the plugin (the Stryker main process) removes its own map when it exits.
  const src = `
import { writeFileSync } from 'node:fs';
const { mapPath } = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
const file = mapPath({}, process.pid);
writeFileSync(file, '{}');
process.stdout.write(file);
`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.GATE_JEST_MAP;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: join(REPO, 'server'), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gate-jest-map-\d+\.json$/);
  assert.ok(!existsSync(r.stdout), 'the map is gone after the process exits');
});

// Import <pkg>/stryker.config.mjs in a child with `env` and print what the test needs.
function loadConfig(pkg, env = {}) {
  const src = `
const config = (await import(${JSON.stringify(pathToFileURL(join(REPO, pkg, 'stryker.config.mjs')).href)})).default;
process.stdout.write(JSON.stringify({ testRunner: config.testRunner, reporters: config.reporters, appendPlugins: config.appendPlugins ?? [] }));
`;
  const base = { ...process.env };
  for (const k of ['GATE_MUTATE_FILES', 'GATE_MUTATE_TESTS', 'GATE_MUTATE_PROGRESS', 'GATE_MUTATE_PER_FILE', 'NODE_TEST_CONTEXT']) delete base[k];
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: join(REPO, pkg), encoding: 'utf8', env: { ...base, ...env } });
  assert.equal(r.status, 0, `${pkg}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test('every Jest package runs its mutants through the per-file runner; the progress reporter stays loaded beside it', () => {
  const REPORTER = join(HERE, 'stryker-progress-reporter.mjs');
  for (const pkg of JEST_PACKAGES) {
    const plain = loadConfig(pkg);
    assert.equal(plain.testRunner, 'gate-jest', pkg);
    assert.deepEqual(plain.appendPlugins, [MODULE], pkg);
    assert.deepEqual(plain.reporters, ['json', 'clear-text'], pkg);
    const resumed = loadConfig(pkg, { GATE_MUTATE_PROGRESS: '/tmp/x/mutate-progress.json' });
    assert.equal(resumed.testRunner, 'gate-jest', pkg);
    assert.deepEqual(resumed.appendPlugins, [REPORTER, MODULE], pkg);
    assert.deepEqual(resumed.reporters, ['json', 'clear-text', 'gate-progress'], pkg);
  }
});

test('GATE_MUTATE_PER_FILE=off puts a Jest package back on the stock runner; the Vitest package never leaves its own', () => {
  for (const pkg of JEST_PACKAGES) {
    const off = loadConfig(pkg, { GATE_MUTATE_PER_FILE: 'off' });
    assert.equal(off.testRunner, 'jest', pkg);
    assert.deepEqual(off.appendPlugins, [], pkg);
    // Only the exact value turns it off.
    assert.equal(loadConfig(pkg, { GATE_MUTATE_PER_FILE: '0' }).testRunner, 'gate-jest', pkg);
  }
  const frontend = loadConfig('frontend');
  assert.equal(frontend.testRunner, 'vitest');
  assert.deepEqual(frontend.appendPlugins, []);
});

test('the module is a Stryker plugin: a test runner named gate-jest, built from the injector', async () => {
  const { strykerPlugins } = await wrapper();
  assert.equal(strykerPlugins.length, 1);
  const [plugin] = strykerPlugins;
  assert.equal(plugin.kind, 'TestRunner');
  assert.equal(plugin.name, 'gate-jest');
  assert.equal(typeof plugin.factory, 'function');
  assert.deepEqual(plugin.factory.inject, ['$injector']);
  // The seam the wrapper leans on, in the pinned Stryker: the adapter takes `testFiles` over related-tests lookup.
  const adapter = readFileSync(join(RUNNER_DIST, 'jest-test-adapters', 'jest-test-adapter.js'), 'utf8');
  assert.match(adapter, /testFiles \?\? fileNamesUnderTest/);
});
