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

// "a.ts, b.ts" / "a, b, c" / "a and b" → package-relative paths, sorted.
const names = (cell) =>
  String(cell)
    .split(/,|\s+and\s+/)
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

// "package's 1st run" → the fake's behaviour for the whole-package call and
// the `{ status, signal, stdout, stderr }` record isOutOfMemory() reads.
function firstRun(cell) {
  const c = String(cell);
  const signal = /killed by (SIG[A-Z]+)/.exec(c)?.[1] ?? null;
  const exitM = /\bexits (\d+)/.exec(c);
  assert.ok(signal || exitM, `"package's 1st run" understood: ${cell}`);
  const exit = exitM ? Number(exitM[1]) : null;
  const quoted = /`([^`]+)`/.exec(c)?.[1];
  const hasPhrase = !/without the phrase/.test(c) && (quoted !== undefined || /with the phrase/.test(c));
  const line = quoted !== undefined ? OOM_LINE.replace(/ran out of memory$/, quoted) : OOM_LINE;
  const out = hasPhrase ? line : /without the phrase/.test(c) ? NOISE : '';
  const onStderr = /only stderr/.test(c);
  const stdout = onStderr ? '' : out;
  const stderr = onStderr ? out : '';
  const behaviour = { stdout, stderr, ...(signal ? { signal } : { exit }), noReport: hasPhrase && exit !== 0 };
  return { behaviour, record: { status: signal ? null : exit, signal, stdout, stderr } };
}

// ---------------------------------------------------------------------- AC-1

for (const row of specRows('stryker-split-chunks', 'AC-1')) {
  test(`AC-1.${row.ex}: first run "${row["package's 1st run"]}" over ${row['mutated files']} — ${row['expected: Stryker runs']} Stryker run(s), exit ${row['expected: exit']}`, () => {
    const files = names(row['mutated files']);
    const first = firstRun(row["package's 1st run"]);
    const { root, before } = splitRepo(files.map((rel) => ({ rel })));
    const res = runSplit(root, { by: { [keyOf(files)]: first.behaviour } });

    const runs = Number(/^\d+/.exec(row['expected: Stryker runs'])?.[0]);
    assert.equal(res.calls.length, runs, `Stryker runs: ${show(res)}`);

    const exitCell = row['expected: exit'];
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
    } else if (/^AC-5 rule/.test(exitCell)) {
      // Every chunk's mutants die (the fake's default): the AC-5 rule gives 0.
      assert.deepEqual(errorsOf(res), [], `no error: ${show(res)}`);
      assert.equal(res.status, 0, show(res));
    } else {
      const m = /^(\d+)(?:, error `([^`]+)`)?$/.exec(exitCell);
      assert.ok(m, `"expected: exit" understood: ${exitCell}`);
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
  test(`AC-2.${row.ex}: ${row.files} — ${row['who overflows / fails']} → chunks ${row['expected: chunks run (in order)']}, errors ${row['expected: errors']}`, () => {
    const files = names(row.files);
    const by = {};
    for (const clause of row['who overflows / fails'].split(';').map((s) => s.trim())) {
      if (clause === 'whole') {
        by[keyOf(files)] = { oom: 'stdout' };
        continue;
      }
      const sets = setsIn(clause);
      const exitM = /exits (\d+) without the phrase/.exec(clause);
      assert.ok(sets.length && (/overflow/.test(clause) || exitM), `"who overflows / fails" understood: ${clause}`);
      for (const s of sets) by[keyOf(s)] = exitM ? { exit: Number(exitM[1]), stdout: NOISE, noReport: true } : { oom: 'stdout' };
    }
    const { root } = splitRepo(files.map((rel) => ({ rel })));
    const res = runSplit(root, { by });

    const expected = row['expected: chunks run (in order)'].split('→').map((s) => setsIn(s)[0]);
    assert.deepEqual(
      chunkRuns(res.calls).map((c) => c.files),
      expected,
      `chunks run, in order: ${show(res)}`
    );

    const errCell = row['expected: errors'];
    if (errCell === 'none') {
      assert.deepEqual(errorsOf(res), [], show(res));
    } else {
      const named = /^(\d+), names `([^`]+)`$/.exec(errCell);
      const quoted = /^(\d+), `([^`]+)`$/.exec(errCell);
      assert.ok(named || quoted, `"expected: errors" understood: ${errCell}`);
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
  test(`AC-4.${row.ex}: chunks ${row.chunks}, tests ${row.tests} — Stryker runs on ${row['expected: Stryker runs on']}, exit ${row['expected: exit']}`, () => {
    const chunks = setsIn(row.chunks);
    const files = chunks.flat().sort();
    const specs = new Map(files.map((f) => [f, []]));
    if (row.tests !== 'none in either') {
      for (const part of row.tests.split(';')) {
        const m = /\{([^}]*)\}:\s*(.+)$/.exec(part.trim());
        assert.ok(m, `"tests" understood: ${part}`);
        const set = names(m[1]);
        if (m[2].trim() === 'none') continue;
        for (const t of [...m[2].matchAll(/`([^`]+)`/g)].map((x) => src(x[1]))) {
          const owner = set.find((f) => specOf(f) === t);
          assert.ok(owner, `${t} is the sibling spec of a file of {${set}}`);
          specs.get(owner).push(t);
        }
      }
    }
    const { root } = splitRepo(files.map((rel) => ({ rel, spec: specs.get(rel).length > 0 })));
    const res = runSplit(root, { by: { [keyOf(files)]: { oom: 'stdout' } } });

    const runsOn = row['expected: Stryker runs on'];
    if (runsOn === 'none') {
      assert.deepEqual(res.calls, [], `Stryker never runs: ${show(res)}`);
    } else {
      assert.deepEqual(
        chunkRuns(res.calls).map((c) => c.files),
        setsIn(runsOn),
        `chunks Stryker ran: ${show(res)}`
      );
    }

    const m = /^(\d+) \(`NoTest` in (.+)\)$/.exec(row['expected: exit']);
    assert.ok(m, `"expected: exit" understood: ${row['expected: exit']}`);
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
  if (c === 'all killed') return {};
  if (c === 'overflows on its own') return { oom: 'stdout' };
  if (c === 'unreadable report') return { raw: '{"schemaVersion":"1.0","files":{"src/' };
  const m = /^1 survivor (on a risk axis|outside risk)$/.exec(c);
  assert.ok(m, `chunk cell understood: ${cell}`);
  if (m[1] === 'outside risk') axisOff.add(files[0]);
  return { mutants: { [files[0]]: [survivor(1)] } };
}

