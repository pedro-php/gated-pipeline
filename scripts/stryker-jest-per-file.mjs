// Stryker test runner `gate-jest`: the stock Jest runner, with each mutant run
// narrowed to the test FILES that cover the mutant.
//
// Why: @stryker-mutator/jest-runner narrows a mutant run by test NAME only
// (`testNamePattern`). With related-tests lookup off — the gate turns it off
// whenever it names the guarding tests — Jest loads every guarding test file for
// every mutant, so the cost of a mutant is the load of the whole guard set, no
// matter how few tests cover it. The Vitest runner already narrows by file.
//
// How: the dry run reports each test with its file. This wrapper saves that as
// `test id -> files` in one small JSON file every runner process of the Stryker
// run reads, and on a mutant run hands Jest the files of the covering tests as
// path patterns, beside the name pattern the stock runner already builds.
//
// The files handed over are the ones where the stock run would execute at least
// one test (see filesFor), so the tests that run — and the verdict — are the
// stock runner's. Whenever those files are not certain — a static mutant (no
// test filter), a covering test the map does not know, no readable or whole
// map — the mutant runs exactly as the stock runner runs it.
//
// Loaded by Stryker through `appendPlugins` (stryker-gate-options.mjs). Switch
// it off for one run with GATE_MUTATE_PER_FILE=off.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RUNNER_NAME = 'gate-jest';

const ownMap = (pid) => path.join(os.tmpdir(), `gate-jest-map-${pid}.json`);

// The map of a Stryker run. Runner processes are children of the Stryker main
// process, so they all agree on the file keyed by their parent's pid.
export function mapPath(env = process.env, pid = process.ppid) {
  return env.GATE_JEST_MAP || ownMap(pid);
}

// The Stryker main process loads this plugin too: the map keyed by its pid dies
// with it. In a runner process this names a file nobody writes.
process.once('exit', () => {
  try {
    fs.rmSync(ownMap(process.pid), { force: true });
  } catch {
    // nothing to clean
  }
});

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `test id -> files declaring it`, or null when a test came without its file.
// No prototype: a test may be named `constructor` or `__proto__`.
export function buildMap(tests) {
  const map = Object.create(null);
  for (const t of tests) {
    if (typeof t.fileName !== 'string' || !t.fileName) return null;
    const files = (map[t.id] ??= []);
    if (!files.includes(t.fileName)) files.push(t.fileName);
  }
  return map;
}

const isFileList = (v) => Array.isArray(v) && v.length > 0 && v.every((f) => typeof f === 'string' && f);

// Jest path patterns of the files in which the stock runner would run at least
// one test for `testFilter`, or undefined when they are not certain (the caller
// then runs every file).
//
// The stock runner turns the filter into the name pattern `(id)|(id)…` and Jest
// reads it unanchored and case-insensitive (jest-circus), so a test whose name
// merely CONTAINS a covering id runs too. The same pattern is applied here to
// every test of the map: the files it selects are exactly the files where the
// stock run executes a test.
export function filesFor(map, testFilter) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return undefined;
  if (!Array.isArray(testFilter) || testFilter.length === 0) return undefined;
  for (const id of testFilter) {
    if (typeof id !== 'string' || !Object.hasOwn(map, id)) return undefined;
  }
  const names = new RegExp(testFilter.map((id) => `(${escapeRegExp(id)})`).join('|'), 'i');
  const files = new Set();
  for (const [id, declaredIn] of Object.entries(map)) {
    if (!isFileList(declaredIn)) return undefined;
    if (names.test(id)) for (const f of declaredIn) files.add(f);
  }
  return [...files].map((f) => `^${escapeRegExp(f)}$`);
}

function writeMap(file, map) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(map));
    fs.renameSync(tmp, file);
  } catch {
    // No map on disk: the other runner processes run every file, as stock.
    fs.rmSync(tmp, { force: true });
  }
}

// Wraps one stock runner instance. `file` is where the map lives.
export function patchRunner(inner, file = mapPath()) {
  let pending;
  let map;
  const loadMap = () => {
    if (map === undefined) {
      try {
        map = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return null; // not there yet: look again on the next mutant
      }
    }
    return map;
  };
  const run = inner.run.bind(inner);
  const dryRun = inner.dryRun.bind(inner);
  const mutantRun = inner.mutantRun.bind(inner);

  inner.run = (settings) => run(pending ? { ...settings, testFiles: pending } : settings);

  inner.dryRun = async (options) => {
    // A map left by an earlier run must not outlive a dry run that fails.
    map = undefined;
    fs.rmSync(file, { force: true });
    const result = await dryRun(options);
    if (result.status === 'complete' && Array.isArray(result.tests)) {
      map = buildMap(result.tests);
      if (map) writeMap(file, map);
    }
    return result;
  };

  inner.mutantRun = async (options) => {
    pending = filesFor(loadMap(), options.testFilter);
    try {
      return await mutantRun(options);
    } finally {
      pending = undefined;
    }
  };

  return inner;
}

// The stock factory, from the Stryker of the package being mutated (cwd).
async function stockFactory() {
  const require = createRequire(path.join(process.cwd(), 'package.json'));
  const manifest = require.resolve('@stryker-mutator/jest-runner/package.json');
  const entry = JSON.parse(fs.readFileSync(manifest, 'utf8')).exports['.'].import;
  const stock = await import(pathToFileURL(path.join(path.dirname(manifest), entry)).href);
  const plugin = stock.strykerPlugins.find((p) => p.kind === 'TestRunner' && p.name === 'jest');
  if (!plugin) throw new Error('no TestRunner plugin named "jest"');
  return plugin.factory;
}

let jestFactory;
let loadError;
try {
  jestFactory = await stockFactory();
} catch (e) {
  loadError = e; // reported when Stryker asks for the runner, not on import
}

function gateJestFactory(injector) {
  if (!jestFactory) {
    throw new Error(`${RUNNER_NAME}: cannot load @stryker-mutator/jest-runner from ${process.cwd()}: ${loadError?.message}`);
  }
  return patchRunner(injector.injectFunction(jestFactory));
}
gateJestFactory.inject = ['$injector'];

export const strykerPlugins = [{ kind: 'TestRunner', name: RUNNER_NAME, factory: gateJestFactory }];
