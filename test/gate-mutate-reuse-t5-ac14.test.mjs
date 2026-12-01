// Item gate-mutate-reuse-speedup, run t5 — AC-14: with a remembered limit n and
// more than n guard tests (the union, never the sum) the package is split in
// advance, `split.reason` = "remembered"; `--target` gets `target.split`.
// Runner over the approved rows (spec-rows/gate-mutate-reuse-speedup.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t5-ac14.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  specRows,
  SLUG,
  PKG,
  src,
  runSplit,
  memFixture,
  seedMemory,
  memoryOf,
  predictionFile,
  leftLines,
  setsIn,
  entriesOf,
} from './gate-mutate-reuse-t5-kit.test.mjs';
import { cleanupAll } from './gate-mutate-split-kit.mjs';

// Brief context for assertion messages (the tests lists are long).
const show = (res) =>
  JSON.stringify({
    status: res.status,
    errors: res.json?.errors,
    split: res.json?.split,
    target: res.json?.target?.split,
    calls: res.calls.map((c) => ({ cwd: c.cwd.split('/').pop(), files: c.files, tests: c.tests?.length, oom: c.oom })),
  }).slice(0, 1500) + (res.json ? '' : `\nstdout: ${res.stdout.slice(0, 400)}\nstderr: ${res.stderr.slice(-600)}`);

after(cleanupAll);
const SINGLE = 'ran out of memory with a single mutated file';

