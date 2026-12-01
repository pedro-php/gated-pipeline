// Feature agent-split-token-cut — gate finding on the plan's revalidation.
//   AC-7  `stage implementation` revalidates the recorded test-writer plan
//         against the spec as it is now: a plan recorded while the doc had
//         AC-1..AC-4 is refused once an AC-5 is added (`AC-5 sem run`), not
//         merely checked for being non-empty; a plan that covers AC-5 passes
// Fixture: a test-kit repo, item `x` walked to `tests` with an AC-1..AC-4/R-1
// doc. A spec edited after its approval is refused first by the freeze
// (`a spec mudou depois da aprovação`); the test re-pins the recorded approval
// to the edited doc and regenerates its rows (`spec-rows.mjs gen`) — an
// approval of the spec with AC-5 — so the move reaches the plan check, as the
// AC-7 rows patch `state.lots`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-lots-gate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, wf, write, approveSpec, SPEC_PAGE } from './test-kit.mjs';
import { rowsFingerprint } from './spec-rows.mjs';

const STATE = join('.claude', 'state', 'current.json');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function docOf(acs) {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    '**Objetivo / valor para o usuário:** fixture de divisão em runs',
    '',
    '**Critérios de aceitação**',
    ...acs.map((id) => `- [ ] **${id}** — faz ${id} · **Sem tabela:** fixture sem exemplos · **Falha:** ${id} não acontece`),
    '',
    '## Regras',
    '- **R-1** — ∀ entrada: a propriedade R-1 vale',
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    '## Spec publicada',
    `- ${SPEC_PAGE}`,
    '',
  ].join('\n');
}

const run = (id, acs) => ({ id, acs, rules: ['R-1'], packages: ['.claude'], mode: 'parallel' });

// `wf.mjs lots <role>` over a plan written outside the repo.
function lots(root, role, plan) {
  const dir = mkdtempSync(join(tmpdir(), 'wt-lots-gate-'));
  temps.push(dir);
  const file = join(dir, 'plan.json');
  writeFileSync(file, JSON.stringify(plan));
  return wf(root, ['lots', role, file]);
}

test('AC-7: a test-writer plan recorded for AC-1..AC-4, then AC-5 added to the item doc → stage implementation refuses with `AC-5 sem run`; a plan with AC-5 passes', () => {
  const root = makeRepo();
  temps.push(root);
  const started = wf(root, ['start', 'x', 'feature']);
  assert.equal(started.status, 0, started.stderr);
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, docOf(['AC-1', 'AC-2', 'AC-3', 'AC-4']));
  approveSpec(root);
  const t = wf(root, ['stage', 'tests']);
  assert.equal(t.status, 0, `wf stage tests: ${t.stderr}`);
  const recorded = lots(root, 'test-writer', [run('L1', ['AC-1', 'AC-2']), run('L2', ['AC-3', 'AC-4'])]);
  assert.equal(recorded.status, 0, `the plan is valid for AC-1..AC-4: ${recorded.stderr}`);

  const grown = docOf(['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5']);
  write(root, doc, grown);
  const frozen = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']);
  assert.notEqual(frozen.status, 0, 'fixture: an edited spec is refused by the freeze first');
  assert.ok(frozen.stderr.includes('a spec mudou depois da aprovação'), `fixture: the freeze speaks: ${frozen.stderr}`);
  const state = JSON.parse(readFileSync(join(root, STATE), 'utf8'));
  assert.ok(state.specApproved?.fingerprint, 'fixture: the approval is recorded');
  state.specApproved = { ...state.specApproved, fingerprint: rowsFingerprint(grown) };
  write(root, STATE, JSON.stringify(state, null, 2) + '\n');
  const gen = spawnSync('node', [join(root, '.claude', 'hooks', 'spec-rows.mjs'), 'gen'], { cwd: root, encoding: 'utf8' });
  assert.equal(gen.status, 0, `fixture: the rows of the approved spec are regenerated: ${gen.stderr}`);

  const refused = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']);
  assert.notEqual(refused.status, 0, `the stale plan is refused (stdout: ${refused.stdout})`);
  assert.ok(refused.stderr.includes('AC-5 sem run'), `stderr names AC-5 sem run: ${refused.stderr}`);

  const fixed = lots(root, 'test-writer', [run('L1', ['AC-1', 'AC-2']), run('L2', ['AC-3', 'AC-4', 'AC-5'])]);
  assert.equal(fixed.status, 0, fixed.stderr);
  const passed = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']);
  assert.equal(passed.status, 0, `the plan that covers AC-5 lets the move through: ${passed.stderr}`);
});
