// Fix heavy-step-queue, part D — server/ and socket/ switch their jest
// transform from ts-jest to @swc/jest (target = each tsconfig's, exact pins,
// no way back). These tests read the configs and lockfiles as data: the jest
// transform of every server config, the socket jest.config.js default export,
// the pinned @swc versions and native binaries in both lockfiles, the absence
// of any ts-jest path, and the config Stryker's CustomJestConfigLoader would
// read (jest-config's readInitialOptions) merged with stryker.config.mjs.
// Run: node --test .claude/hooks/heavy-swc-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = (rel) => JSON.parse(readFileSync(join(REPO, rel), 'utf8'));

const TRANSFORM_KEY_SERVER = '^.+\\.(t|j)s$';
const TRANSFORM_KEY_SOCKET = '^.+\\.ts$';

const SERVER_SWC = [
  '@swc/jest',
  {
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true, useDefineForClassFields: true },
      target: 'es2023',
    },
    module: { type: 'commonjs', importInterop: 'swc' },
    sourceMaps: 'inline',
  },
];

const SOCKET_SWC = [
  '@swc/jest',
  {
    jsc: {
      parser: { syntax: 'typescript' },
      transform: { useDefineForClassFields: true },
      target: 'esnext',
    },
    sourceMaps: 'inline',
  },
];

const PKGS = ['server', 'socket'];
const lockOf = (pkg) => json(`${pkg}/package-lock.json`);
const manifestOf = (pkg) => json(`${pkg}/package.json`);