// The two chunk columns name the chunks themselves.
const COL_AB = 'chunk {a,b}';
const COL_C = 'chunk {c}';

for (const row of specRows('stryker-split-chunks', 'AC-5')) {
  test(`AC-5.${row.ex}: {a,b} ${row['chunk {a,b}']}, {c} ${row['chunk {c}']} — survivors ${row['expected: survivors']}, mutation.json files ${row['expected: mutation.json `files`']}, exit ${row['expected: exit']}`, () => {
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

    const surv = row['expected: survivors'];
    if (surv === 'none') {
      assert.deepEqual(survivorPaths(res), [], show(res));
    } else {
      const m = /^the one from (.+)$/.exec(surv);
      assert.ok(m, `"expected: survivors" understood: ${surv}`);
      const allowed = names(m[1].replace(/\//g, ',')).map(repoPath);
      const got = survivorPaths(res);
      assert.equal(got.length, 1, `one survivor: ${JSON.stringify(res.json?.survivors)}`);
      assert.ok(allowed.includes(got[0]), `the survivor is in ${allowed}: ${got}`);
    }

    const report = mutationJson(root);
    assert.deepEqual(
      Object.keys(report?.files ?? {}).sort(),
      names(row['expected: mutation.json `files`']),
      `files of ${PKG}/reports/mutation/mutation.json`
    );

    const exit = Number(row['expected: exit']);
    assert.equal(res.status, exit, show(res));
    if (exit === 2) {
      assert.ok(errorsOf(res).length >= 1, `the chunk's error is in errors[]: ${show(res)}`);
      assert.equal(existsSync(join(root, PKG, gm.CARRY_FILE)), false, 'exit 2 writes no incremental-carry mark');
    }
  });
}
