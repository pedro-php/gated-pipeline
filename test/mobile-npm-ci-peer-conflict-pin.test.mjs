// Item mobile-npm-ci-peer-conflict, AC-1 — the mobile install dry-run leaves the
// tree as it was. Rows come from specRows; cells are read by a small interpreter,
// never copied here. Rows a-d (the mobile app's own manifest and lockfile) and R-1
// check the source repository's app, so they are not run here.
// Run: node --test .claude/hooks/mobile-npm-ci-peer-conflict-pin.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { commandProgram } from './packages.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function spans(cell) {
  return [...String(cell ?? '').matchAll(/`([^`]*)`/g)].map((m) => m[1]);
}

function porcelain() {
  const r = spawnSync('git', ['status', '--porcelain', 'mobile/'], { cwd: REPO, encoding: 'utf8' });
  return r.stdout ?? '';
}
function dryRun(cmd) {
  const { program, args } = commandProgram(cmd);
  const r = spawnSync(program, args, { cwd: REPO, encoding: 'utf8', timeout: 5 * 60 * 1000 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

let memo;
function dryRunOnce(cmd) {
  if (!memo) {
    const before = porcelain();
    const run = dryRun(cmd);
    memo = { ...run, before, after: porcelain() };
  }
  return memo;
}

const WHAT = 'what is checked';

for (const row of specRows('mobile-npm-ci-peer-conflict', 'AC-1').filter((r) => r.ex === 'e')) {
  test(`AC-1.${row.ex}: ${row[WHAT]}`, () => {
    const r = dryRunOnce(spans(rowCommand())[0]);
    assert.equal(r.after, r.before);
  });
}

function rowCommand() {
  const a = specRows('mobile-npm-ci-peer-conflict', 'AC-1').find((r) => r.ex === 'a');
  return a?.[WHAT];
}
