// premutate-server-rapido, run P: AC-5 — the final verdict of a restricted static after pass 2 (own
// guards) and pass 3 (full guard). Spawns gate-mutate with the 3-pass fake Stryker of
// gate-mutate-static-kit.mjs; the fake's mutant carries the verdicts of each pass the row writes.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-verdict.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, SLUG, mut, plan, staticRepo, runStatic, reportMutants, cleanupAll, show, nameIn } from './gate-mutate-static-kit.mjs';

after(cleanupAll);

const ticks = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// A verdict out of a row cell: status, reason, testsCompleted, killer.
function verdictOf(cell) {
  const t = ticks(cell);
  const out = { status: t[0] };
  if (/statusReason/.test(cell)) out.statusReason = t[t.indexOf('statusReason') + 1];
  const tc = /testsCompleted` (\d+)/.exec(cell);
  out.testsCompleted = tc ? Number(tc[1]) : ['Survived', 'Killed', 'Timeout'].includes(out.status) ? 1 : 0;
  const killer = nameIn(cell);
  if (killer && out.status === 'Killed') out.killedBy = [killer];
  return out;
}

for (const row of specRows('premutate-server-rapido', 'AC-5')) {
  const own = row['guardas próprias × guarda completa'];
  const smaller = /^menores/.test(own);
  const noOwnTest = /sem teste do arquivo/.test(own);
  const p2 = verdictOf(row['resultado na passada 2']);
  const p3Cell = row['resultado na passada 3'];
  const p3Runs = !/^não roda/.test(p3Cell);
  const retryCell = /retry de fantasma.*?(`Killed`.*)$/.exec(p3Cell)?.[1] ?? null;
  const finalCell = row['esperado: veredito final'];
  const wantKilled = row['esperado: `killedBy`'] === '`[]`' ? [] : [nameIn(row['esperado: `killedBy`'])];

  test(`${SLUG} AC-5.${row.ex}: ${row['resultado na passada 2']} → ${finalCell}`, () => {
    const files = [{ rel: 'src/a.ts', spec: !noOwnTest }];
    const tests = { 'src/a.spec.ts': ['tag'] };
    if (smaller) {
      files.push({ rel: 'src/b.ts' });
      tests['src/b.spec.ts'] = ['neg'];
    }
    if (noOwnTest) {
      files.push({ rel: 'src/z.ts' });
      tests['src/z.spec.ts'] = ['z'];
      delete tests['src/a.spec.ts'];
    }
    const { root } = staticRepo(files);
    const m = mut({ line: 3, static: true, p2 });
    if (p3Runs && !retryCell) m.p3 = verdictOf(p3Cell);
    if (retryCell) m.retry = verdictOf(retryCell);
    const res = runStatic(root, plan({ mutants: { 'src/a.ts': [m] }, tests }));
    const secondCalls = res.calls.filter((c) => c.pass === 2).length;
    const thirdCalls = res.calls.filter((c) => c.pass === 3).length;
    assert.equal(secondCalls, 1, `pass 2 ran once: ${show(res)}`);
    assert.equal(thirdCalls, p3Runs && !retryCell ? 1 : 0, `pass 3 ${p3Runs && !retryCell ? 'runs once' : 'does not run'}: ${show(res)}`);
    if (retryCell) assert.equal(res.calls.filter((c) => c.retry && c.staticEnv === null).length, 1, `phantom retry without ignoreStatic: ${show(res)}`);

    if (/^exit 2/.test(finalCell)) {
      assert.equal(res.status, 2, show(res));
      assert.deepEqual(
        (res.json?.phantoms ?? []).map((p) => `${p.path}:${p.line}`),
        ['server/src/a.ts:3'],
        show(res)
      );
      return;
    }
    const final = reportMutants(root).find((x) => x.file === 'src/a.ts' && x.location.start.line === 3);
    assert.ok(final, `the mutant is in the report: ${show(res)}`);
    const wantStatus = /worker morto/.test(finalCell) ? 'RuntimeError' : ticks(finalCell)[0];
    assert.equal(final.status, wantStatus, show(res));
    assert.deepEqual([...final.killers].sort(), wantKilled, 'killedBy of the final verdict');
    const dead = ['Killed', 'Timeout'].includes(wantStatus);
    const listed = (res.json?.survivors ?? []).some((s) => `${s.path}:${s.line}` === 'server/src/a.ts:3' && s.status === wantStatus);
    assert.equal(listed, !dead, `survivors: ${show(res)}`);
    if (/worker morto/.test(finalCell)) {
      const u = (res.json?.unjustified ?? []).find((x) => `${x.path}:${x.line}` === 'server/src/a.ts:3');
      assert.equal(u?.reason, ticks(finalCell)[0], show(res));
    }
    if (dead) assert.equal(res.status, 0, show(res));
  });
}
