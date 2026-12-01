// Fix hooks-pacote-contracts — guard-stage and the test lock treat
// packages/<nome>/src/** as implementation source and its tests (and test
// support) as tests, like the apps. The approved example rows are the cases.
// Run: node --test .claude/hooks/pacote-guarda.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook, write, read, wf, walkTo, recordLots } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const code = (s) => {
  const m = /^`([^`]*)`/.exec(String(s).trim());
  return m ? m[1] : String(s).trim();
};
const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const DECISION = { negado: 'deny', permitido: 'allow' };

const now = () => new Date().toISOString();
function setState(root, stage) {
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage, touched: now() }, null, 2));
}

// ------------------------------------------------------------------- AC-5

const AC5 = specRows('hooks-pacote-contracts', 'AC-5');
for (const row of AC5) {
  test(`AC-5.${row.ex}: ${row['estágio']} ${row.ferramenta} ${row.alvo} is ${row['esperado']}`, () => {
    const tool = code(row.ferramenta);
    const existing = /arquivo existente/.test(row.ferramenta);
    const root = makeRepo(existing && tool !== 'Bash' ? { [code(row.alvo)]: 'export const old = 1;\n' } : {});
    temps.push(root);
    setState(root, code(row['estágio']));
    const target = code(row.alvo).replaceAll('<raiz do repo>', root);
    // Content in code spans joined by " + " is one line each.
    const content = spans(row['conteúdo']).join('\n') + '\n';
    let payload;
    if (tool === 'Bash') {
      payload = { tool_name: 'Bash', tool_input: { command: target } };
    } else if (tool === 'Edit') {
      payload = { tool_name: 'Edit', tool_input: { file_path: join(root, target), old_string: 'export const old = 1;', new_string: content } };
    } else {
      assert.equal(existsSync(join(root, target)), false, 'a Write in the rows is of a new file');
      payload = { tool_name: 'Write', tool_input: { file_path: join(root, target), content } };
    }
    const r = hook(root, 'guard-stage.mjs', payload);
    assert.equal(r.status, 0, 'the hook runs');
    assert.equal(r.decision, DECISION[row['esperado']], `${row['esperado']} expected: ${r.reason}`);
  });
}

// ------------------------------------------------------------------- AC-6

// One item walked to `tests`; the files that exist "antes" are written, then
// the item enters `implementation` and the lock is taken (red check waived:
// this fixture pins the lock, not the RED).
let locked = null;
function lockedItem() {
  if (locked) return locked;
  const root = makeRepo({ '.gitignore': '.claude/state/\nnode_modules/\n' });
  temps.push(root);
  const doc = walkTo(root, 'tests');
  for (const row of specRows('hooks-pacote-contracts', 'AC-6')) {
    if (/antes de entrar/.test(row['quando existe'])) write(root, code(row.arquivo), '// fixture\nexport const a = 1;\n');
  }
  // agent-split-token-cut AC-7: `stage implementation` needs the test-writer's plan.
  recordLots((args) => wf(root, args), 'test-writer', read(root, doc));
  const r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture: the lock is under test']);
  assert.equal(r.status, 0, `stage implementation: ${r.stderr}`);
  const state = JSON.parse(read(root, '.claude/state/current.json'));
  assert.equal(state.stage, 'implementation');
  locked = { root, state };
  return locked;
}

const AC6 = specRows('hooks-pacote-contracts', 'AC-6');
for (const row of AC6) {
  test(`AC-6.${row.ex}: ${row.arquivo} (${row['quando existe']}) — ${row['ação em `implementation`']} → ${row['esperado']}`, () => {
    const { root, state } = lockedItem();
    const file = code(row.arquivo);
    const action = row['ação em `implementation`'];
    if (/testLock\.files/.test(action)) {
      const files = state.testLock?.files ?? [];
      assert.equal(files.includes(file), row['esperado'] === 'sim', `testLock.files: ${JSON.stringify(files.filter((f) => f.startsWith('packages/')))}`);
      return;
    }
    const tool = spans(action)[0];
    const payload =
      tool === 'Edit'
        ? { tool_name: 'Edit', tool_input: { file_path: join(root, file), old_string: 'export const a = 1;', new_string: 'export const a = 2;' } }
        : { tool_name: 'Write', tool_input: { file_path: join(root, file), content: "it('a', () => {});\n" } };
    const r = hook(root, 'guard-stage.mjs', payload);
    assert.equal(r.status, 0, 'the hook runs');
    assert.equal(r.decision, DECISION[row['esperado']], `${row['esperado']} expected: ${r.reason}`);
  });
}