// The row's cells → what to build and what to expect.
function plan(row) {
  const limitCell = row['limite lembrado (`server`)'];
  const tests = row['testes de guarda por arquivo mutado'];
  const out = row['esperado: fatias rodadas'];
  const limit = /`(\d+)`/.exec(limitCell) ? Number(/`(\d+)`/.exec(limitCell)[1]) : null;
  const target = /--target/.test(tests);
  const exact = /--exact/.test(tests);
  const socket = /`socket` com (\d+) testes/.exec(tests);
  const counts = {};
  let shared = 0;
  if (socket) {
    const n = Number(socket[1]);
    counts.socket = { a: Math.ceil(n / 2), b: Math.floor(n / 2) };
  } else {
    const each = /(\d+) testes cada/.exec(tests);
    const only = /só `(\w+)\.ts`, (\d+) testes/.exec(tests);
    if (each) for (const m of tests.matchAll(/`(\w+)\.ts`/g)) counts[m[1]] = Number(each[1]);
    else if (only) counts[only[1]] = Number(only[2]);
    else if (/linhas aceitas só em `(\w+)\.ts`, (\d+) testes/.test(tests)) {
      const m = /linhas aceitas só em `(\w+)\.ts`, (\d+) testes/.exec(tests);
      counts[m[1]] = Number(m[2]);
    } else for (const m of tests.matchAll(/`(\w+)\.ts`\s+(\d+)/g)) counts[m[1]] = Number(m[2]);
    const u = /união (\d+)/.exec(tests);
    if (u) shared = Number(u[1]);
  }
  assert.ok(socket || Object.keys(counts).length > 0, `"testes de guarda" understood: ${tests}`);
  const whole = !/\{/.test(out);
  const overflowSet = /`\{(\w+)\}`\s*`out-of-memory`/.exec(out)?.[1] ?? /a fatia `\{(\w+)\}` estoura/.exec(tests)?.[1] ?? null;
  return { limit, target, exact, counts, shared, whole: whole && !overflowSet, overflowSet, socket: Boolean(socket), out };
}

// --target removed by pipeline-essencial AC-1.g: rows j–n ran `--target`/`--exact`, which no longer exist.
const TARGET_ROWS = new Set(['j', 'k', 'l', 'm', 'n']);

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-14')) {
  const skip = TARGET_ROWS.has(row.ex) ? '--target removed by pipeline-essencial AC-1.g' : false;
  test(`AC-14.${row.ex}: limit ${row['limite lembrado (`server`)']}, ${row['testes de guarda por arquivo mutado']} — ${row['esperado: fatias rodadas']}, ${row['esperado: `split.reason`']}`, { skip }, () => {
    const p = plan(row);
    const pkg = p.socket ? 'socket' : PKG;
    const fileCounts = p.socket ? p.counts.socket : p.counts;
    const names = Object.keys(fileCounts).sort();
    const heavy = p.target && !p.exact; // a sampled run first: the draw the hunt works outside
    const { root } = memFixture(
      p.socket
        ? { files: {}, socket: { files: fileCounts } }
        : { files: fileCounts, shared: p.shared, ...(p.target ? { lines: 800, axis: false } : {}) }
    );
    const byKey = (set) => set.map((n) => src(n)).sort().join(',');
    const plan0 = p.overflowSet ? { by: { [byKey([p.overflowSet])]: { oom: 'stdout' } } } : {};

    let args = ['--pending'];
    if (p.target) {
      if (heavy) {
        const sampled = runSplit(root, {});
        assert.equal(sampled.status, 0, `fixture: the sampled run: ${show(sampled)}`);
      }
      const entries = p.exact ? names.map((n) => `${PKG}/src/${n}.ts:1`) : leftLines(root, names);
      assert.equal(entries.length, names.length, `fixture: one line outside the draw per file: ${entries}`);
      args = ['--pending', '--target', predictionFile(entries), ...(p.exact ? ['--exact'] : [])];
    }
    if (p.limit !== null) seedMemory(root, { server: p.limit });
    const memoryBefore = JSON.stringify(memoryOf(root) ?? null);

    const res = runSplit(root, plan0, { args });
    const first = res.calls.filter((c) => !c.retry && c.cwd.endsWith(`/${pkg}`));
    const ranFiles = first.map((c) => c.files);
    const all = names.map(src);

    // The slices that ran.
    const out = row['esperado: fatias rodadas'];
    if (p.overflowSet) {
      assert.deepEqual(ranFiles[0], [src(p.overflowSet)], `the overflowing slice runs first: ${show(res)}`);
      assert.equal(first[0].oom, true, `slice {${p.overflowSet}} runs out of memory: ${show(res)}`);
    } else if (p.whole) {
      assert.deepEqual(ranFiles, [all], `the whole package, one run: ${show(res)}`);
    } else {
      const sets = setsIn(out.replace(/\(de [^)]*\)/, ''));
      const expected = sets.length ? sets : null;
      assert.ok(expected, `"fatias rodadas" understood: ${out}`);
      assert.deepEqual(ranFiles, expected, `slices run, in order: ${show(res)}`);
      if (row.ex === 'j') {
        for (const c of first) {
          const own = c.files[0].replace(/^src\//, '').replace(/\.ts$/, '');
          assert.equal(c.tests?.length, 30, `the slice runs only its own 30 tests: ${JSON.stringify(c.tests)}`);
          assert.ok((c.tests ?? []).every((t) => t.startsWith(`src/${own}.`)), `own tests: ${JSON.stringify(c.tests)}`);
        }
      }
    }

    // Exit and the single-file error.
    if (p.overflowSet) {
      assert.equal(res.status, 2, show(res));
      assert.ok((res.json?.errors ?? []).some((e) => String(e.reason).includes(SINGLE)), `error "${SINGLE}": ${show(res)}`);
    } else {
      assert.equal(res.status, 0, show(res));
    }
    if (row.ex === 'l') assert.equal(JSON.stringify(memoryOf(root) ?? null), memoryBefore, '--target only reads the limit, never writes it');

    // split.reason.
    const reasonCell = row['esperado: `split.reason`'];
    const wantReason = /`"([a-z-]+)"`/.exec(reasonCell)?.[1] ?? null;
    const onTarget = p.target && !p.exact;
    const got = onTarget ? entriesOf(res.json?.target?.split) : entriesOf(res.json?.split).filter((s) => s?.pkg === pkg);
    if (wantReason) {
      assert.equal(got.length, 1, `one split entry (${onTarget ? 'target.split' : 'split'}): ${show(res)}`);
      assert.equal(got[0].reason, wantReason, show(res));
    } else {
      assert.deepEqual(got, [], `no split: ${show(res)}`);
    }
  });
}
