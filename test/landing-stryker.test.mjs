// Fix landing-no-registro — the landing gets the frontend's Stryker kit:
// stryker.config.mjs + vitest.stryker.config.mjs (AC-8), Stryker pinned like the
// frontend with a coherent lockfile (AC-9), and eslint ignoring Stryker's
// leftovers (AC-14). Each config is loaded in a child process run in landing/
// with the env under test (landing/node_modules must be installed).
// Run: node --test .claude/hooks/landing-stryker.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const LANDING = join(REPO, 'landing');
const STRYKER_CONFIG = 'stryker.config.mjs';
const VITEST_STRYKER_CONFIG = 'vitest.stryker.config.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
// The heavy-queue config the Stryker configs read lives in HEAVY_SLOT_DIR:
// a throwaway directory without config.json, so the defaults apply.
const NO_CONFIG = mkdtempSync(join(tmpdir(), 'landing-stryker-cfg-'));
temps.push(NO_CONFIG);

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const parse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};
const field = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function splitTop(text, seps) {
  const out = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`') inCode = !inCode;
    const sep = !inCode && seps.find((s) => text.startsWith(s, i));
    if (sep) {
      out.push(cur);
      cur = '';
      i += sep.length - 1;
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// Runs `src` as an ES module in landing/ with a clean env plus `env`; prints JSON.
function child(src, env = {}) {
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('GATE_MUTATE_')) delete base[k];
  delete base.NODE_TEST_CONTEXT;
  base.HEAVY_SLOT_DIR = NO_CONFIG;
  Object.assign(base, env);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd: LANDING, encoding: 'utf8', env: base, timeout: 120_000 });
  assert.equal(r.status, 0, `child in landing/: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const href = (p) => JSON.stringify(pathToFileURL(p).href);

// landing/stryker.config.mjs as loaded with `env`, gateStrykerOptions(env) of
// the same env, and which of `files` Stryker's FileMatcher puts under disableTypeChecks.
function loadStryker(env, files = []) {
  const matcher = join(LANDING, 'node_modules', '@stryker-mutator', 'core', 'dist', 'src', 'config', 'file-matcher.js');
  if (files.length) assert.ok(existsSync(matcher), 'landing: Stryker must be installed (npm install in landing/) to check the glob');
  return child(
    `
const config = (await import(${href(join(LANDING, STRYKER_CONFIG))})).default;
const { gateStrykerOptions } = await import(${href(join(HOOKS, 'stryker-gate-options.mjs'))});
const gate = gateStrykerOptions(process.env);
const files = ${JSON.stringify(files)};
let matched = null;
if (files.length) {
  const { FileMatcher } = await import(${href(matcher)});
  const m = new FileMatcher(config.disableTypeChecks);
  matched = files.filter((f) => m.matches(f));
}
process.stdout.write(JSON.stringify({ config, gate, matched }));
`,
    env,
  );
}

// The `test` block of a Vite/Vitest config file of landing/, resolved by Vite
// itself with `configEnv`.
function resolvedTest(file, configEnv, env) {
  return child(
    `
const { loadConfigFromFile } = await import('vite');
const r = await loadConfigFromFile(${JSON.stringify(configEnv)}, ${JSON.stringify(join(LANDING, file))}, ${JSON.stringify(LANDING)});
process.stdout.write(JSON.stringify({ test: r?.config?.test ?? null }));
`,
    env,
  ).test;
}

const envOf = (cell) =>
  Object.fromEntries(
    spans(cell)
      .map((s) => /^(GATE_MUTATE_\w+)=(.*)$/.exec(s))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );

// ------------------------------------------------------------------- AC-8

const AC8 = specRows('landing-no-registro', 'AC-8');
const CASE = 'config / ambiente';
// "{mode: 'test', command: 'serve'}" as the row writes it.
const configEnvOf = (cell) => {
  const m = /mode: '(\w+)', command: '(\w+)'/.exec(cell);
  return m ? { mode: m[1], command: m[2] } : null;
};

for (const row of AC8) {
  test(`AC-8.${row.ex}: landing Stryker kit — ${row[CASE]} → ${row['esperado']}`, { timeout: 180_000 }, () => {
    const caso = row[CASE];
    const want = row['esperado'];
    // Vitest config resolved by Vite: "`vitest.stryker.config.mjs` resolvido (...)" or "idem".
    if (/resolvido|^idem/.test(caso.trim())) {
      assert.ok(existsSync(join(LANDING, VITEST_STRYKER_CONFIG)), `landing/${VITEST_STRYKER_CONFIG} exists`);
      const configEnv = configEnvOf(caso) ?? configEnvOf(AC8.find((r) => configEnvOf(r[CASE]))[CASE]);
      const env = envOf(caso);
      const got = resolvedTest(VITEST_STRYKER_CONFIG, configEnv, env);
      if (/igual ao de `vite\.config\.ts`/.test(want)) {
        assert.deepEqual(got, resolvedTest('vite.config.ts', configEnv, env), 'test block of vite.config.ts');
        return;
      }
      for (const clause of splitTop(want, ['; '])) {
        let m;
        if ((m = /^`([\w.]+) = (.+)`$/.exec(clause))) assert.deepEqual(field({ test: got }, m[1]), parse(m[2]), m[1]);
        else if ((m = /^`([\w.]+)` = `(.+)`$/.exec(clause))) assert.deepEqual(field({ test: got }, m[1]), parse(m[2]), m[1]);
        else assert.fail(`unknown esperado clause: ${clause}`);
      }
      return;
    }
    assert.ok(existsSync(join(LANDING, STRYKER_CONFIG)), `landing/${STRYKER_CONFIG} exists`);
    const env = envOf(caso);
    let m;
    if ((m = /^`([\w.]+)` casa `([^`]+)`, não casa `([^`]+)`$/.exec(want.trim()))) {
      const { config, matched } = loadStryker(env, [m[2], m[3]]);
      assert.equal(typeof config[m[1]], 'string', `${m[1]} is a glob`);
      assert.deepEqual(matched, [m[2]], `${m[1]} matches only ${m[2]}`);
      return;
    }
    const { config, gate } = loadStryker(env);
    if (/iguais aos de `gateStrykerOptions\(env\)`/.test(want)) {
      const fields = spans(want).filter((s) => !s.startsWith('gateStrykerOptions'));
      for (const f of fields) assert.deepEqual(config[f], gate[f], `${f} as gateStrykerOptions(env)`);
      return;
    }
    if ((m = /^`(\w+): (.+)`$/.exec(want.trim()))) {
      assert.deepEqual(field(config, m[1]), parse(m[2]), m[1]);
      return;
    }
    const fields = spans(caso);
    const values = spans(want).map(parse);
    assert.equal(fields.length, values.length, 'one expected value per field');
    fields.forEach((f, i) => assert.deepEqual(field(config, f), values[i], f));
  });
}

// ------------------------------------------------------------------- AC-9

const AC9 = specRows('landing-no-registro', 'AC-9');
const CHECK = 'verificação (JSON parseado)';
const json = (rel) => JSON.parse(readFileSync(join(REPO, rel), 'utf8'));
// `devDependencies["@x/y"]`, `packages["node_modules/@x/y"].version`, `packages[""].devDependencies`.
const access = (obj, expr) => [...expr.matchAll(/^(\w+)|\["([^"]*)"\]|\.(\w+)/g)].reduce((o, m) => (o == null ? undefined : o[m[1] ?? m[2] ?? m[3]]), obj);
const checkOf = (row) => {
  const [file, expr] = spans(row[CHECK]);
  return { file, expr, got: access(json(file), expr) };
};
const EXACT = /^\d+\.\d+\.\d+$/;

for (const row of AC9) {
  test(`AC-9.${row.ex}: ${row[CHECK]} → ${row['esperado']}`, () => {
    const { expr, got } = checkOf(row);
    const want = row['esperado'];
    let m;
    if ((m = /^igual ao do `([^`]+)`, formato `x\.y\.z` exato$/.exec(want.trim()))) {
      const ref = access(json(m[1]), expr);
      assert.ok(EXACT.test(String(ref)), `${m[1]} ${expr} is an exact x.y.z: ${ref}`);
      assert.equal(got, ref, `${expr} equals ${m[1]}`);
      assert.match(String(got), EXACT);
      return;
    }
    if ((m = /^igual a \((\w)\)$/.exec(want.trim()))) {
      const other = AC9.find((r) => r.ex === m[1]);
      const ref = checkOf(other).got;
      assert.ok(ref !== undefined, `row ${m[1]} has a value`);
      assert.equal(got, ref);
      return;
    }
    if (/^contém as duas chaves com as mesmas versões$/.test(want.trim())) {
      // The two keys of the rows that read package.json devDependencies directly.
      const keyed = AC9.map(checkOf).filter((c) => /^devDependencies\["/.test(c.expr));
      assert.equal(keyed.length, 2, 'two devDependencies rows');
      for (const c of keyed) {
        const key = /\["([^"]+)"\]/.exec(c.expr)[1];
        assert.ok(c.got !== undefined, `${c.file} declares ${key}`);
        assert.equal((got ?? {})[key], c.got, `lockfile root devDependencies ${key}`);
      }
      return;
    }
    assert.fail(`unknown esperado: ${want}`);
  });
}

// ------------------------------------------------------------------ AC-14

// What a dead mutation run leaves in landing/: the report, the sandbox and the
// vitest-runner setup file. Each sample is a lintable file under that leftover.
const LEFTOVERS = ['reports/mutation/x.js', '.stryker-tmp/sandbox-1/src/App.tsx', 'stryker-setup-1234.js'];

test('AC-14: landing eslint config, loaded as a module, globally ignores reports/, .stryker-tmp/ and stryker-setup-*.js — and still lints src', { timeout: 120_000 }, () => {
  const out = child(`
const { ESLint } = await import('eslint');
const config = (await import(${href(join(LANDING, 'eslint.config.js'))})).default;
const eslint = new ESLint({ cwd: ${JSON.stringify(LANDING)} });
const paths = ${JSON.stringify([...LEFTOVERS, 'src/App.tsx'])};
const ignored = {};
for (const p of paths) ignored[p] = await eslint.isPathIgnored(${JSON.stringify(LANDING)} + '/' + p);
process.stdout.write(JSON.stringify({ isArray: Array.isArray(config), ignored }));
`);
  assert.equal(out.isArray, true, 'eslint.config.js exports a flat config array');
  for (const p of LEFTOVERS) assert.equal(out.ignored[p], true, `${p} is ignored`);
  assert.equal(out.ignored['src/App.tsx'], false, 'src stays linted');
});
