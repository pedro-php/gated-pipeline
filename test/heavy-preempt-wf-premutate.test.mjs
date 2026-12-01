// Fix heavy-queue-hotfix-priority-preempt — `wf.mjs round premutate` keeps
// `gate.premutate` as it was only when gate-mutate exits 75 AND a `mutate`
// ticket of this worktree was created during the call; then it exits 75. A 75
// without that ticket is recorded as today; the refusals of `stage
// validation` and `round start` hint `exited 75` (AC-16).
// wf and gate-mutate are real (rows a–e) or gate-mutate is a fake that only
// prints and exits 75 (f, g).
// Run: node --test .claude/hooks/heavy-preempt-wf-premutate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { scrubEnv, killAll } from './heavy-kit.mjs';
import { specRows, ticks, killAllPreempt, wfRun, until, ticketList, writeTicketsRaw, ticket, TTL_MS } from './heavy-preempt-kit.mjs';
import { flowRepo, startOwner, preemptRunning, exitOf, cleanup, stateOf, dropCarry, reportsFor, fakeLog } from './heavy-preempt-gate-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

const premutateOf = (root) => {
  const g = stateOf(root).gate;
  return g && 'premutate' in g ? JSON.stringify(g.premutate) : undefined;
};
const FAKE_GATE_MUTATE = (line) => `${line ? `process.stderr.write(${JSON.stringify(`${line}\n`)});\n` : ''}process.exit(75);\n`;

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-16')) {
  test(`AC-16.${row.ex}: premutate before ${row['`gate.premutate` antes']}, gate-mutate ${row['saída do `gate-mutate`']}, mutate ticket made in the call: ${row['ticket `mutate` desta worktree criado na chamada']} → premutate after ${row['esperado: `gate.premutate` depois']}, wf exit ${row['esperado: exit do `wf`']}, then ${row['esperado: próximo passo']}`, async () => {
    const before = row['`gate.premutate` antes'].trim();
    const round1 = /com rodada 1 aberta/.test(before);
    // Round 1 open on this very tree (validation), or the item in implementation.
    const repo = flowRepo(round1 ? 'mechanic' : 'mutate');
    const env = { HEAVY_SLOT_DIR: repo.dir, FAKE_REPORTS: repo.killed };
    // In a round the premutate measures the fix window: a fix after round 1
    // opened gives it source to mutate (tree T is the tree with that fix).
    if (round1) writeFileSync(join(repo.root, 'server/src/a.ts'), `${readFileSync(join(repo.root, 'server/src/a.ts'), 'utf8')}export const fix = 4;\n`);
    if (/^`\{round:(\d), exit:0, tree:T\}`/.test(before)) {
      dropCarry(repo); // the fixture's earlier premutates carried survivors
      const first = wfRun(repo.root, ['round', 'premutate'], env);
      assert.equal(first.status, 0, `fixture: a clean premutate of T: ${first.stderr}`);
      const rec = stateOf(repo.root).gate?.premutate;
      assert.equal(rec?.round, round1 ? 1 : 0, `fixture: ${JSON.stringify(rec)}`);
      assert.equal(rec?.exit, 0);
      dropCarry(repo); // the next run on T calls Stryker again instead of carrying this one
    } else assert.equal(before, 'ausente');
    const recordBefore = premutateOf(repo.root);
    const tree = stateOf(repo.root).gate?.premutate?.tree;

    const out = row['saída do `gate-mutate`'].trim();
    const ticketCell = row['ticket `mutate` desta worktree criado na chamada'].trim();
    if (/^só um ticket `mutate` desta worktree de antes da chamada$/.test(ticketCell)) {
      writeTicketsRaw(repo.dir, { tickets: [ticket({ worktree: repo.root, kind: 'mutate', seq: 3, expiresInMs: TTL_MS - 60_000 })] });
    }
    const callAt = Date.now();
    let status;
    let output = '';
    const gm = join(repo.root, '.claude', 'hooks', 'gate-mutate.mjs');
    if (/^75, preemptado de verdade$/.test(out)) {
      const owner = startOwner(repo, 'premutate', { FAKE_STRYKER_ON_TERM: 'exit-clean', FAKE_BLOCK: '*' });
      try {
        await until(() => fakeLog(join(repo.root, 'fake.log')).some((l) => l.ev === 'instrumented'), { owners: [owner], timeout: 30000, what: 'Stryker running' });
        await preemptRunning(repo, [owner]);
        const exited = await exitOf(owner);
        assert.ok(exited, `wf exits: ${owner.stderr().slice(-1200)}`);
        status = owner.code;
        output = owner.stdout() + owner.stderr();
      } finally {
        cleanup(repo);
      }
    } else if (/^75 impresso por um `gate-mutate` falso/.test(out)) {
      const line = ticks(out).find((t) => t.startsWith('heavy: preempted')) ?? null;
      const real = readFileSync(gm, 'utf8');
      writeFileSync(gm, FAKE_GATE_MUTATE(line));
      try {
        const r = wfRun(repo.root, ['round', 'premutate'], env);
        status = r.status;
        output = r.stdout + r.stderr;
      } finally {
        writeFileSync(gm, real);
      }
    } else if (/^1 \(sobrevivente\)$/.test(out)) {
      const r = wfRun(repo.root, ['round', 'premutate'], { ...env, FAKE_REPORTS: reportsFor(repo.pkgs, 'Survived') });
      status = r.status;
      output = r.stdout + r.stderr;
    } else if (/^2 \(falha mecânica\)$/.test(out)) {
      const r = wfRun(repo.root, ['round', 'premutate'], { ...env, FAKE_EXIT: '1', FAKE_REPORTS: '{}' });
      status = r.status;
      output = r.stdout + r.stderr;
    } else throw new Error(`AC-16.${row.ex}: no setup for "${out}"`);

    // The mutate ticket of this worktree made during the call.
    const fresh = ticketList(repo.dir).filter((t) => t.worktree === repo.root && t.kind === 'mutate' && Date.parse(t.preemptedAt) >= callAt - 1000);
    if (ticketCell === 'sim') assert.equal(fresh.length, 1, `a mutate ticket of this worktree from the call: ${JSON.stringify(ticketList(repo.dir))}`);
    else assert.deepEqual(fresh, [], 'no ticket made in the call');

    assert.equal(status, Number(row['esperado: exit do `wf`']), `wf exit: ${output.slice(-1500)}`);
    const after = row['esperado: `gate.premutate` depois'].trim();
    let m;
    if (after === 'idêntico ao de antes') assert.equal(premutateOf(repo.root), recordBefore, 'gate.premutate byte for byte');
    else if (after === 'ausente') assert.equal(premutateOf(repo.root), undefined, 'no gate.premutate');
    else if ((m = /^`\{exit:(\d+), …\}` gravado$/.exec(after))) {
      const rec = stateOf(repo.root).gate?.premutate;
      assert.equal(rec?.exit, Number(m[1]), `recorded: ${JSON.stringify(rec)?.slice(0, 300)}`);
    } else throw new Error(`AC-16.${row.ex}: no check for "${after}"`);

    const next = row['esperado: próximo passo'].trim();
    if (next === 'como hoje') return;
    if ((m = /^`stage validation` na árvore T entra$/.exec(next))) {
      const r = wfRun(repo.root, ['stage', 'validation'], env);
      assert.equal(r.status, 0, `stage validation enters: ${r.stderr}${r.stdout}`);
      assert.equal(stateOf(repo.root).stage, 'validation');
      assert.equal(tree, stateOf(repo.root).gate?.premutate?.tree, 'on tree T');
    } else if ((m = /^`stage validation` recusa(?: com `([^`]+)` e `([^`]+)`)?$/.exec(next))) {
      const r = wfRun(repo.root, ['stage', 'validation'], env);
      assert.notEqual(r.status, 0, `stage validation refuses: ${r.stdout}`);
      for (const text of [m[1], m[2]].filter(Boolean)) assert.ok((r.stderr + r.stdout).includes(text), `the refusal says "${text}": ${r.stderr}${r.stdout}`);
    } else if (/^`round start` na árvore T abre a rodada 2$/.test(next)) {
      const r = wfRun(repo.root, ['round', 'start'], env);
      assert.equal(r.status, 0, `round start opens: ${r.stderr}${r.stdout}`);
      assert.equal(stateOf(repo.root).gate?.round, 2, `round 2: ${JSON.stringify(stateOf(repo.root).gate?.round)}`);
    } else throw new Error(`AC-16.${row.ex}: no check for "${next}"`);
  });
}

// The refusal of `round start` for a missing or old proof carries the hint too.
test('AC-16: `round start` refused for a premutate proof that is missing carries the hint `exited 75`', async () => {
  const repo = flowRepo('mechanic'); // validation, round 1 open
  const env = { HEAVY_SLOT_DIR: repo.dir, FAKE_REPORTS: repo.killed };
  // A new change after round 1 opened: the proof of this tree is missing.
  writeFileSync(join(repo.root, 'server/src/a.ts'), `${readFileSync(join(repo.root, 'server/src/a.ts'), 'utf8')}export const w = 3;\n`);
  const r = wfRun(repo.root, ['round', 'start'], env);
  assert.notEqual(r.status, 0, `round start refuses without a proof of this tree: ${r.stdout}`);
  assert.ok((r.stderr + r.stdout).includes('exited 75'), `the refusal hints exited 75: ${r.stderr}${r.stdout}`);
});
