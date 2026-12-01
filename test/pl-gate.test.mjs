// Feature pipeline-pl-1-33 — gate round 1, the merge script, summary facts.
// Run: node --test .claude/hooks/pl-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { makeRepo, write, git } from './test-kit.mjs';

import { roundPair } from './gate-diff.mjs';
import { mutationPair } from './gate-mutate.mjs';
import { mergeApproved, postMergePlan } from './merge-approved.mjs';
import { decide, testLockFacts } from './summary-facts.mjs';

// --- AC-20: round 1 is checked too --------------------------------------------

test('AC-20: round 1 compares tests against the snapshot taken when implementation began', () => {
  const s = { gate: { round: 1, snapshots: ['t1'] }, testLock: { snapshot: 't0' } };
  assert.deepEqual(roundPair(s), { round: 1, from: 't0', to: 't1' });
  // Without a lock (legacy items) round 1 still has no pair.
  assert.deepEqual(roundPair({ gate: { round: 1, snapshots: ['t1'] } }), { round: 1, from: null, to: null });
  // Rounds ≥2 keep the fix diff.
  assert.deepEqual(roundPair({ gate: { round: 2, snapshots: ['t1', 't2'] }, testLock: { snapshot: 't0' } }), {
    round: 2,
    from: 't1',
    to: 't2',
  });
});

test('AC-20: round 1 mutates the whole change against the base; later rounds only the fixes', () => {
  assert.deepEqual(mutationPair({ gate: { round: 1, snapshots: ['t1'] } }, 'base123'), {
    round: 1,
    from: 'base123',
    to: 't1',
    whole: true,
  });
  assert.deepEqual(mutationPair({ gate: { round: 2, snapshots: ['t1', 't2'] } }, 'base123'), {
    round: 2,
    from: 't1',
    to: 't2',
    whole: false,
  });
});

// --- AC-27 / AC-28: merge-approved -------------------------------------------------

function approvedRepo({ override } = {}) {
  const root = makeRepo({ 'server/src/a.ts': 'a\n', 'e2e/tests/old.spec.ts': 'x\n' });
  write(root, 'server/src/a.ts', 'b\n');
  write(root, 'e2e/tests/new-flow.spec.ts', 'y\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'feature']);
  const sha = git(root, ['rev-parse', 'feature/x']);
  git(root, ['checkout', '-q', 'development']);
  write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, override: override ?? null }));
  return { root, sha };
}

