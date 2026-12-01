// Fix gate-followups — Defeito 4, the base rule as properties (R-1..R-3).
// A window goes from photograph `from` (base Bf) to `to` (base Bt); `X:p` is
// the content of path p in tree X (absent counts as a value).
//   R-1  Bf = Bt, or Bf/Bt null or absent ⇒ `weakened`, `lines`, gate-mutate
//        and `integrity.weakening` are what they were before the fix: the
//        plain `from → to` comparison
//   R-2  Bf ≠ Bt (both set), from:p ≠ Bf:p ⇒ p is compared from:p → to:p
//   R-3  Bf ≠ Bt (both set), from:p = Bf:p ⇒ p is compared Bt:p → to:p;
//        so to:p = Bt:p ⇒ no hit and no range for p
//
// The rules are checked over the finite product of a path's states: Bf:p ∈
// {A, absent}; Bt:p ∈ {Bf:p, changed by development, absent}; from:p ∈ {Bf:p,
// changed by the item, absent}; to:p ∈ {Bt:p, from:p, changed again, absent}
// — one path per combination, in one real run (wf rounds 1 and 2 around a
// merge of `development`). The "plain comparison" is `weakenedHits` /
// `diffLines` of gate-diff.mjs over the two trees the rule names.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-window-rules.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { weakenedHits, diffLines, snapshotTree } from './gate-diff.mjs';
import { planMutation } from './gate-mutate.mjs';
import { loadPackages } from './packages.mjs';
import {
  newItem,
  toValidation,
  openRound,
  mergeBase,
  diffCli,
  mutate,
  factsCli,
  git,
  write,
  commitAll,
  state,
  patchState,
  cleanup,
  SPEC_BASE,
  OWN_CASE,
  sourceBody,
  rewriteLines,
  dropLine,
  BRANCH,
} from './gate-followups-kit.test.mjs';

after(cleanup);

const without = (text, ...needles) =>
  text
    .split('\n')
    .filter((l) => !needles.some((n) => l.includes(n)))
    .join('\n');
const A = SPEC_BASE;
const B = without(SPEC_BASE, 'expect(3)'); // development weakened it
const C = SPEC_BASE + OWN_CASE; // the item added a case
const D = without(SPEC_BASE, 'expect(1)', 'expect(2)'); // the item weakened it
const NAME = new Map([
  [A, 'A'],
  [B, 'B'],
  [C, 'C'],
  [D, 'D'],
  [null, '∅'],
]);
const uniq = (list) => [...new Set(list)];

// Every combination, one path each.
function combos() {
  const out = [];
  for (const bf of [A, null])
    for (const bt of uniq([bf, B, null]))
      for (const from of uniq([bf, C, null]))
        for (const to of uniq([bt, from, D, null])) {
          if ([bf, bt, from, to].every((x) => x === null)) continue;
          const i = out.length;
          out.push({ path: `server/src/p/c${String(i).padStart(2, '0')}.spec.ts`, bf, bt, from, to });
        }
  return out;
}
const put = (root, path, content) => (content === null ? rmSync(join(root, path), { force: true }) : write(root, path, content));
const label = (c) => `${c.path} Bf=${NAME.get(c.bf)} Bt=${NAME.get(c.bt)} from=${NAME.get(c.from)} to=${NAME.get(c.to)}`;

