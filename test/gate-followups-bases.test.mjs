// Fix gate-followups — Defeito 4, AC-9: every photograph records the fork
// point of its moment (`git merge-base HEAD development`, null when there is
// none): `round start` → `gate.bases[round-1]`, `round retry` rewrites that
// position, the first entry in `implementation` → `testLock.base` (kept on a
// re-entry after `--rewind`); missing earlier positions are null; a state
// without the fields reads as "no base".
//
// Runner over the approved rows (spec-rows/gate-followups.json), through
// `wf.mjs` on a throwaway item (gate-followups-kit.test.mjs).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-bases.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  newItem,
  toValidation,
  openRound,
  roundStart,
  mergeBase,
  advanceDev,
  mergeDev,
  w,
  ok,
  git,
  write,
  state,
  patchState,
  spans,
  cleanup,
  childRun,
} from './gate-followups-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const SHA = /^[0-9a-f]{40}$/;
let bumps = 0;
// A change outside every package, so a later round has a new photograph.
const bump = (root) => write(root, `bump-${++bumps}.txt`, `${bumps}\n`);
// `development` moves by a docs-only commit (a change `round retry` accepts)
// and is merged into the item.
function mergeMovedDev(root, rel = `docs/dev-${++bumps}.md`) {
  advanceDev(root, (r) => write(r, rel, `# nota ${bumps}\n`));
  return mergeDev(root);
}

// `gate.bases[1]` → the value at that path of the state.
function field(st, cell) {
  const path = spans(cell)[0];
  assert.ok(path, `field in a code span: ${cell}`);
  const keys = path.split(/\.|\[|\]/).filter(Boolean);
  return keys.reduce((o, k) => (o == null ? undefined : o[/^\d+$/.test(k) ? Number(k) : k]), st);
}

// The "estado e repositório" cell, applied before the command.
function applyRepo(root, cell) {
  const c = String(cell).trim();
  if (c === '`development` existe') return;
  if (c === '`development` não existe') return void git(root, ['branch', '-m', 'development', 'sem-development']);
  if (c === 'HEAD sem ancestral comum com `development`') {
    const empty = git(root, ['hash-object', '-t', 'tree', '/dev/null']);
    const orphan = git(root, ['commit-tree', empty, '-m', 'orphan']);
    return void git(root, ['update-ref', 'refs/heads/development', orphan]);
  }
  if (/^estado antigo: 1 fotografia e nenhum `gate\.bases`$/.test(c)) return 'old-state';
  return assert.fail(`"estado e repositório" understood: ${cell}`);
}

