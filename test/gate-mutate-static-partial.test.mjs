// premutate-server-rapido, run OUT: AC-18 (`partialKilledBy` in the final mutation.json of the gate,
// end to end with the 3-pass fake Stryker, plus a resume that reads the mark from the progress) and
// AC-19 (uniqueKills / uniqueKillLine do not let a partial kill make a test `útil`).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-partial.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, SLUG, mut, plan, runStatic, reportMutants, cleanupAll, show } from './gate-mutate-static-kit.mjs';
import { outRepo, runAgain } from './gate-mutate-out-kit.mjs';
import { uniqueKills, uniqueKillLine } from './unique-kills.mjs';

after(cleanupAll);

const A_TAG = 'src/a.spec.ts › tag';
const B_NEG = 'src/b.spec.ts › neg';
const TESTS = { 'src/a.spec.ts': ['tag'], 'src/b.spec.ts': ['neg'] };
const at = (root, file, line) => reportMutants(root).find((m) => m.file === file && m.location.start.line === line);
const hasMark = (m) => 'partialKilledBy' in m;

// ----------------------------------------------------------------- AC-18
const SCENARIO = {
  a: { mutant: () => mut({ line: 1, static: true, kills: [A_TAG] }) },
  // no own guard: the static is judged against the full guard only
  b: { files: [{ rel: 'src/a.ts', spec: false }, { rel: 'src/b.ts' }], tests: { 'src/b.spec.ts': ['neg'] }, mutant: () => mut({ line: 1, static: true, kills: [B_NEG] }) },
  c: { mutant: () => mut({ line: 1, static: true, kills: [B_NEG] }) },
  d: {
    mutant: () => mut({ line: 1, static: true, hybrid: true, p1: { status: 'Killed', testsCompleted: 1, killedBy: [A_TAG], coveredBy: [A_TAG] } }),
  },
  e: { mutant: () => mut({ line: 1, kills: [A_TAG, B_NEG] }) },
  f: { mutant: () => mut({ line: 1, static: true }) },
  g: { mutant: () => mut({ line: 1, static: true, p2: { status: 'Timeout', testsCompleted: 1 } }) },
  h: { mutant: () => mut({ line: 1, kills: [A_TAG] }), more: () => [mut({ line: 2, kills: [A_TAG, B_NEG] })] },
  i: {
    mutant: () => mut({ line: 1, static: true, hybrid: true, p1: { status: 'Killed', testsCompleted: 1, killedBy: [A_TAG], coveredBy: [A_TAG, B_NEG] } }),
  },
};

for (const row of specRows('premutate-server-rapido', 'AC-18')) {
  const sc = SCENARIO[row.ex];
  const want = row['esperado: `partialKilledBy`'];
  test(`${SLUG} AC-18.${row.ex}: ${row.mutante} / ${row['onde morreu']} / ${row['testes daquela execução × guarda completa']} → ${want}`, () => {
    const { root } = outRepo(sc.files ?? [{ rel: 'src/a.ts', lines: 6 }, { rel: 'src/b.ts' }]);
    const list = [sc.mutant(), ...(sc.more ? sc.more() : [])];
    const res = runStatic(root, plan({ mutants: { 'src/a.ts': list }, tests: sc.tests ?? TESTS }));
    assert.ok(res.json, show(res));
    const all = reportMutants(root);
    assert.ok(all.length >= 1, `report written: ${show(res)}`);
    if (/ausente em todos/.test(want)) {
      assert.ok(all.every((m) => !hasMark(m)), JSON.stringify(all.map((m) => m.partialKilledBy)));
      return;
    }
    // same object as in `all`, so the identity filter below excludes exactly this mutant
    const m = all.find((x) => x.file === 'src/a.ts' && x.location.start.line === 1);
    assert.ok(m, `the mutant is in the report: ${show(res)}`);
    if (want === '`true`') assert.equal(m.partialKilledBy, true, JSON.stringify(m));
    else assert.equal(hasMark(m), false, `no partialKilledBy: ${JSON.stringify(m)}`);
    assert.ok(all.filter((x) => x !== m).every((x) => !hasMark(x)), 'no other mutant carries the field');
  });
}

