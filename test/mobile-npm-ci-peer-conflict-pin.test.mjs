// Item mobile-npm-ci-peer-conflict, AC-1 / R-1 — the mobile installs clean:
// react-dom pinned to the react version, direct dependency, in manifest and lockfile.
// Rows come from specRows; cells are read by a small interpreter, never copied here.
// Run: node --test .claude/hooks/mobile-npm-ci-peer-conflict-pin.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
function readJson(rel) {
  try {
    return JSON.parse(readFileSync(join(REPO, rel), 'utf8'));
  } catch {
    return {};
  }
}
const manifest = () => readJson('mobile/package.json');
const lock = () => readJson('mobile/package-lock.json');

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

for (const row of specRows('mobile-npm-ci-peer-conflict', 'AC-1')) {
  const what = row['o que se confere'];
  const expected = spans(row['esperado']).find((s) => /^\d+\./.test(s));
  test(`AC-1.${row.ex}: ${what}`, () => {
    switch (row.ex) {
      case 'a': {
        const r = dryRunOnce(spans(what)[0]);
        assert.equal(r.status, 0, r.out.slice(-600));
        assert.ok(!r.out.includes('ERESOLVE'), 'output has ERESOLVE');
        break;
      }
      case 'b':
        assert.equal(manifest().dependencies?.['react-dom'], expected);
        break;
      case 'c': {
        const e = lock().packages?.['node_modules/react-dom'];
        assert.equal(e?.version, expected);
        assert.notEqual(e?.peer, true);
        break;
      }
      case 'd':
        assert.equal(lock().packages?.['']?.dependencies?.['react-dom'], expected);
        break;
      case 'e': {
        const r = dryRunOnce(spans(rowCommand())[0]);
        assert.equal(r.after, r.before);
        break;
      }
      default:
        assert.fail(`unknown row ${row.ex}`);
    }
  });
}

function rowCommand() {
  const a = specRows('mobile-npm-ci-peer-conflict', 'AC-1').find((r) => r.ex === 'a');
  return a?.['o que se confere'];
}

test('R-1: react-dom is pinned to the react version in manifest and lockfile', () => {
  const deps = manifest().dependencies;
  const pk = lock().packages;
  assert.ok(deps?.['react'], 'react is a dependency');
  assert.equal(deps?.['react-dom'], deps?.['react']);
  assert.equal(pk?.['node_modules/react-dom']?.version, pk?.['node_modules/react']?.version);
  assert.equal(pk?.['node_modules/react-dom']?.version, deps?.['react']);
});