// The run: round 1 photographs `from`, development moves to Bt and is merged
// (strategy `ours`: the item's tree stays, the fork point moves), the item
// writes `to`, round 2 photographs it.
let built = null;
function build() {
  if (built) return built;
  const cs = combos();
  const { root } = newItem(Object.fromEntries(cs.filter((c) => c.bf !== null).map((c) => [c.path, c.bf])));
  for (const c of cs) put(root, c.path, c.from);
  toValidation(root);
  openRound(root);
  const bf = mergeBase(root);
  commitAll(root, 'item');
  git(root, ['checkout', '-q', 'development']);
  for (const c of cs) put(root, c.path, c.bt);
  write(root, 'docs/nota-de-development.md', '# nota\n');
  commitAll(root, 'development anda');
  git(root, ['checkout', '-q', BRANCH]);
  git(root, ['merge', '-q', '-s', 'ours', '--no-edit', 'development']);
  for (const c of cs) put(root, c.path, c.to);
  openRound(root);
  const bt = mergeBase(root);
  assert.notEqual(bt, bf, 'fixture: the merge moved the fork point');
  const st = state(root);
  assert.equal(st.gate.round, 2, 'fixture: round 2 is open');
  const [from, to] = st.gate.snapshots;
  // Fixture check: each photograph holds what the combination says.
  for (const c of cs) {
    for (const [tree, want] of [
      [from, c.from],
      [to, c.to],
      [bf, c.bf],
      [bt, c.bt],
    ]) {
      const r = git(root, ['ls-tree', tree, c.path]);
      assert.equal(r !== '', want !== null, `fixture: ${label(c)} in ${tree.slice(0, 8)}`);
    }
  }
  built = { root, cs, bf, bt, from, to };
  return built;
}

const norm = (hits) => hits.map((h) => JSON.stringify({ path: h.path, kind: h.kind, line: h.line, text: h.text })).sort();
const ofPath = (list, p) => list.filter((x) => x.path === p);
const rangesOf = (files, p) => files.find((f) => f.path === p)?.ranges ?? null;

function cli(root, bases) {
  patchState(root, (s) => {
    if (bases === undefined) delete s.gate.bases;
    else s.gate.bases = bases;
  });
  const weak = diffCli(root, ['weakened']);
  assert.ok(weak.json && Array.isArray(weak.json.hits), `gate-diff weakened: ${weak.stderr}${weak.stdout}`);
  const lines = diffCli(root, ['lines']);
  assert.ok(lines.json && Array.isArray(lines.json.files), `gate-diff lines: ${lines.stderr}${lines.stdout}`);
  return { hits: weak.json.hits, files: lines.json.files };
}

// ------------------------------------------------------------------ R-2, R-3

test('R-2 · R-3: Bf ≠ Bt — a path the item had changed is compared from → to; one it had not, Bt → to (and to = Bt gives nothing)', { timeout: 600000 }, () => {
  const { root, cs, bf, bt, from, to } = build();
  const got = cli(root, [bf, bt]);
  const viaFrom = weakenedHits(root, from, to);
  const viaBase = weakenedHits(root, bt, to);
  const linesFrom = diffLines(root, from, to);
  const linesBase = diffLines(root, bt, to);
  const wrong = [];
  for (const c of cs) {
    const itemChanged = c.from !== c.bf;
    const wantHits = norm(ofPath(itemChanged ? viaFrom : viaBase, c.path));
    const gotHits = norm(ofPath(got.hits, c.path));
    if (JSON.stringify(gotHits) !== JSON.stringify(wantHits)) wrong.push(`${itemChanged ? 'R-2' : 'R-3'} hits ${label(c)}: got ${gotHits.join(' ')} want ${wantHits.join(' ')}`);
    const wantRanges = rangesOf(itemChanged ? linesFrom : linesBase, c.path);
    const gotRanges = rangesOf(got.files, c.path);
    if (JSON.stringify(gotRanges) !== JSON.stringify(wantRanges)) wrong.push(`${itemChanged ? 'R-2' : 'R-3'} lines ${label(c)}: got ${JSON.stringify(gotRanges)} want ${JSON.stringify(wantRanges)}`);
    if (!itemChanged && c.to === c.bt) {
      if (gotHits.length) wrong.push(`R-3 to = Bt yet hits ${label(c)}: ${gotHits.join(' ')}`);
      if (gotRanges !== null) wrong.push(`R-3 to = Bt yet in lines ${label(c)}`);
    }
  }
  assert.deepEqual(wrong, [], `${wrong.length} of ${cs.length} paths break the rule`);
});

