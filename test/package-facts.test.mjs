// Fix hooks-package-contracts — the page facts (summary-facts) and the
// Interface search (interface-check) see packages/<name>/ like the apps:
// diff.packages, the mutation report of every entry, risk tags on added
// lines, registry problems in `missing`, and repoSearch over the packages.
// Run: node --test .claude/hooks/package-facts.test.mjs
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
const spansNotDenied = (s) => [...String(s).matchAll(/(no )?`([^`]*)`/g)].filter((m) => !m[1]).map((m) => m[2]);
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

const AC14 = specRows('hooks-package-contracts', 'AC-14');
for (const row of AC14) {
  test(`AC-14.${row.ex}: diff ${row['diff files']} → diff.packages ${row['expected: `diff.packages`']}`, () => {
    const root = factsRepo();
    for (const f of spansNotDenied(row['diff files'])) write(root, f, 'export const a = 1;\n');
    const f = facts(root);
    assert.deepEqual(f.diff.packages, value(row['expected: `diff.packages`']));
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

// The `input` cell, in the rows' vocabulary.
function arrange15(root, input) {
  let m = /^report in `([^`]+)` with content `(.*)`$/.exec(input);
  if (m) return write(root, `${m[1]}/reports/mutation/mutation.json`, m[2]);
  m = /^report in `([^`]+)` with `(\{.*\})`$/.exec(input);
  if (m) return write(root, `${m[1]}/reports/mutation/mutation.json`, m[2]);
  m = /^report in `([^`]+)` with (.*)$/.exec(input);
  if (m) {
    const [, pkg, rest] = m;
    const where = /in `([^`]+)` line (\d+)/.exec(rest);
    const file = where ? where[1] : 'src/a.ts';
    const line = where ? Number(where[2]) : 1;
    const mutants = [];
    for (const c of rest.matchAll(/(\d+) `(Killed|Survived)`(?: \(`testsCompleted` (\d+)\))?/g)) {
      for (let i = 0; i < Number(c[1]); i++) mutants.push(mutantOf(c[2], line, c[3] === undefined ? undefined : Number(c[3])));
    }
    write(root, `${pkg}/${file}`, SURVIVOR_SOURCE);
    return write(root, `${pkg}/reports/mutation/mutation.json`, JSON.stringify({ files: { [file]: { mutants } } }));
  }
  m = /^survivor of `([^`]+)`$/.exec(input);
  if (m) {
    write(root, `${m[1]}/src/a.ts`, SURVIVOR_SOURCE);
    return write(root, `${m[1]}/reports/mutation/mutation.json`, JSON.stringify({ files: { 'src/a.ts': { mutants: [mutantOf('Survived', 1, 1)] } } }));
  }
  m = /^added line `(.+)` in `([^`]+)`$/.exec(input);
  if (m) return write(root, m[2], `${m[1]}\n`);
  m = /^diff with `([^`]+)` present/.exec(input);
  if (m) return write(root, m[1], 'export const a = 1;\n');
  assert.match(input, /^no report/, `unknown input: ${input}`);
  return null;
}

const tagsOf = (f) => Object.fromEntries((f.risk?.tags ?? []).map((t) => [t.tag, t.files ?? []]));

const AC15 = specRows('hooks-package-contracts', 'AC-15');
for (const row of AC15) {
  test(`AC-15.${row.ex}: ${row.input} → ${row['expected']}`, () => {
    const root = factsRepo();
    arrange15(root, row.input);
    const f = facts(root);
    const want = row['expected'];
    let m;
    if ((m = /^`integrity\.mutation\["([^"]+)"\]` with (.*)$/.exec(want))) {
      const got = f.integrity?.mutation?.[m[1]];
      assert.ok(got, `integrity.mutation[${m[1]}]: ${JSON.stringify(Object.keys(f.integrity?.mutation ?? {}))}`);
      const rest = m[2].replace(/survivor `[^`]+` line `\d+`/, '');
      for (const [, k, v] of rest.matchAll(/`(\w+)` `(\d+)`/g)) assert.equal(got[k], Number(v), k);
      const surv = /survivor `([^`]+)` line `(\d+)`/.exec(m[2]);
      if (surv) {
        assert.ok(
          (got.survivors ?? []).some((s) => s.file === surv[1] && s.line === Number(surv[2])),
          `survivor ${surv[1]}:${surv[2]}: ${JSON.stringify((got.survivors ?? []).map((s) => `${s.file}:${s.line}`))}`,
        );
      }
    } else if ((m = /^`missing` contains `(.+)`$/.exec(want))) {
      assert.ok((f.missing ?? []).some((x) => x.includes(m[1])), `missing: ${JSON.stringify(f.missing)}`);
    } else if ((m = /^tag `(\w+)` with the file `([^`]+)`$/.exec(want))) {
      assert.ok((tagsOf(f)[m[1]] ?? []).includes(m[2]), `tags: ${JSON.stringify(tagsOf(f))}`);
    } else if ((m = /^no `(\w+)` tag$/.exec(want))) {
      const file = spans(row.input).at(-1);
      assert.ok(!(tagsOf(f)[m[1]] ?? []).includes(file), `tags: ${JSON.stringify(tagsOf(f))}`);
    } else if ((m = /^`integrity\.mutation` without the key `([^`]+)`$/.exec(want))) {
      assert.equal(Object.hasOwn(f.integrity?.mutation ?? {}, m[1]), false);
    } else if ((m = /^keys `(.+)`$/.exec(want))) {
      const pkg = spans(row.input)[0];
      const [s] = f.integrity?.mutation?.[pkg]?.survivors ?? [];
      assert.ok(s, `a survivor of ${pkg}: ${JSON.stringify(f.integrity?.mutation ?? null)}`);
      assert.deepEqual(Object.keys(s).sort(), JSON.parse(m[1]));
    } else {
      assert.fail(`unknown expected: ${want}`);
    }
  });
}

// ------------------------------------------------------------------ AC-16

const AC16 = specRows('hooks-package-contracts', 'AC-16');
for (const row of AC16) {
  test(`AC-16.${row.ex}: ${row['name searched']} defined in ${row['where the fixture defines it']} → ${row['expected']}`, () => {
    const name = spans(row['name searched'])[0];
    const where = row['where the fixture defines it'];
    const files = {};
    if (!/no `package\.json`/.test(where) || !/packages\/contracts/.test(where)) files['packages/contracts/package.json'] = CONTRACTS_PKG;
    const root = makeRepo(files);
    temps.push(root);
    const definition = `export const ${name} = 1;\n`;
    const link = /symlink `([^`]+)`/.exec(where);
    if (link) {
      const outside = mkdtempSync(join(tmpdir(), 'pkg-outside-'));
      temps.push(outside);
      write(outside, 'a.ts', definition);
      mkdirSync(dirname(join(root, link[1])), { recursive: true });
      symlinkSync(outside, join(root, link[1]), 'dir');
    } else {
      // A "not found" row placed in a top-level dir is the example of a dir
      // outside every registry entry (AC-16.h used `landing/`). landing-in-registry
      // (AC-10.a) made `landing` a declared app, so when the row's dir is now an
      // entry it runs on a sibling top-level dir that is still outside the
      // registry (`<dir>` → `<dir>x`), keeping the row's intent.
      let target = spans(where)[0];
      const [top, ...rest] = target.split('/');
      const entryDirs = new Set(loadPackages(root).entries.map((e) => e.dir));
      if (row['expected'] === 'not found' && entryDirs.has(top)) {
        target = [`${top}x`, ...rest].join('/');
        assert.ok(!entryDirs.has(`${top}x`), `${top}x must be outside the registry`);
      }
      write(root, target, definition);
    }
    const found = repoSearch(root)(name);
    assert.equal(found, row['expected'] === 'found');
  });
}
