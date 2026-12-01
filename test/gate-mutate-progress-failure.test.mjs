// premutate-server-rapido, run P: AC-9 — a failing or out-of-memory pass keeps every verdict already
// judged in the progress file (state dir). The 3-pass fake Stryker writes one progress entry per mutant
// (like the `gate-progress` reporter) and dies where the row says.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-progress-failure.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, SLUG, mut, plan, staticRepo, runStatic, entriesOf, cleanupAll, show } from './gate-mutate-static-kit.mjs';

after(cleanupAll);

const num = (re, cell) => Number(re.exec(cell)?.[1] ?? 0);
const TESTS = { 'src/a.spec.ts': ['tag'], 'src/b.spec.ts': ['neg'] };
// `n` mutants over the 3 lines of src/a.ts; every `every`-th is static.
const universe = (n, every = 0) =>
  Array.from({ length: n }, (_, i) =>
    mut({
      line: 1 + (i % 3),
      col: 1 + Math.floor(i / 3) * 7,
      static: every > 0 && i % every === 0,
      p2: { status: 'Survived', testsCompleted: 1 },
      p3: { status: 'Survived', testsCompleted: 1 },
    })
  );

for (const row of specRows('premutate-server-rapido', 'AC-9')) {
  const written = row['vereditos gravados antes'];
  const wantExit = Number(row['esperado: exit']);
  test(`${SLUG} AC-9.${row.ex}: ${row.falha} → exit ${wantExit}, progress kept`, () => {
    const { root } = staticRepo([{ rel: 'src/a.ts' }, { rel: 'src/b.ts' }]);
    let list;
    const pass = {};
    let want1;
    let want2 = 0;
    if (row.ex === 'a') {
      const m = /^(\d+) de (\d+)$/.exec(written);
      list = universe(Number(m[2]), 9);
      pass[1] = { after: Number(m[1]), exit: 1 };
      want1 = Number(m[1]);
    } else if (row.ex === 'b') {
      list = universe(6, 3);
      pass[1] = { after: 0, exit: 1, stderr: 'Initial test run failed' };
      want1 = 0;
    } else if (row.ex === 'c') {
      want2 = num(/\+ (\d+) da passada 2/, written);
      list = universe(12, 2);
      pass[2] = { after: want2, exit: 1 };
      want1 = list.length;
    } else if (row.ex === 'd') {
      list = universe(12, 2);
      // row d: passes 1 and 2 whole were written before the failure; pass 3 dies before judging any.
      pass[3] = { after: 0, exit: 1 };
      want1 = list.length;
      want2 = list.filter((x) => x.static).length;
    } else {
      list = universe(12, 2);
      // row e: only pass 1 was written before the pass-2 group died out of memory.
      pass[2] = { after: 0, oom: 'stdout' };
      want1 = list.length;
    }
    const res = runStatic(root, plan({ mutants: { 'src/a.ts': list }, tests: TESTS, pass }));
    assert.equal(res.status, wantExit, show(res));
    assert.ok(res.calls[0]?.progress, 'pass 1 runs with GATE_MUTATE_PROGRESS set');
    assert.equal(entriesOf(root, 1).length, want1, `pass-1 verdicts kept: ${show(res)}`);
    assert.equal(entriesOf(root, 2).length, want2, `pass-2 verdicts kept: ${show(res)}`);
    assert.equal(entriesOf(root, 3).length, 0, 'pass 3 judged nothing');
    assert.match(row['esperado: progresso depois'], /vereditos|passada/, 'the progress column names what is kept');
    const later = (n) => res.calls.filter((c) => c.pass === n).length;
    if (/não rodam/.test(row['esperado: passadas seguintes'])) assert.equal(later(2) + later(3), 0, `later passes do not run: ${show(res)}`);
    if (/passada 3 não roda/.test(row['esperado: passadas seguintes'])) assert.equal(later(3), 0, show(res));
    if (row.ex === 'd') assert.equal(later(3), 1, 'pass 3 ran (and failed)');
  });
}
