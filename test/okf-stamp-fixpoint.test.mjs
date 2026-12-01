// Feature pipeline-escreve-okf — one `okf-migrate --stamp` run is a fixed
// point (AC-8, R-1) also when the run itself changes a doc beyond its
// timestamp and link targets: a curated index that gains the `okf:index`
// block for a doc the item added, and a legacy INDEX.md the run renames.
// After the run the doc differs from the base, so it changed in the item
// (AC-24); stamping it in the same run keeps `--check --stamp` at changed: 0,
// which is what `wf.mjs finish` asks.
// Run: node --test .claude/hooks/okf-stamp-fixpoint.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { NOW, NOW_ISO, curatedIndex, get, gitFixture, okDoc, okfMigrate, put, readFm, rm } from './okf-pipeline2-kit.test.mjs';

const LATER = new Date(NOW.getTime() + 3600_000);
const tsOf = (root, rel) => readFm(get(root, rel) ?? '')?.data.timestamp;

test('AC-8 / R-1: a curated index that the stamp run extends with the okf:index block is stamped in that run, and the next --check --stamp gives changed: 0', async () => {
  const { migrateBundle } = await okfMigrate();
  const fx = await gitFixture({ docs: { 'knowledge/index.md': curatedIndex('knowledge/', ['/knowledge/a.md', '/knowledge/b.md']) } });
  try {
    const before = get(fx.root, 'knowledge/index.md');
    assert.ok(!before.includes('okf:index'), 'fixture: the curated index links every doc at the base');
    put(fx.root, 'knowledge/novo.md', okDoc('knowledge/novo.md'));
    migrateBundle({ root: fx.root, stamp: true, now: NOW });
    assert.ok(get(fx.root, 'knowledge/index.md').includes('<!-- okf:index:start -->'), 'the run added the okf:index block');
    assert.equal(tsOf(fx.root, 'knowledge/index.md'), NOW_ISO, 'the curated index the run changed is stamped');
    const again = migrateBundle({ root: fx.root, check: true, stamp: true, now: LATER });
    assert.equal(again.changed, 0, `second run changes nothing: ${JSON.stringify(again.files)}`);
  } finally {
    rm(fx.dir);
  }
});

test('AC-8 / R-1: a legacy INDEX.md the stamp run renames to index.md is stamped in that run, and the next --check --stamp gives changed: 0', async () => {
  const { migrateBundle } = await okfMigrate();
  const fx = await gitFixture({
    docs: { 'knowledge/index.md': curatedIndex('knowledge/', ['/knowledge/a.md', '/knowledge/b.md']) },
    beforeCommit: (root) => renameSync(join(root, 'knowledge', 'index.md'), join(root, 'knowledge', 'INDEX.md')),
  });
  try {
    assert.ok(get(fx.root, 'knowledge/INDEX.md') !== null, 'fixture: the base holds the legacy name');
    migrateBundle({ root: fx.root, stamp: true, now: NOW });
    assert.equal(get(fx.root, 'knowledge/INDEX.md'), null, 'renamed away');
    assert.equal(tsOf(fx.root, 'knowledge/index.md'), NOW_ISO, 'the renamed index is stamped');
    const again = migrateBundle({ root: fx.root, check: true, stamp: true, now: LATER });
    assert.equal(again.changed, 0, `second run changes nothing: ${JSON.stringify(again.files)}`);
  } finally {
    rm(fx.dir);
  }
});

test('AC-8: a doc the stamp run leaves as it is, unchanged since the base, keeps its timestamp', async () => {
  const { migrateBundle } = await okfMigrate();
  const fx = await gitFixture({ docs: { 'knowledge/index.md': curatedIndex('knowledge/', ['/knowledge/a.md', '/knowledge/b.md']) } });
  try {
    const before = get(fx.root, 'knowledge/index.md');
    const res = migrateBundle({ root: fx.root, stamp: true, now: NOW });
    assert.equal(res.changed, 0, `nothing to stamp: ${JSON.stringify(res.files)}`);
    assert.equal(get(fx.root, 'knowledge/index.md'), before);
  } finally {
    rm(fx.dir);
  }
});