test(`${SLUG} AC-18 resume: the mark of a static killed in pass 2 comes from the progress entry (pass, coveredBy)`, () => {
  const { root } = outRepo([{ rel: 'src/a.ts', lines: 6 }, { rel: 'src/b.ts' }]);
  const mutants = {
    'src/a.ts': [
      mut({ line: 1, static: true, kills: [A_TAG] }),
      mut({
        line: 2,
        static: true,
        p2: { status: 'Survived', testsCompleted: 1 },
        p3: { status: 'Killed', testsCompleted: 1, killedBy: [B_NEG] },
      }),
    ],
  };
  const first = runStatic(root, plan({ mutants, tests: TESTS, pass: { 3: { exit: 1, noReport: true } } }));
  assert.equal(first.status, 2, show(first));
  const res = runAgain(root, plan({ mutants, tests: TESTS }));
  assert.equal(res.status, 0, show(res));
  assert.equal(at(root, 'src/a.ts', 1)?.partialKilledBy, true, 'killed in pass 2 (reused) with smaller guards');
  const second = at(root, 'src/a.ts', 2);
  assert.ok(second && second.status === 'Killed', JSON.stringify(second));
  assert.equal(hasMark(second), false, 'killed in pass 3: complete');
});

// ----------------------------------------------------------------- AC-19
const OLD_FILE = 'old.test.js';
const NEW_FILE = 'new.test.js';
const PERMS = 'server/src/perms.ts';
const PLAIN = 'server/src/plain.ts';
const ids = (cell) => (/^nenhum/.test(String(cell).trim()) ? [] : String(cell).match(/m\d/g) ?? []);
const permsFile = (cell, id) => new RegExp(`\`${id}\` num arquivo que lê`).test(cell);

function scenario(row) {
  const npCell = row['mutantes não parciais que o teste novo mata'];
  const pCell = row['mutantes parciais que o teste novo mata'];
  const np = ids(npCell);
  const part = ids(pCell);
  const old = ids(row['mortos pelos testes antigos']);
  const criterion = /título que nomeia um critério/.test(npCell);
  const dynamic = /título `soma \$\{n\}`/.test(npCell);
  const name = criterion ? 'exemplo-item C2.a: soma zero' : dynamic ? 'soma ${n}' : 'soma zero';
  const fileOf = (id) => (permsFile(npCell, id) || permsFile(pCell, id) ? PERMS : PLAIN);
  const mutants = {};
  let line = 1;
  for (const id of new Set([...np, ...part, ...old])) {
    const by = [...(old.includes(id) ? ['t0'] : []), ...(np.includes(id) || part.includes(id) ? ['t1'] : [])];
    const m = {
      id,
      mutatorName: 'Mut',
      replacement: id,
      status: by.length ? 'Killed' : 'Survived',
      location: { start: { line, column: 1 }, end: { line: line++, column: 9 } },
      killedBy: by,
      coveredBy: by,
      ...(part.includes(id) ? { partialKilledBy: true } : {}),
    };
    (mutants[fileOf(id)] ??= { language: 'typescript', source: '', mutants: [] }).mutants.push(m);
  }
  const report = {
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: mutants,
    testFiles: { [OLD_FILE]: { tests: [{ id: 't0', name: 'velho' }] }, [NEW_FILE]: { tests: [{ id: 't1', name }] } },
  };
  return { report, name, opts: { baseNames: ['velho'], slug: 'exemplo-item', existing: criterion ? [OLD_FILE, NEW_FILE] : [OLD_FILE] } };
}
const readFile = (rel) => (rel === PERMS ? 'const contaId = 1;\n' : 'export const x = 1;\n');

for (const row of specRows('premutate-server-rapido', 'AC-19')) {
  test(`${SLUG} AC-19.${row.ex}: ${row['mutantes não parciais que o teste novo mata']} / parciais ${row['mutantes parciais que o teste novo mata']} → ${row['esperado: classe']}`, () => {
    const { report, name, opts } = scenario(row);
    const out = uniqueKills(report, opts);
    const entry = out.find((e) => e.name === name);
    assert.ok(entry, `an entry for ${name}: ${JSON.stringify(out)}`);
    assert.equal(entry.classe, row['esperado: classe'].replace(/`/g, ''));
    const wantLine = row['esperado: linha FACTS'];
    const line = uniqueKillLine(entry, readFile);
    if (wantLine === 'nenhuma') assert.ok(!line, `no line, got ${line}`);
    else assert.equal(line, wantLine.replace(/`/g, ''));
  });
}
