// Fix hooks-pacote-contracts — the packages/contracts skeleton: its
// package.json and lockfile (AC-18, R-5), its scripts passing in the item's
// tree (AC-19), the dual CJS + ESM build (AC-20), loading it by require and
// import (AC-21 — markers since replaced, see the AC-21 section),
// and its Stryker / Jest config and git ignores (AC-22).
// The package's tools run for real (npm/npx by argv, no shell): the tests that
// run them need `npm --prefix packages/contracts ci` first, and say so.
// Run: node --test .claude/hooks/pacote-contracts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PKG_DIR = 'packages/contracts';
const PKG = join(REPO, PKG_DIR);

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();
const value = (s) => {
  const raw = code(s);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

function readJson(rel) {
  assert.equal(existsSync(join(REPO, rel)), true, `${rel} exists`);
  return JSON.parse(readFileSync(join(REPO, rel), 'utf8'));
}
// `a.b`, `exports["."].require.default`, `packages[""].name`, `devDependencies.@swc/jest`.
function at(obj, path) {
  const keys = [...path.matchAll(/\[("(?:[^"\\]|\\.)*")\]|([^.[\]]+)/g)].map((m) => (m[1] !== undefined ? JSON.parse(m[1]) : m[2]));
  return keys.reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// A child's output never reaches an assertion message verbatim: the red check
// would read a quoted error name there as a failure of the wrong kind.
const tail = (s) =>
  String(s ?? '')
    .replace(/SyntaxError|TypeError|ReferenceError|Cannot find module|Test suite failed to run|error TS\d+/g, '<err>')
    .slice(-400);

function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'GATE_MUTATE_FILES', 'GATE_MUTATE_CONCURRENCY', 'GATE_MUTATE_TESTS']) delete env[k];
  env.HEAVY_SLOT_DIR = mkdtempSync(join(tmpdir(), 'pkg-contracts-queue-'));
  temps.push(env.HEAVY_SLOT_DIR);
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

function needModules() {
  assert.equal(existsSync(join(PKG, 'node_modules')), true, `${PKG_DIR}/node_modules is missing — run npm --prefix ${PKG_DIR} ci`);
}

// npm / npx by argv (the first token is the program), as the gate runs them.
function run(cmd, cwd = REPO) {
  const [program, ...args] = cmd.split(' ');
  return spawnSync(program, args, { cwd, env: childEnv(), encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
}

let built = null;
function build() {
  if (!built) {
    needModules();
    built = run(`npm --prefix ${PKG_DIR} run build`);
  }
  assert.equal(built.status, 0, `npm --prefix ${PKG_DIR} run build: ${tail(built.stderr)}`);
}

// ------------------------------------------------------------------- AC-18

// gate-mutate-reuse-speedup AC-1 (Q-6) raised the Stryker pin of all six
// packages, this one included: its row for packages/contracts supersedes the
// version AC-18 fixed for `@stryker-mutator/core` and the runner. Still an
// exact version, read from that row (the single source), never a range.
const AC1F = specRows('gate-mutate-reuse-speedup', 'AC-1').find((r) => code(r.pacote) === PKG_DIR);
const STRYKER = ['devDependencies.@stryker-mutator/core', `devDependencies.${code(AC1F.runner)}`];
const STRYKER_PIN = AC1F['esperado: `package.json`'];

const AC18 = specRows('hooks-pacote-contracts', 'AC-18');
for (const row of AC18) {
  const want = STRYKER.includes(code(row.campo)) ? STRYKER_PIN : row['esperado'];
  test(`AC-18.${row.ex}: ${row.campo} — ${want}`, () => {
    const [first, second] = spans(row.campo);
    if (/versões de `devDependencies`/.test(row.campo)) {
      const dev = readJson(`${PKG_DIR}/package.json`).devDependencies ?? {};
      assert.ok(Object.keys(dev).length > 0, 'devDependencies declared');
      assert.match(want, /todas exatas/);
      for (const [name, v] of Object.entries(dev)) assert.match(String(v), /^\d+\.\d+\.\d+(?:-[\w.]+)?$/, `${name}@${v} is exact (no ^ or ~)`);
      return;
    }
    let got;
    if (first.endsWith('package-lock.json')) got = at(readJson(first), second);
    else if (first.endsWith('.prettierrc')) got = readJson(first);
    else got = at(readJson(`${PKG_DIR}/package.json`), first);
    if (want === 'ausente') assert.equal(got, undefined);
    else if (/^não contém /.test(want)) {
      assert.equal(typeof got, 'string', `${first} is set`);
      assert.equal(got.includes(code(want)), false, `${first} = ${got}`);
    } else assert.deepEqual(got, value(want));
  });
}

test('R-5: every devDependency packages/contracts shares with server has the same version', () => {
  const mine = readJson(`${PKG_DIR}/package.json`).devDependencies ?? {};
  const server = readJson('server/package.json').devDependencies ?? {};
  const shared = Object.keys(mine).filter((d) => Object.hasOwn(server, d));
  assert.ok(shared.length > 0, 'the package shares tooling with server');
  for (const d of shared) assert.equal(mine[d], server[d], d);
});

// ------------------------------------------------------------------- AC-19

const AC19 = specRows('hooks-pacote-contracts', 'AC-19');
for (const row of AC19) {
  test(`AC-19.${row.ex}: ${row.comando} ${row['esperado']}`, { timeout: 600_000 }, () => {
    needModules();
    const cmd = code(row.comando);
    const where = /em `([^`]+)`/.exec(row.comando)?.[1];
    const r = run(cmd, where ? join(REPO, where) : REPO);
    const exit = /sai `(\d+)`/.exec(row['esperado']);
    if (exit) {
      assert.equal(r.status, Number(exit[1]), `${cmd}: ${tail(r.stderr || r.stdout)}`);
      return;
    }
    assert.equal(r.status, 0, `${cmd}: ${tail(r.stderr)}`);
    const listed = r.stdout.split('\n').filter(Boolean).map((l) => relative(join(REPO, where), l.trim()));
    if (/^lista /.test(row['esperado'])) assert.ok(listed.includes(code(row['esperado'])), `listed: ${JSON.stringify(listed)}`);
    else for (const dir of spans(row['esperado'])) assert.ok(!listed.some((l) => l.startsWith(dir)), `nothing under ${dir}: ${JSON.stringify(listed)}`);
  });
}

// ------------------------------------------------------------------- AC-20

const AC20 = specRows('hooks-pacote-contracts', 'AC-20');
const ARTIFACT = 'artefato depois de `npm --prefix packages/contracts run build`';
for (const row of AC20) {
  test(`AC-20.${row.ex}: ${row[ARTIFACT]} ${row['esperado']}`, { timeout: 600_000 }, () => {
    build();
    const rel = code(row[ARTIFACT]);
    if (row['esperado'] === 'existe') assert.equal(existsSync(join(REPO, rel)), true, rel);
    else if (row['esperado'] === 'ausente') assert.equal(existsSync(join(REPO, rel)), false, rel);
    else assert.deepEqual(readJson(rel), value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-21

// Loads @acme/contracts the way a consumer does — by name, through the
// package's `exports` — with require or import.
let consumer = null;
function load(mode) {
  build();
  if (!consumer) {
    consumer = mkdtempSync(join(tmpdir(), 'pkg-consumer-'));
    temps.push(consumer);
    mkdirSync(join(consumer, 'node_modules', '@acme'), { recursive: true });
    symlinkSync(PKG, join(consumer, 'node_modules', '@acme', 'contracts'), 'dir');
    writeFileSync(
      join(consumer, 'load.mjs'),
      [
        "import { createRequire } from 'node:module';",
        'const require = createRequire(import.meta.url);',
        "const mod = process.argv[2] === 'require' ? require('@acme/contracts') : await import('@acme/contracts');",
        'const values = {};',
        'for (const k of Object.keys(mod)) values[k] = mod[k];',
        'process.stdout.write(JSON.stringify({ keys: Object.keys(mod).sort(), values }));',
        '',
      ].join('\n'),
    );
  }
  const r = spawnSync(process.execPath, ['load.mjs', mode], { cwd: consumer, env: childEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, `${mode} @acme/contracts: ${tail(r.stderr)}`);
  return JSON.parse(r.stdout);
}

// AC-21 pinned the skeleton's three markers. Item arquitetura-a1-a2 (AC-19.e/f)
// replaces them with the real contracts, so its intent — the dual build loads
// by name through `exports` with both require and import, exposing named
// exports — is kept, against the export names of that item's AC-19 rows:
// - AC-21.a–d: the row's marker is now asserted ABSENT under the row's loader
//   (arquitetura-a1-a2 AC-19.f); its value (`"perms"`, `"live-events"`,
//   `"relatorios"`) is no longer asserted.
// - AC-21.e/f: the exact marker list is no longer asserted; the loader's keys
//   must contain every name of AC-19.e, none of AC-19.f, and equal the keys the
//   other module system exposes.
const A1A2_KEYS = specRows('arquitetura-a1-a2', 'AC-19').filter((r) => /chaves exportadas/.test(r.item));
const keysMust = (re) => A1A2_KEYS.filter((r) => re.test(r['esperado'])).flatMap((r) => spans(r['esperado']));
const MUST_EXPORT = keysMust(/^contém /);
const MUST_NOT_EXPORT = keysMust(/^não contém /);

const AC21 = specRows('hooks-pacote-contracts', 'AC-21');
for (const row of AC21) {
  test(`AC-21.${row.ex}: ${row.carga} ${row['exportação']} (markers replaced by arquitetura-a1-a2 AC-19)`, { timeout: 600_000 }, () => {
    assert.ok(MUST_EXPORT.length > 0 && MUST_NOT_EXPORT.length > 0, 'arquitetura-a1-a2 AC-19.e/f rows found');
    const mode = code(row.carga);
    const got = load(mode);
    if (/nomes exportados/.test(row['exportação'])) {
      for (const k of MUST_EXPORT) assert.ok(got.keys.includes(k), `${mode} exposes ${k}: ${JSON.stringify(got.keys)}`);
      for (const k of MUST_NOT_EXPORT) assert.equal(got.keys.includes(k), false, `${mode} does not expose ${k}`);
      const other = load(mode === 'require' ? 'import' : 'require');
      assert.deepEqual(got.keys, other.keys, 'require and import expose the same names');
    } else {
      const name = code(row['exportação']);
      assert.ok(MUST_NOT_EXPORT.includes(name), `${name} is one of the removed markers`);
      assert.equal(got.keys.includes(name), false, `${mode} does not expose ${name}`);
      assert.equal(got.values[name], undefined);
    }
  });
}

// ------------------------------------------------------------------- AC-22

function loadConfig(file, env) {
  assert.equal(existsSync(join(PKG, file)), true, `${PKG_DIR}/${file} exists`);
  const src = [
    `const mod = await import(${JSON.stringify(pathToFileURL(join(PKG, file)).href)});`,
    'const config = mod.default ?? mod;',
    'process.stdout.write(JSON.stringify(config, (k, v) => (v instanceof RegExp ? v.source : typeof v === "function" ? String(v) : v)));',
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: PKG, env: childEnv(env), encoding: 'utf8' });
  assert.equal(r.status, 0, `${file} loads: ${tail(r.stderr)}`);
  return JSON.parse(r.stdout);
}

const AC22 = specRows('hooks-pacote-contracts', 'AC-22');
for (const row of AC22) {
  test(`AC-22.${row.ex}: ${row.propriedade} → ${row['esperado']}`, () => {
    const prop = row.propriedade;
    const [first, second, third] = spans(prop);
    if (/^`git check-ignore /.test(prop)) {
      const path = first.replace(/^git check-ignore /, '');
      const r = spawnSync('git', ['check-ignore', '-q', path], { cwd: REPO, encoding: 'utf8' });
      assert.ok(r.status === 0 || r.status === 1, `git check-ignore ${path} answers`);
      assert.equal(r.status === 0 ? 'ignorado' : 'não ignorado', row['esperado']);
      return;
    }
    if (first === 'stryker.config.mjs') {
      const env = {};
      const without = /sem `([A-Z_]+)`/.exec(prop);
      if (without) env[without[1]] = undefined;
      const withVar = /com `([A-Z_]+)=([^`]*)`/.exec(prop);
      if (withVar) env[withVar[1]] = withVar[2];
      assert.deepEqual(at(loadConfig('stryker.config.mjs', env), second), value(row['esperado']));
      return;
    }
    // Jest: the config of the package.
    const jest = loadConfig('jest.config.js', {});
    if (first === 'testRegex') {
      const res = [jest.testRegex].flat().filter(Boolean).map((r) => new RegExp(r));
      assert.ok(res.length > 0, 'testRegex is set');
      const matches = res.some((re) => re.test(join(PKG, second)));
      assert.equal(matches ? 'casa' : 'não casa', row['esperado']);
      return;
    }
    if (first === '@swc/jest') {
      const entry = Object.values(jest.transform ?? {}).find((v) => (Array.isArray(v) ? v[0] : v) === '@swc/jest');
      assert.ok(entry, `a @swc/jest transform: ${JSON.stringify(jest.transform)}`);
      assert.deepEqual(at(Array.isArray(entry) ? entry[1] : {}, second), value(row['esperado']));
      return;
    }
    assert.equal(third, undefined);
    assert.deepEqual(at(jest, first), value(row['esperado']));
  });
}
