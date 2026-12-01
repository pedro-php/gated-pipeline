// Fix hooks-pacote-contracts — the page facts (summary-facts) and the
// Interface search (interface-check) see packages/<nome>/ like the apps:
// diff.packages, the mutation report of every entry, risk tags on added
// lines, registry problems in `missing`, and repoSearch over the packages.
// Run: node --test .claude/hooks/pacote-fatos.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdtempSync, symlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { makeRepo, wf, write, git, commitAll, featureDoc } from './test-kit.mjs';
import { repoSearch } from './interface-check.mjs';
import { loadPackages } from './packages.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const spansNotDenied = (s) => [...String(s).matchAll(/(sem )?`([^`]*)`/g)].filter((m) => !m[1]).map((m) => m[2]);
const value = (s) => {
  const raw = spans(s)[0] ?? String(s).trim();
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

const CONTRACTS_PKG = JSON.stringify({
  name: '@acme/contracts',
  version: '0.0.1',
  private: true,
  scripts: { lint: 'eslint src', build: 'tsc', typecheck: 'tsc --noEmit', test: 'jest' },
});

// An item whose own doc is already in the base: the diff is exactly what the
// test writes afterwards (untracked files count, as they do for the page).
function factsRepo() {
  const root = makeRepo({ '.gitignore': '.claude/state/\n', 'packages/contracts/package.json': CONTRACTS_PKG });
  temps.push(root);
  const s = wf(root, ['start', 'x', 'fix']);
  assert.equal(s.status, 0, `wf start: ${s.stderr}`);
  write(root, s.json.artifacts.doc, featureDoc());
  commitAll(root, 'item doc');
  git(root, ['branch', '-f', 'development', 'HEAD']);
  return root;
}

function facts(root) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'summary-facts.mjs')], { cwd: root, encoding: 'utf8', env });
  assert.equal(r.status, 0, 'summary-facts exits 0');
  return JSON.parse(r.stdout);
}

// ------------------------------------------------------------------ AC-14

const AC14 = specRows('hooks-pacote-contracts', 'AC-14');
for (const row of AC14) {
  test(`AC-14.${row.ex}: diff ${row['arquivos do diff']} → diff.packages ${row['esperado: `diff.packages`']}`, () => {
    const root = factsRepo();
    for (const f of spansNotDenied(row['arquivos do diff'])) write(root, f, 'export const a = 1;\n');
    const f = facts(root);
    assert.deepEqual(f.diff.packages, value(row['esperado: `diff.packages`']));
  });
}

// ------------------------------------------------------------------ AC-15

const SURVIVOR_SOURCE = 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n';

function mutantOf(status, line, testsCompleted) {
  const m = {
    id: `${status}-${line}`,
    mutatorName: 'ConditionalExpression',
    replacement: 'true',
    status,
    location: { start: { line, column: 1 }, end: { line, column: 5 } },
  };
  if (testsCompleted !== undefined) m.testsCompleted = testsCompleted;
  return m;
}