// pipeline-exemplos-autonomia AC-18: the refusal asks for the merge question,
// the `/approve` command is gone.
test('AC-18: without an approval nothing merges, and the refusal asks for the merge question', () => {
  const { root } = approvedRepo();
  rmSync(`${root}/.claude/state/approvals/feature__x.json`);
  const ran = [];
  const r = mergeApproved({ root, branch: 'feature/x', decision: 'MERGE', runCheck: (c) => ran.push(c) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /a pergunta de merge/);
  assert.doesNotMatch(r.reason, /\/approve/);
  assert.equal(git(root, ['rev-parse', 'development']), git(root, ['rev-parse', 'development']));
  assert.deepEqual(ran, []);
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: a branch that moved after approval is refused', () => {
  const { root } = approvedRepo();
  git(root, ['checkout', '-q', 'feature/x']);
  write(root, 'server/src/a.ts', 'c\n');
  git(root, ['commit', '-qam', 'after approval']);
  git(root, ['checkout', '-q', 'development']);
  const r = mergeApproved({ root, branch: 'feature/x', decision: 'MERGE', runCheck: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.reason, /changed|mudou/i);
  rmSync(root, { recursive: true, force: true });
});

test('AC-27: NÃO MERGEAR needs an override', () => {
  let { root } = approvedRepo();
  let r = mergeApproved({ root, branch: 'feature/x', decision: 'NÃO MERGEAR', runCheck: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.reason, /override/);
  rmSync(root, { recursive: true, force: true });
  ({ root } = approvedRepo({ override: 'decisão do usuário' }));
  r = mergeApproved({ root, branch: 'feature/x', decision: 'NÃO MERGEAR', runCheck: () => ({ status: 0 }) });
  assert.equal(r.ok, true, r.reason);
  rmSync(root, { recursive: true, force: true });
});

test('AC-27 AC-28: an approved merge is local only, then runs typecheck and the item e2e specs', () => {
  const { root, sha } = approvedRepo();
  const ran = [];
  const r = mergeApproved({ root, branch: 'feature/x', decision: 'MERGE', runCheck: (c) => (ran.push(c), { status: 0 }) });
  assert.equal(r.ok, true, r.reason);
  assert.equal(git(root, ['merge-base', '--is-ancestor', sha, 'development']) === '', true);
  assert.ok(ran.includes('npm --prefix server run typecheck'));
  assert.ok(ran.some((c) => c.startsWith('node scripts/e2e/run.mjs -- ') && c.includes('tests/new-flow.spec.ts')));
  assert.ok(!ran.some((c) => /\bpush\b/.test(c)), 'never pushes');
  rmSync(root, { recursive: true, force: true });
});

test('AC-28: postMergePlan picks the checks from the merged files', () => {
  const plan = postMergePlan(['frontend/src/a.tsx', 'socket/src/b.ts', 'docs/x.md']);
  assert.ok(plan.includes('npm --prefix frontend run build'));
  assert.ok(plan.includes('npm --prefix socket run build'));
  assert.ok(!plan.some((c) => c.includes('e2e')), 'no e2e spec changed');
  assert.deepEqual(postMergePlan(['docs/x.md']), []);
});

// --- AC-17 / AC-23 / AC-24: what the summary page weighs ---------------------------

const base = {
  type: 'fix',
  gate: { verdict: 'PASS', rows: [] },
  acEvidence: [],
  integrity: { focusSkips: [] },
  risk: { migrations: [] },
  prose: { naoTestado: [] },
  missing: [],
};

// pipeline-exemplos-autonomia AC-40: the test owner edits the test, not the
// user through `/unlock` — the condition says so.
test('AC-40: an unlocked test is the merge condition `teste alterado pelo dono do teste: <arquivo>`', () => {
  const d = decide({ ...base, testLock: { blocked: 2, unlocks: [{ file: 'lib/a.test.mjs' }] } });
  assert.notEqual(d.verdict, 'MERGE');
  assert.ok(d.conditions.includes('teste alterado pelo dono do teste: lib/a.test.mjs'), JSON.stringify(d.conditions));
});

test('AC-17: testLockFacts reads blocked attempts and unlocks from state', () => {
  const root = makeRepo();
  write(root, '.claude/state/test-lock.log', '{"file":"a","at":"t","tool":"Edit"}\n{"file":"b","at":"t","tool":"Bash"}\n');
  // Fix unlock-by-permission-prompt AC-13: every unlock carries via and reason.
  write(root, '.claude/state/unlocks.json', JSON.stringify([{ file: 'a', at: 't', session: 's-1', via: 'unlock', reason: null }]));
  const facts = testLockFacts(root);
  assert.equal(facts.blocked, 2);
  assert.deepEqual(
    facts.unlocks.map(({ file, at, via, reason }) => ({ file, at, via, reason })),
    [{ file: 'a', at: 't', via: 'unlock', reason: null }],
  );
  rmSync(root, { recursive: true, force: true });
});

test('AC-23: an unproven high-risk finding is a merge condition', () => {
  const d = decide({ ...base, unprovenRisks: ['corrida no contador de rodízio'] });
  assert.notEqual(d.verdict, 'MERGE');
  assert.ok(d.conditions.some((c) => /corrida no contador/.test(c)));
});

test('AC-8: e2e-only ACs and a waived red check weigh on the decision', () => {
  const d = decide({ ...base, redCheck: { e2eOnly: ['AC-4'], waived: 'motivo x' } });
  assert.ok(d.conditions.some((c) => /AC-4/.test(c)));
  assert.ok(d.conditions.some((c) => /motivo x/.test(c)));
});

test('AC-24: models appear in the facts and never block by themselves', () => {
  const d = decide({ ...base, models: { depth: 'claude-opus-5-5' } });
  assert.equal(d.verdict, 'MERGE');
});

// --- e2e-stack-heavy-queue: the post-merge e2e check waits in the heavy queue -----

test('e2e-stack-heavy-queue AC-1: the post-merge e2e check gets the queue wait plus the run as its timeout, the budget of the mechanic e2e step', async () => {
  const { defaultRunCheck } = await import('./merge-approved.mjs');
  const { planCommands } = await import('./gate-mechanic.mjs');
  assert.equal(typeof defaultRunCheck, 'function', 'merge-approved exports defaultRunCheck(root, spawnCheck)');
  const seen = [];
  const check = defaultRunCheck(process.cwd(), (program, args, opts) => (seen.push({ args, timeout: opts.timeout }), { status: 0, stdout: '', stderr: '' }));
  check('node scripts/e2e/run.mjs -- tests/new-flow.spec.ts');
  check('node scripts/other-check.mjs');
  assert.equal(seen.length, 2, 'both checks ran through the given spawnSync');
  const mechanicE2e = planCommands({ packages: [], scope: 'all', tests: [], files: [] }).find((c) => c.kind === 'e2e');
  assert.ok(seen[0].timeout >= 72 * 3_600_000 + 900_000, `post-merge e2e timeout ${seen[0].timeout} ms < the queue wait ceiling (72 h) + the run (15 min)`);
  assert.equal(seen[0].timeout, mechanicE2e.timeout, 'one budget for the e2e, at the merge and in the mechanic');
  assert.equal(seen[1].timeout, 3_600_000, 'any other check keeps its hour');
});

for (const [ac, status, reason] of [
  ['AC-7', 75, 'preempted'],
  ['AC-8', 76, 'memory'],
]) {
  test(`e2e-stack-heavy-queue ${ac}: a post-merge e2e check the queue ended (${status}) is reported not run, with its rerun, exit 4 — not a failed check`, async () => {
    const { mergeExitCode, queueVerdict } = await import('./merge-approved.mjs');
    const { root } = approvedRepo();
    try {
      const r = mergeApproved({
        root,
        branch: 'feature/x',
        decision: 'MERGE',
        runCheck: (c) => (c.startsWith('node scripts/e2e/run.mjs') ? { status, tail: 'heavy: …' } : { status: 0 }),
      });
      assert.equal(r.ok, true, r.reason);
      const e2e = r.checks.find((c) => c.cmd.startsWith('node scripts/e2e/run.mjs -- '));
      assert.ok(e2e, 'the e2e check was planned');
      assert.equal(e2e.notRun, true, `the e2e check is reported not run: ${JSON.stringify(e2e)}`);
      assert.equal(e2e.reason, reason);
      assert.equal(e2e.status, status, 'the exit is kept');
      assert.equal(e2e.rerun, e2e.cmd, 'run the same command again');
      assert.ok(r.checks.filter((c) => c !== e2e).every((c) => !c.notRun), 'only the e2e check is marked');
      assert.equal(r.checksOk, false, 'the e2e did not pass');
      assert.equal(mergeExitCode(r), 4, 'not run: exit 4');
      const failedToo = { ...r, checks: [...r.checks, { cmd: 'npm --prefix server run typecheck', status: 1 }] };
      assert.equal(mergeExitCode(failedToo), 3, 'a failed check next to it is still exit 3');
      // The same exit from another check, or another exit from the e2e, is a failure.
      assert.equal(queueVerdict({ cmd: 'npm --prefix server test', status }).notRun, undefined);
      assert.equal(queueVerdict({ cmd: e2e.cmd, status: 1 }).notRun, undefined);
      assert.equal(mergeExitCode({ ...r, checks: [{ cmd: e2e.cmd, status: 1 }] }), 3);
      assert.equal(mergeExitCode({ ...r, checks: [{ cmd: e2e.cmd, status: 0 }], checksOk: true }), 0);
      assert.equal(mergeExitCode({ ok: false, reason: 'x' }), 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// The `rerun` of a post-merge e2e check killed for memory (76) runs where
// merge-approved runs: the main checkout, after the item's `finish` — no
// active item there, one at `done`, or some other item's state. Pinned by
// running it with `sh -c`, as the user or agent would, not by its text: the
// e2e runs again, and nothing is recorded against the item of the checkout.
for (const [row, stage] of [
  ['no item', null],
  ['done', 'done'],
  ['another item active', 'validation'],
]) {
  test(`e2e-stack-heavy-queue AC-8: the rerun of a post-merge e2e check killed for memory reruns the e2e from the main checkout (${row})`, async () => {
    const { spawnSync } = await import('node:child_process');
    const { existsSync, mkdtempSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { queueVerdict } = await import('./merge-approved.mjs');
    const standIn = "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./RAN', import.meta.url), process.argv.slice(2).join(' '));\n";
    const root = makeRepo({ 'scripts/e2e/run.mjs': standIn }, { branch: null });
    if (stage) write(root, '.claude/state/current.json', JSON.stringify({ slug: 'other-item', type: 'fix', stage }));
    const slotDir = mkdtempSync(join(tmpdir(), 'heavy-merge-rerun-'));
    const meminfo = write(slotDir, 'meminfo', 'MemTotal:       64000000 kB\nMemAvailable:   60000000 kB\n');
    try {
      const check = queueVerdict({ cmd: 'node scripts/e2e/run.mjs -- tests/a.spec.ts', status: 76, tail: 'heavy: killed by memory pressure (e2e)' });
      assert.equal(check.notRun, true);
      assert.equal(check.reason, 'memory');
      const r = spawnSync('sh', ['-c', check.rerun], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, HEAVY_SLOT_DIR: slotDir, HEAVY_MEMINFO: meminfo },
        timeout: 60_000,
      });
      const ran = join(root, 'scripts/e2e/RAN');
      assert.ok(existsSync(ran), `the rerun never reran the e2e: exit ${r.status}, stderr: ${(r.stderr ?? '').trim()}`);
      assert.equal(readFileSync(ran, 'utf8'), '-- tests/a.spec.ts', 'the e2e reran with the same specs');
      assert.equal(r.status, 0, `the rerun exits as the e2e does: ${(r.stderr ?? '').trim()}`);
      assert.equal(existsSync(join(root, '.claude/state/mem-resumes.json')), false, 'no memory resume recorded against the item of the main checkout');
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(slotDir, { recursive: true, force: true });
    }
  });
}
