// Item mobile-expo-foundation — the pipeline sees `mobile/` like the other apps:
// the registry entry (AC-1), packageDirOf (AC-2), the path class (AC-3) and the
// rule that no other package changes behaviour (R-3). The approved example rows
// are the cases (specRows); each row's cells are read by a small interpreter.
// Run: node --test .claude/hooks/mobile-registry.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages, packageDirOf } from './packages.mjs';
import { classifyPath } from './state.mjs';
import { riskAxes } from './risk-paths.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = (prefix = 'mobile-reg-') => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  temps.push(root);
  return root;
};
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();
const parse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};
const value = (s) => parse(code(s));
const field = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const matches = (matcher, p) => (typeof matcher === 'function' ? Boolean(matcher(p)) : matcher instanceof RegExp ? matcher.test(p) : false);

const repoRegistry = () => loadPackages(REPO).entries;
const mobileEntry = (registry = repoRegistry()) => {
  const e = registry.find((x) => x.id === 'mobile');
  assert.ok(e, `the registry has a mobile entry: ${JSON.stringify(registry.map((x) => x.id))}`);
  return e;
};

function appsRoot(prefix) {
  const root = tempRoot(prefix);
  for (const a of ['server', 'socket', 'frontend']) mkdirSync(join(root, a), { recursive: true });
  return root;
}
const PKG = (name) => JSON.stringify({ name, version: '0.0.1', private: true, scripts: { lint: 'eslint src', build: 'tsc', typecheck: 'tsc --noEmit', test: 'jest' } });

// ------------------------------------------------------------------- AC-1

for (const row of specRows('mobile-expo-foundation', 'AC-1')) {
  test(`AC-1.${row.ex}: loadPackages mobile entry — ${row.case} → ${row['expected']}`, () => {
    const caseCell = row.case;
    const want = row['expected'];
    if (/root without a `mobile\/` directory/.test(caseCell)) {
      const reg = loadPackages(appsRoot('mobile-ac1q-'));
      assert.deepEqual(mobileEntry(reg.entries), mobileEntry(), 'the declared entry is the same with or without mobile/ on disk');
      assert.deepEqual(reg.problems, []);
      return;
    }
    if (/`packages\/mobile\/package\.json`/.test(caseCell)) {
      const root = appsRoot('mobile-ac1r-');
      put(root, 'packages/mobile/package.json', PKG('@acme/mobile'));
      const entries = loadPackages(root).entries;
      const ids = entries.map((e) => e.id);
      const pkg = entries.filter((e) => e.id === 'packages/mobile');
      const app = entries.filter((e) => e.id === 'mobile');
      assert.equal(pkg.length, 1, `one packages/mobile: ${JSON.stringify(ids)}`);
      assert.equal(app.length, 1, `one mobile: ${JSON.stringify(ids)}`);
      assert.equal(pkg[0].kind, 'package');
      assert.equal(pkg[0].dir, 'packages/mobile');
      assert.equal(app[0].kind, 'app');
      assert.equal(new Set(ids).size, ids.length, `distinct ids: ${JSON.stringify(ids)}`);
      return;
    }
    if (/unreadable/.test(caseCell)) {
      const root = appsRoot('mobile-ac1s-');
      put(root, 'mobile/package.json', '{');
      const reg = loadPackages(root);
      assert.ok(reg.problems.includes(spans(want)[1]), `problems: ${JSON.stringify(reg.problems)}`);
      return;
    }
    if (/order of the app ids/.test(caseCell)) {
      const apps = repoRegistry()
        .filter((e) => e.kind !== 'package')
        .map((e) => e.id);
      assert.deepEqual(apps, code(want).split(/,\s*/));
      return;
    }
    const entry = mobileEntry();
    if (/ against /.test(caseCell)) {
      const [fieldName, ...paths] = spans(caseCell);
      const verdicts = want.split(/\s*·\s*/).map((v) => v.trim() === 'match');
      assert.equal(paths.length, verdicts.length, 'one verdict per path');
      paths.forEach((p, i) => assert.equal(matches(entry[fieldName], p), verdicts[i], `${fieldName} vs ${p}`));
      return;
    }
    if (/^`riskAxes`/.test(caseCell)) {
      const [, ...paths] = spans(caseCell);
      assert.ok(paths.length > 0, 'the row lists paths');
      const wantAxes = /^all/.test(want.trim()) ? spans(want) : [];
      for (const p of paths) {
        assert.deepEqual(riskAxes([`mobile/${p}`], () => '', repoRegistry()), wantAxes, `riskAxes(mobile/${p})`);
      }
      return;
    }
    if (/^`contentAxes`$/.test(caseCell.trim())) {
      const pairs = entry.contentAxes;
      assert.ok(Array.isArray(pairs), 'contentAxes is a list');
      const axis = spans(want.split(';')[1] ?? '')[0];
      for (const [ax, re] of pairs) {
        assert.equal(ax, axis, 'every axis is native');
        assert.ok(re instanceof RegExp, 'pair regex');
      }
      const tail = want.slice(want.indexOf('modules'));
      const [modsPart, callsPart] = tail.split(/ and calls /);
      const mods = spans(modsPart);
      const calls = spans(callsPart);
      assert.equal(pairs.length, mods.length + calls.length, 'one pair per trigger');
      const hits = (text) => pairs.filter(([, re]) => new RegExp(re.source, re.flags.replace(/[gy]/g, '')).test(text));
      for (const m of mods) {
        assert.ok(hits(`import x from "${m}";`).length >= 1, `"${m}" matched`);
        assert.ok(hits(`import x from '${m}';`).length >= 1, `'${m}' matched`);
        assert.equal(hits(`// ${m} mentioned bare`).length, 0, `${m} without quotes does not match`);
      }
      for (const c of calls) assert.ok(hits(`await ${c}x);`).length >= 1, `${c} matched`);
      return;
    }
    const fields = spans(caseCell);
    const values = spans(want).map(parse);
    assert.equal(fields.length, values.length, 'one expected value per field');
    fields.forEach((f, i) => assert.deepEqual(field(entry, f), values[i], `mobile.${f}`));
  });
}

