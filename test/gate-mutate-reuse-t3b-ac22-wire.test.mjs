// Feature gate-mutate-reuse-speedup — AC-22, wired end to end: the real round
// run (fake Stryker) carries from the premutate, and the `Mutants:` line the
// mechanic builds from its JSON ends with the carry segment.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t3b-ac22-wire.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeItem, recordPremutate, openRound, runRound, photographWithDoc, cleanup } from './gate-mutate-reuse-t3-kit.test.mjs';

after(cleanup);

test('AC-22 wire: the Mutants: line of a round that carried from the premutate ends with the incremental segment', async () => {
  const { summarizeMutants } = await import('./gate-mechanic.mjs');
  assert.equal(typeof summarizeMutants, 'function', 'summarizeMutants is exported');
  const ctx = makeItem({ files: [{ name: 'a', lines: 100, risk: false }] });
  recordPremutate(ctx, { server: { default: 'Killed' } });
  openRound(ctx);
  // The round's tree T2 differs from the premutate's T1 (a `round retry` photograph).
  photographWithDoc(ctx, 'server/package.json', '{"name":"x"}\n');

  const res = runRound(ctx);
  const out = res.json;
  assert.ok(out, `the run prints JSON: ${res.stderr}${res.stdout}`);
  assert.ok(out.incremental, `the round run carries: ${JSON.stringify({ fullRun: out.fullRun, reused: out.reused })}`);
  const { remutated, carried, baseTree } = out.incremental;
  assert.equal(typeof remutated, 'number');
  assert.equal(typeof carried, 'number');
  assert.equal(baseTree, ctx.t1, 'the base is the tree of the premutate');

  const line = summarizeMutants({ exit: res.status, json: out });
  assert.equal(typeof line, 'string', 'summarizeMutants gives a line');
  // The fixture changes server/package.json, so `server` resets with `config-changed` (AC-10.a)
  // and the existing `, reset <pkg>=<reason>` suffix may follow the carry segment — nothing else.
  const segment = `incremental: ${remutated} remutated, ${carried} carried, base ${baseTree.slice(0, 8)}`;
  const at = line.lastIndexOf(segment);
  assert.ok(at >= 0, `carry segment "${segment}" in: ${line}`);
  const rest = line.slice(at + segment.length);
  assert.ok(rest === '' || rest.startsWith(', reset '), `only an optional reset suffix after the carry segment: ${line}`);
  for (const word of ['timing', 'dryRunMs', 'mutantsMs']) assert.ok(!line.includes(word), `${word} not in: ${line}`);
});
