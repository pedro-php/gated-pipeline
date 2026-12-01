// Feature token-diet — AC-21: `wf.mjs` start / stage / model / mode / await
// print ONE line of JSON without `testLock.files` (`testLock.fileCount`
// instead); without `protocol` that line is ≤ 8000 characters on the fixture
// below; `--full` gives today's output; `wf.mjs get` does not change.
//
// Fixtures: git repos in os.tmpdir(); the 4000-file lock is written into the
// state after the item reaches its stage (synthetic paths).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-output.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { write } from './test-kit.mjs';
import { argv, cleanup, fixtureEnv, fixtureRepo, ok, openRoundChecked, patchState, state, walkItem, wfx } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

// The stage a command runs from: "(de `x`…)" / "(em `x`)"; `model` runs in
// validation; `start` needs no item.
function stageOf(cmd) {
  const m = /\((?:de|em) `(\w+)`/.exec(cmd);
  if (m) return m[1];
  if (/^`(model |get`)/.test(cmd)) return 'validation';
  if (/^`start /.test(cmd)) return null;
  return assert.fail(`stage of ${cmd} understood`);
}

// "trava de testes no estado" → patch of the lock (+ rounds to open).
function lockOf(cell) {
  const c = String(cell).trim();
  if (c === 'sem `testLock`') return { drop: true, rounds: 0 };
  if (c === '`testLock` com `files` `[]`') return { files: 0, rounds: 0 };
  const n = /^(\d+) arquivos(?:, (\d+) rodadas)?$/.exec(c);
  if (n) return { files: Number(n[1]), rounds: Number(n[2] ?? 0) };
  return assert.fail(`trava understood: ${c}`);
}

const nonEmptyLines = (s) => s.split('\n').filter((l) => l !== '');

for (const row of specRows('token-diet', 'AC-21')) {
  test(`AC-21.${row.ex}: wf ${row.comando} (${row['trava de testes no estado']}) → ${row['esperado: linhas no stdout']} line(s), ≤ ${row['esperado: caracteres sem `protocol` ≤']} chars, files ${row['esperado: `testLock.files`']}, fileCount ${row['esperado: `testLock.fileCount`']}`, () => {
    const cmd = String(row.comando).trim();
    const from = stageOf(cmd);
    const lock = lockOf(row['trava de testes no estado']);
    const root = fixtureRepo();
    const env = fixtureEnv(root);
    if (from) {
      walkItem(root, { stage: from, env });
      for (let k = 1; k <= lock.rounds; k++) {
        ok(openRoundChecked(root, env), `round start ${k}`);
        write(root, 'server/src/a.ts', `export const a = ${k + 1};\n`);
      }
      patchState(root, (s) => {
        if (lock.drop) delete s.testLock;
        else {
          s.testLock = { ...(s.testLock ?? {}) };
          s.testLock.files = Array.from({ length: lock.files }, (_, i) => `server/src/m${Math.floor(i / 50)}/f${i}.spec.ts`);
        }
      });
    } else assert.ok(lock.drop, 'start runs with no lock');

    const r = wfx(root, argv(spanOf(cmd)), env);
    const want = String(row['esperado: linhas no stdout']).trim();
    const lines = nonEmptyLines(r.stdout);
    if (want === '0') {
      assert.notEqual(r.status, 0, 'refused');
      assert.equal(r.stdout, '', 'a refused command prints nothing on stdout');
    } else {
      ok(r, `wf ${spanOf(cmd)}`);
      if (want === 'mais de 1') assert.ok(lines.length > 1, `${lines.length} lines`);
      else assert.equal(lines.length, Number(want), `${lines.length} line(s) on stdout`);
    }
    const max = String(row['esperado: caracteres sem `protocol` ≤']).trim();
    if (max !== '—') {
      let size = r.stdout.length;
      if (r.json) {
        const { protocol, ...rest } = r.json;
        void protocol;
        size = JSON.stringify(rest).length;
      }
      assert.ok(size <= Number(max), `${size} characters without protocol ≤ ${max}`);
    }
    const files = String(row['esperado: `testLock.files`']).trim();
    if (files === 'ausente') assert.equal(r.json?.testLock?.files, undefined, 'no testLock.files');
    else {
      const n = /^(\d+) caminhos$/.exec(files);
      assert.ok(n, `files understood: ${files}`);
      assert.equal(r.json?.testLock?.files?.length, Number(n[1]));
    }
    const count = String(row['esperado: `testLock.fileCount`']).trim();
    if (count === 'ausente') assert.equal(r.json?.testLock?.fileCount, undefined, 'no testLock.fileCount');
    else assert.equal(r.json?.testLock?.fileCount, Number(count));
    if (from === 'specs' && /await/.test(cmd)) assert.ok(state(root)?.awaitingUser, 'await recorded the question');
  });
}

// "`model contract m-1` (de …)" → the command inside the first code span.
function spanOf(cmd) {
  const m = /^`([^`]+)`/.exec(cmd);
  assert.ok(m, `command in a code span: ${cmd}`);
  return `\`${m[1]}\``;
}

test('AC-21: wf get still prints the whole state, testLock.files included', () => {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  walkItem(root, { stage: 'implementation', env });
  patchState(root, (s) => {
    s.testLock.files = Array.from({ length: 300 }, (_, i) => `server/src/f${i}.spec.ts`);
  });
  const g = ok(wfx(root, ['get'], env), 'wf get');
  assert.equal(g.json?.testLock?.files?.length, 300);
  assert.equal(g.json?.testLock?.fileCount, undefined);
  // And the lean reply of the same moment drops the list.
  const m = ok(wfx(root, ['model', 'contract', 'm-1'], env), 'wf model');
  assert.equal(nonEmptyLines(m.stdout).length, 1, 'model prints one line');
  assert.equal(m.json?.testLock?.files, undefined);
  assert.equal(m.json?.testLock?.fileCount, 300);
});
