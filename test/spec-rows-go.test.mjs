// Fix gate-go-spec-rows — Go form of the runner in runnerProblemsOf (AC-4, R-2, R-5).
// Rows come from the approved spec. Run: node --test .claude/hooks/spec-rows-go.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { runnerProblemsOf } from './spec-rows.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 's1';
const ROWS = specRows('gate-go-spec-rows', 'AC-4');

const ticks = (cell) => [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const isBuild = (t) => t.startsWith('//go:build') || t.startsWith('// +build');

// A content cell → parts of a test file. The base ("the one from row a") is parsed from row a.
function partsOf(cell) {
  const t = ticks(cell).filter((x) => !x.startsWith('package '));
  const build = t.find((x) => x.startsWith('//go:build')) ?? null;
  const rest = t.filter((x) => !isBuild(x));
  const call = rest.find((x) => /Rows\(|specRows\(/.test(x)) ?? null;
  const lits = rest.filter((x) => x !== call);
  return { build, call, lits, alias: null, prefix: '', before: [], commented: false, spread: false, buildAfter: false };
}
const base = () => partsOf(ROWS.find((r) => r.ex === 'a').content);

function modify(cell) {
  const p = base();
  const t = ticks(cell);
  if (cell.includes('in backticks')) p.call = p.call.replace(/"([^"]*)"/g, '`$1`');
  if (cell.includes('without the `//go:build` line')) p.build = null;
  else if (cell.includes('in place of')) p.build = t[0];
  else if (t[0]?.startsWith('//go:build')) {
    p.build = t[0];
    if (cell.includes('after `package a`')) p.buildAfter = true;
  }
  if (cell.includes('license')) p.prefix = '// Copyright notice\n\n';
  if (cell.includes('one argument per line')) p.spread = true;
  if (cell.includes('commented out')) p.commented = true;
  if (cell.includes('preceded by')) p.before = [t[0]];
  if (cell.includes('imported as')) {
    p.alias = t[0];
    p.call = t[1];
  } else if (/^specrows\.Rows\(.*\)$/.test(t[0] ?? '') && !cell.includes('preceded by')) p.call = t[0];
  // A bare `specrows.Rows(` (row v) names where the spread happens, not a replacement call.
  if (/ without `"expected[^`]*"`/.test(cell)) p.lits = p.lits.filter((l) => l !== t[0]);
  return p;
}

function goText(p) {
  const call = p.spread ? p.call.replace('(', '(\n\t\t').replace(/, /g, ',\n\t\t').replace(/\)$/, ',\n\t)') : p.call;
  const body = [...p.before, p.commented ? `// ${call}` : call].map((c) => `\t${c}`).join('\n');
  const lits = p.lits.map((l) => `\t_ = ${l}`).join('\n');
  return [
    p.prefix + (p.build && !p.buildAfter ? `${p.build}\n\n` : ''),
    'package a\n\n',
    p.build && p.buildAfter ? `${p.build}\n\n` : '',
    `import (\n\t"testing"\n\t${p.alias ? `${p.alias} ` : ''}"example.com/specrows"\n)\n\n`,
    `func TestA(t *testing.T) {\n${body}\n${lits}\n}\n`,
  ].join('');
}
const jsText = (p) => [p.call, ...p.lits.map((l) => `const x = ${l}`)].join(';\n') + ';\n';

function filesOf(row) {
  const file = ticks(row.file)[0];
  if (!file) return [];
  const raw = row.content;
  const p = raw.startsWith('the one from row a') ? modify(raw) : partsOf(raw);
  return [{ file, text: file.endsWith('.go') ? goText(p) : jsText(p) }];
}
function tableOf(row) {
  const t = ticks(row['table AC']);
  return [{ ac: t[0], columns: ['input', ...(t.length > 1 ? t.slice(1) : ['expected'])] }];
}

for (const row of ROWS) {
  test(`AC-4.${row.ex}: ${row.content}`, () => {
    const res = runnerProblemsOf(filesOf(row), tableOf(row), SLUG);
    const want = row.expected === 'no problem' ? [] : [ticks(row.expected)[0]];
    assert.deepEqual(res.problems, want);
    assert.equal(res.ok, want.length === 0);
  });
}

// ---- hand-written properties -------------------------------------------------

// Seeded generator (fast-check is not installed for .claude).
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const JS_EXT = ['.mjs', '.js', '.cjs', '.ts', '.tsx'];
const JS_CALL = `specRows('${SLUG}', 'AC-1')`;
const GO_CALL = `specrows.Rows(t, "${SLUG}", "AC-1")`;
const GO_TAG = '//go:build specrows';
const TABLE = [{ ac: 'AC-1', columns: ['input', 'expected'] }];

test('R-2: a JS test file counts by the JS form only; the Go form never counts in it', () => {
  const next = rng(42);
  const pick = (a) => a[Math.floor(next() * a.length)];
  for (let i = 0; i < 200; i++) {
    const js = next() < 0.5;
    const go = next() < 0.5;
    const col = next() < 0.5;
    const tag = next() < 0.5;
    const text = [tag && go ? GO_TAG : '', js ? JS_CALL : '', go ? GO_CALL : '', col ? "'expected'" : '', col && next() < 0.5 ? '"expected"' : ''].join('\n');
    const file = `dir/x${i}.test${pick(JS_EXT)}`;
    const res = runnerProblemsOf([{ file, text }], TABLE, SLUG);
    assert.equal(res.ok, js && col, `${file}\n${text}`);
    assert.equal(res.problems.length, js && col ? 0 : 1);
  }
});

test('R-2: the JS form never counts in a .go file', () => {
  const next = rng(7);
  for (let i = 0; i < 100; i++) {
    const text = [next() < 0.5 ? GO_TAG : '', JS_CALL, "'expected'", '"expected"'].join('\n');
    const res = runnerProblemsOf([{ file: `gateway-go/pkg/p${i}/p_test.go`, text: `${text}\npackage p\n` }], TABLE, SLUG);
    assert.equal(res.ok, false, text);
  }
});

test('R-2: the complete Go form in a .go file counts (control for the property above)', () => {
  const text = `${GO_TAG}\n\npackage p\n\nfunc TestP(t *testing.T) {\n\t${GO_CALL}\n\t_ = "expected"\n}\n`;
  assert.deepEqual(runnerProblemsOf([{ file: 'gateway-go/pkg/p/p_test.go', text }], TABLE, SLUG), { ok: true, problems: [] });
});

test('R-5: every problem of runnerProblemsOf carries the repo-relative path, never an absolute host path', () => {
  const next = rng(99);
  const dirs = ['gateway-go/pkg/a', 'gateway-go/cmd/x', 'gateway-go/pkg/deep/er'];
  for (let i = 0; i < 60; i++) {
    const file = `${dirs[i % dirs.length]}/f${i}_test.go`;
    const variants = [
      `package a\n\n${GO_CALL}\n`, // no tag
      `${GO_TAG}\n\npackage a\n\n${GO_CALL}\n`, // no column
      `//go:build !specrows\n\npackage a\n\n${GO_CALL}\n\t_ = "expected"\n`, // negated tag
    ];
    const res = runnerProblemsOf([{ file, text: variants[Math.floor(next() * variants.length)] }], TABLE, SLUG);
    assert.equal(res.ok, false);
    assert.ok(res.problems.length > 0);
    for (const problem of res.problems) {
      assert.ok(problem.includes(file), problem);
      assert.ok(!problem.includes(process.cwd()), problem);
      assert.ok(!/(^|[\s'"(])\/(home|tmp|Users|root|var|work)\b/.test(problem), problem);
    }
  }
});
