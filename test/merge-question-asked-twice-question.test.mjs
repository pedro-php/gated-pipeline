// Fix merge-question-asked-twice — AC-3 and R-3: `wf.mjs merge-question`
// computes the merge first and refuses (stderr, exit 1) when it would conflict
// in files the resolver does not handle; it never touches refs, index or tree.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-question-asked-twice-question.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { git, wf } from './test-kit.mjs';
import { build, ac1, ac2, cleanup, snapshot, head, BR } from './merge-question-asked-twice-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const noop = () => {};
// Scenario of each AC-3 row (the plans name the conflicts git must report).
const scenario = {
  a: () => build({ conflicts: [], branch: noop, dev: (r) => ac1.e.dev(r) }),
  b: () => build(ac1.f),
  c: () => build(ac2.a),
  d: () => build(ac2.e),
  e: () => {
    const fx = build({ conflicts: [], branch: noop, dev: (r) => ac1.e.dev(r) });
    git(fx.root, ['branch', '-f', BR, 'development']);
    return { root: fx.root, sha: head(fx.root, BR) };
  },
  f: () => {
    const fx = build({ conflicts: [], branch: noop, dev: (r) => ac1.e.dev(r) });
    git(fx.root, ['checkout', '-q', BR]);
    git(fx.root, ['branch', '-D', 'development']);
    return fx;
  },
};

// snapshot() reads refs/heads/development, absent in scenario f.
const snap = (root) => {
  try {
    return snapshot(root);
  } catch {
    return git(root, ['status', '--porcelain=v1', '-uall']);
  }
};

const ticks = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

for (const row of specRows('merge-question-asked-twice', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['merge of the branch into development']}`, () => {
    const { root, sha } = scenario[row.ex]();
    const r = wf(root, ['merge-question', BR]);
    const exit = row['expected: exit'];
    if (exit === '0') assert.equal(r.status, 0, r.stderr);
    else {
      assert.ok(exit.startsWith('≠'), exit);
      assert.notEqual(r.status, 0);
    }
    const out = row['expected: stdout'];
    if (out === 'empty') assert.equal(r.stdout.trim(), '', 'a refusal prints no question');
    else {
      assert.equal(r.stdout.trim().split('\n').length, 1, `one JSON line: ${r.stdout}`);
      assert.match(r.json.question, new RegExp(`^Merge ${BR} @ ${sha.slice(0, 8)} into development\\? Page: \\S`));
    }
    const cites = row['expected: message cites'];
    if (cites !== '—') {
      const [pos, neg = ''] = cites.split(' and not ');
      for (const t of ticks(pos)) assert.ok(r.stderr.includes(t), `stderr names ${t}: ${r.stderr}`);
      for (const t of ticks(neg)) assert.ok(!r.stderr.includes(t), `stderr does not name ${t}: ${r.stderr}`);
      assert.notEqual(r.stderr.trim(), '');
    }
  });
}

test('R-3: merge-question leaves refs, index and working tree as they were, in every AC-3 scenario', () => {
  for (const ex of Object.keys(scenario)) {
    const { root } = scenario[ex]();
    const before = { snap: snap(root), refs: git(root, ['for-each-ref']), index: git(root, ['ls-files', '-s']) };
    const r = wf(root, ['merge-question', BR]);
    // the merge was really computed: the unresolvable conflict is refused
    if (ex === 'c' || ex === 'd') assert.notEqual(r.status, 0, `scenario ${ex}: the merge computation ran and refused`);
    assert.deepEqual(snap(root), before.snap, `scenario ${ex}: snapshot`);
    assert.equal(git(root, ['for-each-ref']), before.refs, `scenario ${ex}: refs`);
    assert.equal(git(root, ['ls-files', '-s']), before.index, `scenario ${ex}: index`);
  }
});
