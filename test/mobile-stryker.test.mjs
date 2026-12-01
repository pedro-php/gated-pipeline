// Item mobile-expo-fundacao, AC-8 — mobile/stryker.config.mjs follows the server's
// (Jest, inPlace, stryker-gate-options.mjs, escaped testRegex) and the mobile Jest
// runs with the jest-expo preset. Each config is loaded in a child process run in
// mobile/ with the env under test (mobile/node_modules must be installed).
// Run: node --test .claude/hooks/mobile-stryker.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const MOBILE = join(REPO, 'mobile');
const STRYKER_CONFIG = 'stryker.config.mjs';
const SLUG = 'mobile-expo-fundacao';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const NO_CONFIG = mkdtempSync(join(tmpdir(), 'mobile-stryker-cfg-'));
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

function run(src, env = {}, cwd = MOBILE) {
  assert.ok(existsSync(cwd), `${cwd} exists`);
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('GATE_MUTATE_')) delete base[k];
  delete base.NODE_TEST_CONTEXT;
  base.HEAVY_SLOT_DIR = NO_CONFIG;
  Object.assign(base, env);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd, encoding: 'utf8', env: base, timeout: 120_000 });
  assert.equal(r.status, 0, `child in mobile/: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const href = (p) => JSON.stringify(pathToFileURL(p).href);

function loadStryker(env) {
  assert.ok(existsSync(join(MOBILE, STRYKER_CONFIG)), `mobile/${STRYKER_CONFIG} exists`);
  return run(
    `
const config = (await import(${href(join(MOBILE, STRYKER_CONFIG))})).default;
const { gateStrykerOptions } = await import(${href(join(HOOKS, 'stryker-gate-options.mjs'))});
process.stdout.write(JSON.stringify({ config, gate: gateStrykerOptions(process.env) }));
`,
    env,
  );
}

const envOf = (cell) =>
  Object.fromEntries(
    spans(cell)
      .map((s) => /^(GATE_MUTATE_\w+)=(.*)$/.exec(s))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );

const CASE = 'config / ambiente';

for (const row of specRows('mobile-expo-fundacao', 'AC-8')) {
  test(`AC-8.${row.ex}: mobile Stryker kit — ${row[CASE]} → ${row['esperado']}`, { timeout: 180_000 }, () => {
    const caso = row[CASE];
    const want = row['esperado'].trim();
    let m;
    if (/--showConfig/.test(caso)) {
      assert.ok(existsSync(join(MOBILE, 'node_modules')), 'mobile/node_modules is installed (npm ci in mobile/)');
      const shown = run(
        `
import { spawnSync } from 'node:child_process';
const r = spawnSync('npx', ['jest', '--showConfig'], { cwd: process.cwd(), encoding: 'utf8' });
if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(1); }
process.stdout.write(JSON.stringify(JSON.parse(r.stdout)));
`,
      );
      const cfg = shown.configs?.[0] ?? {};
      const transforms = JSON.stringify(cfg.transform ?? {});
      assert.match(transforms, /jest-expo/, 'the transform comes from the jest-expo preset');
      assert.ok(cfg.testEnvironment, 'testEnvironment of the preset is set');
      assert.match(String(cfg.testEnvironment), /jest-expo|node|jsdom/, 'testEnvironment');
      assert.equal(cfg.testTimeout, undefined, 'no global testTimeout');
      assert.equal(shown.globalConfig?.testTimeout, undefined, 'no global testTimeout (global config)');
      return;
    }
    const env = envOf(caso);
    const { config, gate } = loadStryker(env);
    if ((m = /^`new RegExp\(jest\.config\.testRegex\)` casa `([^`]+)`, não casa `([^`]+)`(?:; `enableFindRelatedTests: (\w+)`)?$/.exec(want))) {
      const re = new RegExp(config.jest.config.testRegex);
      assert.ok(re.test(m[1]), `${config.jest.config.testRegex} matches ${m[1]}`);
      assert.ok(!re.test(m[2]), `${config.jest.config.testRegex} does not match ${m[2]}`);
      if (m[3] !== undefined) assert.equal(config.jest.enableFindRelatedTests, parse(m[3]), 'enableFindRelatedTests');
      return;
    }
    if (/iguais aos de `gateStrykerOptions\(env\)`/.test(want)) {
      const head = want.split(';')[0];
      const fields = spans(head).filter((s) => !s.startsWith('gateStrykerOptions'));
      assert.ok(fields.length >= 5, `fields in the row: ${JSON.stringify(fields)}`);
      for (const f of fields) {
        const key = f.replace(/^jest\./, '');
        const got = field(config, f);
        assert.deepEqual(got, field(f.startsWith('jest.') ? { enableFindRelatedTests: gate.enableFindRelatedTests } : gate, key), `${f} as gateStrykerOptions(env)`);
      }
      const rest = /`(jest\.config)` = `(.+)`/.exec(want);
      assert.ok(rest, 'the row also pins jest.config');
      assert.deepEqual(field(config, rest[1]), parse(rest[2]), rest[1]);
      return;
    }
    if ((m = /^`(\w+): (.+)`$/.exec(want))) {
      assert.deepEqual(field(config, m[1]), parse(m[2]), m[1]);
      return;
    }
    if ((m = /^`([\w.]+)` = `(.+)`$/.exec(want))) {
      assert.deepEqual(field(config, m[1]), parse(m[2]), m[1]);
      return;
    }
    const fields = spans(caso);
    const values = spans(want).map(parse);
    assert.equal(fields.length, values.length, 'one expected value per field');
    fields.forEach((f, i) => assert.deepEqual(field(config, f), values[i], f));
  });
}
