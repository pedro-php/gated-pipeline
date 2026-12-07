// Item gate-mutate-reuse-speedup (run t6) — AC-17 (`driftSince` and the round's gate-mutate) and
// AC-18 (`round start` / `stage validation` accept a premutate whose tree differs only in docs
// that do not count as code). One test per example row, on a throwaway repo and the fake Stryker.
// Run: node --test .claude/hooks/gate-mutate-reuse-t6-drift.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  rowsOf, itemRepo, runner, step, changeOf, walkTo, strykerEnv, stateOf, gateMutate, fn, diffLib, json, spans, write, git,
  A2, SURVIVED_A2, WAIVER,
} from './gate-mutate-reuse-t6-kit.test.mjs';

// "blob of `X` missing from the repository": the kit's `post` deletes X's loose object, but any later
// snapshot of the working tree (`git add -A`) hashes X from disk and writes it back. Leaving an
// empty file in its place keeps the object unreadable: git sees the object file and does not
// rewrite it, while `git cat-file` cannot unpack it.
function keepBlobUnreadable(root, cell) {
  const rel = /blob of `([^`]+)` missing from the repository/.exec(String(cell))?.[1];
  if (!rel) return;
  const oid = git(root, ['rev-parse', `HEAD:${rel}`]);
  const file = join(root, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
  rmSync(file, { force: true });
  writeFileSync(file, '');
  assert.throws(() => git(root, ['cat-file', 'blob', oid]), 'fixture: git cannot read the blob');
}

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
// ---------------------------------------------------------------------- AC-17

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-17')) {
  test(`AC-17.${row.ex}: driftSince and the round's gate-mutate — ${row['change after `round start`']}`, async () => {
    const change = changeOf(row['change after `round start`']);
    const root = itemRepo();
    roots.push(root);
    const w = runner(root);
    const doc = walkTo(root, 'validation', 'fix', strykerEnv(root));
    change.pre(root, doc);
    step(w(['round', 'premutate']), 'round premutate');
    step(w(['round', 'start']), 'round start');
    const to = stateOf(root).gate.snapshots.at(-1);
    change.post(root, doc);
    keepBlobUnreadable(root, row['change after `round start`']);

    const driftSince = await fn(diffLib, 'driftSince');
    let drift;
    try {
      drift = driftSince(root, to);
    } catch (e) {
      assert.fail(`driftSince threw ${e?.name}: ${e?.message}`);
    }
    assert.deepEqual(drift, json(row['expected: `driftSince`']), `driftSince: ${JSON.stringify(drift)}`);

    const want = String(row["expected: the round's `gate-mutate.mjs`"]).trim();
    const res = gateMutate(root, [], {});
    const reasons = (res.json?.errors ?? []).map((e) => e.reason ?? String(e));
    if (/^proceeds$/.test(want)) {
      assert.ok(!reasons.some((r) => /tree changed after round start/.test(r)), `the round goes on: ${res.stderr}${res.stdout}`);
      assert.notEqual(res.status, 2, `the round goes on (exit): ${res.stderr}${res.stdout}`);
      return;
    }
    let n = 0;
    if (/^exit 2/.test(want)) {
      assert.equal(res.status, 2, `exit 2: ${res.stderr}${res.stdout}`);
      n++;
    }
    const ends = /error ends in `([^`]+)`/.exec(want);
    if (ends) {
      assert.ok(reasons.some((r) => r.endsWith(ends[1])), `an error ends in "${ends[1]}": ${JSON.stringify(reasons)}`);
      n++;
    }
    const without = /error without `([^`]+)`/.exec(want);
    if (without) {
      assert.ok(reasons.length > 0 && reasons.every((r) => !r.includes(without[1])), `errors lack "${without[1]}": ${JSON.stringify(reasons)}`);
      n++;
    }
    const withText = /^exit 2, `([^`]+)`$/.exec(want);
    if (withText) {
      assert.ok(reasons.some((r) => r.includes(withText[1])), `an error has "${withText[1]}": ${JSON.stringify(reasons)}`);
    }
    assert.ok(n > 0, `gate-mutate cell understood: ${want}`);
  });
}

// ---------------------------------------------------------------------- AC-18

// What the row's two cells ask for, read clause by clause.
function plan(row) {
  const cmd = String(row['command']);
  const kind = /^`stage validation`/.test(cmd) ? 'stage' : /^`round start`/.test(cmd) ? 'round' : null;
  assert.ok(kind, `"command" understood: ${cmd}`);
  const exit1 = /premutate exit 1/.test(cmd);
  const waiver = /waiver on the premutate's tree/.test(cmd) ? true : /no waiver/.test(cmd) ? false : null;
  assert.ok(!exit1 || waiver !== null, `"command" says which waiver: ${cmd}`);
  return { kind, exit1, waiver };
}

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row['command']} — ${row['difference between the premutate tree and the current one']}`, () => {
    const { kind, exit1, waiver } = plan(row);
    const change = changeOf(row['difference between the premutate tree and the current one']);
    const root = itemRepo();
    roots.push(root);
    const w = runner(root);
    const reports = { FAKE_REPORTS: SURVIVED_A2 };
    let doc;
    if (kind === 'stage') {
      doc = walkTo(root, 'implementation', 'fix', strykerEnv(root));
      step(w(['model', 'preflight', 'fixture-model']), 'model preflight');
      change.pre(root, doc);
      step(w(['round', 'premutate']), 'round premutate');
    } else if (!exit1) {
      doc = walkTo(root, 'validation', 'fix', strykerEnv(root));
      change.pre(root, doc);
      step(w(['round', 'premutate']), 'round premutate');
    } else if (waiver) {
      // premutate with survivors, waived when entering validation: the waiver sits on its tree.
      doc = walkTo(root, 'implementation', 'fix', strykerEnv(root));
      step(w(['model', 'preflight', 'fixture-model']), 'model preflight');
      write(root, 'server/src/a.ts', A2);
      change.pre(root, doc);
      assert.equal(w(['round', 'premutate'], reports).status, 1, 'fixture: the premutate finds a survivor');
      step(w(['stage', 'validation', '--survivors', WAIVER]), 'stage validation --survivors');
    } else {
      // round 1 open, then a fix whose premutate finds a survivor and was never waived.
      doc = walkTo(root, 'validation', 'fix', strykerEnv(root));
      step(w(['round', 'premutate']), 'round premutate');
      step(w(['round', 'start']), 'round start (1)');
      write(root, 'server/src/a.ts', A2);
      change.pre(root, doc);
      assert.equal(w(['round', 'premutate'], reports).status, 1, 'fixture: the premutate finds a survivor');
    }
    change.post(root, doc);
    keepBlobUnreadable(root, row['difference between the premutate tree and the current one']);
    const r = kind === 'stage' ? w(['stage', 'validation']) : w(['round', 'start']);

    const status = String(row['expected: status']).trim();
    if (/^`0`$/.test(status)) assert.equal(r.status, 0, `exit 0: ${r.stderr}${r.stdout}`);
    else if (/^non-zero$/.test(status)) assert.notEqual(r.status, 0, `exit != 0: ${r.stderr}${r.stdout}`);
    else assert.fail(`"expected: status" understood: ${status}`);

    const err = String(row['expected: stderr']).trim();
    if (err === 'empty') assert.equal(r.stderr.trim(), '', `stderr is empty: ${r.stderr}`);
    else if (/^contains /.test(err)) {
      const needles = spans(err);
      assert.ok(needles.length > 0, `"expected: stderr" names what it holds: ${err}`);
      for (const s of needles) assert.ok(r.stderr.includes(s), `stderr holds "${s}": ${r.stderr}`);
    } else assert.fail(`"expected: stderr" understood: ${err}`);
  });
}
