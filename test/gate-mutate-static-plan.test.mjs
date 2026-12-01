// premutate-server-rapido, run P: AC-3 (the restricted set), AC-4 (pass 2 groups and ranges) and R-1
// (a static is killed in the end iff the full guard kills it). The pure part imports staticPlan
// dynamically; the end-to-end part spawns gate-mutate with the 3-pass fake Stryker of
// gate-mutate-static-kit.mjs. Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-plan.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as gm from './gate-mutate.mjs';
import {
  specRows,
  SLUG,
  mut,
  plan,
  staticRepo,
  runStatic,
  passCalls,
  colRanges,
  reportMutants,
  cleanupAll,
  show,
  clean,
} from './gate-mutate-static-kit.mjs';

after(cleanupAll);

const ticks = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const specOfFile = (rel) => rel.replace(/\.ts$/, '.spec.ts');

// ------------------------------------------------------------------ AC-3
// A pass-1 mutant out of a row's cells: status, reason and testsCompleted as the cell writes them.
function pass1Of(cell) {
  const t = ticks(cell);
  const out = { status: t[0] };
  if (/statusReason/.test(cell)) out.statusReason = t[t.indexOf('statusReason') + 1];
  const tc = /testsCompleted` (\d+)/.exec(cell);
  out.testsCompleted = tc ? Number(tc[1]) : out.status === 'Ignored' ? 0 : 1;
  if (/coveredBy/.test(cell)) out.coveredBy = ['src/a.spec.ts › t1'];
  if (out.status === 'Killed' || out.status === 'Timeout') out.killedBy = ['src/a.spec.ts › t1'];
  return out;
}

const restrictedRows = (row) => /entra no conjunto restrito/.test(row['esperado']);

for (const row of specRows('premutate-server-rapido', 'AC-3')) {
  const hasStatic = row['`static`'] !== '—';
  const isStatic = clean(row['`static`']) === 'true';
  const p1 = hasStatic ? pass1Of(row['resultado na passada 1']) : null;

  test(`${SLUG} AC-3.${row.ex}: staticPlan ${restrictedRows(row) ? 'restricts' : 'leaves out'} the mutant (${row['esperado']})`, () => {
    assert.equal(typeof gm.staticPlan, 'function', 'gate-mutate exports staticPlan()');
    const mutants = hasStatic
      ? [
          {
            id: '1',
            mutatorName: 'ConditionalExpression',
            replacement: 'true',
            location: { start: { line: 3, column: 1 }, end: { line: 3, column: 5 } },
            ...(isStatic ? { static: true } : { static: false }),
            ...p1,
            ...(p1.killedBy ? { killedBy: ['0'] } : {}),
            ...(p1.coveredBy ? { coveredBy: ['0'] } : {}),
          },
        ]
      : [
          {
            id: '1',
            mutatorName: 'ConditionalExpression',
            replacement: 'true',
            status: 'Killed',
            testsCompleted: 1,
            killedBy: ['0'],
            location: { start: { line: 3, column: 1 }, end: { line: 3, column: 5 } },
          },
        ];
    const report = {
      schemaVersion: '1.0',
      files: { 'src/a.ts': { language: 'typescript', source: '', mutants } },
      testFiles: { 'src/a.spec.ts': { source: '', tests: [{ id: '0', name: 't1' }] } },
    };
    const got = gm.staticPlan(report, 'server', { 'src/a.ts': ['src/a.spec.ts'] }, ['src/a.spec.ts', 'src/b.spec.ts']);
    assert.equal(got.restricted.length, restrictedRows(row) ? 1 : 0, JSON.stringify(got));
    assert.equal(got.groups.length, restrictedRows(row) ? 1 : 0, 'one group when restricted, none otherwise');
  });
}

// End to end: one mutant at server/src/a.ts:3, the whole run through gate-mutate.
const A3_FILES = [{ rel: 'src/a.ts' }, { rel: 'src/b.ts' }];
const A3_TESTS = { 'src/a.spec.ts': ['t1'], 'src/b.spec.ts': ['t2'] };

for (const row of specRows('premutate-server-rapido', 'AC-3')) {
  if (row['`static`'] === '—') {
    test(`${SLUG} AC-3.${row.ex} (run): no static mutant → no pass 2`, () => {
      const { root } = staticRepo(A3_FILES);
      const mutants = { 'src/a.ts': [mut({ line: 3, p1: { status: 'Killed', testsCompleted: 1, killedBy: ['src/a.spec.ts › t1'] } })] };
      const res = runStatic(root, plan({ mutants, tests: A3_TESTS }));
      assert.equal(res.status, 0, show(res));
      assert.equal(res.calls.filter((c) => c.pass === 2 || c.pass === 3).length, 0, show(res));
    });
    continue;
  }
  const isStatic = clean(row['`static`']) === 'true';
  const p1 = pass1Of(row['resultado na passada 1']);
  const restricted = restrictedRows(row);

  test(`${SLUG} AC-3.${row.ex} (run): ${row['esperado']}`, () => {
    const { root } = staticRepo(A3_FILES);
    const mutants = { 'src/a.ts': [mut({ line: 3, static: isStatic, hybrid: p1.status === 'Survived' && isStatic, coveredBy: p1.coveredBy, p1 })] };
    const res = runStatic(root, plan({ mutants, tests: A3_TESTS }));
    const later = res.calls.filter((c) => c.pass === 2);
    assert.equal(later.length, restricted ? 1 : 0, `pass-2 calls: ${show(res)}`);
    if (restricted) assert.equal(later[0].staticEnv, null, 'pass 2 runs without ignoreStatic');
    const final = reportMutants(root).find((m) => m.file === 'src/a.ts' && m.location.start.line === 3);
    assert.ok(final, `the mutant is in the report: ${show(res)}`);
    if (!restricted) {
      assert.equal(final.status, p1.status, 'the verdict of pass 1 stays');
    }
    if (/Killed. final|Timeout. final/.test(row['esperado'])) {
      assert.equal(final.status, ticks(row['esperado'])[0]);
      assert.equal(res.status, 0, show(res));
    }
    if (/sobrevivente/.test(row['esperado'])) {
      assert.ok(res.json?.survivors?.some((s) => `${s.path}:${s.line}` === 'server/src/a.ts:3' && s.status === p1.status), `survivor as today: ${show(res)}`);
    }
    if (/fantasma/.test(row['esperado'])) assert.equal(res.calls.filter((c) => c.retry).length, 1, `phantom retry as today: ${show(res)}`);
  });
}

// ------------------------------------------------------------------ AC-4
// Row cells → fixture: `N em file` counts, the own guards, the optional location.
function fixtureOf(row) {
  const counts = [...row['estáticos do conjunto restrito'].matchAll(/(\d+) em `([^`]+)`/g)].map((m) => ({ n: Number(m[1]), file: m[2] }));
  if (counts.length === 0 && /^1 estático/.test(row['estáticos do conjunto restrito'])) counts.push({ n: 1, file: 'src/a.ts' });
  const guardCell = row['guardas próprias (`testsByFile`)'];
  const own = {};
  for (const m of guardCell.matchAll(/`(src\/[\w.]+)` → `(\[[^\]]*\])`/g)) own[m[1]] = JSON.parse(m[2]);
  const all = /ambos → `(\[[^\]]*\])`/.exec(guardCell);
  if (all) for (const c of counts) own[c.file] = JSON.parse(all[1]);
  const loc = /início `(\d+):(\d+)`, fim `(\d+):(\d+)`/.exec(row['estáticos do conjunto restrito']);
  return { counts, own, loc: loc ? loc.slice(1).map(Number) : null };
}

