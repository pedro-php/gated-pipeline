// `gated <tool> … --help` prints the tool's usage and exits 0 without running
// it: before 0.5.10 the flag was ignored and the tool ran, with its side
// effects (a FACTS file, a premutate record, a heavy-queue slot).
// Run: node scripts/run-tests.mjs cli-help.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { install, run, hook } from './kit.mjs';

const stateFile = (t) => join(t.project, '.claude', 'state', 'current.json');
const outDir = (t) => join(t.project, '.claude', 'state', 'out');
const listing = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);

function started() {
  const t = install();
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  const r = run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  assert.equal(r.status, 0, r.stderr);
  return t;
}

for (const argv of [
  ['gate-mechanic', '--help'],
  ['gate-mechanic', '--json', '--help'],
  ['gate-mechanic', '-h'],
  ['wf', 'round', 'premutate', '--help'],
  ['wf', 'round', 'premutate', '-h'],
  ['gate-mutate', '--pending', '--help'],
]) {
  test(`gated ${argv.join(' ')} prints usage and runs nothing`, () => {
    const t = started();
    const before = readFileSync(stateFile(t), 'utf8');
    const out = listing(outDir(t));
    const r = run(t, 'gated', argv);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /^usage: gated /m, r.stdout);
    assert.ok(r.stdout.includes(argv[0]), r.stdout);
    assert.equal(readFileSync(stateFile(t), 'utf8'), before, 'the item state is untouched');
    assert.deepEqual(listing(outDir(t)), out, 'no FACTS or other output was written');
  });
}

test('a --help after `--` belongs to the tool\'s own arguments: gated does not take it', () => {
  const t = started();
  // go-run refuses `--help` as a package name (no Go fork configured here either):
  // the point is that gated handed it on instead of printing its usage.
  const r = run(t, 'gated', ['go-run', 'test', '--', '--help']);
  assert.notEqual(r.status, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /^usage: gated /m, r.stdout);
});
