// Fix test-redundancy-reduce, run `fold` — moduleOf (AC-8), foldHits (AC-9),
// justifiedTestFiles (AC-10), itemIdsIn (AC-13), appendOnlyProblems (AC-16) and
// the rules R-1, R-2, R-5, R-6, R-7. The approved example rows are the cases.
// Run: node --test .claude/hooks/test-fold.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { moduleOf, foldHits, justifiedTestFiles, itemIdsIn, appendOnlyProblems } from './test-fold.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// Cell conventions: ` ⏎ ` is a line break, ` · ` separates list items,
// `(none)` / `(empty)` / `(null module)` is the empty list or value.
// foldHits takes `added` and `before` as repo-relative path arrays, `exists`
// as a predicate over paths (sources and surviving tests) and `justified` as
// an array of paths; it returns an array of hit strings.
const NONE = /^\((none|empty|null module)\)$/;
const list = (cell) => (NONE.test(String(cell).trim()) ? [] : String(cell).split(' · '));
const dirOf = (rel) => rel.slice(0, rel.lastIndexOf('/'));
const yes = (cell) => {
  assert.ok(cell === 'yes' || cell === 'no', `a yes/no cell: ${cell}`);
  return cell === 'yes';
};
const globsOf = (cell) => (String(cell).match(/[\w./*-]+\.spec\.ts/g) ?? []).map((files) => ({ files, module: true }));

// ------------------------------------------------------------------- AC-8

for (const row of specRows('test-redundancy-reduce', 'AC-8')) {
  test(`AC-8.${row.ex}: moduleOf(${row.file}) → ${row['expected: module']}`, () => {
    const dir = dirOf(row.file);
    const known = new Set(list(row['sources in the directory']).map((f) => `${dir}/${f}`));
    const registry = globsOf(row.registry);
    const want = row['expected: module'] === '(none)' ? null : row['expected: module'];
    assert.equal(moduleOf(row.file, { exists: (p) => known.has(p), registry }), want);
  });
}

// ------------------------------------------------------------------- AC-9

for (const row of specRows('test-redundancy-reduce', 'AC-9')) {
  test(`AC-9.${row.ex}: foldHits(${row['added file']}) → ${row['expected: hit']}`, () => {
    const cell = row['added file'];
    const added = cell.startsWith('(') ? [] : [cell.split(',')[0]];
    const dir = added.length ? dirOf(added[0]) : 'server/src/orders';
    const moduleCell = row['module files at the merge-base, still in the tree'];
    const deleted = /deleted in the tree/.test(moduleCell);
    const names = deleted ? ['ship.service.spec.ts'] : list(moduleCell);
    const before = names.map((n) => `${dir}/${n}`);
    const known = new Set();
    // the module's source, present in the tree (absent for a null module)
    const nullModule = /null module/.test(moduleCell) || (added.length > 0 && added[0].endsWith('.mjs'));
    if (added.length && !nullModule) known.add(dir.endsWith('webhooks') ? `${dir}/webhooks.module.ts` : `${dir}/ship.service.ts`);
    if (!deleted) for (const b of before) known.add(b);
    const registry = dir.endsWith('webhooks') ? [{ files: 'server/src/webhooks/webhooks.capture*.spec.ts', module: true }] : [];
    const justified = yes(row.justified) ? added : [];
    const hits = foldHits({ added, before, exists: (p) => known.has(p), registry, justified });
    assert.deepEqual(hits, list(row['expected: hit']));
  });
}

// ------------------------------------------------------------------ AC-10

const unwrap = (line) => {
  const dbl = /^`` (.*) ``( followed by three spaces)?$/.exec(line);
  if (dbl) return dbl[1] + (dbl[2] ? '   ' : '');
  const one = /^`(.*)`$/.exec(line);
  return one ? one[1] : line;
};

for (const row of specRows('test-redundancy-reduce', 'AC-10')) {
  test(`AC-10.${row.ex}: justifiedTestFiles → ${row['expected: justified files']}`, () => {
    const cell = row['doc section'];
    const body = cell.startsWith('(') ? '' : cell.split(' ⏎ ').map(unwrap).join('\n');
    const doc = `# Fix: example\n\n## Specifications\n\ntext\n\n${body}\n\n## Rules\n- R-1\n`;
    const got = justifiedTestFiles(doc);
    assert.deepEqual(
      got.map((g) => g.file),
      list(row['expected: justified files']),
    );
    for (const g of got) assert.match(g.reason, /\S/);
  });
}

test('AC-10: only the first section counts and a repeated path counts once', () => {
  const doc = [
    '## New test files',
    '- `a/x.spec.ts` — one',
    '- `a/x.spec.ts` — two',
    '',
    '## New test files',
    '- `b/y.spec.ts` — outside the first',
  ].join('\n');
  assert.deepEqual(
    justifiedTestFiles(doc).map((g) => g.file),
    ['a/x.spec.ts'],
  );
});

// ------------------------------------------------------------------ AC-13

for (const row of specRows('test-redundancy-reduce', 'AC-13')) {
  test(`AC-13.${row.ex}: itemIdsIn(${row.text}) → ${row['expected: ids']}`, () => {
    const cell = String(row.text);
    const source = NONE.test(cell) ? '' : cell.slice(1, cell.lastIndexOf('`'));
    const existing = yes(row['file existed at the base']);
    const got = itemIdsIn(source, { slug: 'example-item', existing });
    assert.deepEqual([...got].sort(), list(row['expected: ids']).sort());
  });
}

// ------------------------------------------------------------------ AC-16

const REL = 'server/src/orders/example.spec.ts';
const cellLines = (cell) => {
  let eol = '\n';
  const lines = String(cell)
    .replace(/^harness: /, '')
    .split(' ⏎ ')
    .map((seg) => {
      const m = /^`(.*)`( with (CRLF|LF) line endings)?$/.exec(seg);
      if (m?.[3] === 'CRLF') eol = '\r\n';
      if (seg === '(blank line)') return '';
      return m ? m[1] : seg;
    });
  return { lines, eol };
};

for (const row of specRows('test-redundancy-reduce', 'AC-16')) {
  test(`AC-16.${row.ex}: appendOnlyProblems → ${row['expected: problems']}`, () => {
    let reference = null;
    let next;
    let refLines = [];
    if (row['reference'] !== '(null)') {
      const r = cellLines(row['reference']);
      refLines = r.lines;
      reference = r.lines.join(r.eol);
    }
    if (row['next'].startsWith('the same')) {
      const [head, ...tail] = row['next'].split(' ⏎ ');
      const lines = [...refLines];
      const ins = /with `(.*)` inserted before the `(.*)`/.exec(head);
      if (ins) lines.splice(lines.findIndex((l) => l.trim().startsWith(ins[2])), 0, ins[1]);
      for (const t of tail) lines.push(cellLines(t).lines[0]);
      next = lines.join('\n');
    } else {
      const n = cellLines(row['next']);
      next = n.lines.join(n.eol);
    }
    assert.deepEqual(appendOnlyProblems(reference, next, REL), list(row['expected: problems']));
  });
}

// ------------------------------------------------------------------ rules

let seed = 20261020;
const rand = (n) => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return Math.floor(seed / 65536) % n;
};

const testLine = (i) => `it('t${i}', () => { expect(${i}).toBe(${i}) })`;

test('R-1: a new test inserted between lines of any analyzable file, touching none, is append-only', () => {
  for (let round = 0; round < 60; round++) {
    const n = 1 + rand(5);
    const wrapped = rand(2) === 1;
    const body = Array.from({ length: n }, (_, i) => testLine(i));
    const ref = wrapped ? ["import { x } from './x'", "describe('d', () => {", ...body, '})'] : ["import { x } from './x'", ...body];
    const first = wrapped ? 2 : 1;
    const last = wrapped ? ref.length - 1 : ref.length;
    const at = first + rand(last - first + 1);
    const next = [...ref.slice(0, at), `it('unseen${round}', () => { expect(x).toBeDefined() })`, ...ref.slice(at)];
    assert.deepEqual(appendOnlyProblems(ref.join('\n'), next.join('\n'), REL), [], next.join('\n'));
  }
});

test('R-2: removing any single line of a test file is never append-only', () => {
  const ref = ["import { x } from './x'", '', "describe('d', () => {", "  it('a', () => {", '    expect(x()).toBe(1)', '  })', "  it('b', () => { expect(2).toBe(2) })", '})'];
  for (let i = 0; i < ref.length; i++) {
    const next = ref.filter((_, j) => j !== i).join('\n');
    assert.notDeepEqual(appendOnlyProblems(ref.join('\n'), next, REL), [], `line ${i + 1}`);
  }
});

test('R-5: moduleOf(module + test suffix) gives the module back', () => {
  const suffixes = ['.spec.ts', '.spec.tsx', '.test.ts', '.test.tsx', '.db-spec.ts'];
  const prefixes = ['ship.service', 'HomePage', 'a.b.c', 'group', 'x-y.z'];
  const dirs = ['server/src/orders', 'frontend/src/user', 'socket/src'];
  for (const dir of dirs) {
    for (const prefix of prefixes) {
      for (const s of suffixes) {
        const exists = (p) => p === `${dir}/${prefix}.ts` || p === `${dir}/${prefix}.tsx`;
        const m = moduleOf(`${dir}/${prefix}.fork${s}`, { exists, registry: [] });
        assert.equal(m, `${dir}/${prefix}`);
        assert.equal(moduleOf(m + s, { exists, registry: [] }), m);
      }
    }
  }
});

test('R-6: ids credited to an existing file are a subset of those of a new file', () => {
  const words = ['C3.a:', 'G2', 'example-item', 'other-item', 'C30', 'R-4', 'AC-7.b', ' ', 'x', 'it(', "'"];
  for (let round = 0; round < 80; round++) {
    const text = Array.from({ length: 1 + rand(10) }, () => words[rand(words.length)]).join(rand(2) ? ' ' : '');
    const slug = ['example-item', 'other-item', 'x'][rand(3)];
    const old = new Set(itemIdsIn(text, { slug, existing: true }));
    const all = new Set(itemIdsIn(text, { slug, existing: false }));
    for (const id of old) assert.ok(all.has(id), `${id} in ${JSON.stringify(text)}`);
  }
});

test('R-7: a justification only removes hits and no hit cites a justified file', () => {
  const pool = Array.from({ length: 6 }, (_, i) => `server/src/orders/ship.service.n${i}z.spec.ts`);
  const before = ['server/src/orders/ship.service.spec.ts'];
  const known = new Set(['server/src/orders/ship.service.ts', ...before]);
  const exists = (p) => known.has(p);
  for (let round = 0; round < 40; round++) {
    const added = pool.filter(() => rand(2) === 1);
    const justified = added.filter(() => rand(2) === 1);
    const all = foldHits({ added, before, exists, registry: [], justified: [] });
    const some = foldHits({ added, before, exists, registry: [], justified });
    for (const h of some) assert.ok(all.includes(h), h);
    for (const h of some) for (const j of justified) assert.ok(!h.includes(j), `${h} cites ${j}`);
  }
});
