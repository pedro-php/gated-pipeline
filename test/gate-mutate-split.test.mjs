// Fix stryker-split-chunks — when a package's Stryker run dies out of memory,
// gate-mutate re-runs it in halves of its mutated files, recursively down to
// one file, each half with only the tests that guard its files, and merges
// the halves into one package result. This file: the trigger (AC-1), the
// halving (AC-2), chunks without tests (AC-4) and the merge (AC-5).
//
// Runners over the approved rows (spec-rows/stryker-split-chunks.json). The
// rows name files `a.ts` / `a`; the fixtures put them under the package's
// `src/` (the only place gate-diff sees source), so `server/a.ts` in a row is
// `server/src/a.ts` here. The fake Stryker (gate-mutate-split-kit.mjs) picks
// its behaviour from the file set of each call's `--mutate`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-split.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gm from './gate-mutate.mjs';
import {
  PKG,
  OOM_LINE,
  src,
  repoPath,
  specOf,
  keyOf,
  splitRepo,
  runSplit,
  show,
  chunkRuns,
  mutationJson,
  instrumented,
  backupLeft,
  survivor,
  cleanupAll,
} from './gate-mutate-split-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanupAll);

// A new export of the Interface; absent today, so the assertion (not an
// import error) is what fails.
function fn(name) {
  assert.equal(typeof gm[name], 'function', `gate-mutate.mjs exports ${name}()`);
  return gm[name];
}

// Output Stryker prints on a failure that is not memory.
const NOISE = 'Stryker failed: initial test run did not pass';

// "a.ts, b.ts" / "a, b, c" → package-relative paths, sorted.
const names = (cell) =>
  String(cell)
    .split(/,|\s+e\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(src)
    .sort();
// Every `{…}` set of a cell, each as sorted package-relative paths.
const setsIn = (cell) => [...String(cell).matchAll(/\{([^}]*)\}/g)].map((m) => names(m[1]));
// `server/a.ts` in a row's message → the fixture's `server/src/a.ts`.
const mapPaths = (text) => text.replace(/\bserver\/([\w.-]+)/g, (_, f) => repoPath(src(f)));
const errorsOf = (res) => (res.json?.errors ?? []).filter((e) => e?.pkg === PKG);
const reasonsOf = (res) => errorsOf(res).map((e) => String(e.reason ?? ''));
const survivorPaths = (res) => (res.json?.survivors ?? []).map((s) => s.path).sort();
const diffEntry = (rel, cls) => ({ path: repoPath(rel), class: cls, status: 'modified', ranges: [[1, 3]] });

// "1º run do pacote" → the fake's behaviour for the whole-package call and
// the `{ status, signal, stdout, stderr }` record isOutOfMemory() reads.
function firstRun(cell) {
  const c = String(cell);
  const signal = /morto por (SIG[A-Z]+)/.exec(c)?.[1] ?? null;
  const exitM = /\bsai (\d+)/.exec(c);
  assert.ok(signal || exitM, `"1º run do pacote" understood: ${cell}`);
  const exit = exitM ? Number(exitM[1]) : null;
  const quoted = /`([^`]+)`/.exec(c)?.[1];
  const hasPhrase = !/sem a frase/.test(c) && (quoted !== undefined || /com a frase/.test(c));
  const line = quoted !== undefined ? OOM_LINE.replace(/ran out of memory$/, quoted) : OOM_LINE;
  const out = hasPhrase ? line : /sem a frase/.test(c) ? NOISE : '';
  const onStderr = /só stderr/.test(c);
  const stdout = onStderr ? '' : out;
  const stderr = onStderr ? out : '';
  const behaviour = { stdout, stderr, ...(signal ? { signal } : { exit }), noReport: hasPhrase && exit !== 0 };
  return { behaviour, record: { status: signal ? null : exit, signal, stdout, stderr } };
}

// ---------------------------------------------------------------------- AC-1

for (const row of specRows('stryker-split-chunks', 'AC-1')) {
  test(`AC-1.${row.ex}: first run "${row['1º run do pacote']}" over ${row['arquivos mutados']} — ${row['esperado: runs do Stryker']} Stryker run(s), exit ${row['esperado: exit']}`, () => {
    const files = names(row['arquivos mutados']);
    const first = firstRun(row['1º run do pacote']);
    const { root, before } = splitRepo(files.map((rel) => ({ rel })));
    const res = runSplit(root, { by: { [keyOf(files)]: first.behaviour } });

    const runs = Number(/^\d+/.exec(row['esperado: runs do Stryker'])?.[0]);
    assert.equal(res.calls.length, runs, `Stryker runs: ${show(res)}`);

    const exitCell = row['esperado: exit'];
    if (first.record.signal === 'SIGKILL') {
      // A SIGKILL is read as "killed by memory, not failed" (exit 76,
      // pipeline.md; fix hooks-tests-red-development): no verdict JSON is
      // printed, the run is to be repeated after wait-mem — so the row's
      // `stryker exited SIGKILL` error never reaches errors[]. The package is
      // not split and its files end as they were.
      assert.equal(res.status, 76, show(res));
      assert.match(res.stderr, /heavy: killed by memory pressure \(mutate\)/, show(res));
      assert.equal(res.json, null, `no verdict JSON on a memory kill: ${show(res)}`);
      for (const rel of files) assert.equal(readFileSync(join(root, repoPath(rel)), 'utf8'), before[rel], `${repoPath(rel)} restored`);
      assert.deepEqual(instrumented(root), [], 'no Stryker instrumentation left behind');
      assert.equal(backupLeft(root), false, 'no gate backup left behind');
    } else if (/^regra do AC-5/.test(exitCell)) {
      // Every chunk's mutants die (the fake's default): the AC-5 rule gives 0.
      assert.deepEqual(errorsOf(res), [], `no error: ${show(res)}`);
      assert.equal(res.status, 0, show(res));
    } else {
      const m = /^(\d+)(?:, erro `([^`]+)`)?$/.exec(exitCell);
      assert.ok(m, `"esperado: exit" understood: ${exitCell}`);
      assert.equal(res.status, Number(m[1]), show(res));
      if (m[2]) {
        const expected = mapPaths(m[2]);
        assert.ok(reasonsOf(res).some((r) => r.includes(expected)), `an error says "${expected}": ${show(res)}`);
        if (/single mutated file/.test(expected)) assert.equal('split' in (res.json ?? {}), false, 'a one-file package is not split: no `split`');
      } else {
        assert.deepEqual(errorsOf(res), [], show(res));
      }
    }

    // The trigger itself: out of memory exactly when the run was split or
    // failed as the one-file overflow.
    const overflow = runs > 1 || /out of memory/i.test(exitCell);
    assert.equal(fn('isOutOfMemory')(first.record), overflow, `isOutOfMemory(${JSON.stringify(first.record)})`);
  });
}