for (const row of specRows('premutate-server-rapido', 'AC-4')) {
  const cell = row['esperado: execuções da passada 2'];
  test(`${SLUG} AC-4.${row.ex}: ${cell}`, () => {
    const { counts, own, loc } = fixtureOf(row);
    const files = [];
    const base = {};
    const change = {};
    const tests = {};
    for (const { file } of counts) {
      const guard = own[file] ?? [];
      const sibling = guard.length === 1 && guard[0] === specOfFile(file);
      files.push({ rel: file, spec: sibling });
      for (const g of guard) tests[g] = ['t'];
      if (guard.length && !sibling) {
        const imports = counts.filter((c) => (own[c.file] ?? [])[0] === guard[0]).map((c) => `import './${c.file.replace(/^src\//, '').replace(/\.ts$/, '')}';`);
        // A shared (non-sibling) guard is an own guard only when it is in the diff: committed in
        // the base, then edited by the item.
        base[`server/${guard[0]}`] = `${[...new Set(imports)].join('\n')}\nit('t', () => {});\n`;
        change[`server/${guard[0]}`] = `${base[`server/${guard[0]}`]}// edited by the item\n`;
      }
    }
    files.push({ rel: 'src/z.ts' }); // an unrelated guard: the full guard is strictly larger than any own one
    tests['src/z.spec.ts'] = ['t'];
    for (const f of files) if (f.spec !== false) tests[specOfFile(f.rel)] = ['t'];
    const { root } = staticRepo(files, { base, change });
    const everyName = Object.entries(tests).flatMap(([f, ts]) => ts.map((t) => `${f} › ${t}`));
    const mutants = {};
    for (const { n, file } of counts) {
      mutants[file] = Array.from({ length: n }, (_, i) => {
        const line = 3 - (n - 1 - i);
        return mut(loc ? { line: loc[0], col: loc[1], endLine: loc[2], endCol: loc[3], static: true, kills: everyName } : { line, static: true, kills: everyName });
      });
    }
    if (/aninhado/.test(row['estáticos do conjunto restrito'])) {
      mutants['src/a.ts'].push(
        mut({ line: 3, col: 2, endCol: 4, mutatorName: 'StringLiteral', p1: { status: 'Survived', testsCompleted: 2 }, p2: { status: 'Killed', testsCompleted: 1, killedBy: ['src/a.spec.ts › t'] } })
      );
      mutants['src/a.ts'][0] = mut({ line: 3, col: 1, endCol: 9, static: true, kills: everyName });
    }
    const pass = {};
    const planObj = plan({ mutants, tests, pass });
    if (row.ex === 'h') planObj.raw['2'] = JSON.stringify({ schemaVersion: '1.0', thresholds: { high: 80, low: 60 }, files: { 'src/a.ts': { language: 'typescript', source: '', mutants: [] } }, testFiles: {} });
    const res = runStatic(root, planObj);
    const p1 = res.calls.find((c) => c.pass === 1);
    assert.ok(p1, `pass 1 runs with GATE_MUTATE_STATIC=ignore: ${show(res)}`);
    const second = passCalls(res.calls, 2);

    if (row.ex === 'h') {
      assert.equal(res.status, 2, show(res));
      assert.ok(JSON.stringify(res.json?.errors ?? []).includes(cell.match(/`(static mutant missing[^`]*)`/)[1]), show(res));
      return;
    }
    const expected = /^(\d+) execu/.exec(cell);
    if (expected) assert.equal(second.length, Number(expected[1]), `executions of pass 2: ${show(res)}`);
    if (/série/.test(cell)) assert.equal(new Set(second.map((c) => JSON.stringify(c.tests))).size, second.length, 'one call per set of guards');
    for (const c of second) assert.equal(c.staticEnv, null, 'pass 2 runs without ignoreStatic');
    const want = /GATE_MUTATE_TESTS=(\[[^\]]*\])/.exec(cell);
    if (want) for (const c of second) assert.deepEqual(c.tests, JSON.parse(want[1]), 'the own guards of the group');
    if (/guarda completa/.test(cell)) for (const c of second) assert.deepEqual([...c.tests].sort(), [...p1.tests].sort(), 'the full guard');
    const ranged = /(\d+) faixas?/.exec(cell);
    if (ranged && second.length === 1) assert.equal(colRanges(second[0]).length, Number(ranged[1]), `ranges: ${JSON.stringify(second[0].ranges)}`);
    const flag = /--mutate (\S+)`/.exec(cell);
    if (flag) assert.deepEqual(second[0].ranges, [flag[1]]);
    if (/aninhado/.test(row['estáticos do conjunto restrito'])) {
      const inner = reportMutants(root).find((m) => m.mutatorName === 'StringLiteral');
      assert.equal(inner?.status, 'Survived', 'the nested mutant keeps its pass-1 verdict');
      const outer = reportMutants(root).find((m) => m.static);
      assert.equal(outer?.status, 'Killed', 'the static gets the verdict of pass 2');
    }
    if (second.length > 0 && !/aninhado/.test(row['estáticos do conjunto restrito'])) {
      for (const m of reportMutants(root).filter((x) => x.static)) assert.equal(m.status, 'Killed', 'a static killed by its own guard is final');
    }
  });
}

// ------------------------------------------------------------------ R-1
// Every monotone kill function over three guards: the final verdict is killed iff the full guard
// kills (any of the three kills), for a static and for a hybrid static.
const SPECS = ['src/a.spec.ts', 'src/b.spec.ts', 'src/c.spec.ts'];
const subsets = Array.from({ length: 8 }, (_, bits) => SPECS.filter((_s, i) => bits & (1 << i)));

for (const [i, killers] of subsets.entries()) {
  test(`${SLUG} R-1: kills by {${killers.join(', ') || 'nothing'}} → ${killers.length ? 'killed' : 'survives'} in the end (${i % 2 ? 'hybrid' : 'static'})`, () => {
    const { root } = staticRepo([{ rel: 'src/a.ts' }, { rel: 'src/b.ts' }, { rel: 'src/c.ts' }]);
    const tests = Object.fromEntries(SPECS.map((s) => [s, ['t']]));
    const kills = killers.map((s) => `${s} › t`);
    const mutants = { 'src/a.ts': [mut({ line: 3, static: true, hybrid: i % 2 === 1, coveredBy: kills.slice(0, 1), kills })] };
    const res = runStatic(root, plan({ mutants, tests }));
    assert.equal(passCalls(res.calls, 2).length, 1, `the static goes through pass 2: ${show(res)}`);
    assert.deepEqual(passCalls(res.calls, 2)[0].tests, ['src/a.spec.ts'], 'pass 2 runs the own guard only');
    const needsFull = killers.length === 0 || !killers.includes('src/a.spec.ts');
    assert.equal(passCalls(res.calls, 3).length, needsFull ? 1 : 0, `pass 3 (full guard) only when the own guard did not kill: ${show(res)}`);
    const final = reportMutants(root).find((m) => m.file === 'src/a.ts' && m.location.start.line === 3);
    assert.ok(final, show(res));
    const dead = ['Killed', 'Timeout', 'CompileError'].includes(final.status);
    assert.equal(dead, killers.length > 0, `final ${final.status}: ${show(res)}`);
  });
}
