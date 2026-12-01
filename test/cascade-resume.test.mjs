// Item cascata-modelo-barato-primeiro — AC-5 (`wf.mjs resume` carries `model` and
// appends it to state.cascade.runner), the `decide()` part of AC-4, and R-3 at
// the level of `decide`/`resume`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-resume.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { makeRepo, wf, write, read, walkTo, approveSpec } from './test-kit.mjs';
import { decide } from './stage-resume.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const STATE = '.claude/state/current.json';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const root = makeRepo();
  temps.push(root);
  return root;
};
const stateOf = (root) => JSON.parse(read(root, STATE));
const patch = (root, fn) => {
  const s = stateOf(root);
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
};
const seed = (root, stage, launches, runner) =>
  patch(root, (s) => {
    s.stage = stage;
    if (launches > 0) s.stageAgents = { stage, recipients: ['seed-1'], launches };
    if (runner) s.cascade = { runner };
  });

// The setup of each row of AC-5, keyed by `ex`.
const SETUP = {
  a: (root) => {
    walkTo(root, 'tests', 'feature');
  },
  b: (root) => {
    walkTo(root, 'tests', 'feature');
    seed(root, 'tests', 1, { tests: ['sonnet'] });
  },
  c: (root) => {
    walkTo(root, 'validation', 'feature');
  },
  d: (root) => {
    walkTo(root, 'tests', 'feature');
    seed(root, 'docs', 1, { docs: ['sonnet'] });
  },
  e: (root) => {
    walkTo(root, 'specs', 'feature');
    const r = approveSpec(root);
    assert.ok(r.approved, 'spec approved');
  },
  f: (root) => {
    walkTo(root, 'validation', 'hotfix');
  },
  g: (root) => {
    walkTo(root, 'implementation', 'fix');
    seed(root, 'implementation', 3);
  },
};

// "tests: [sonnet, opus]" -> { tests: ['sonnet', 'opus'] }
const parseRunner = (cell) => {
  const m = /^(\w+):\s*\[(.*)\]$/.exec(cell.trim());
  assert.ok(m, `runner cell ${cell}`);
  return { [m[1]]: m[2].split(',').map((x) => x.trim()) };
};

for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-5')) {
  test(`AC-5 ${row.ex}: ${row['estado antes']} -> ${row['esperado: model']}`, () => {
    const root = temp();
    SETUP[row.ex](root);
    const before = stateOf(root).cascade;
    const r = wf(root, ['resume']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.json, `one JSON line: ${r.stdout}`);
    const wantModel = row['esperado: model'];
    if (wantModel === 'ausente') {
      assert.equal('model' in r.json, false, 'no model key');
    } else {
      assert.equal(r.json.model, wantModel);
      assert.ok(r.json.agent && r.json.brief, 'agent and brief next to model');
    }
    const after = stateOf(root).cascade;
    const wantRunner = row['esperado: state.cascade.runner'];
    if (wantRunner === 'inalterado') {
      assert.deepEqual(after, before);
    } else {
      assert.deepEqual(after?.runner, parseRunner(wantRunner));
    }
  });
}

test('AC-5 a repeated resume without launching counts another launch and appends again', () => {
  const root = temp();
  SETUP.a(root);
  assert.equal(wf(root, ['resume']).json.model, 'sonnet');
  assert.equal(wf(root, ['resume']).json.model, 'opus');
  assert.deepEqual(stateOf(root).cascade?.runner, { tests: ['sonnet', 'opus'] });
});

// AC-4 (decide part): model on spawn-stage and on publish-summary with respawn.
const mk = (type, stage, launches) => ({
  type,
  stage,
  stageAgents: launches > 0 ? { stage, recipients: ['r'], launches } : undefined,
});
test('AC-4 decide: spawn-stage carries model sonnet at 0 launches and opus after', () => {
  assert.equal(decide(mk('feature', 'tests', 0), { approved: false }).model, 'sonnet');
  assert.equal(decide(mk('fix', 'implementation', 0), { approved: false }).model, 'sonnet');
  assert.equal(decide(mk('feature', 'docs', 0), { approved: false }).model, 'sonnet');
  assert.equal(decide(mk('feature', 'tests', 1), { approved: false }).model, 'opus');
});
test('AC-4 decide: publish-summary with respawn carries model, other actions none', () => {
  const d = decide(mk('fix', 'docs', 2), { approved: false });
  assert.equal(d.action, 'publish-summary');
  assert.equal(d.respawn, true);
  assert.equal(d.model, 'opus');
  const bail = decide(mk('fix', 'implementation', 3), { approved: false });
  assert.equal('model' in bail, false);
  assert.equal('model' in decide(mk('hotfix', 'validation', 0), { approved: false }), false);
});

test('cascata-modelo-barato-primeiro AC-5 at docs a repeated publish-summary respawn with no launch between records the runner once', () => {
  const root = temp();
  walkTo(root, 'tests', 'feature');
  patch(root, (s) => {
    s.stage = 'docs';
    delete s.stageAgents;
  });
  const first = wf(root, ['resume']);
  assert.equal(first.json.action, 'spawn-stage');
  assert.equal(first.json.model, 'sonnet');
  assert.equal(wf(root, ['resume', '--slices', '--recipient', 'agent-1']).status, 0, 'the stage agent starts');
  for (let i = 0; i < 3; i++) {
    const r = wf(root, ['resume']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.action, 'publish-summary');
    assert.equal(r.json.respawn, true);
    assert.equal(r.json.model, 'opus', 'the respawn model is still handed out');
    assert.ok(r.json.agent && r.json.brief, 'with its brief');
  }
  const s = stateOf(root);
  assert.equal(s.stageAgents.launches, 1, 'no launch counted by the respawns');
  assert.deepEqual(s.cascade.runner, { docs: ['sonnet', 'opus'] }, 'one runner per launch position');
  // The respawned agent starts: the cap is reached, the next resume hands out nothing.
  assert.equal(wf(root, ['resume', '--slices', '--recipient', 'agent-2']).status, 0);
  const capped = wf(root, ['resume']);
  assert.equal(capped.json.respawn, false);
  assert.deepEqual(stateOf(root).cascade.runner, { docs: ['sonnet', 'opus'] });
});

// R-3: validation is always opus; launches >= 1 -> opus (exhaustive over the domain).
test('R-3 decide: validation is opus for every lane and launch count; runner stages opus from launch 1', () => {
  for (const lane of ['feature', 'fix', 'retire']) {
    for (let n = 0; n <= 2; n++) {
      const d = decide(mk(lane, 'validation', n), { approved: false });
      assert.equal(d.action, 'spawn-stage');
      assert.equal(d.model, 'opus', `${lane} validation ${n}`);
      for (const stage of ['tests', 'implementation']) {
        if (lane === 'retire' && stage === 'implementation') continue;
        if (n >= 1) assert.equal(decide(mk(lane, stage, n), { approved: false }).model, 'opus', `${lane} ${stage} ${n}`);
      }
    }
  }
});