// ------------------------------------------------------------------ R-1

for (const [name, bases] of [
  ['Bf = Bt (both the old base)', (b) => [b.bf, b.bf]],
  ['Bf = Bt (both the new base)', (b) => [b.bt, b.bt]],
  ['Bf null', (b) => [null, b.bt]],
  ['Bt null', (b) => [b.bf, null]],
  ['both null', () => [null, null]],
  ['gate.bases absent', () => undefined],
  ['gate.bases shorter than the round', (b) => [b.bf]],
]) {
  test(`R-1: ${name} — weakened and lines are the plain from → to comparison`, { timeout: 600000 }, () => {
    const b = build();
    const got = cli(b.root, bases(b));
    assert.deepEqual(norm(got.hits), norm(weakenedHits(b.root, b.from, b.to)), 'weakened hits');
    const plain = diffLines(b.root, b.from, b.to).map((f) => ({ path: f.path, ranges: f.ranges })).sort((x, y) => x.path.localeCompare(y.path));
    assert.deepEqual(
      got.files.map((f) => ({ path: f.path, ranges: f.ranges })).sort((x, y) => x.path.localeCompare(y.path)),
      plain,
      'lines files',
    );
  });
}

test('R-1: gate-mutate --pending with no base for its photograph — the plan of the plain from → tree diff', { timeout: 600000 }, () => {
  const path = 'server/src/o/outro.service.ts';
  const { root } = newItem({ [path]: sourceBody(12) });
  toValidation(root);
  openRound(root);
  commitAll(root, 'item');
  git(root, ['checkout', '-q', 'development']);
  rewriteLines(root, path, 1, 3, 'd');
  commitAll(root, 'development anda');
  git(root, ['checkout', '-q', BRANCH]);
  git(root, ['merge', '-q', '--no-edit', 'development']);
  rewriteLines(root, path, 10, 10, 'a');
  for (const bases of [undefined, [null]]) {
    patchState(root, (s) => {
      delete s.gate.premutate;
      if (bases === undefined) delete s.gate.bases;
      else s.gate.bases = bases;
    });
    const r = mutate(root, ['--pending', '--dry-run']);
    assert.ok(r.json?.dryRun, `dry-run plan: ${r.stderr}${r.stdout}`);
    const from = state(root).gate.snapshots[0];
    const plain = planMutation(diffLines(root, from, snapshotTree(root)), loadPackages(root).entries);
    assert.deepEqual(r.json.packages, plain.packages, `packages with gate.bases ${JSON.stringify(bases)}`);
    assert.deepEqual(r.json.notMutated, plain.notMutated, 'notMutated');
  }
});

test('R-1: integrity.weakening with no testLock.base — the plain lock photograph → tree comparison', { timeout: 600000 }, () => {
  const merged = 'server/src/o/outro.spec.ts';
  const { root } = newItem({ [merged]: SPEC_BASE });
  patchState(root, (s) => delete s.testLock.base);
  commitAll(root, 'item');
  git(root, ['checkout', '-q', 'development']);
  dropLine(root, merged, 'expect(1)');
  commitAll(root, 'development anda');
  git(root, ['checkout', '-q', BRANCH]);
  git(root, ['merge', '-q', '--no-edit', 'development']);
  const plain = weakenedHits(root, state(root).testLock.snapshot, snapshotTree(root));
  assert.ok(plain.length > 0, 'fixture: the plain comparison sees the merged weakening');
  const w = factsCli(root).json?.integrity?.weakening;
  assert.ok(w, 'integrity.weakening is in the facts');
  assert.deepEqual(w.files, [...new Set(plain.map((h) => h.path))].sort(), 'weakening.files');
  assert.equal(w.hits, plain.length, 'weakening.hits');
});