// The `entrada` cell, in the rows' vocabulary.
function arrange15(root, entrada) {
  let m = /^relatório em `([^`]+)` com conteúdo `(.*)`$/.exec(entrada);
  if (m) return write(root, `${m[1]}/reports/mutation/mutation.json`, m[2]);
  m = /^relatório em `([^`]+)` com `(\{.*\})`$/.exec(entrada);
  if (m) return write(root, `${m[1]}/reports/mutation/mutation.json`, m[2]);
  m = /^relatório em `([^`]+)` com (.*)$/.exec(entrada);
  if (m) {
    const [, pkg, rest] = m;
    const where = /em `([^`]+)` linha (\d+)/.exec(rest);
    const file = where ? where[1] : 'src/a.ts';
    const line = where ? Number(where[2]) : 1;
    const mutants = [];
    for (const c of rest.matchAll(/(\d+) `(Killed|Survived)`(?: \(`testsCompleted` (\d+)\))?/g)) {
      for (let i = 0; i < Number(c[1]); i++) mutants.push(mutantOf(c[2], line, c[3] === undefined ? undefined : Number(c[3])));
    }
    write(root, `${pkg}/${file}`, SURVIVOR_SOURCE);
    return write(root, `${pkg}/reports/mutation/mutation.json`, JSON.stringify({ files: { [file]: { mutants } } }));
  }
  m = /^sobrevivente de `([^`]+)`$/.exec(entrada);
  if (m) {
    write(root, `${m[1]}/src/a.ts`, SURVIVOR_SOURCE);
    return write(root, `${m[1]}/reports/mutation/mutation.json`, JSON.stringify({ files: { 'src/a.ts': { mutants: [mutantOf('Survived', 1, 1)] } } }));
  }
  m = /^linha adicionada `(.+)` em `([^`]+)`$/.exec(entrada);
  if (m) return write(root, m[2], `${m[1]}\n`);
  m = /^diff com `([^`]+)` presente/.exec(entrada);
  if (m) return write(root, m[1], 'export const a = 1;\n');
  assert.match(entrada, /^nenhum relatório/, `unknown entrada: ${entrada}`);
  return null;
}

const tagsOf = (f) => Object.fromEntries((f.risk?.tags ?? []).map((t) => [t.tag, t.files ?? []]));

const AC15 = specRows('hooks-pacote-contracts', 'AC-15');
for (const row of AC15) {
  test(`AC-15.${row.ex}: ${row.entrada} → ${row['esperado']}`, () => {
    const root = factsRepo();
    arrange15(root, row.entrada);
    const f = facts(root);
    const want = row['esperado'];
    let m;
    if ((m = /^`integrity\.mutation\["([^"]+)"\]` com (.*)$/.exec(want))) {
      const got = f.integrity?.mutation?.[m[1]];
      assert.ok(got, `integrity.mutation[${m[1]}]: ${JSON.stringify(Object.keys(f.integrity?.mutation ?? {}))}`);
      const rest = m[2].replace(/sobrevivente `[^`]+` linha `\d+`/, '');
      for (const [, k, v] of rest.matchAll(/`(\w+)` `(\d+)`/g)) assert.equal(got[k], Number(v), k);
      const surv = /sobrevivente `([^`]+)` linha `(\d+)`/.exec(m[2]);
      if (surv) {
        assert.ok(
          (got.survivors ?? []).some((s) => s.file === surv[1] && s.line === Number(surv[2])),
          `survivor ${surv[1]}:${surv[2]}: ${JSON.stringify((got.survivors ?? []).map((s) => `${s.file}:${s.line}`))}`,
        );
      }
    } else if ((m = /^`missing` contém `(.+)`$/.exec(want))) {
      assert.ok((f.missing ?? []).some((x) => x.includes(m[1])), `missing: ${JSON.stringify(f.missing)}`);
    } else if ((m = /^tag `(\w+)` com o arquivo `([^`]+)`$/.exec(want))) {
      assert.ok((tagsOf(f)[m[1]] ?? []).includes(m[2]), `tags: ${JSON.stringify(tagsOf(f))}`);
    } else if ((m = /^sem tag `(\w+)`$/.exec(want))) {
      const file = spans(row.entrada).at(-1);
      assert.ok(!(tagsOf(f)[m[1]] ?? []).includes(file), `tags: ${JSON.stringify(tagsOf(f))}`);
    } else if ((m = /^`integrity\.mutation` sem a chave `([^`]+)`$/.exec(want))) {
      assert.equal(Object.hasOwn(f.integrity?.mutation ?? {}, m[1]), false);
    } else if ((m = /^chaves `(.+)`$/.exec(want))) {
      const pkg = spans(row.entrada)[0];
      const [s] = f.integrity?.mutation?.[pkg]?.survivors ?? [];
      assert.ok(s, `a survivor of ${pkg}: ${JSON.stringify(f.integrity?.mutation ?? null)}`);
      assert.deepEqual(Object.keys(s).sort(), JSON.parse(m[1]));
    } else {
      assert.fail(`unknown esperado: ${want}`);
    }
  });
}

// ------------------------------------------------------------------ AC-16

const AC16 = specRows('hooks-pacote-contracts', 'AC-16');
for (const row of AC16) {
  test(`AC-16.${row.ex}: ${row['nome procurado']} defined in ${row['onde a fixture o define']} → ${row['esperado']}`, () => {
    const name = spans(row['nome procurado'])[0];
    const where = row['onde a fixture o define'];
    const files = {};
    if (!/sem `package\.json`/.test(where) || !/packages\/contracts/.test(where)) files['packages/contracts/package.json'] = CONTRACTS_PKG;
    const root = makeRepo(files);
    temps.push(root);
    const definition = `export const ${name} = 1;\n`;
    const link = /symlink `([^`]+)`/.exec(where);
    if (link) {
      const outside = mkdtempSync(join(tmpdir(), 'pkg-fora-'));
      temps.push(outside);
      write(outside, 'a.ts', definition);
      mkdirSync(dirname(join(root, link[1])), { recursive: true });
      symlinkSync(outside, join(root, link[1]), 'dir');
    } else {
      // A "não encontrado" row placed in a top-level dir is the example of a dir
      // outside every registry entry (AC-16.h used `landing/`). landing-no-registro
      // (AC-10.a) made `landing` a declared app, so when the row's dir is now an
      // entry it runs on a sibling top-level dir that is still outside the
      // registry (`<dir>` → `<dir>x`), keeping the row's intent.
      let target = spans(where)[0];
      const [top, ...rest] = target.split('/');
      const entryDirs = new Set(loadPackages(root).entries.map((e) => e.dir));
      if (row['esperado'] === 'não encontrado' && entryDirs.has(top)) {
        target = [`${top}x`, ...rest].join('/');
        assert.ok(!entryDirs.has(`${top}x`), `${top}x must be outside the registry`);
      }
      write(root, target, definition);
    }
    const found = repoSearch(root)(name);
    assert.equal(found, row['esperado'] === 'encontrado');
  });
}
