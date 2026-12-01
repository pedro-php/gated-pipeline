// Fix merge-question-asked-twice — run `merge`: mergeApproved resolves a
// conflict restricted to files okf-migrate regenerates and to `timestamp:`
// lines (AC-1, R-2), refuses any other conflict with nothing changed (AC-2),
// and never moves the branch (R-1). Fixtures: merge-question-asked-twice-kit.
// Run: node --test .claude/hooks/merge-question-asked-twice-merge.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { git } from './test-kit.mjs';
import { spans } from './okf-kit.test.mjs';
import { mulberry32 } from './okf-kit.test.mjs';
import {
  BR, OVERRIDE, CARD, ac1, ac2, build, approve, merge, head, parents, markerHits, treeErrors, snapshot, stampOf, stampWinner, stampPlan,
  readDoc, outsideBlock, cleanup,
} from './merge-question-asked-twice-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const SLUG = 'merge-question-asked-twice';
const isOverride = (cell) => /mesmo assim/.test(cell);
const approveFor = (root, sha, cell) =>
  isOverride(cell) ? approve(root, sha, { override: OVERRIDE, decision: 'NÃO MERGEAR' }) : approve(root, sha);

// ------------------------------------------------------------------- AC-1

for (const row of specRows('merge-question-asked-twice', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['conflito no merge']} → ok ${row['esperado: ok']}, okfResolved ${row['esperado: okfResolved']}`, async () => {
    const wantOk = JSON.parse(row['esperado: ok']);
    const wantResolved = /^vazio/.test(row['esperado: okfResolved']) ? [] : spans(row['esperado: okfResolved']);
    const { root, sha } = build(ac1[row.ex]);
    approveFor(root, sha, row['aprovação']);
    const devBefore = head(root);
    const branchBefore = head(root, BR);
    const baseIndex = readDoc(root, 'docs/index.md');

    const r = await merge(root, isOverride(row['aprovação']) ? 'NÃO MERGEAR' : 'MERGE');

    assert.deepEqual(r.okfResolved, wantResolved, `okfResolved (${row['esperado: conteúdo']}): ${r.reason ?? ''}`);
    assert.equal(r.ok, wantOk, `ok: ${r.reason ?? ''}`);
    // development gets a --no-ff merge commit [development pinned, X]; the branch stays at X.
    const now = head(root);
    assert.notEqual(now, devBefore, 'development moved');
    assert.deepEqual(parents(root, now), [devBefore, sha], 'merge commit parents');
    assert.equal(head(root, BR), branchBefore, 'the branch stays at X');
    assert.equal(branchBefore, sha);
    assert.deepEqual(markerHits(root), [], 'no conflict marker in docs/ of the commit');
    assert.deepEqual(treeErrors(root, 'refs/heads/development'), [], 'okf-check --structure of the commit is clean');
    assert.equal(git(root, ['status', '--porcelain']), '', 'the checkout carries the merged tree');

    const log = () => readDoc(root, 'docs/log.md');
    const fixesIndex = () => readDoc(root, 'docs/fixes/index.md');
    switch (row.ex) {
      case 'a':
        for (const f of ['2026-01-02-br', '2026-01-03-dev', '2026-01-01-base']) {
          assert.ok(log().includes(`/fixes/${f}.md`), `log.md lists ${f}`);
          assert.ok(fixesIndex().includes(`/fixes/${f}.md`), `fixes/index.md lists ${f}`);
        }
        break;
      case 'b': {
        const idx = readDoc(root, 'docs/index.md');
        assert.equal(outsideBlock(idx), outsideBlock(baseIndex), 'curated text outside the okf:index block is the same as both sides');
        for (const f of ['b1', 'd1']) assert.ok(idx.includes(`/${f}.md`), `the block lists ${f}.md`);
        break;
      }
      case 'c':
      case 'd':
      case 'g': {
        const dev = /timestamp: (.*)\n/.exec(git(root, ['show', `${devBefore}:${CARD}`]))[1];
        const br = /timestamp: (.*)\n/.exec(git(root, ['show', `${sha}:${CARD}`]))[1];
        const want = stampWinner(dev, br);
        assert.equal(stampOf(root), want, `timestamp: ${row['esperado: conteúdo']}`);
        if (row.ex === 'g') assert.equal(stampOf(root), dev, 'same instant: the development side');
        if (row.ex !== 'g') {
          const body = readDoc(root, CARD);
          assert.ok(body.includes('linha um, na branch.') && body.includes('linha quatro, em development.'), 'body has the changes of both sides');
        }
        break;
      }
      case 'e':
        assert.equal(readDoc(root, 'server/src/x.ts'), 'd\n');
        break;
      case 'f': {
        const want = spans(row['esperado: conteúdo'])[1];
        assert.equal(want, 'clean (override)');
        assert.equal(r.okf, want, 'okf field');
        break;
      }
      default:
        assert.fail(`no assertion for AC-1.${row.ex}`);
    }
  });
}

// ------------------------------------------------------------------- AC-2

for (const row of specRows('merge-question-asked-twice', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['conflito no merge']} → ok ${row['esperado: ok']}, reason starts with ${row['esperado: reason começa com']}`, async () => {
    const plan = ac2[row.ex];
    const { root, sha } = build(plan);
    if (row.ex === 'j') approve(root, sha, { override: OVERRIDE, decision: 'NÃO MERGEAR' });
    else approve(root, sha);
    const before = snapshot(root);

    const r = await merge(root, row.ex === 'j' ? 'NÃO MERGEAR' : 'MERGE');

    assert.deepEqual(r.okfUnresolved, plan.unresolved, `okfUnresolved: ${r.reason ?? ''}`);
    assert.equal(r.ok, JSON.parse(row['esperado: ok']), 'refused');
    assert.ok(String(r.reason).startsWith(row['esperado: reason começa com']), `reason: ${r.reason}`);
    assert.deepEqual(snapshot(root), before, 'development, branch, index and working tree are as they were');
    assert.equal(head(root, BR), sha);
  });
}

