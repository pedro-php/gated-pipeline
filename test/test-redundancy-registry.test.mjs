// Fix test-redundancy-reduce — run `registry`: AC-1 (registryEntryFor over the real
// registry), AC-2 (repo proof), AC-3/AC-6/AC-7 (the published report), AC-4
// (comparePilot `helpers`), AC-5 (registry fields `module`/`helpers`), R-1.
// Run: node --test .claude/hooks/test-redundancy-registry.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as tw from './test-weight.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPORT = resolve(ROOT, 'docs/reports/2026-10-20-redundancia-dos-testes.md');

const list = (cell) => (/^\((nenhum|nenhuma|vazio)\)$/.test(String(cell).trim()) ? [] : String(cell).split(' · '));
const registry = () => JSON.parse(readFileSync(resolve(ROOT, '.claude/test-harness.json'), 'utf8'));
const sh = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

// ------------------------------------------------------------------- AC-1

for (const row of specRows('test-redundancy-reduce', 'AC-1')) {
  test(`AC-1.${row.ex}: registryEntryFor(${row['arquivo de teste']}) → ${row['esperado: harness']}`, () => {
    assert.equal(typeof tw.registryEntryFor, 'function', 'registryEntryFor is exported by test-weight.mjs');
    const entry = tw.registryEntryFor(row['arquivo de teste'], registry());
    if (row['esperado: harness'] === '(nenhum)') {
      assert.equal(entry, null);
      return;
    }
    assert.ok(entry, `an entry matches ${row['arquivo de teste']}`);
    assert.equal(entry.harness, row['esperado: harness']);
    assert.equal(entry.helpers, row['esperado: helpers'] === 'true');
  });
}

// ------------------------------------------------------------------- AC-2

test('AC-2: the registry covers every group, `check` exits 0 and harnessHits over the tree is []', () => {
  assert.equal(typeof tw.registryEntryFor, 'function', 'registryEntryFor is exported');
  const reg = registry();
  for (const row of specRows('test-redundancy-reduce', 'AC-1')) {
    if (row['esperado: harness'] === '(nenhum)') continue;
    const e = tw.registryEntryFor(row['arquivo de teste'], reg);
    assert.ok(e, `registry entry for ${row['arquivo de teste']}`);
    assert.ok(existsSync(resolve(ROOT, e.harness)), `harness exists: ${e.harness}`);
  }
  const r = sh('node', ['.claude/hooks/test-weight.mjs', 'check']);
  assert.equal(r.status, 0, `check output: ${r.stdout}${r.stderr}`);
  const tracked = (sh('git', ['ls-files', '--cached', '--others', '--exclude-standard']).stdout ?? '')
    .split('\n')
    .filter((p) => /^(server|frontend|socket)\/src\/.*\.(spec\.tsx?|test\.tsx?|ts|tsx)$/.test(p) && existsSync(resolve(ROOT, p)));
  const files = Object.fromEntries(tracked.map((p) => [p, readFileSync(resolve(ROOT, p), 'utf8')]));
  assert.deepEqual(tw.harnessHits(files, JSON.stringify(reg)), []);
});

// ---------------------------------------------------------- report helpers

const report = () => {
  assert.ok(existsSync(REPORT), 'docs/reports/2026-10-20-redundancia-dos-testes.md exists');
  return readFileSync(REPORT, 'utf8');
};
const HEADER =
  '| grupo | arquivos antes | arquivos depois | linhas antes | linhas depois | duplicadas antes | duplicadas depois | % antes | % depois |';
const tableRows = (text) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.trim() === HEADER);
  assert.notEqual(at, -1, 'the report carries the group table header');
  const out = [];
  for (const l of lines.slice(at + 2)) {
    if (!l.trim().startsWith('|')) break;
    out.push(l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  }
  return out;
};
const num = (cell) => Number(String(cell).replace(/[^\d.,-]/g, '').replace(',', '.'));

// ------------------------------------------------------------------- AC-3

for (const row of specRows('test-redundancy-reduce', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.grupo} → duplicadas depois ${row['esperado: duplicadas depois']}`, () => {
    const found = tableRows(report()).find((c) => c[0].replaceAll('`', '') === row.grupo);
    assert.ok(found, `a table row for ${row.grupo}`);
    const antes = num(found[5]);
    const depois = num(found[6]);
    assert.ok(Number.isFinite(antes) && Number.isFinite(depois), `numbers: ${found[5]} / ${found[6]}`);
    assert.ok(depois < antes, `duplicadas depois ${depois} < antes ${antes}`);
  });
}

