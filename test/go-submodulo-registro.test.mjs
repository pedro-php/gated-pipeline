// Fix gate-roda-go-submodulo — the registry entry `gateway-go` (AC-1), the
// Go commands the mechanic plans for it (AC-5) and their argv (R-1).
// The approved example rows are the cases (specRows).
// Run: node --test .claude/hooks/go-submodulo-registro.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { loadPackages, packagesTouched, packageDirOf, commandArgv } from './packages.mjs';
import { classifyPath } from './state.mjs';
import { planCommands } from './gate-mechanic.mjs';
import { riskAxes, tierFor } from './risk-paths.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'go-reg-'));
  temps.push(root);
  return root;
};

const code = (s) => {
  const m = /^`([^`]*)`/.exec(String(s).trim());
  return m ? m[1] : String(s).trim();
};
const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const none = (s) => String(s).trim() === 'nenhum';
const put = (root, rel) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), 'package x\n');
};

// ------------------------------------------------------------------ AC-1

for (const row of specRows('gate-roda-go-submodulo', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.caminho} is ${row['esperado: classe']} of ${row['esperado: pacote']}`, () => {
    const root = tempRoot(); // static entry: no gateway-go/ on disk
    const path = code(row.caminho);
    const registry = loadPackages(root).entries;
    const pkg = none(row['esperado: pacote']) ? null : code(row['esperado: pacote']);
    const axes = none(row['esperado: eixos']) ? [] : spans(row['esperado: eixos']);

    assert.equal(packageDirOf(path), pkg, 'packageDirOf');
    assert.equal(classifyPath(root, path), code(row['esperado: classe']), 'classifyPath');
    const got = riskAxes([path], () => '', registry);
    assert.deepEqual(got, axes, 'riskAxes');
    assert.equal(tierFor(got), code(row['esperado: tier']), 'tierFor');
  });
}

// ------------------------------------------------------------------ AC-5

// The row's files on disk under a temp root, as its prose says.
function fixtureFor(row) {
  const root = tempRoot();
  const text = row['arquivos mudados'];
  if (/51 `\.go`/.test(text)) {
    const files = Array.from({ length: 51 }, (_, i) => `gateway-go/pkg/p${i}/x.go`);
    for (const f of files) put(root, f);
    return { root, files };
  }
  const files = spans(text);
  const gone = /apagado/.test(text);
  for (const f of files) {
    if (gone) continue;
    if (/\.\w+$/.test(f) || f.endsWith('Dockerfile')) put(root, f);
    // a .go under testdata/: the directory above it holds a .go too
    if (/\/testdata\/[^/]+\.go$/.test(f)) put(root, f.replace(/testdata\/[^/]+$/, 'doc.go'));
  }
  return { root, files };
}

for (const row of specRows('gate-roda-go-submodulo', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row.escopo} ${row['arquivos mudados']}`, () => {
    const { root, files } = fixtureFor(row);
    const registry = loadPackages(root).entries;
    const cmds = planCommands({ packages: packagesTouched(files, registry), scope: code(row.escopo), tests: [], files, registry, root });
    const go = cmds.filter((c) => c.pkg === 'gateway-go');

    const vb = row['esperado: `vet` e `build`'];
    const lint = go.filter((c) => c.kind === 'lint').map((c) => c.cmd);
    const build = go.filter((c) => c.kind === 'build').map((c) => c.cmd);
    if (vb === 'sim') {
      assert.deepEqual(lint, ['node .claude/hooks/go-run.mjs vet'], 'vet');
      assert.deepEqual(build, ['node .claude/hooks/go-run.mjs build'], 'build');
    } else {
      assert.deepEqual([...lint, ...build], [], 'no vet/build');
    }

    const tests = go.filter((c) => c.kind === 'test').map((c) => c.cmd);
    const want = row['esperado: `test` de Go'];
    assert.deepEqual(tests, none(want) ? [] : [code(want)], 'go test');
  });
}

// ------------------------------------------------------------------ R-1

test('R-1: every Go command planned for gateway-go has an argv whose program is node', () => {
  const alphabet = ['a', 'b-c', 'd_e', 'f.g', 'h1'];
  const extras = ['go.mod', 'go.sum', 'Dockerfile', 'gateway-lib/x.go'];
  let seen = 0;
  let n = 0;
  for (const scope of ['specific', 'all']) {
    for (const a of alphabet) {
      for (const b of alphabet) {
        const root = tempRoot();
        const files = [
          `gateway-go/pkg/${a}/x.go`,
          `gateway-go/pkg/${b}/y.go`,
          `gateway-go/cmd/${a}/main_test.go`,
          `gateway-go/${extras[n++ % extras.length]}`,
        ];
        for (const f of files) put(root, f);
        const registry = loadPackages(root).entries;
        const cmds = planCommands({ packages: packagesTouched(files, registry), scope, tests: [], files, registry, root });
        for (const c of cmds.filter((x) => x.pkg === 'gateway-go')) {
          const argv = commandArgv(c.cmd);
          assert.equal(argv[0], 'node', c.cmd);
          assert.ok(argv.includes('.claude/hooks/go-run.mjs'), c.cmd);
          seen++;
        }
      }
    }
  }
  assert.ok(seen > 0, 'gateway-go plans Go commands');
});
