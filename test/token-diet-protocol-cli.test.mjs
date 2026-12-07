// Feature token-diet — the protocol through `wf.mjs`: `wf.mjs protocol [<id>]`
// (AC-3), the `protocol` key of an accepted `wf.mjs stage <next>` (AC-4) and
// of `wf.mjs start` (AC-5), and the mapping rule (R-6).
//
// Fixtures: git repos in os.tmpdir() with the hooks (test-kit) and a copy of
// the real `.claude/skills/_pipeline/` — the slices `wf.mjs` reads.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-protocol-cli.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import * as slices from './protocol-slices.mjs';
import { approveSpec, featureDoc, preValidation, recordLots, write } from './test-kit.mjs';
import { absent, argv, cleanup, fixtureEnv, fixtureRepo, list, none, ok, patchState, state, unwrap, walkItem, wfx } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const sliceText = (root, id) => {
  assert.equal(typeof slices.sliceText, 'function', 'protocol-slices.mjs exports sliceText(root, id)');
  return slices.sliceText(root, id);
};

// ------------------------------------------------------------------- AC-3

for (const row of specRows('token-diet', 'AC-3')) {
  test(`AC-3.${row.ex}: wf ${row.arguments} (active: ${row['active item']}) → exit ${row['expected: exit']}`, () => {
    const root = fixtureRepo({}, { mutation: false });
    const active = /^`([a-z0-9-]+)` in `(\w+)`$/.exec(String(row['active item']).trim());
    if (active) {
      ok(wfx(root, ['start', active[1], 'feature']), `wf start ${active[1]}`);
      patchState(root, (s) => {
        s.stage = active[2];
      });
    } else assert.equal(String(row['active item']).trim(), 'none', `"active item" understood: ${row['active item']}`);

    const r = wfx(root, argv(row.arguments));
    assert.equal(r.status, Number(row['expected: exit']), `exit: ${r.stderr}`);
    if (!none(row['expected: stdout starts with'])) {
      assert.ok(r.stdout.startsWith(unwrap(row['expected: stdout starts with'])), `stdout starts with ${row['expected: stdout starts with']}: ${r.stdout.slice(0, 80)}`);
      assert.equal(r.json, null, 'plain text, not JSON');
    }
    if (!none(row['expected: stderr contains'])) assert.ok(r.stderr.includes(unwrap(row['expected: stderr contains'])), `stderr: ${r.stderr}`);
    if (!none(row['expected: ids marked with *'])) {
      const lines = r.stdout.split('\n').filter(Boolean);
      const marked = lines.filter((l) => l.endsWith(' *')).map((l) => l.split(' ')[0]);
      // The listing follows SLICE_IDS; the cell names the set of marked ids.
      assert.deepEqual([...marked].sort(), list(row['expected: ids marked with *']).sort(), `marked: ${JSON.stringify(marked)}`);
      // One line per slice, in SLICE_IDS order: `<id> <bytes> <first line>`.
      const ids = [...(slices.SLICE_IDS ?? [])];
      assert.ok(ids.length > 0, 'SLICE_IDS lists the slices');
      assert.equal(lines.length, ids.length, 'one line per slice');
      ids.forEach((id, i) => {
        const text = sliceText(root, id);
        const want = `${id} ${Buffer.byteLength(text)} ${text.split('\n')[0]}`;
        assert.equal(lines[i].replace(/ \*$/, ''), want);
      });
    }
  });
}

// ------------------------------------------------------------------- AC-4

// Walk an item of `type` to `from`; returns what the move needs.
function itemAt(root, type, from, env) {
  const run = (args) => wfx(root, args, env);
  if (from === 'specs') {
    walkItem(root, { type, stage: 'specs', env });
    approveSpec(root, run);
    return;
  }
  walkItem(root, { type, stage: from, env });
}

// The args of the move `from → to`, with what the row adds.
function moveArgs(root, row, from, to, env) {
  const run = (args) => wfx(root, args, env);
  const rewind = /`--rewind "([^"]+)"`/.exec(row.move);
  if (rewind) return ['stage', to, '--rewind', rewind[1]];
  // agent-split-token-cut AC-7: the move needs the run-split plan of the stage left.
  if (to === 'implementation') {
    if (row.kind !== 'hotfix') recordLots(run, 'test-writer', featureDoc());
    return ['stage', to, '--no-red-check', 'fixture without tests'];
  }
  if (to === 'validation' && row.kind !== 'hotfix') {
    recordLots(run, 'implementer', featureDoc());
    return preValidation(run);
  }
  return ['stage', to];
}