// Import socket/jest.config.js in a child and print its default export as JSON.
function socketJestConfig() {
  const url = pathToFileURL(join(REPO, 'socket', 'jest.config.js')).href;
  const src = `const c = (await import(${JSON.stringify(url)})).default; process.stdout.write(JSON.stringify(c));`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], {
    cwd: join(REPO, 'socket'),
    encoding: 'utf8',
    env,
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// --------------------------------------------------------------------- AC-54

test('AC-54: server/package.json jest.transform has exactly the ^.+\\.(t|j)s$ key, deep-equal to SERVER_SWC', () => {
  const transform = manifestOf('server').jest?.transform;
  assert.ok(transform && typeof transform === 'object', 'server/package.json has jest.transform');
  assert.deepEqual(Object.keys(transform), [TRANSFORM_KEY_SERVER]);
  assert.deepEqual(transform[TRANSFORM_KEY_SERVER], SERVER_SWC);
});

// --------------------------------------------------------------------- AC-55

test('AC-55: server/test/jest-e2e.json and server/test/db/jest.db.config.json use SERVER_SWC under the one ^.+\\.(t|j)s$ key', () => {
  for (const rel of ['server/test/jest-e2e.json', 'server/test/db/jest.db.config.json']) {
    const transform = json(rel).transform;
    assert.ok(transform && typeof transform === 'object', `${rel} has transform`);
    assert.deepEqual(Object.keys(transform), [TRANSFORM_KEY_SERVER], rel);
    assert.deepEqual(transform[TRANSFORM_KEY_SERVER], SERVER_SWC, rel);
  }
});

// --------------------------------------------------------------------- AC-56

// npm's node_modules resolution over a v2/v3 lockfile: from the package at
// `from`, look for <from>/node_modules/<name>, then walk up the nesting.
function resolveDep(packages, from, name) {
  let loc = from;
  for (;;) {
    const cand = loc ? `${loc}/node_modules/${name}` : `node_modules/${name}`;
    if (packages[cand]) return cand;
    if (!loc) return null;
    const i = loc.lastIndexOf('/node_modules/');
    loc = i === -1 ? '' : loc.slice(0, i);
  }
}

// Every lockfile package not reachable from the root's deps (dev included)
// through dependencies, optionalDependencies and peerDependencies. A `file:`
// dep is recorded as a link entry ({ resolved: '<path>', link: true }) plus a
// package entry keyed by that path: reaching the link reaches its target.
function orphans(lock) {
  const packages = lock.packages;
  const seen = new Set(['']);
  const stack = [''];
  const reach = (k) => {
    if (!packages[k] || seen.has(k)) return;
    seen.add(k);
    stack.push(k);
    if (packages[k].link === true && typeof packages[k].resolved === 'string') reach(packages[k].resolved);
  };
  while (stack.length) {
    const loc = stack.pop();
    const p = packages[loc];
    const names = new Set([
      ...Object.keys(p.dependencies ?? {}),
      ...Object.keys(p.optionalDependencies ?? {}),
      ...Object.keys(p.peerDependencies ?? {}),
      ...(loc === '' ? Object.keys(p.devDependencies ?? {}) : []),
    ]);
    for (const n of names) {
      const r = resolveDep(packages, loc, n);
      if (r) reach(r);
    }
  }
  return Object.keys(packages).filter((k) => !seen.has(k));
}

test('AC-56: ts-jest is gone from both packages — manifests, lockfile roots, every lockfile key — and no lockfile package is an orphan', () => {
  // Control: the orphan check flags a package nothing depends on.
  const control = {
    packages: {
      '': { devDependencies: { a: '1.0.0' } },
      'node_modules/a': { version: '1.0.0', dependencies: { b: '^1' } },
      'node_modules/a/node_modules/b': { version: '1.0.0' },
      'node_modules/handlebars': { version: '4.7.8' },
    },
  };
  assert.deepEqual(orphans(control), ['node_modules/handlebars']);
  // Control: a file: link reaches its target (and the target's deps), while a
  // path entry no link points at and a package nothing depends on stay orphans.
  const linked = {
    packages: {
      '': { dependencies: { c: 'file:../c' } },
      'node_modules/c': { resolved: '../c', link: true },
      '../c': { name: 'c', version: '0.0.1', dependencies: { d: '1.0.0' } },
      'node_modules/d': { version: '1.0.0' },
      '../stray': { name: 'stray', version: '0.0.1' },
      'node_modules/handlebars': { version: '4.7.8' },
    },
  };
  assert.deepEqual(orphans(linked), ['../stray', 'node_modules/handlebars']);
  for (const pkg of PKGS) {
    const m = manifestOf(pkg);
    assert.equal(Object.hasOwn(m.dependencies ?? {}, 'ts-jest'), false, `${pkg}/package.json dependencies`);
    assert.equal(Object.hasOwn(m.devDependencies ?? {}, 'ts-jest'), false, `${pkg}/package.json devDependencies`);
    const lock = lockOf(pkg);
    const root = lock.packages[''];
    assert.equal(Object.hasOwn(root.dependencies ?? {}, 'ts-jest'), false, `${pkg} lock packages[""].dependencies`);
    assert.equal(Object.hasOwn(root.devDependencies ?? {}, 'ts-jest'), false, `${pkg} lock packages[""].devDependencies`);
    assert.deepEqual(
      Object.keys(lock.packages).filter((k) => /(^|\/)ts-jest$/.test(k)),
      [],
      `${pkg}: no ts-jest key in package-lock.json`,
    );
    assert.deepEqual(orphans(lock), [], `${pkg}: every lockfile package is reachable from the root deps`);
  }
});

// --------------------------------------------------------------------- AC-57

test('AC-57: socket/jest.config.js — no preset, SOCKET_SWC transform, ESM settings kept; the test script is unchanged', () => {
  const c = socketJestConfig();
  assert.equal(Object.hasOwn(c, 'preset'), false, 'no preset');
  assert.deepEqual(c.transform, { [TRANSFORM_KEY_SOCKET]: SOCKET_SWC });
  assert.deepEqual(c.extensionsToTreatAsEsm, ['.ts']);
  assert.deepEqual(c.moduleNameMapper, { '^(\\.{1,2}/.*)\\.js$': '$1' });
  assert.equal(c.testEnvironment, 'node');
  assert.equal(c.maxWorkers, 4);
  assert.equal(manifestOf('socket').scripts.test, 'node --experimental-vm-modules node_modules/jest/bin/jest.js');
});

// --------------------------------------------------------------------- AC-58

const tarball = (name, version) => {
  const base = name.split('/').pop();
  return `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`;
};

test('AC-58: @swc/core 1.16.2 and @swc/jest 0.2.39 pinned exactly in both manifests and lockfiles, dev-only', () => {
  const pins = { '@swc/core': '1.16.2', '@swc/jest': '0.2.39' };
  for (const pkg of PKGS) {
    const m = manifestOf(pkg);
    const lock = lockOf(pkg);
    for (const [name, version] of Object.entries(pins)) {
      assert.equal(m.devDependencies?.[name], version, `${pkg}/package.json devDependencies ${name}`);
      assert.equal(Object.hasOwn(m.dependencies ?? {}, name), false, `${pkg}: ${name} is not a runtime dependency`);
      assert.equal(lock.packages[''].devDependencies?.[name], version, `${pkg} lock packages[""].devDependencies ${name}`);
      const entry = lock.packages[`node_modules/${name}`];
      assert.ok(entry, `${pkg} lock has node_modules/${name}`);
      assert.equal(entry.version, version, `${pkg} ${name} version`);
      assert.equal(entry.resolved, tarball(name, version), `${pkg} ${name} resolved`);
      assert.match(entry.integrity ?? '', /^sha512-/, `${pkg} ${name} integrity`);
    }
    const swcKeys = Object.keys(lock.packages).filter((k) => /(^|\/)node_modules\/@swc\//.test(k));
    assert.ok(swcKeys.length >= 2, `${pkg}: the lockfile has @swc packages`);
    for (const k of swcKeys) assert.equal(lock.packages[k].dev, true, `${pkg}: ${k} is dev: true`);
  }
});

// --------------------------------------------------------------------- AC-59

test('AC-59: both lockfiles carry the linux-x64 gnu and musl @swc/core 1.16.2 binaries, optional, x64/linux', () => {
  const libcOf = { '@swc/core-linux-x64-gnu': 'glibc', '@swc/core-linux-x64-musl': 'musl' };
  for (const pkg of PKGS) {
    const lock = lockOf(pkg);
    for (const [name, libc] of Object.entries(libcOf)) {
      const entry = lock.packages[`node_modules/${name}`];
      assert.ok(entry, `${pkg} lock has node_modules/${name}`);
      assert.equal(entry.version, '1.16.2', `${pkg} ${name} version`);
      assert.equal(entry.resolved, tarball(name, '1.16.2'), `${pkg} ${name} resolved`);
      assert.match(entry.integrity ?? '', /^sha512-/, `${pkg} ${name} integrity`);
      assert.equal(entry.optional, true, `${pkg} ${name} optional`);
      assert.deepEqual(entry.cpu, ['x64'], `${pkg} ${name} cpu`);
      assert.deepEqual(entry.os, ['linux'], `${pkg} ${name} os`);
      if (entry.libc !== undefined) assert.deepEqual(entry.libc, [libc], `${pkg} ${name} libc`);
    }
  }
});

// --------------------------------------------------------------------- AC-60

// In a child with cwd = the package: import stryker.config.mjs fresh (cache
// buster) with GATE_MUTATE_TESTS under test, then read the jest config the way
// Stryker's CustomJestConfigLoader does (jest-config readInitialOptions with
// the stryker jest.configFile), resolving jest-config from the package.
function strykerView(pkg, gateMutateTests, n) {
  const dir = join(REPO, pkg);
  const strykerUrl = `${pathToFileURL(join(dir, 'stryker.config.mjs')).href}?case=${n}-${Date.now()}`;
  const manifest = join(dir, 'package.json');
  const src = `
import { createRequire } from 'node:module';
const req = createRequire(${JSON.stringify(manifest)});
const { readInitialOptions } = req('jest-config');
const stryker = (await import(${JSON.stringify(strykerUrl)})).default;
const configFile = stryker.jest?.configFile;
const { config } = await readInitialOptions(configFile, { skipMultipleConfigError: true });
process.stdout.write(JSON.stringify({
  hasJest: stryker.jest !== undefined,
  configFile: configFile ?? null,
  override: stryker.jest?.config ?? null,
  read: config,
}));
`;
  const env = { ...process.env };
  for (const k of ['GATE_MUTATE_FILES', 'GATE_MUTATE_CONCURRENCY', 'GATE_MUTATE_TESTS', 'NODE_TEST_CONTEXT']) delete env[k];
  env.GATE_MUTATE_TESTS = gateMutateTests;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 0, `${pkg}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test('AC-60: Stryker reads the same transform as npm test — server (package.json jest) and socket (jest.config.js), with and without GATE_MUTATE_TESTS', () => {
  const expected = {
    server: { configFile: null, transform: { [TRANSFORM_KEY_SERVER]: SERVER_SWC } },
    socket: { configFile: 'jest.config.js', transform: { [TRANSFORM_KEY_SOCKET]: SOCKET_SWC } },
  };
  for (const pkg of PKGS) {
    // jest-config is resolved from the package; the test fails, never skips, without it.
    const req = createRequire(join(REPO, pkg, 'package.json'));
    assert.doesNotThrow(() => req.resolve('jest-config'), `${pkg}: jest-config must be installed`);
    assert.equal(typeof req('jest-config').readInitialOptions, 'function', `${pkg}: readInitialOptions`);
  }
  let n = 0;
  for (const pkg of PKGS) {
    for (const tests of ['', '["src/a.spec.ts"]']) {
      const v = strykerView(pkg, tests, n++);
      const label = `${pkg} GATE_MUTATE_TESTS=${JSON.stringify(tests)}`;
      assert.equal(v.configFile, expected[pkg].configFile, `${label}: jest.configFile`);
      const override = v.override ?? {};
      for (const k of Object.keys(override)) {
        assert.ok(['testRegex'].includes(k), `${label}: stryker jest.config only overrides testRegex, got ${k}`);
      }
      const merged = { ...v.read, ...override };
      assert.deepEqual(merged.transform, expected[pkg].transform, `${label}: merged transform`);
    }
  }
});
