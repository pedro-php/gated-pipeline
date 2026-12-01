// premutate-server-rapido, run OUT: AC-8 — the content hash of every target file and guard test is
// taken before pass 1 and checked before each pass-2 group and pass 3; a difference stops with exit 2
// and `the tree changed mid-run: <paths>`, keeping the verdicts already in the progress file. The fake
// Stryker (gate-mutate-out-kit.mjs) edits a file at the end of the pass the row names.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-static-tree.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, SLUG, mut, plan, runStatic, entriesOf, progressOf, reportMutants, cleanupAll, show } from './gate-mutate-static-kit.mjs';
import { outRepo } from './gate-mutate-out-kit.mjs';

after(cleanupAll);

const A_TAG = 'src/a.spec.ts › tag';
const B_NEG = 'src/b.spec.ts › neg';
const TESTS = { 'src/a.spec.ts': ['tag'], 'src/b.spec.ts': ['neg'] };
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
// A repo path of a row cell → the path from the package dir the fake edits from.
const fromPackage = (p) => (p.startsWith('server/') ? p.slice('server/'.length) : `../${p}`);

for (const row of specRows('premutate-server-rapido', 'AC-8')) {
  const wantExit = Number(row['esperado: exit']);
  const when = row.quando;
  const changed = spans(row['o que muda'])[0];
  const wantError = spans(row['esperado: erro'])[0] ?? null;

  test(`${SLUG} AC-8.${row.ex}: ${row['o que muda']} ${when} → exit ${wantExit}`, () => {
    const { root } = outRepo([{ rel: 'src/a.ts' }, { rel: 'src/b.ts' }]);
    let mutants;
    let edit = null;
    if (row.ex === 'b') {
      // pass 2 leaves it alive, so pass 3 is the next thing to run
      mutants = {
        'src/a.ts': [
          mut({
            line: 1,
            static: true,
            p2: { status: 'Survived', testsCompleted: 1 },
            p3: { status: 'Killed', testsCompleted: 1, killedBy: [B_NEG] },
          }),
        ],
      };
      edit = { pass: 2, path: fromPackage(changed), mode: 'append' };
    } else if (row.ex === 'f') {
      mutants = {
        'src/a.ts': [mut({ line: 1, static: true, kills: [A_TAG] })],
        'src/b.ts': [mut({ line: 1, static: true, kills: [B_NEG] })],
      };
      edit = { pass: 2, files: ['src/a.ts'], path: fromPackage(changed), mode: 'append' };
    } else {
      mutants = { 'src/a.ts': [mut({ line: 1, static: true, kills: [A_TAG] }), mut({ line: 2, static: true, kills: [A_TAG] })] };
      if (row.ex === 'a' || row.ex === 'c') edit = { pass: 1, path: fromPackage(changed), mode: 'append' };
      if (row.ex === 'e') edit = { pass: 1, path: fromPackage(changed), mode: 'instrument' };
    }
    const env = edit ? { FAKE_EDIT: JSON.stringify(edit) } : {};
    const res = runStatic(root, plan({ mutants, tests: TESTS }), { env });
    assert.ok(res.json, `the run prints JSON: ${show(res)}`);
    assert.equal(res.status, wantExit, show(res));
    const errors = JSON.stringify(res.json.errors ?? []);
    const pass = (n) => res.calls.filter((c) => c.pass === n).length;

    const keepsProgress = /mantidos?/.test(row['esperado: progresso']);
    assert.equal(keepsProgress, wantError !== null, `the progress column says what is kept: ${row['esperado: progresso']}`);
    if (wantError === null) {
      assert.ok(!errors.includes('the tree changed mid-run'), errors);
      assert.ok(pass(2) >= 1, `the run goes on to pass 2: ${show(res)}`);
      // AC-12: exit 0 deletes the progress file last, so the pass-2 verdicts are read from the
      // final mutation.json — both statics killed by their own file's guard in pass 2.
      assert.equal(progressOf(root), null, 'exit 0 deletes the progress file (AC-12)');
      const report = reportMutants(root).filter((m) => m.file.endsWith('src/a.ts'));
      assert.equal(report.length, 2, `both statics in the final report: ${JSON.stringify(report)}`);
      for (const m of report) {
        assert.equal(m.status, 'Killed', `pass-2 verdict reached the report: ${JSON.stringify(m)}`);
        assert.deepEqual(m.killers, [A_TAG], `killed by the pass-2 guard: ${JSON.stringify(m)}`);
      }
      return;
    }
    assert.ok(errors.includes(wantError), `${wantError} in ${errors}`);
    assert.ok(entriesOf(root, 1).length >= 1, 'the pass-1 verdicts are kept in the progress');
    if (row.ex === 'a') {
      assert.equal(pass(2) + pass(3), 0, `no later pass runs: ${show(res)}`);
      assert.equal(entriesOf(root, 2).length, 0);
    } else if (row.ex === 'b') {
      assert.equal(pass(3), 0, `pass 3 does not run: ${show(res)}`);
      assert.ok(entriesOf(root, 2).length >= 1, 'the pass-2 verdicts are kept');
    } else {
      // f: pass 1 and group 1 kept, group 2 and pass 3 never ran
      assert.equal(pass(2), 1, `only group 1 of pass 2 ran: ${show(res)}`);
      assert.equal(pass(3), 0, show(res));
      const p2 = entriesOf(root, 2);
      assert.ok(p2.length >= 1 && p2.every((e) => e.file === 'src/a.ts'), `group 1 kept, group 2 absent: ${JSON.stringify(p2.map((e) => e.file))}`);
    }
  });
}

test(`${SLUG} AC-8: a guard test of group 2 edited while group 1 of pass 2 ran stops the run before group 2 starts`, () => {
  const { root } = outRepo([{ rel: 'src/a.ts' }, { rel: 'src/b.ts' }]);
  const mutants = {
    'src/a.ts': [mut({ line: 1, static: true, kills: [A_TAG] })],
    'src/b.ts': [mut({ line: 1, static: true, kills: [B_NEG] })],
  };
  const edit = { pass: 2, files: ['src/a.ts'], path: 'src/b.spec.ts', mode: 'append' };
  const res = runStatic(root, plan({ mutants, tests: TESTS }), { env: { FAKE_EDIT: JSON.stringify(edit) } });
  assert.ok(res.json, `the run prints JSON: ${show(res)}`);
  assert.equal(res.status, 2, show(res));
  assert.ok(JSON.stringify(res.json.errors ?? []).includes('the tree changed mid-run: server/src/b.spec.ts'), show(res));
  assert.equal(res.calls.filter((c) => c.pass === 2).length, 1, `only group 1 of pass 2 ran: ${show(res)}`);
  assert.equal(res.calls.filter((c) => c.pass === 3).length, 0, show(res));
  assert.ok(entriesOf(root, 2).length >= 1, 'the pass-2 verdicts of group 1 are kept');
});
