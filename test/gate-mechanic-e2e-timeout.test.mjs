// Fix e2e-stack-heavy-queue AC-2: the e2e plan entry runs run.mjs through the heavy
// queue, so its timeout must cover the queue wait (ceiling up to 72 h) plus the run.
// Run: node --test .claude/hooks/gate-mechanic-e2e-timeout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCommands } from './gate-mechanic.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_WAIT_MS = 72 * 3_600_000; // waitCeilingHours max in heavy-slot.mjs
const RUN_MS = 900_000;

test('e2e-stack-heavy-queue AC-2: the e2e plan entry timeout covers the queue wait plus the run', () => {
  const plan = planCommands({ packages: [], scope: 'all', tests: [], files: [] });
  const e2e = plan.find((c) => c.kind === 'e2e');
  assert.ok(e2e, 'scope all plans the e2e step');
  assert.ok(e2e.timeout === 0 || e2e.timeout >= MAX_WAIT_MS + RUN_MS, `timeout ${e2e.timeout} must be 0 or >= ${MAX_WAIT_MS + RUN_MS}`);
});

test('e2e-stack-heavy-queue AC-2: the mechanic hands the plan entry timeout to sh', () => {
  const src = readFileSync(join(HERE, 'gate-mechanic.mjs'), 'utf8');
  assert.match(src, /sh\(root, c\.cmd, c\.timeout\)/);
});

// ---- the e2e step ended by the queue (75 preempted, 76 killed for memory)

// The mechanic of a validation fixture (round open, state.gate set) with
// `--scope all`; its scripts/e2e/run.mjs is a fake that prints the queue's line
// and exits FAKE_E2E_EXIT. One fixture for both exits: a run that ends the
// mechanic writes nothing, so the second run starts from the same state.
let queueExitRepo = null;
after(() => {
  if (queueExitRepo) cleanupGate(queueExitRepo);
});
function queueExitFixture() {
  if (queueExitRepo) return queueExitRepo;
  scrubEnv();
  queueExitRepo = flowRepo('mechanic');
  mkdirSync(join(queueExitRepo.root, 'scripts', 'e2e'), { recursive: true });
  writeFileSync(
    join(queueExitRepo.root, 'scripts', 'e2e', 'run.mjs'),
    "process.stderr.write(process.env.FAKE_E2E_LINE + '\\n');\nprocess.exit(Number(process.env.FAKE_E2E_EXIT));\n",
  );
  return queueExitRepo;
}
const outDir = (root) => join(root, '.claude', 'state', 'out');
const outFiles = (root) => (existsSync(outDir(root)) ? readdirSync(outDir(root)).sort() : []);

for (const [ac, code, line] of [
  ['AC-7', HEAVY_PREEMPTED_EXIT, 'heavy: preempted by hotfix fix/hot-x, requeued'],
  ['AC-8', HEAVY_MEM_KILLED_EXIT, 'heavy: killed by memory pressure (e2e) — run heavy-slot.mjs wait-mem in the background, then the same command'],
]) {
  test(`e2e-stack-heavy-queue ${ac}: the e2e step ended by the queue with ${code} ends the mechanic with ${code} — no FACTS, no state`, { timeout: 300000 }, async () => {
    const repo = queueExitFixture();
    const gateBefore = JSON.stringify(stateOf(repo.root).gate ?? null);
    const outBefore = outFiles(repo.root);
    const owner = startOwner(repo, 'mechanic', { FAKE_E2E_EXIT: String(code), FAKE_E2E_LINE: line }, ['--scope', 'all']);
    const exited = await exitOf(owner, 240000);
    assert.ok(exited, `the mechanic exits: ${owner.stderr().slice(-1200)}`);
    assert.equal(owner.code, code, `exit ${code}, not a failed mechanic: ${owner.stderr().slice(-1200)}`);
    assert.equal(owner.stdout(), '', 'no FACTS printed');
    assert.ok(owner.stderr().includes(line), 'the queue line of the e2e step reaches the mechanic stderr');
    assert.deepEqual(outFiles(repo.root), outBefore, 'no FACTS file written');
    assert.equal(JSON.stringify(stateOf(repo.root).gate ?? null), gateBefore, 'state.gate untouched: the round is not counted');
  });
}

import { after } from 'node:test';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { HEAVY_MEM_KILLED_EXIT, HEAVY_PREEMPTED_EXIT } from './heavy-slot.mjs';
import { scrubEnv } from './heavy-kit.mjs';
import { flowRepo, startOwner, exitOf, cleanup as cleanupGate, stateOf } from './heavy-preempt-gate-kit.mjs';