// Runs the row's command on a fresh item. Returns { root, before, moment,
// first }: the state before the command, the merge-base right after it, and
// (re-entry) the merge-base of the first entry.
function runRow(row) {
  const cmd = String(row.comando).trim();
  const repoCell = row['estado e repositório'];
  const { root } = newItem();
  const ctx = { root };

  if (/^`wf\.mjs stage implementation` \(1ª entrada\)$/.test(cmd)) {
    // newItem() walked to implementation: the first entry is done.
    applyRepo(root, repoCell);
    ctx.moment = mergeBase(root);
    return ctx;
  }
  if (/^`wf\.mjs stage implementation` \(reentrada após `--rewind`\)$/.test(cmd)) {
    applyRepo(root, repoCell);
    ctx.first = mergeBase(root);
    ok(w(root, ['stage', 'tests', '--rewind', 'faltou um teste']), 'stage tests --rewind');
    ctx.moment = mergeMovedDev(root);
    assert.notEqual(ctx.moment, ctx.first, 'fixture: the merge moved the fork point');
    ok(w(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']), 're-entry in implementation');
    return ctx;
  }

  toValidation(root);
  const roundN = /\(abre a rodada (\d+)/.exec(cmd);
  if (/^`wf\.mjs round start`/.test(cmd) && /ROUND CAP REACHED/.test(cmd)) {
    applyRepo(root, repoCell);
    for (let n = 1; n <= 3; n++) {
      if (n > 1) bump(root);
      openRound(root);
    }
    bump(root);
    ctx.before = structuredClone(state(root));
    const refused = roundStart(root);
    assert.notEqual(refused.status, 0, 'round start is refused at the cap');
    assert.match(`${refused.stderr}${refused.stdout}`, /ROUND CAP REACHED/, 'refused by ROUND CAP REACHED');
    return ctx;
  }
  if (/^`wf\.mjs round start`/.test(cmd)) {
    const target = roundN ? Number(roundN[1]) : 1;
    const special = target === 1 ? applyRepo(root, repoCell) : null;
    for (let n = 1; n < target; n++) {
      if (n > 1) bump(root);
      openRound(root);
    }
    if (target > 1) {
      const old = applyRepo(root, repoCell);
      if (old === 'old-state') patchState(root, (s) => delete s.gate.bases);
      if (/depois de um merge/.test(cmd)) mergeMovedDev(root);
      else bump(root);
    }
    assert.notEqual(special, 'old-state', 'fixture: the old state needs a round to exist');
    ctx.before = structuredClone(state(root));
    openRound(root);
    assert.equal(state(root)?.gate?.round, target, `fixture: round ${target} is open`);
    ctx.moment = mergeBase(root);
    return ctx;
  }
  const retry = /^`wf\.mjs round retry "([^"]+)"` na rodada (\d+)$/.exec(cmd);
  if (retry) {
    applyRepo(root, repoCell);
    const target = Number(retry[2]);
    for (let n = 1; n <= target; n++) {
      if (n > 1) bump(root);
      openRound(root);
    }
    ctx.atStart = mergeBase(root);
    ctx.moment = mergeMovedDev(root);
    assert.notEqual(ctx.moment, ctx.atStart, 'fixture: the merge moved the fork point');
    ctx.before = structuredClone(state(root));
    ok(w(root, ['round', 'retry', retry[1]]), 'round retry');
    return ctx;
  }
  return assert.fail(`comando understood: ${cmd}`);
}

for (const row of specRows('gate-followups', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row.comando} · ${row['estado e repositório']} → ${row['esperado: campo']} = ${row['esperado: valor']}`, { timeout: 300000 }, () => {
    const ctx = runRow(row);
    const st = state(ctx.root);
    const got = field(st, row['esperado: campo']);
    const want = String(row['esperado: valor']).trim();
    const shown = JSON.stringify({ gate: { bases: st?.gate?.bases, snapshots: st?.gate?.snapshots?.length }, testLock: { base: st?.testLock?.base } });
    if (/^sha de `git merge-base HEAD development`( naquele momento)?$/.test(want)) {
      assert.match(String(ctx.moment), SHA, 'fixture: there is a fork point');
      assert.equal(got, ctx.moment, `the merge-base of that moment: ${shown}`);
    } else if (/^sha do merge-base novo, diferente de `gate\.bases\[0\]`$/.test(want)) {
      assert.match(String(ctx.moment), SHA, 'fixture: there is a fork point');
      assert.equal(got, ctx.moment, `the new merge-base: ${shown}`);
      assert.notEqual(got, st?.gate?.bases?.[0], 'different from gate.bases[0]');
      assert.match(String(st?.gate?.bases?.[0]), SHA, 'gate.bases[0] holds the old fork point');
    } else if (/^regravado com o merge-base do momento$/.test(want)) {
      assert.equal(got, ctx.moment, `rewritten with the merge-base of the retry: ${shown}`);
      assert.equal(st?.gate?.round, ctx.before?.gate?.round, 'a retry is not a round');
    } else if (/^o valor da 1ª entrada$/.test(want)) {
      assert.match(String(ctx.first), SHA, 'fixture: there is a fork point');
      assert.equal(got, ctx.first, `the value of the first entry: ${shown}`);
    } else if (/^`null`$/.test(want)) {
      assert.ok(Array.isArray(st?.gate?.bases), `gate.bases is recorded: ${shown}`);
      assert.equal(got, null, `null: ${shown}`);
    } else if (/^`\[null, <sha do merge-base>\]`$/.test(want)) {
      assert.match(String(ctx.moment), SHA, 'fixture: there is a fork point');
      assert.deepEqual(got, [null, ctx.moment], `old position null, new one the merge-base: ${shown}`);
    } else if (/^inalterado$/.test(want)) {
      assert.deepEqual(got, field(ctx.before, row['esperado: campo']), `unchanged: ${shown}`);
    } else assert.fail(`valor understood: ${want}`);
  });
}

// A state without the new fields is read as "no base", without error: the
// readers of the photographs work on it (gate-diff, gate-mutate, summary-facts).
test('AC-9: a state without gate.bases / testLock.base is read without error by gate-diff, gate-mutate and summary-facts', { timeout: 300000 }, () => {
  const { root } = newItem({ 'server/src/i/x.spec.ts': "it('x', () => {\n  expect(1).toBe(1);\n});\n" });
  toValidation(root);
  openRound(root);
  bump(root);
  openRound(root);
  patchState(root, (s) => {
    delete s.gate.bases;
    if (s.testLock) delete s.testLock.base;
  });
  const st = state(root);
  assert.equal(st.gate.round, 2, 'fixture: round 2 is open');
  for (const [script, args] of [
    ['gate-diff.mjs', ['weakened']],
    ['gate-diff.mjs', ['lines']],
    ['gate-mutate.mjs', ['--dry-run']],
    ['summary-facts.mjs', []],
  ]) {
    const res = childRun(root, script, args, { spec: { server: { default: 'Killed' } } });
    assert.ok(res.json, `${script} ${args.join(' ')} prints JSON: ${res.stderr}${res.stdout}`);
    assert.ok(res.status === 0 || res.status === 1, `${script} ${args.join(' ')} exits 0/1: ${res.status} ${res.stderr}`);
  }
});

