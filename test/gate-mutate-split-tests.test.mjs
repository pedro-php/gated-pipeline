// Fix stryker-split-chunks — which tests each chunk runs (AC-3), the phantom
// retry per chunk (AC-6) and the sample drawn before splitting (AC-7).
//
// Runners over the approved rows (spec-rows/stryker-split-chunks.json). The
// rows name files `a.ts` / `a`; the fixtures put them under `server/src/`.
// The fake Stryker (gate-mutate-split-kit.mjs) picks its behaviour from the
// file set of each call's `--mutate`; the package always overflows whole, so
// the chunks are what the rows describe.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-split-tests.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import * as gm from './gate-mutate.mjs';
import {
  PKG,
  OOM_LINE,
  src,
  repoPath,
  keyOf,
  splitRepo,
  runSplit,
  show,
  firstRuns,
  chunkRuns,
  retryRuns,
  linesOf,
  ghost,
  verdict,
  cleanupAll,
} from './gate-mutate-split-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanupAll);

function fn(name) {
  assert.equal(typeof gm[name], 'function', `gate-mutate.mjs exports ${name}()`);
  return gm[name];
}

const names = (cell) =>
  String(cell)
    .split(/,|\s+e\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(src)
    .sort();
const setsIn = (cell) => [...String(cell).matchAll(/\{([^}]*)\}/g)].map((m) => names(m[1]));
const errorsOf = (res) => (res.json?.errors ?? []).filter((e) => e?.pkg === PKG);
const callOn = (res, files) => chunkRuns(res.calls).find((c) => keyOf(c.files) === keyOf(files));
// A package-relative path as the rows write a helper (`h.ts`, `dir/index.ts`).
const helperPath = (name) => `src/${name}`;

// ---------------------------------------------------------------------- AC-3

