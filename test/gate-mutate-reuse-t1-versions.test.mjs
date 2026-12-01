// Feature gate-mutate-reuse-speedup (run t1) — AC-1 (Stryker pinned at 10.1.1 in
// the six packages), AC-2 (strykerVersion), AC-4 (packageReset reason
// "stryker-version"). The rows come from spec-rows/gate-mutate-reuse-speedup.json.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t1-versions.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { specRows, code, spans, fn, call, mutateLib, REPO } from './mutate-incremental-kit.test.mjs';

const SLUG = 'gate-mutate-reuse-speedup';
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- AC-1

const packageRows = specRows('gate-mutate-reuse-speedup', 'AC-1').filter((r) => r.ex !== 'g');
const readJson = (pkg, file) => JSON.parse(readFileSync(join(REPO, pkg, file), 'utf8'));
const stryker = (deps) => Object.entries(deps ?? {}).filter(([name]) => name.startsWith('@stryker-mutator/'));

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-1')) {
  const rows = row.ex === 'g' ? packageRows : [row];
  test(`AC-1.${row.ex}: ${row['pacote']} — package.json and package-lock.json pin Stryker`, () => {
    for (const r of rows) {
      const pkg = code(r['pacote']);
      assert.match(r['esperado: `package.json`'], /10\.1\.1|\^|~/, `${pkg}: the package.json cell names the pin`);
      assert.match(r['esperado: `package-lock.json`'], /10\.1\.1/, `${pkg}: the lockfile cell names the pin`);
      const runner = code(r['runner']);
      const manifest = readJson(pkg, 'package.json');
      const deps = { ...manifest.dependencies, ...manifest.devDependencies };
      const lock = readJson(pkg, 'package-lock.json');
      if (row.ex !== 'g') {
        assert.equal(deps['@stryker-mutator/core'], '10.1.1', `${pkg}: core in package.json`);
        assert.equal(deps[runner], '10.1.1', `${pkg}: ${runner} in package.json`);
        for (const name of ['core', runner.split('/')[1]]) {
          assert.equal(lock.packages?.[`node_modules/@stryker-mutator/${name}`]?.version, '10.1.1', `${pkg}: lock ${name}`);
        }
      } else {
        const found = stryker(deps);
        assert.ok(found.length >= 2, `${pkg}: core and runner are declared`);
        for (const [name, version] of found) assert.ok(!/[\^~]/.test(version), `${pkg}: ${name} has no range (${version})`);
        assert.ok(deps[runner], `${pkg}: ${runner} is declared`);
        // `node_modules/@stryker-mutator/*` = the Stryker packages themselves (one path segment),
        // not third-party deps nested under them (e.g. `.../core/node_modules/@inquirer/ansi`).
        const entries = Object.entries(lock.packages ?? {}).filter(([k]) => /^node_modules\/@stryker-mutator\/[^/]+$/.test(k));
        assert.ok(entries.length >= 5, `${pkg}: the lock lists the Stryker packages`);
        for (const [k, v] of entries) assert.equal(v.version, '10.1.1', `${pkg}: ${k}`);
      }
    }
  });
}

// ---------------------------------------------------------------------- AC-2

const CORE = 'node_modules/@stryker-mutator/core/package.json';
const COLUMN = '`<pkg>/node_modules/@stryker-mutator/core/package.json`';

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-2')) {
  test(`AC-2.${row.ex}: strykerVersion(root, pkg) → ${row['esperado']}`, async () => {
    const strykerVersion = await fn(mutateLib, 'strykerVersion');
    const root = mkdtempSync(join(tmpdir(), 'stryker-version-'));
    temps.push(root);
    const cell = String(row[COLUMN]);
    const content = spans(cell)[0];
    if (content !== undefined) {
      mkdirSync(dirname(join(root, 'server', CORE)), { recursive: true });
      writeFileSync(join(root, 'server', CORE), content);
    } else if (/vazio/.test(cell)) {
      mkdirSync(dirname(join(root, 'server', CORE)), { recursive: true });
      writeFileSync(join(root, 'server', CORE), '');
    } else {
      assert.ok(/ausente/.test(cell), `cell understood: ${cell}`);
    }
    assert.equal(call('strykerVersion', strykerVersion, root, 'server'), JSON.parse(code(row['esperado'])));
  });
}

// ---------------------------------------------------------------------- AC-4

const BASE = 'a'.repeat(40);
const REPORT = 'abcd'.repeat(16);
const VALID_MARK = { tree: BASE, from: 'f'.repeat(40), round: 0, mutateSample: 1000, mutated: ['src/a.ts:1-100'], leftOut: [], report: REPORT };

// "marca válida [sem `k`] [com `"k":v`, …]" or one code span (the raw text, or null).
function markOf(cell) {
  const text = String(cell).trim();
  if (/^marca válida/.test(text)) {
    const extra = spans(text)
      .filter((s) => /^"\w+":/.test(s))
      .map((s) => JSON.parse(`{${s}}`));
    return JSON.stringify(Object.assign({}, VALID_MARK, ...extra));
  }
  const raw = code(text);
  return raw === 'null' ? null : raw;
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-4')) {
  test(`AC-4.${row.ex}: packageReset → ${row['esperado']}`, async () => {
    const packageReset = await fn(mutateLib, 'packageReset');
    const got = call('packageReset', packageReset, {
      mark: markOf(row['marca (texto)']),
      reportHash: REPORT,
      baseTree: BASE,
      from: VALID_MARK.from,
      mutateSample: VALID_MARK.mutateSample,
      changed: JSON.parse(code(row['mudanças do pacote'])),
      strykerVersion: JSON.parse(code(row['versão instalada'])),
    });
    assert.equal(got, JSON.parse(code(row['esperado'])));
  });
}
