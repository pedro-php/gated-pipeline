// Fix heavy-step-queue — a lighter Stryker in server/, socket/ and frontend/:
// runner reuse cap, per-runner heap, concurrency from env, and
// disableTypeChecks limited to the mutated files gate-mutate passes in
// GATE_MUTATE_FILES. Each config is imported in a child process with the env
// under test; the glob is checked with Stryker's own FileMatcher.
// Run: node --test .claude/hooks/heavy-stryker-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PKGS = ['server', 'socket', 'frontend'];

// The heavy-queue configuration the configs read (pipeline-exemplos-autonomia
// AC-51/AC-52) lives in the queue directory. Every load gets a throwaway one,
// never this machine's: NO_CONFIG has no config.json, so the defaults apply.
const queueDir = () => mkdtempSync(join(tmpdir(), 'heavy-stryker-cfg-'));
const NO_CONFIG = queueDir();
function configDir(config) {
  const dir = queueDir();
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config, null, 2) + '\n');
  return dir;
}

// Import <pkg>/stryker.config.mjs with `env` and print what the test needs.
// With `files`, also ask Stryker's FileMatcher (path.resolve from the package +
// minimatch, dot) which of them the disableTypeChecks pattern matches.
function loadConfig(pkg, env = {}, files = []) {
  const dir = join(REPO, pkg);
  const matcher = join(dir, 'node_modules', '@stryker-mutator', 'core', 'dist', 'src', 'config', 'file-matcher.js');
  if (files.length) assert.ok(existsSync(matcher), `${pkg}: Stryker must be installed (npm install) to check the glob`);
  const src = `
const config = (await import(${JSON.stringify(pathToFileURL(join(dir, 'stryker.config.mjs')).href)})).default;
const files = ${JSON.stringify(files)};
let matched = null;
if (files.length) {
  const { FileMatcher } = await import(${JSON.stringify(pathToFileURL(matcher).href)});
  const m = new FileMatcher(config.disableTypeChecks);
  matched = files.filter((f) => m.matches(f));
}
process.stdout.write(JSON.stringify({
  maxTestRunnerReuse: config.maxTestRunnerReuse ?? null,
  testRunnerNodeArgs: config.testRunnerNodeArgs ?? null,
  concurrency: config.concurrency ?? null,
  disableTypeChecks: config.disableTypeChecks ?? null,
  matched,
}));
`;
  const base = { ...process.env };
  for (const k of ['GATE_MUTATE_FILES', 'GATE_MUTATE_CONCURRENCY', 'GATE_MUTATE_TESTS', 'NODE_TEST_CONTEXT']) delete base[k];
  base.HEAVY_SLOT_DIR = NO_CONFIG;
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: dir, encoding: 'utf8', env: base });
  assert.equal(r.status, 0, `${pkg}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// --------------------------------------------------------------------- AC-31

test('AC-31: the three configs export maxTestRunnerReuse: 25', () => {
  for (const pkg of PKGS) assert.equal(loadConfig(pkg).maxTestRunnerReuse, 25, pkg);
});

// --------------------------------------------------------------------- AC-32

test('AC-32: testRunnerNodeArgs caps the heap at 1536 MB per runner; socket keeps --experimental-vm-modules first', () => {
  assert.deepEqual(loadConfig('server').testRunnerNodeArgs, ['--max-old-space-size=1536']);
  assert.deepEqual(loadConfig('frontend').testRunnerNodeArgs, ['--max-old-space-size=1536']);
  assert.deepEqual(loadConfig('socket').testRunnerNodeArgs, ['--experimental-vm-modules', '--max-old-space-size=1536']);
});

// --------------------------------------------------------------------- AC-33

// Updated by pipeline-exemplos-autonomia AC-51: the variable can only TIGHTEN
// the limit. A value above the configured one (default 4) is ignored.
test('AC-33: concurrency is GATE_MUTATE_CONCURRENCY when it is an integer from 1 up to the configured value, else 4', () => {
  const cases = [
    [undefined, 4],
    ['', 4],
    ['0', 4],
    ['abc', 4],
    ['-3', 4],
    ['1.5', 4],
    ['1', 1],
    ['2', 2],
    ['4', 4],
  ];
  for (const pkg of PKGS) {
    for (const [value, want] of cases) {
      assert.equal(loadConfig(pkg, { GATE_MUTATE_CONCURRENCY: value }).concurrency, want, `${pkg} GATE_MUTATE_CONCURRENCY=${value}`);
    }
  }
});

test('AC-51: GATE_MUTATE_CONCURRENCY above the default never raises the Stryker concurrency', () => {
  for (const pkg of PKGS) {
    for (const value of ['5', '7', '16', '64']) {
      assert.equal(loadConfig(pkg, { GATE_MUTATE_CONCURRENCY: value }).concurrency, 4, `${pkg} GATE_MUTATE_CONCURRENCY=${value}`);
    }
  }
});

test('AC-52: the three Stryker configs take their concurrency from mutateConcurrency of the heavy-queue config file', () => {
  const two = configDir({ mutateConcurrency: 2 });
  const nine = configDir({ mutateConcurrency: 9 });
  for (const pkg of PKGS) {
    assert.equal(loadConfig(pkg, { HEAVY_SLOT_DIR: two }).concurrency, 2, `${pkg}: file says 2`);
    assert.equal(loadConfig(pkg, { HEAVY_SLOT_DIR: nine }).concurrency, 9, `${pkg}: the file may go above the default`);
  }
});

test('AC-52 AC-51: over the config file, GATE_MUTATE_CONCURRENCY only tightens — below the file wins, above is ignored', () => {
  const six = configDir({ mutateConcurrency: 6 });
  const cases = [
    ['3', 3],
    ['6', 6],
    ['7', 6],
    ['abc', 6],
  ];
  for (const pkg of PKGS) {
    for (const [value, want] of cases) {
      assert.equal(loadConfig(pkg, { HEAVY_SLOT_DIR: six, GATE_MUTATE_CONCURRENCY: value }).concurrency, want, `${pkg} file 6, env ${value}`);
    }
  }
});

test('AC-52 AC-51: an invalid mutateConcurrency in the file (out of 1–16, not an integer, a string) leaves the default 4', () => {
  for (const bad of [0, 17, 2.5, '3']) {
    const dir = configDir({ mutateConcurrency: bad });
    for (const pkg of PKGS) {
      assert.equal(loadConfig(pkg, { HEAVY_SLOT_DIR: dir }).concurrency, 4, `${pkg} mutateConcurrency=${JSON.stringify(bad)}`);
    }
  }
});

// --------------------------------------------------------------------- AC-34

test('AC-34: GATE_MUTATE_FILES=["src/a.ts"] — disableTypeChecks matches src/a.ts and not src/b.ts nor src/a.spec.ts', () => {
  for (const pkg of PKGS) {
    const c = loadConfig(pkg, { GATE_MUTATE_FILES: JSON.stringify(['src/a.ts']) }, ['src/a.ts', 'src/b.ts', 'src/a.spec.ts', 'src/x/a.ts', 'a.ts']);
    assert.equal(typeof c.disableTypeChecks, 'string', `${pkg}: a glob`);
    assert.deepEqual(c.matched, ['src/a.ts'], pkg);
  }
});

// --------------------------------------------------------------------- AC-35

const SPECIAL = [
  'src/a.ts',
  'src/app/[id]/page.tsx',
  'src/(group)/layout.tsx',
  'src/x{a,b}.ts',
  'src/one,two.ts',
  'src/star*.ts',
  'src/q?.ts',
  'src/!bang.ts',
  'src/plus+@at.ts',
  'src/deep/.hidden.ts',
];
const DECOYS = [
  'src/b.ts',
  'src/a.spec.ts',
  'src/app/i/page.tsx',
  'src/app/d/page.tsx',
  'src/group/layout.tsx',
  'src/xa.ts',
  'src/xb.ts',
  'src/one.ts',
  'src/starX.ts',
  'src/star.ts',
  'src/q1.ts',
  'src/bang.ts',
  'src/plus@at.ts',
  'src/plusplus@at.ts',
  'src/deep/hidden.ts',
];

test('AC-35: several files — the glob matches exactly them, special glob characters escaped', () => {
  for (const pkg of PKGS) {
    const c = loadConfig(pkg, { GATE_MUTATE_FILES: JSON.stringify(SPECIAL) }, [...SPECIAL, ...DECOYS]);
    assert.deepEqual([...c.matched].sort(), [...SPECIAL].sort(), pkg);
  }
});

test('AC-35: property — any list of names over glob-special characters matches exactly itself', () => {
  let seed = 11;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const alphabet = 'ab[](){},*?!+@.-_';
  const name = () => `src/${Array.from({ length: 1 + rnd(8) }, () => alphabet[rnd(alphabet.length)]).join('')}.ts`;
  for (let round = 0; round < 12; round++) {
    const picked = [...new Set(Array.from({ length: 1 + rnd(4) }, name))];
    const others = [...new Set(Array.from({ length: 8 }, name))].filter((f) => !picked.includes(f));
    const pkg = PKGS[round % PKGS.length];
    const c = loadConfig(pkg, { GATE_MUTATE_FILES: JSON.stringify(picked) }, [...picked, ...others]);
    assert.deepEqual([...c.matched].sort(), [...picked].sort(), `${pkg}: ${JSON.stringify(picked)} vs ${JSON.stringify(others)}`);
  }
});

// --------------------------------------------------------------------- AC-36

test('AC-36: GATE_MUTATE_FILES absent, empty or [] — disableTypeChecks is false', () => {
  for (const pkg of PKGS) {
    for (const value of [undefined, '', '[]']) {
      assert.equal(loadConfig(pkg, { GATE_MUTATE_FILES: value }).disableTypeChecks, false, `${pkg} GATE_MUTATE_FILES=${value}`);
    }
  }
});