// "o que ele importa" → what the test file holds and the helper modules the
// cell describes (`h.ts` importa `./b.js`). A backticked text with a `(` is a
// statement written as is (`jest.mock('./b')`); any other is a module
// specifier, imported with `import * as`.
function importsOf(cell) {
  const out = { specifiers: [], statements: [], readsText: /lê fonte como texto/.test(cell), helpers: {} };
  if (String(cell).trim() === '—') return out;
  let into = out;
  for (const m of String(cell).matchAll(/`([^`]+)`(\s+importa)?/g)) {
    if (m[2]) {
      const rel = helperPath(m[1]);
      out.helpers[rel] = { specifiers: [], statements: [] };
      into = out.helpers[rel];
      continue;
    }
    (m[1].includes('(') ? into.statements : into.specifiers).push(m[1]);
  }
  assert.ok(out.readsText || out.specifiers.length || out.statements.length, `"o que ele importa" understood: ${cell}`);
  return out;
}

const moduleText = ({ specifiers, statements }, tail) =>
  [...specifiers.map((s, i) => `import * as m${i} from '${s}';`), ...statements.map((s) => `${s};`), tail].join('\n') + '\n';

// The text of a test that reads a mutated source as text (AC-17 of
// gate-convergencia: such a test is left out, `excludedTests`).
const READS_TEXT = [
  "import { readFileSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "const text = readFileSync(join(__dirname, 'a.ts'), 'utf8');",
].join('\n');

for (const row of specRows('stryker-split-chunks', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.teste} importing ${row['o que ele importa']} — enters ${row['esperado: o teste entra em']}`, () => {
    const chunks = setsIn(row.fatias);
    const files = chunks.flat().sort();
    const subjectName = /`([^`]+)`/.exec(row.teste)?.[1];
    assert.ok(subjectName, `"teste" understood: ${row.teste}`);
    const subject = src(subjectName);
    const changed = /\(mudado\)/.test(row.teste);
    const imp = importsOf(row['o que ele importa']);

    // Committed: every helper module the cell names, and a plain module at
    // each relative specifier that reaches none of them — except one whose
    // name says it does not exist.
    const base = {};
    const known = new Set([...files, ...Object.keys(imp.helpers)].map((rel) => repoPath(rel).replace(/(\/index)?\.ts$/, '')));
    const resolveFrom = (fromRel, spec) => posix.join(posix.dirname(repoPath(fromRel)), spec).replace(/\.js$/, '');
    const plant = (fromRel, specs) => {
      for (const s of specs) {
        if (!s.startsWith('.')) continue;
        const target = resolveFrom(fromRel, s);
        if (known.has(target) || posix.basename(target) === 'nao-existe') continue;
        base[`${target}.ts`] = `export const ${posix.basename(target).replace(/\W/g, '_')} = 0;\n`;
        known.add(target);
      }
    };
    for (const [rel, h] of Object.entries(imp.helpers)) {
      base[repoPath(rel)] = moduleText(h, 'export const helper = 1;');
    }
    plant(subject, imp.specifiers);
    for (const [rel, h] of Object.entries(imp.helpers)) plant(rel, h.specifiers);
    const change = {};
    if (changed) {
      base[repoPath(subject)] = "it('x', () => {});\n";
      const text = moduleText(imp, `${imp.readsText ? `${READS_TEXT}\n` : ''}it('x', () => {});`);
      change[repoPath(subject)] = text;
      if (imp.readsText) assert.equal(gm.readsSourceAsText(text), true, 'fixture: the test reads source as text');
    }
    const { root } = splitRepo(
      files.map((rel) => ({ rel })),
      { base, change }
    );
    const res = runSplit(root, { by: { [keyOf(files)]: { oom: 'stdout' } } });

    const expectCell = row['esperado: o teste entra em'];
    const expected = new Set(setsIn(expectCell).flat());
    assert.deepEqual(
      chunkRuns(res.calls).map((c) => c.files),
      chunks,
      `the package is split in ${row.fatias}: ${show(res)}`
    );
    for (const chunk of chunks) {
      const call = callOn(res, chunk);
      const inside = chunk.some((f) => expected.has(f));
      assert.equal((call?.tests ?? []).includes(subject), inside, `${subject} in the tests of {${chunk}}: ${show(res)}`);
    }
    if (/excludedTests/.test(expectCell)) {
      assert.ok(
        (res.json?.excludedTests ?? []).some((e) => e?.path === repoPath(subject)),
        `${repoPath(subject)} is in excludedTests: ${JSON.stringify(res.json?.excludedTests)}`
      );
    }

    // testsByFile: the same answer, file by file, sorted.
    const diff = files.map((f) => ({ path: repoPath(f), class: 'src', status: 'modified', ranges: [[1, 3]] }));
    if (changed) diff.push({ path: repoPath(subject), class: 'test', status: 'modified', ranges: [[1, 1]] });
    const byFile = fn('testsByFile')(root, PKG, diff, files.map((f) => `${f}:1-3`));
    for (const f of files) {
      const list = byFile?.[f] ?? [];
      assert.equal(list.includes(subject), expected.has(f), `testsByFile → ${f}: ${JSON.stringify(list)}`);
      assert.deepEqual(list, [...list].sort(), `testsByFile → ${f} is sorted`);
    }
  });
}

// ---------------------------------------------------------------------- AC-6

// "sai 1 com `ran out of memory`" → a failing retry; "ok" → the phantom killed.
function retryBehaviour(cell, file, g) {
  const c = String(cell).trim();
  if (c === '—') return undefined;
  if (c === 'ok') return { mutants: { [file]: [verdict(g, 'Killed')] } };
  const m = /^sai (\d+) com `([^`]+)`$/.exec(c);
  assert.ok(m, `"retry" understood: ${cell}`);
  return { exit: Number(m[1]), stdout: OOM_LINE.replace(/ran out of memory$/, m[2]), noReport: true };
}

for (const row of specRows('stryker-split-chunks', 'AC-6')) {
  test(`AC-6.${row.ex}: chunk ${row.fatia}, phantoms ${row.fantasmas}, retry ${row.retry} — ${row.esperado}`, () => {
    const [chunk] = setsIn(row.fatia);
    const files = [src('a.ts'), src('b.ts')];
    assert.ok(files.includes(chunk[0]), `the row's chunk is one of the fixture's halves: ${row.fatia}`);
    const by = { [keyOf(files)]: { oom: 'stdout' } };
    const retry = {};
    const ph = /^1 em (.+)$/.exec(row.fantasmas.trim());
    assert.ok(ph || row.fantasmas.trim() === 'nenhum', `"fantasmas" understood: ${row.fantasmas}`);
    if (ph) {
      const file = src(ph[1]);
      assert.ok(chunk.includes(file), `the phantom is in the chunk: ${row.fantasmas}`);
      const g = ghost(2);
      by[keyOf(chunk)] = { mutants: { [file]: [g] } };
      const b = retryBehaviour(row.retry, file, g);
      if (b) retry[keyOf([file])] = b;
    }
    const { root } = splitRepo(files.map((rel) => ({ rel })));
    const res = runSplit(root, { by, retry });

    const whole = firstRuns(res.calls)[0];
    const chunkCall = callOn(res, chunk);
    assert.ok(chunkCall, `chunk {${chunk}} ran: ${show(res)}`);
    const retries = retryRuns(res.calls);
    const exp = row.esperado;
    const once = /^1 run `--disableBail` só com faixas de (.+) e testes de \{(.+)\}$/.exec(exp);
    const noSplit = /^sem novo fatiamento; erro de fantasma em (.+)$/.exec(exp);
    if (once) {
      assert.equal(retries.length, 1, `one retry: ${show(res)}`);
      assert.deepEqual(retries[0].files, [src(once[1])], 'the retry mutates only that file');
      assert.ok(retries[0].args.includes('--disableBail'));
      const owner = callOn(res, names(once[2]));
      assert.ok(owner, `chunk {${once[2]}} ran`);
      assert.deepEqual(retries[0].tests, owner.tests, 'the retry runs the tests of its chunk');
      assert.notDeepEqual(retries[0].tests, whole.tests, 'not the tests of the whole package');
    } else if (exp === 'nenhum retry') {
      assert.deepEqual(retries, [], show(res));
    } else {
      assert.ok(noSplit, `"esperado" understood: ${exp}`);
      assert.equal(retries.length, 1, `one retry: ${show(res)}`);
      assert.deepEqual(
        chunkRuns(res.calls).map((c) => c.files),
        files.map((f) => [f]),
        `no chunk is split again after the retry: ${show(res)}`
      );
      const where = repoPath(src(noSplit[1]));
      assert.equal(res.status, 2, show(res));
      assert.ok(
        errorsOf(res).some((e) => String(e.reason ?? '').includes(where)),
        `an error names the phantom in ${where}: ${show(res)}`
      );
      assert.ok(
        (res.json?.phantoms ?? []).some((p) => p?.path === where),
        `the phantom stays a phantom: ${JSON.stringify(res.json?.phantoms)}`
      );
    }
  });
}

// ---------------------------------------------------------------------- AC-7

// Two 300-line files without a risk axis: GATE_MUTATE_SAMPLE=400 draws 200
// lines of the package (mutateSample / 2), mutateSample 0 draws none.
const SAMPLED = [src('a.ts'), src('b.ts')];
const LINES = 300;
const sorted = (a) => [...a].sort();

for (const row of specRows('stryker-split-chunks', 'AC-7')) {
  test(`AC-7.${row.ex}: sample ${row.amostra}, overflow ${row.estoura} — ${row.esperado}`, () => {
    const on = /^ligada/.test(row.amostra);
    assert.ok(on || /^desligada/.test(row.amostra), `"amostra" understood: ${row.amostra}`);
    assert.equal(row.estoura, 'sim', `"estoura" understood: ${row.estoura}`);
    const opts = on ? { env: { GATE_MUTATE_SAMPLE: '400' } } : { config: { mutateSample: 0 } };
    const { root } = splitRepo(SAMPLED.map((rel) => ({ rel, lines: LINES, axis: false })));

    let expected;
    if (/faixas do run sem estouro/.test(row.esperado)) {
      const ref = runSplit(root, {}, opts);
      assert.equal(ref.calls.length, 1, `the run without overflow: ${show(ref)}`);
      expected = ref.calls[0].ranges;
      assert.ok(linesOf(expected).length < SAMPLED.length * LINES, 'fixture: the sample is on');
    } else {
      assert.match(row.esperado, /todas as faixas do pacote/, `"esperado" understood: ${row.esperado}`);
      expected = SAMPLED.map((f) => `${f}:1-${LINES}`);
    }

    const wholeKey = keyOf([...new Set(expected.map((r) => r.slice(0, r.indexOf(':'))))]);
    const res = runSplit(root, { by: { [wholeKey]: { oom: 'stdout' } } }, opts);
    const first = firstRuns(res.calls)[0];
    assert.deepEqual(sorted(linesOf(first?.ranges ?? [])), sorted(linesOf(expected)), `the whole run mutates the same lines: ${show(res)}`);
    const chunks = chunkRuns(res.calls);
    assert.ok(chunks.length >= 2, `the package was split: ${show(res)}`);
    assert.deepEqual(
      sorted(linesOf(chunks.flatMap((c) => c.ranges))),
      sorted(linesOf(expected)),
      'the union of the chunks\' ranges'
    );
  });
}