for (const row of specRows('token-diet', 'AC-4')) {
  const move = /^`(\w+)` → `(\w+)`/.exec(String(row.move).trim());
  test(`AC-4.${row.ex}: ${row.kind} ${row.move} → exit ${row['expected: exit']}, slices ${row['expected: `protocol.slices`']}, more ${row['expected: `protocol.more`']}`, () => {
    assert.ok(move, `"move" understood: ${row.move}`);
    const [, from, to] = move;
    const root = fixtureRepo();
    const env = fixtureEnv(root);
    itemAt(root, row.kind, from, env);
    assert.equal(state(root)?.stage, from, `fixture is at ${from}`);
    const missing = /with `([^`]+)` absent/.exec(row.move);
    if (missing) rmSync(join(root, '.claude', 'skills', '_pipeline', missing[1]), { force: true });
    const args = moveArgs(root, row, from, to, env);
    const r = wfx(root, args, env);
    assert.equal(r.status, Number(row['expected: exit']), `wf ${args.join(' ')}: ${r.stderr}`);
    if (Number(row['expected: exit']) !== 0) {
      assert.equal(r.json, null, 'a refused move prints no JSON');
      assert.equal(state(root)?.stage, from, 'state untouched');
      assert.ok(absent(row['expected: `protocol.slices`']) && absent(row['expected: `protocol.more`']));
      return;
    }
    const p = r.json?.protocol;
    assert.ok(p, `the reply carries protocol: ${r.stdout.slice(0, 200)}`);
    const want = list(row['expected: `protocol.slices`']);
    assert.deepEqual(p.slices, want, 'protocol.slices');
    assert.deepEqual(p.more, list(row['expected: `protocol.more`']), 'protocol.more');
    assert.equal(p.markdown, want.map((id) => sliceText(root, id)).join('\n\n'), 'protocol.markdown = the slices joined by a blank line');
  });
}

// ------------------------------------------------------------------- AC-5

for (const row of specRows('token-diet', 'AC-5')) {
  test(`AC-5.${row.ex}: wf ${row.command} (${row.state}) → exit ${row['expected: exit']}, slices ${row['expected: `protocol.slices`']}`, () => {
    const root = fixtureRepo({}, { mutation: false });
    const st = String(row.state).trim();
    const active = /^`([a-z0-9-]+)` active$/.exec(st);
    if (active) ok(wfx(root, ['start', active[1], 'feature']), `wf start ${active[1]}`);
    else assert.equal(st, 'no active item', `state understood: ${st}`);
    const r = wfx(root, argv(row.command));
    assert.equal(r.status, Number(row['expected: exit']), r.stderr);
    if (absent(row['expected: `protocol.slices`'])) {
      assert.equal(r.json?.protocol, undefined, 'no protocol on a refused start');
      return;
    }
    const want = list(row['expected: `protocol.slices`']);
    assert.deepEqual(r.json?.protocol?.slices, want);
    assert.equal(r.json?.protocol?.markdown, want.map((id) => sliceText(root, id)).join('\n\n'));
  });
}

// ------------------------------------------------------------------- R-6

// Every reply of start / stage along each lane, including a rewind.
test('R-6: for feature, fix and hotfix, every start/stage reply has protocol.slices ≠ ∅ and slices ∪ more ⊆ SLICE_IDS', () => {
  const replies = [];
  for (const type of ['feature', 'fix', 'hotfix']) {
    const root = fixtureRepo();
    const env = fixtureEnv(root);
    const run = (args) => wfx(root, args, env);
    const step = (args) => {
      const r = ok(run(args), `${type}: wf ${args.join(' ')}`);
      replies.push([type, args.join(' '), r.json]);
    };
    step(type === 'hotfix' ? ['start', 'r6', 'hotfix', 'small'] : ['start', 'r6', type]);
    if (type !== 'hotfix') {
      walkDoc(root);
      approveSpec(root, run);
      step(['stage', 'tests']);
    }
    if (type !== 'hotfix') recordLots(run, 'test-writer', featureDoc());
    step(['stage', 'implementation', '--no-red-check', 'fixture without tests']);
    if (type !== 'hotfix') recordLots(run, 'implementer', featureDoc());
    step(type === 'hotfix' ? ['stage', 'validation'] : preValidation(run));
    step(['stage', 'implementation', '--rewind', 'fixture rewind']);
    step(type === 'hotfix' ? ['stage', 'validation'] : preValidation(run));
    step(['stage', 'docs']);
  }
  const ids = [...(slices.SLICE_IDS ?? [])];
  assert.ok(ids.length > 0, 'SLICE_IDS lists the slices');
  for (const [type, what, json] of replies) {
    const p = json?.protocol;
    assert.ok(Array.isArray(p?.slices) && p.slices.length > 0, `${type} ${what}: protocol.slices not empty`);
    for (const id of [...p.slices, ...(p.more ?? [])]) assert.ok(ids.includes(id), `${type} ${what}: ${id} ∈ SLICE_IDS`);
  }
});

// The default fixture doc (test-kit featureDoc passes every specs → tests check).
function walkDoc(root) {
  const doc = state(root)?.artifacts?.doc;
  assert.ok(doc, 'fixture: item doc named');
  write(root, doc, featureDoc());
}