// ------------------------------------------------------------------- properties

const int = (rnd, n) => Math.floor(rnd() * n);
const pickOf = (rnd, arr) => arr[int(rnd, arr.length)];
// Random ISO instants in Z or offset form (the same instant at times).
function randStamp(rnd, baseMs) {
  const ms = baseMs + int(rnd, 5) * 3600_000;
  const off = pickOf(rnd, [0, -180, 60, 330]);
  const t = new Date(ms + off * 60_000);
  const iso = t.toISOString().slice(0, 19);
  const sign = off < 0 ? '-' : '+';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return off === 0 ? `${iso}Z` : `${iso}${sign}${hh}:${mm}`;
}
function randomResolvable(rnd) {
  const kind = int(rnd, 5);
  if (kind < 2) {
    const base = Date.parse('2026-02-01T00:00:00Z') + int(rnd, 20) * 86400_000;
    return { plan: stampPlan(randStamp(rnd, base), randStamp(rnd, base), { diff3: rnd() < 0.5, bodies: rnd() < 0.5 }), label: 'carimbo' };
  }
  return { plan: ac1[pickOf(rnd, ['a', 'b', 'e', 'f'])], label: 'regenerado' };
}

test('R-1: for every mergeApproved run (merged or refused) refs/heads/<branch> is the same before and after', async () => {
  const rnd = mulberry32(20261029);
  for (let k = 0; k < 10; k++) {
    const resolvable = rnd() < 0.5;
    const plan = resolvable ? randomResolvable(rnd).plan : ac2[pickOf(rnd, Object.keys(ac2))];
    const { root, sha } = build(plan);
    approve(root, sha);
    const before = head(root, BR);
    const r = await merge(root);
    assert.equal(head(root, BR), before, `case ${k}: the branch ref is unchanged (ok ${r.ok})`);
    assert.equal(before, sha);
    // The run reports what it did with the conflicts (new fields), merged or refused.
    assert.ok(r.ok ? Array.isArray(r.okfResolved) : Array.isArray(r.okfUnresolved), `case ${k}: result carries okfResolved / okfUnresolved: ${JSON.stringify(r).slice(0, 300)}`);
    assert.equal(r.ok, resolvable, `case ${k}: ${resolvable ? 'merged' : 'refused'}: ${r.reason ?? ''}`);
  }
});