// ---------------------------------------------------------------------- AC-2

for (const row of specRows('stryker-split-chunks', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.arquivos} — ${row['quem estoura / falha']} → chunks ${row['esperado: fatias rodadas (em ordem)']}, errors ${row['esperado: erros']}`, () => {
    const files = names(row.arquivos);
    const by = {};
    for (const clause of row['quem estoura / falha'].split(';').map((s) => s.trim())) {
      if (clause === 'inteiro') {
        by[keyOf(files)] = { oom: 'stdout' };
        continue;
      }
      const sets = setsIn(clause);
      const exitM = /sai (\d+) sem a frase/.exec(clause);
      assert.ok(sets.length && (/estoura/.test(clause) || exitM), `"quem estoura / falha" understood: ${clause}`);
      for (const s of sets) by[keyOf(s)] = exitM ? { exit: Number(exitM[1]), stdout: NOISE, noReport: true } : { oom: 'stdout' };
    }
    const { root } = splitRepo(files.map((rel) => ({ rel })));
    const res = runSplit(root, { by });

    const expected = row['esperado: fatias rodadas (em ordem)'].split('→').map((s) => setsIn(s)[0]);
    assert.deepEqual(
      chunkRuns(res.calls).map((c) => c.files),
      expected,
      `chunks run, in order: ${show(res)}`
    );

    const errCell = row['esperado: erros'];
    if (errCell === 'nenhum') {
      assert.deepEqual(errorsOf(res), [], show(res));
    } else {
      const named = /^(\d+), nomeia `([^`]+)`$/.exec(errCell);
      const quoted = /^(\d+), `([^`]+)`$/.exec(errCell);
      assert.ok(named || quoted, `"esperado: erros" understood: ${errCell}`);
      const m = named ?? quoted;
      assert.equal(errorsOf(res).length, Number(m[1]), show(res));
      const text = named ? repoPath(src(named[2])) : quoted[2];
      assert.ok(reasonsOf(res).every((r) => r.includes(text)), `the error names ${text}: ${show(res)}`);
    }

    // The halving rule: code-point order, the first half with ⌈n/2⌉ files.
    const [first, second] = fn('splitInHalves')([...files].reverse());
    assert.deepEqual(first, expected[0], 'first half');
    assert.deepEqual(second, files.filter((f) => !expected[0].includes(f)), 'second half');
  });
}

// ---------------------------------------------------------------------- AC-4

for (const row of specRows('stryker-split-chunks', 'AC-4')) {
  test(`AC-4.${row.ex}: chunks ${row.fatias}, tests ${row.testes} — Stryker runs on ${row['esperado: Stryker roda em']}, exit ${row['esperado: exit']}`, () => {
    const chunks = setsIn(row.fatias);
    const files = chunks.flat().sort();
    const specs = new Map(files.map((f) => [f, []]));
    if (row.testes !== 'nenhum em nenhuma') {
      for (const part of row.testes.split(';')) {
        const m = /\{([^}]*)\}:\s*(.+)$/.exec(part.trim());
        assert.ok(m, `"testes" understood: ${part}`);
        const set = names(m[1]);
        if (m[2].trim() === 'nenhum') continue;
        for (const t of [...m[2].matchAll(/`([^`]+)`/g)].map((x) => src(x[1]))) {
          const owner = set.find((f) => specOf(f) === t);
          assert.ok(owner, `${t} is the sibling spec of a file of {${set}}`);
          specs.get(owner).push(t);
        }
      }
    }
    const { root } = splitRepo(files.map((rel) => ({ rel, spec: specs.get(rel).length > 0 })));
    const res = runSplit(root, { by: { [keyOf(files)]: { oom: 'stdout' } } });

    const runsOn = row['esperado: Stryker roda em'];
    if (runsOn === 'nenhuma') {
      assert.deepEqual(res.calls, [], `Stryker never runs: ${show(res)}`);
    } else {
      assert.deepEqual(
        chunkRuns(res.calls).map((c) => c.files),
        setsIn(runsOn),
        `chunks Stryker ran: ${show(res)}`
      );
    }

    const m = /^(\d+) \(`NoTest` em (.+)\)$/.exec(row['esperado: exit']);
    assert.ok(m, `"esperado: exit" understood: ${row['esperado: exit']}`);
    assert.equal(res.status, Number(m[1]), show(res));
    const noTest = (res.json?.survivors ?? []).filter((s) => s.status === 'NoTest').map((s) => s.path);
    assert.deepEqual([...new Set(noTest)].sort(), names(m[2]).map(repoPath), `NoTest survivors: ${JSON.stringify(res.json?.survivors)}`);

    // The tests of each chunk: here only sibling specs exist.
    const diff = files.map((f) => diffEntry(f, 'src'));
    const byFile = fn('testsByFile')(root, PKG, diff, files.map((f) => `${f}:1-3`));
    for (const f of files) assert.deepEqual(byFile?.[f] ?? [], specs.get(f), `testsByFile → ${f}`);
  });
}