// ------------------------------------------------------------------- AC-4

const wrap = (code) => `import { it, expect } from 'vitest';\n${code}`;
const USE = "it('usa', () => { expect(makeService()).toBeTruthy() })";
const SVC = 'function makeService() { return new S(fakeRepo()) }';
const REPO = 'function fakeRepo() { return { find: () => null } }';
const IMP = (names) => `import { ${names} } from './test-utils/h'`;

// Per row: the declarations before (in the file), after (in the file), the
// harness text the `after` import reads (null: unreadable) and the test body.
const AC4 = {
  a: { b: `${REPO}\n${SVC}`, a: IMP('makeService, fakeRepo'), h: `${REPO}\n${SVC}` },
  b: {
    b: `${REPO}\n${SVC}`,
    a: IMP('makeService, fakeRepo'),
    h: `${REPO}\nfunction makeService(o = {}) { return new S(o.repo ?? fakeRepo()) }`,
  },
  c: {
    b: "function makeAgent(o) { return o }\nconst AGENT = makeAgent({ nome: 'Bot' })",
    a: IMP('AGENT'),
    h: "function makeAgent(o) { return o }\nconst AGENT = makeAgent({ nome: 'Robô' })",
    use: "it('usa', () => { expect(AGENT).toBeTruthy() })",
  },
  d: { b: `${REPO}\n${SVC}`, a: `${IMP('fakeRepo')}\n${SVC}`, h: 'function fakeRepo() { return { find: () => ({}) } }' },
  e: {
    b: `${REPO}\n${SVC}`,
    a: IMP('makeService, fakeRepo'),
    h: `// movido\n${REPO}\nfunction makeService() {\n  return new S(fakeRepo())\n}`,
  },
  f: { b: 'function semUso() { return 1 }', a: IMP('semUso'), h: 'function semUso() { return 2 }', use: "it('usa', () => { expect(1).toBe(1) })" },
  g: { b: 'function build() { return 1 }', a: 'function build() { return 1 + 0 }', h: null, use: "it('usa', () => { expect(build()).toBe(1) })" },
  h: { b: `${REPO}\n${SVC}`, a: "import { makeService } from './test-utils/inexistente'", h: null },
  i: {
    b: 'function fakeRepo(rows) { return { find: (c) => rows.filter((r) => r.contaId === c) } }\nfunction makeService() { return new S(fakeRepo([])) }',
    a: `${IMP('fakeRepo')}\nfunction makeService() { return new S(fakeRepo([])) }`,
    h: 'function fakeRepo(rows) { return { find: () => rows } }',
  },
};
for (const row of specRows('test-redundancy-reduce', 'AC-4')) {
  const want = row['esperado: problemas'];
  test(`AC-4.${row.ex}: comparePilot with ${row.registro} → ${want}`, () => {
    const fx = AC4[row.ex];
    assert.ok(fx, `fixture for AC-4.${row.ex}`);
    const use = fx.use ?? USE;
    const P = 'src/x.spec.ts';
    const H = 'src/test-utils/h.ts';
    const before = { [P]: wrap(`${fx.b}\n${use}`) };
    const after = { [P]: wrap(`${fx.a}\n${use}`) };
    const readAfter = (p) => (p === H && fx.h !== null ? fx.h.split('\n').map((l) => (/^(function|const) /.test(l) ? `export ${l}` : l)).join('\n') : null);
    const helpers = row.registro.includes('helpers: true') ? () => true : () => false;
    assert.deepEqual(tw.comparePilot(before, after, { readBefore: () => null, readAfter, helpers }), list(want));
  });
}

// ------------------------------------------------------------------- AC-5