test('R-2: every merge commit mergeApproved creates has parents [development pinned, approved sha] and no conflict marker in docs/', async () => {
  const rnd = mulberry32(20261030);
  for (let k = 0; k < 10; k++) {
    const { plan, label } = randomResolvable(rnd);
    const { root, sha } = build(plan);
    approve(root, sha);
    const devBefore = head(root);
    const r = await merge(root);
    assert.equal(r.ok, true, `case ${k} (${label}): merged: ${r.reason ?? ''}`);
    assert.ok(Array.isArray(r.okfResolved), `case ${k}: okfResolved is reported`);
    const now = head(root);
    assert.deepEqual(parents(root, now), [devBefore, sha], `case ${k}: parents`);
    assert.deepEqual(markerHits(root), [], `case ${k}: no conflict marker in docs/`);
    if (label === 'carimbo') {
      const dev = /timestamp: (.*)\n/.exec(git(root, ['show', `${devBefore}:${CARD}`]))[1];
      const br = /timestamp: (.*)\n/.exec(git(root, ['show', `${sha}:${CARD}`]))[1];
      assert.equal(stampOf(root), stampWinner(dev, br), `case ${k}: later instant wins, tie to development`);
    }
  }
});

// ------------------------------------------------------------------- stale index stat

import { readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { write } from './test-kit.mjs';

// Move the mtime of `rel` in the checkout, bytes untouched: only the cached
// stat of the index goes stale.
const touch = (root, rel) => {
  const t = new Date(Date.now() + 5000);
  utimesSync(join(root, rel), t, t);
};

test('merge-question-asked-twice AC-1 — resolving path merges when a resolved file was touched with the same bytes', async () => {
  const { root, sha } = build(ac1.a);
  approve(root, sha);
  const devBefore = head(root);
  const bytes = readFileSync(join(root, 'docs/log.md'));
  touch(root, 'docs/log.md');
  touch(root, 'docs/fixes/index.md');
  assert.ok(readFileSync(join(root, 'docs/log.md')).equals(bytes), 'fixture: same bytes, only the stat changed');

  const r = await merge(root);

  assert.equal(r.ok, true, `merged: ${r.reason ?? ''}`);
  assert.deepEqual(r.okfResolved, ['docs/fixes/index.md', 'docs/log.md'], 'the resolving path was taken');
  assert.deepEqual(parents(root, head(root)), [devBefore, sha], 'merge commit [development pinned, approved sha]');
  assert.equal(head(root, BR), sha, 'the branch stays at the approved sha');
  assert.deepEqual(markerHits(root), [], 'no conflict marker in docs/');
  assert.equal(git(root, ['status', '--porcelain']), '', 'the checkout carries the merged tree');
  for (const f of ['2026-01-02-br', '2026-01-03-dev']) assert.ok(readDoc(root, 'docs/log.md').includes(`/fixes/${f}.md`), `log.md lists ${f}`);
});

test('merge-question-asked-twice AC-4 — resolving path still refuses a resolved file with a real uncommitted change, development unchanged', async () => {
  const { root, sha } = build(ac1.a);
  approve(root, sha);
  const devBefore = head(root);
  // One resolved file only touched (refreshable), the other really changed.
  touch(root, 'docs/fixes/index.md');
  write(root, 'docs/log.md', readDoc(root, 'docs/log.md') + '\nrascunho local\n');
  const localBytes = readFileSync(join(root, 'docs/log.md'));
  const before = snapshot(root);

  const r = await merge(root);

  assert.equal(r.ok, false, `refused: ${JSON.stringify(r)}`);
  assert.ok(String(r.reason).startsWith('git merge falhou'), `reason: ${r.reason}`);
  assert.equal(head(root), devBefore, 'development unchanged');
  assert.equal(head(root, BR), sha, 'the branch stays at the approved sha');
  assert.deepEqual(snapshot(root), before, 'head, index, status and local files unchanged');
  assert.ok(readFileSync(join(root, 'docs/log.md')).equals(localBytes), 'docs/log.md keeps its local bytes');
});