// ---------------------------------------------------------------------- AC-5

// One chunk's cell → its fake behaviour; `axisOff` collects the files whose
// survivor must sit outside a risk axis.
function chunkBehaviour(cell, files, axisOff) {
  const c = String(cell).trim();
  if (c === 'tudo morto') return {};
  if (c === 'estoura sozinho') return { oom: 'stdout' };
  if (c === 'relatório ilegível') return { raw: '{"schemaVersion":"1.0","files":{"src/' };
  const m = /^1 sobrevivente (em eixo de risco|fora de risco)$/.exec(c);
  assert.ok(m, `chunk cell understood: ${cell}`);
  if (m[1] === 'fora de risco') axisOff.add(files[0]);
  return { mutants: { [files[0]]: [survivor(1)] } };
}

// The two chunk columns name the chunks themselves.
const COL_AB = 'fatia {a,b}';
const COL_C = 'fatia {c}';

for (const row of specRows('stryker-split-chunks', 'AC-5')) {
  test(`AC-5.${row.ex}: {a,b} ${row['fatia {a,b}']}, {c} ${row['fatia {c}']} — survivors ${row['esperado: sobreviventes']}, mutation.json files ${row['esperado: `files` do mutation.json']}, exit ${row['esperado: exit']}`, () => {
    const [ab, c] = [setsIn(COL_AB)[0], setsIn(COL_C)[0]];
    const files = [...ab, ...c].sort();
    const axisOff = new Set();
    const by = {
      [keyOf(files)]: { oom: 'stdout' },
      [keyOf(ab)]: chunkBehaviour(row[COL_AB], ab, axisOff),
      [keyOf(c)]: chunkBehaviour(row[COL_C], c, axisOff),
    };
    const { root } = splitRepo(files.map((rel) => ({ rel, axis: !axisOff.has(rel) })));
    const res = runSplit(root, { by });

    assert.deepEqual(
      chunkRuns(res.calls).map((x) => x.files),
      [ab, c],
      `the package is split in {a,b} and {c}: ${show(res)}`
    );

    const surv = row['esperado: sobreviventes'];
    if (surv === 'nenhum') {
      assert.deepEqual(survivorPaths(res), [], show(res));
    } else {
      const m = /^o de (.+)$/.exec(surv);
      assert.ok(m, `"esperado: sobreviventes" understood: ${surv}`);
      const allowed = names(m[1].replace(/\//g, ',')).map(repoPath);
      const got = survivorPaths(res);
      assert.equal(got.length, 1, `one survivor: ${JSON.stringify(res.json?.survivors)}`);
      assert.ok(allowed.includes(got[0]), `the survivor is in ${allowed}: ${got}`);
    }

    const report = mutationJson(root);
    assert.deepEqual(
      Object.keys(report?.files ?? {}).sort(),
      names(row['esperado: `files` do mutation.json']),
      `files of ${PKG}/reports/mutation/mutation.json`
    );

    const exit = Number(row['esperado: exit']);
    assert.equal(res.status, exit, show(res));
    if (exit === 2) {
      assert.ok(errorsOf(res).length >= 1, `the chunk's error is in errors[]: ${show(res)}`);
      assert.equal(existsSync(join(root, PKG, gm.CARRY_FILE)), false, 'exit 2 writes no incremental-carry mark');
    }
  });
}