for (const row of specRows('test-redundancy-reduce', 'AC-5')) {
  const want = row['esperado: problemas'];
  test(`AC-5.${row.ex}: harnessHits with ${row['entrada do registro']} → ${want}`, () => {
    const cell = row['entrada do registro'];
    const entry = { files: 'a/*.spec.ts', harness: 'a/test-utils/h.ts', forbid: [], strict: false };
    for (const m of cell.matchAll(/\b(module|helpers): (true|'[^']*')/g)) entry[m[1]] = m[2] === 'true' ? true : m[2].slice(1, -1);
    assert.deepEqual(tw.harnessHits({ 'a/test-utils/h.ts': '' }, JSON.stringify([entry])), list(want));
  });
}

// ------------------------------------------------------------------- AC-6

const groups = specRows('test-redundancy-reduce', 'AC-3').map((r) => r.grupo);
function mutantFilesOfBase() {
  const base = sh('git', ['merge-base', 'development', 'HEAD']).stdout.trim();
  assert.ok(base, 'merge-base with development');
  const all = sh('git', ['ls-tree', '-r', '--name-only', base]).stdout.split('\n').filter(Boolean);
  const res = groups.map((g) => tw.globRe(g));
  return all.filter((p) => /\.(mutante?s|gate)\./i.test(p) && res.some((re) => re.test(p)));
}
test('AC-6: every mutant/.gate. file of the groups appears in the report exactly once, joined or not joinable', () => {
  const text = report();
  const files = mutantFilesOfBase();
  assert.ok(files.length > 0, 'the groups have mutant/.gate. files at the merge-base');
  for (const p of files) {
    const lines = text.split('\n').filter((l) => l.startsWith(`- \`${p}\` — `));
    assert.equal(lines.length, 1, `${p} listed exactly once`);
    const joined = /^- `[^`]+` — juntado em `([^`]+)`\s*$/.exec(lines[0]);
    const not = /^- `[^`]+` — não juntável — (.+)$/.exec(lines[0]);
    assert.ok(joined || not, `${p}: bad destination line`);
    if (joined) {
      assert.ok(!existsSync(resolve(ROOT, p)), `${p} left the tree`);
      assert.ok(existsSync(resolve(ROOT, joined[1])), `${joined[1]} exists`);
    } else {
      assert.ok(existsSync(resolve(ROOT, p)), `${p} stays in the tree`);
      assert.ok(not[1].trim().length > 0, 'a reason');
    }
  }
});

// ------------------------------------------------------------------- AC-7

test('AC-7: the report carries the group table, test counts, destinations and the levers not built', () => {
  const text = report();
  const rows = tableRows(text);
  assert.equal(rows.length, groups.length, 'one row per group');
  for (const g of groups) assert.ok(rows.some((c) => c[0].replaceAll('`', '') === g), `row for ${g}`);
  for (const c of rows) assert.equal(c.length, 9, `nine cells in the row of ${c[0]}`);
  for (const pkg of ['server', 'frontend', 'socket']) assert.ok(new RegExp(`${pkg}[^\\n]*\\d`).test(text), `test count of ${pkg}`);
  assert.match(text, /antes/i);
  assert.match(text, /depois/i);
  assert.match(text, /juntado em|não juntável/);
  for (const lever of ['it.each', 'fast-check', 'matriz de mortes', 'fold', 'catraca', 'landing', 'packages', 'disableBail', 'métricas enxutas'])
    assert.ok(text.includes(lever), `lever/source: ${lever}`);
  assert.match(text, /Shi et al/);
  assert.match(text, /FSE 2014/);
  assert.match(text, /recomend/i);
  assert.ok(!text.includes('```'), 'no code snippet in the report');
});

// -------------------------------------------------------------------- R-1

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}
test('R-1: a new test inserted without touching a line of the file → appendOnlyProblems = []', async () => {
  let fold;
  try {
    fold = await import('./test-fold.mjs');
  } catch {
    fold = null;
  }
  assert.ok(fold && typeof fold.appendOnlyProblems === 'function', 'test-fold.mjs exports appendOnlyProblems');
  const rel = 'frontend/src/x.test.tsx';
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed);
    const n = 1 + Math.floor(r() * 4);
    const inner = Array.from({ length: n }, (_, i) => `  it('caso ${i}', () => { expect(${i}).toBe(${i}) })`);
    const lines = [
      "import { describe, it, expect } from 'vitest'",
      "describe('grupo', () => {",
      ...inner,
      '})',
      "it('topo', () => { expect(9).toBe(9) })",
    ];
    const base = lines.join('\n') + '\n';
    const fresh = `it('inédito ${seed}', () => { expect(${seed}).toBe(${seed}) })`;
    const inDescribe = r() < 0.5;
    const at = inDescribe ? 2 + Math.floor(r() * (n + 1)) : 3 + n + Math.floor(r() * 2);
    const out = [...lines.slice(0, at), inDescribe ? `  ${fresh}` : fresh, ...lines.slice(at)].join('\n') + '\n';
    assert.deepEqual(fold.appendOnlyProblems(base, out, rel), [], `seed ${seed}`);
  }
});