// ------------------------------------------------------------------- AC-2

for (const row of specRows('mobile-expo-foundation', 'AC-2')) {
  test(`AC-2.${row.ex}: packageDirOf(${row.path}) is ${row['expected']}`, () => {
    assert.deepEqual(packageDirOf(code(row.path)), value(row['expected']));
  });
}

// ------------------------------------------------------------------- AC-3

for (const row of specRows('mobile-expo-foundation', 'AC-3')) {
  test(`AC-3.${row.ex}: classifyPath(${row.path}) is ${row['expected']}`, () => {
    const root = tempRoot('mobile-ac3-');
    assert.equal(classifyPath(root, code(row.path)), value(row['expected']));
  });
}

// -------------------------------------------------------------------- R-3

test('R-3: every registry entry with id != mobile has platformLens null, webApisBanned false, contentAxes []', () => {
  mobileEntry();
  const root = appsRoot('mobile-r3-');
  put(root, 'packages/foo/package.json', PKG('@acme/foo'));
  const fixture = loadPackages(root).entries;
  assert.ok(
    fixture.some((e) => e.id === 'packages/foo'),
    'the fixture discovers packages/foo',
  );
  const all = [...repoRegistry(), ...fixture].filter((e) => e.id !== 'mobile');
  const ids = new Set(all.map((e) => e.id));
  for (const need of ['landing', 'gateway-go', 'packages/foo']) assert.ok(ids.has(need), `${need} is checked`);
  for (const e of all) {
    assert.equal(e.platformLens, null, `${e.id}.platformLens`);
    assert.equal(e.webApisBanned, false, `${e.id}.webApisBanned`);
    assert.deepEqual(e.contentAxes, [], `${e.id}.contentAxes`);
  }
});
