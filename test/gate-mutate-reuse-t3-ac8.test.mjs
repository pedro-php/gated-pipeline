// Feature gate-mutate-reuse-speedup — AC-8: a reused premutate classifies each
// survivor of its record again by the `## Equivalent mutants` of the doc of
// now (never by the class recorded), with today's rules.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t3-ac8.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeItem, recordPremutate, openRound, runRound, dropDoc, premutate, cleanup, write, strykerCalls, pathLines } from './gate-mutate-reuse-t3-kit.test.mjs';
import { specRows } from './mutate-incremental-kit.test.mjs';

after(cleanup);

const CLASSES = ['unjustified', 'justified', 'warnings', 'arid'];

// "survivor in the record" cell → the survivors and the class they were recorded in.
function planSurvivors(cell) {
  const t = String(cell);
  const paths = [...t.matchAll(/`(server\/src\/(\w+)\.ts):(\d+)`/g)].map((m) => ({ path: m[1], name: m[2], line: Number(m[3]) }));
  const recorded = /written to `(\w+)`/.exec(t)?.[1] ?? null;
  const noTest = /`NoTest`/.test(t);
  const arid = /in `this\.logger\.log\(`/.test(t);
  const none = /^none/.test(t.trim());
  assert.ok(none || paths.length > 0, `"survivor in the record" understood: ${cell}`);
  return { paths, recorded, noTest, arid, none };
}

// "`## Equivalent mutants` now" cell → the bullets, `null` (no section) or 'absent'.
function planDoc(cell) {
  const t = String(cell).trim();
  if (/^`- _\(none\)_`$/.test(t)) return '- _(none)_';
  const fenced = /^``\s*([\s\S]*?)\s*``$/.exec(t);
  if (fenced) return fenced[1];
  if (/without the `## Equivalent mutants` section/.test(t)) return null;
  if (/absent from disk/.test(t)) return 'absent';
  assert.fail(`"## Equivalent mutants now" understood: ${cell}`);
}

const names = (survivors) => [...new Set(survivors.paths.map((p) => p.name))];

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row['survivor in the record']} · ${row['`## Equivalent mutants` now']} → ${row['expected: output list']}`, () => {
    const sv = planSurvivors(row['survivor in the record']);
    const axis = row['file with a risk axis'].trim();
    assert.match(axis, /^(yes|no)$/, `axis cell understood: ${axis}`);
    const doc = planDoc(row['`## Equivalent mutants` now']);
    const fileNames = sv.none ? ['a'] : names(sv);
    assert.equal(fileNames.length, 1, 'one file per row');
    const files = [{ name: fileNames[0], lines: sv.noTest ? 1 : 100, risk: axis === 'yes', guarded: !sv.noTest, arid: sv.arid }];
    // A survivor recorded as justified was listed in the doc when the premutate ran.
    const bullets = sv.recorded === 'justified' ? sv.paths.map((p) => `- \`${p.path}:${p.line}\` — recorded equivalent`) : [];
    const ctx = makeItem({ files, bullets });
    const lines = Object.fromEntries(sv.paths.filter((p) => !sv.noTest).map((p) => [p.line, 'Survived']));
    if (sv.arid) lines[9] = 'Survived';
    recordPremutate(ctx, { server: { lines, default: 'Killed' } });
    const rec = premutate(ctx.root);
    if (!sv.none) {
      const recordedList = (rec.result?.survivors ?? []).map((s) => `${s.path}:${s.line}`);
      for (const p of sv.paths) assert.ok(recordedList.includes(`${p.path}:${p.line}`), `fixture: the record holds ${p.path}:${p.line}: ${JSON.stringify(recordedList)}`);
    } else {
      assert.deepEqual(rec.result?.survivors ?? [], [], 'fixture: no survivor in the record');
    }
    openRound(ctx);

    // The doc of now.
    if (doc === 'absent') dropDoc(ctx);
    else write(ctx.root, ctx.doc, doc === null ? ctx.baseDoc : ctx.section(doc));

    const res = runRound(ctx);
    const out = res.json;
    assert.ok(out, `the run prints JSON: ${res.stderr}${res.stdout}`);
    assert.equal(out.reused, 'premutate', `the premutate is reused: ${JSON.stringify({ fullRun: out.fullRun, incremental: out.incremental })}`);
    assert.equal(strykerCalls(ctx.root).length, 0, 'no Stryker call');
    assert.equal(res.status, Number(row['expected: exit'].replace(/`/g, '')), `exit: ${res.stderr}`);

    const want = String(row['expected: output list']);
    const expectedAt = new Map(); // path:line → class
    const perLine = [...want.matchAll(/`:(\d+)` in `(\w+)`/g)];
    if (perLine.length) {
      for (const m of perLine) expectedAt.set(`${sv.paths[0].path}:${m[1]}`, m[2]);
    } else if (/`survivors` `\[\]`/.test(want)) {
      assert.deepEqual(out.survivors, [], 'survivors is empty');
      return;
    } else {
      const cls = /^`(\w+)`$/.exec(want.trim())?.[1];
      assert.ok(CLASSES.includes(cls), `"expected: output list" understood: ${want}`);
      for (const p of sv.paths) expectedAt.set(`${p.path}:${p.line}`, cls);
      if (sv.arid) expectedAt.set(`${sv.paths[0].path}:9`, cls);
    }
    for (const [at, cls] of expectedAt) {
      assert.ok(pathLines(out[cls]).includes(at), `${at} in ${cls}: ${JSON.stringify(Object.fromEntries(CLASSES.map((c) => [c, pathLines(out[c])])))}`);
      for (const other of CLASSES.filter((c) => c !== cls)) assert.ok(!pathLines(out[other]).includes(at), `${at} not in ${other}`);
    }
  });
}
