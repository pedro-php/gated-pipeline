// Feature pipeline-pl-1-33 — wf.mjs behaviour, run end to end in throwaway
// git repos (test-kit.mjs). Run: node --test .claude/hooks/pl-wf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, wf, write, read, commitAll, featureDoc, writeItemDoc, approveSpec, walkTo, openRound, SPEC_PAGE, recordLots } from './test-kit.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const state = (root) => JSON.parse(read(root, '.claude/state/current.json'));

// --- AC-1: /hotfix is the small lane, with an enforced fit check -------------

test('AC-1: hotfix start records incident|small and refuses without it', () => {
  const root = makeRepo();
  assert.equal(wf(root, ['start', 'x', 'hotfix']).status, 1);
  const ok = wf(root, ['start', 'x', 'hotfix', 'small']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(state(root).hotfixKind, 'small');
  assert.equal(state(root).stage, 'tests');
  rmSync(root, { recursive: true, force: true });
});

test('AC-1: a hotfix whose diff touches a risk path cannot enter validation without --force-lane', () => {
  const root = makeRepo({ 'server/prisma/schema.prisma': 'model A {}\n' });
  wf(root, ['start', 'x', 'hotfix', 'incident']);
  wf(root, ['stage', 'implementation', '--no-red-check', 'no tests in fixture']);
  write(root, 'server/prisma/schema.prisma', 'model A { id Int }\n');
  const refused = wf(root, ['stage', 'validation']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /schema/);
  assert.match(refused.stderr, /--force-lane/);
  const forced = wf(root, ['stage', 'validation', '--force-lane', 'incident, migration is the fix']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(state(root).laneForced, 'incident, migration is the fix');
  rmSync(root, { recursive: true, force: true });
});

test('AC-1: a hotfix on a UI-only diff enters validation freely', () => {
  const root = makeRepo({ 'frontend/src/a.tsx': 'export const a = 1\n' });
  wf(root, ['start', 'x', 'hotfix', 'small']);
  wf(root, ['stage', 'implementation', '--no-red-check', 'no tests in fixture']);
  write(root, 'frontend/src/a.tsx', 'export const a = 2\n');
  assert.equal(wf(root, ['stage', 'validation']).status, 0);
  rmSync(root, { recursive: true, force: true });
});

// --- AC-2: wf tier ------------------------------------------------------------

test('AC-2: wf tier computes the tier from the diff and stores it on the gate', () => {
  const root = makeRepo({ 'socket/src/ws.ts': 'export {}\n', 'frontend/src/a.tsx': 'x\n' });
  wf(root, ['start', 'x', 'feature', 'auto']);
  write(root, 'frontend/src/a.tsx', 'y\n');
  let r = wf(root, ['tier']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.tier, 'reduced');
  write(root, 'socket/src/ws.ts', 'export const x = 1\n');
  r = wf(root, ['tier']);
  assert.equal(r.json.tier, 'full');
  assert.deepEqual(r.json.axes, ['socket']);
  assert.equal(state(root).gate.tier, 'full');
  rmSync(root, { recursive: true, force: true });
});

// --- AC-4 / AC-5 / AC-6: leaving specs --------------------------------------

// pipeline-exemplos-autonomia: every doc here has its example marker and its
// published page, and the spec is approved — so each refusal below is about
// the one thing its test removes.
function specsRepo(doc) {
  const root = makeRepo({ 'server/src/a/a.service.ts': 'export function realThing() {}\n' });
  wf(root, ['start', 'x', 'feature', 'auto']);
  writeItemDoc(root, doc);
  approveSpec(root);
  return root;
}

test('AC-4: leaving specs needs an Interface section', () => {
  const root = specsRepo(
    `## Especificações\n- [ ] **AC-1** — x · **Sem tabela:** fixture · **Falha:** y\n## Perguntas das amostras\n- _(nenhuma)_\n## Spec publicada\n- ${SPEC_PAGE}\n`,
  );
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /## Interface/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-4: a "novo" name that already exists in the repo is refused; --no-interface is recorded', () => {
  const root = specsRepo(featureDoc({ iface: '- novo: `realThing`\n- existente: `realThing`' }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /realThing/);
  const w = wf(root, ['stage', 'tests', '--no-interface', 'rename is the point']);
  assert.equal(w.status, 0, w.stderr);
  assert.equal(state(root).interfaceWaived, 'rename is the point');
  rmSync(root, { recursive: true, force: true });
});

test('AC-4: an "existente" name absent from the repo is refused', () => {
  const root = specsRepo(featureDoc({ iface: '- existente: `ghostThing`' }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ghostThing/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-5: an AC without **Falha:** blocks leaving specs', () => {
  const root = specsRepo(featureDoc({ acs: ['- [ ] **AC-1** — x · **Sem tabela:** fixture · **Falha:** y', '- [ ] **AC-2** — z sem falha · **Sem tabela:** fixture'] }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /AC-2/);
  assert.match(r.stderr, /Falha/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-6: the sample questions section must be answered before leaving specs', () => {
  const root = specsRepo(featureDoc({ perguntas: '- <pergunta → resposta>' }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Perguntas das amostras/);
  rmSync(root, { recursive: true, force: true });
});

test('AC-4 AC-5 AC-6: a complete spec leaves specs', () => {
  const root = specsRepo(featureDoc({ iface: '- novo: `brandNewName`\n- existente: `realThing`' }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 0, r.stderr);
  rmSync(root, { recursive: true, force: true });
});

// --- AC-8 / AC-10 / AC-15: entering implementation ---------------------------

const CALC_TEST = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { add } from './calc.mjs';",
  "test('AC-1: adds', () => { assert.equal(add(1, 2), 3); });",
  '',
].join('\n');
const STUB = "// @pipeline-stub\nexport function add() { throw new Error('NotImplemented: add'); }\n";

// agent-split-token-cut AC-7: `stage implementation` needs the test-writer run plan.
const recordTestWriterLots = (root) => recordLots((args) => wf(root, args), 'test-writer', read(root, state(root).artifacts.doc));

function implRepo(type, docExtra = '') {
  const root = makeRepo({ 'old/legacy.test.mjs': "import { test } from 'node:test';\ntest('old', () => {});\n" });
  wf(root, ['start', 'x', type, 'auto']);
  writeItemDoc(root, featureDoc({ extra: docExtra }), type);
  approveSpec(root);
  const s = wf(root, ['stage', 'tests']);
  assert.equal(s.status, 0, s.stderr);
  write(root, 'lib/calc.test.mjs', CALC_TEST);
  return root;
}

test('AC-8: a test that fails because its module is missing is RED for the wrong reason', () => {
  const root = implRepo('fix');
  const r = wf(root, ['stage', 'implementation']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /AC-1/);
  assert.match(r.stderr, /wrong reason|motivo errado/i);
  rmSync(root, { recursive: true, force: true });
});

test('AC-15: entering implementation records every existing test file in the lock', () => {
  const root = implRepo('fix');
  write(root, 'lib/calc.mjs', STUB);
  recordTestWriterLots(root);
  wf(root, ['stage', 'implementation']);
  const lock = state(root).testLock;
  assert.ok(lock, 'implementation was entered and the lock recorded');
  assert.ok(lock.files.includes('lib/calc.test.mjs'));
  assert.ok(lock.files.includes('old/legacy.test.mjs'));
  assert.ok(lock.snapshot, 'a snapshot for gate-diff round 1');
  rmSync(root, { recursive: true, force: true });
});

// --- pipeline-exemplos-autonomia AC-19: no spec mutants ------------------------

test('AC-19: a /fix whose doc has no `**Mutantes de spec:**` line enters implementation when the red check passes', () => {
  const root = implRepo('fix');
  assert.doesNotMatch(read(root, state(root).artifacts.doc), /Mutantes de spec/);
  write(root, 'lib/calc.mjs', STUB);
  recordTestWriterLots(root);
  const r = wf(root, ['stage', 'implementation']);
  assert.equal(r.status, 0, r.stderr);
  const st = state(root);
  assert.equal(st.stage, 'implementation');
  assert.deepEqual(st.redCheck.okAcs, ['AC-1'], 'the red check ran and passed');
  assert.ok(!('specMutants' in st), 'no spec-mutant result is recorded');
  assert.ok(!('specMutantsWaived' in st), 'nothing had to be waived');
  rmSync(root, { recursive: true, force: true });
});

test('AC-19: a /feature without .claude/state/spec-mutants/ enters implementation when the red check passes', () => {
  const root = implRepo('feature');
  assert.equal(existsSync(join(root, '.claude', 'state', 'spec-mutants')), false);
  write(root, 'lib/calc.mjs', STUB);
  recordTestWriterLots(root);
  const r = wf(root, ['stage', 'implementation']);
  assert.equal(r.status, 0, r.stderr);
  const st = state(root);
  assert.equal(st.stage, 'implementation');
  assert.deepEqual(st.redCheck.okAcs, ['AC-1'], 'the red check ran and passed');
  assert.ok(!('specMutants' in st), 'no spec-mutant result is recorded');
  rmSync(root, { recursive: true, force: true });
});

test('AC-19: the red check is still what guards the door — a /feature whose test is RED for the wrong reason stays in tests', () => {
  const root = implRepo('feature');
  const refused = wf(root, ['stage', 'implementation']);
  assert.equal(refused.status, 1, 'no module yet: wrong reason');
  assert.doesNotMatch(refused.stderr, /spec mutants|mutantes de spec/i, 'the refusal is the red check, not the mutants');
  assert.equal(state(root).stage, 'tests');
  write(root, 'lib/calc.mjs', STUB);
  recordTestWriterLots(root);
  const r = wf(root, ['stage', 'implementation']);
  assert.equal(r.status, 0, r.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-19: spec-mutants.mjs and the spec-mutant agent no longer exist', () => {
  const exists = (dir, name) => existsSync(join(REPO, '.claude', dir, name));
  assert.equal(exists('hooks', 'spec-mutants.mjs'), false, '.claude/hooks/spec-mutants.mjs');
  assert.equal(exists('agents', 'spec-mutant.md'), false, '.claude/agents/spec-mutant.md');
});

test('AC-19: the page facts carry no specMutantsWaived', () => {
  const root = implRepo('fix');
  write(root, 'lib/calc.mjs', STUB);
  wf(root, ['stage', 'implementation']);
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const facts = JSON.parse(r.stdout);
  assert.equal(facts.item, 'x', 'these are the facts of the item');
  assert.doesNotMatch(r.stdout, /specMutantsWaived/);
  assert.doesNotMatch(JSON.stringify(facts.decision), /mutantes? de spec|spec mutants?/i, 'and the decision does not weigh them');
  rmSync(root, { recursive: true, force: true });
});

// --- AC-24 / AC-25 --------------------------------------------------------------

test('AC-24: wf model records the concrete model per role', () => {
  const root = makeRepo();
  wf(root, ['start', 'x', 'feature', 'auto']);
  const r = wf(root, ['model', 'depth', 'claude-opus-5-5']);
  assert.equal(r.status, 0, r.stderr);
  wf(root, ['model', 'lens:concurrency', 'claude-sonnet-5']);
  assert.deepEqual(state(root).models, { depth: 'claude-opus-5-5', 'lens:concurrency': 'claude-sonnet-5' });
  assert.equal(wf(root, ['model', 'depth']).status, 1);
  rmSync(root, { recursive: true, force: true });
});

test('AC-25: rounds 1 and 2 have judges; round 3 is mechanic only', () => {
  const root = makeRepo();
  // gate-convergencia-v2: preflight + premutate before validation (walkTo), and
  // every round opens on a premutate of its tree.
  walkTo(root, 'validation');
  const judges = [];
  for (let i = 1; i <= 3; i++) {
    write(root, `f${i}.txt`, String(i));
    commitAll(root, `r${i}`);
    const r = openRound((a) => wf(root, a));
    assert.equal(r.status, 0, r.stderr);
    judges.push(r.json.judges);
  }
  assert.deepEqual(judges, ['panel', 'panel', 'none']);
  rmSync(root, { recursive: true, force: true });
});
