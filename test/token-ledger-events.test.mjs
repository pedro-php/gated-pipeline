// Feature token-ledger — AC-4: `wf.mjs` appends one line to stage-events.jsonl
// on every accepted start / stage / round start / finish / bail; a refused
// command writes nothing; a log failure never refuses the command.
// Run: node --test .claude/hooks/token-ledger-events.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, wf, walkTo, openRound, write } from './test-kit.mjs';
import { appendStageEvent } from './stage-events.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const NOW = '2026-11-11T12:00:00.000Z';
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const cleanup = [];
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'tl-events-'));
  cleanup.push(d);
  return d;
};
process.on('exit', () => {
  for (const d of cleanup) {
    try {
      chmodSync(d, 0o700);
      chmodSync(join(d, 'ro'), 0o700);
    } catch {
      /* best effort */
    }
    rmSync(d, { recursive: true, force: true });
  }
});

// Splits a command cell like `bail "user complained"` into argv.
const argvOf = (cell) => [...cell.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
const readLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const field = (cell, name) => new RegExp(`${name}: ([\\w-]+)`).exec(cell)?.[1];

function assertShape(line, want) {
  assert.ok(Buffer.byteLength(line) < 4096, 'a line stays under 4096 bytes');
  const e = JSON.parse(line);
  assert.deepEqual(Object.keys(e).sort(), ['at', 'event', 'round', 'slug', 'stage', 'startToken']);
  assert.equal(typeof e.slug, 'string');
  assert.ok(typeof e.startToken === 'string' && e.startToken.length > 0, 'startToken is set');
  assert.ok(e.round === null || Number.isInteger(e.round), 'round is an integer or null');
  assert.match(e.at, ISO);
  assert.equal(e.at, NOW, 'at follows TOKEN_LEDGER_NOW');
  if (want.event) assert.equal(e.event, want.event);
  if (want.stage) assert.equal(e.stage, want.stage);
  if (want.round) assert.equal(e.round, Number(want.round));
  return e;
}

// Brings a fixture to the state the row's command runs in.
function setup(ex, env) {
  const root = makeRepo();
  cleanup.push(root);
  if (ex === 'a' || ex === 'b') return root;
  if (ex === 'd') {
    assert.equal(wf(root, ['start', 'x', 'feature'], env).status, 0);
    return root;
  }
  if (ex === 'e') {
    walkTo(root, 'validation', 'fix', env);
    const first = openRound((a) => wf(root, a, env));
    assert.equal(first.status, 0, `round 1: ${first.stderr}`);
    write(root, 'bump.txt', 'round 2\n');
    return root;
  }
  walkTo(root, ex === 'h' || ex === 'i' ? 'validation' : 'implementation', 'hotfix', env);
  if (ex === 'f') {
    assert.equal(wf(root, ['bail', 'setup'], env).status, 0);
    // Not about the `## Origin` check (defect-origin-trace AC-5): drop the mark.
    const statePath = join(root, '.claude', 'state', 'current.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    delete state.origin;
    writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  }
  return root;
}

for (const row of specRows('token-ledger', 'AC-4')) {
  const cmd = row['command'];
  const outcome = row['command result'];
  const wantCell = row['expected: log line'];
  const skip = isRoot && row.ex === 'h' ? 'root ignores directory permissions' : false;
  test(`AC-4 ${row.ex}: ${cmd} (${outcome}) → ${wantCell}`, { skip }, () => {
    const sandbox = scratch();
    const setupDir = join(sandbox, 'setup-log');
    const logDir = row.ex === 'h' ? join(sandbox, 'ro') : row.ex === 'i' ? join(sandbox, 'new', 'log') : join(sandbox, 'log');
    const file = join(logDir, 'stage-events.jsonl');
    const inSetup = row.ex === 'h' || row.ex === 'i' ? setupDir : logDir;
    const root = setup(row.ex, { GATE_STATS_DIR: inSetup, TOKEN_LEDGER_NOW: NOW });
    if (row.ex === 'h') {
      mkdirSync(logDir, { mode: 0o700 });
      chmodSync(logDir, 0o500);
    }
    const env = { GATE_STATS_DIR: logDir, TOKEN_LEDGER_NOW: NOW };
    const before = readLines(file).length;
    const args = argvOf(cmd);
    // `finish` of a fixture has no published page: the waiver flag opens it.
    const full = row.ex === 'f' ? [...args, '--no-summary', 'fixture without page'] : args;
    const r = row.ex === 'e' ? openRound((a) => wf(root, a, env)) : wf(root, full, env);
    if (row.ex === 'e') assert.deepEqual(args, ['round', 'start']);
    const lines = readLines(file).slice(before);

    if (/refused/.test(outcome)) {
      assert.notEqual(r.status, 0, 'the command is refused');
      assert.equal(lines.length, 0, 'a refused command writes nothing');
      return;
    }
    assert.equal(r.status, 0, `accepted: ${r.stderr}`);
    if (row.ex === 'h') {
      assert.match(r.stderr, /stage-events: not written \(EACCES\)/);
      assert.equal(lines.length, 0);
      return;
    }
    assert.equal(lines.length, 1, 'one line per accepted command');
    const e = assertShape(lines[0], { event: field(wantCell, 'event'), stage: field(wantCell, 'stage'), round: field(wantCell, 'round') });
    assert.equal(e.event, args[0]);
    assert.equal(statSync(file).mode & 0o777, 0o600, 'file mode 0600');
    assert.equal(statSync(logDir).mode & 0o777, 0o700, 'directory mode 0700');
    if (args[0] === 'bail') {
      assert.ok(!lines[0].includes(args[1]), 'the bail reason is never written');
      assert.deepEqual(Object.keys(JSON.parse(lines[0])).sort(), ['at', 'event', 'round', 'slug', 'stage', 'startToken'], 'no other text');
    }
  });
}

test('AC-4 appendStageEvent: one 0600 line per call, directory created 0700, never the bail reason', () => {
  const sandbox = scratch();
  const dir = join(sandbox, 'a', 'b');
  const prev = { dir: process.env.GATE_STATS_DIR, now: process.env.TOKEN_LEDGER_NOW };
  process.env.GATE_STATS_DIR = dir;
  process.env.TOKEN_LEDGER_NOW = NOW;
  try {
    const event = { slug: 'alpha', startToken: 'tok-1', event: 'bail', stage: 'docs', round: null, at: NOW, reason: 'user complained' };
    appendStageEvent(sandbox, event);
    appendStageEvent(sandbox, { ...event, event: 'round', round: 2 });
    const file = join(dir, 'stage-events.jsonl');
    const lines = readLines(file);
    assert.equal(lines.length, 2, 'one line per append');
    const first = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(first).sort(), ['at', 'event', 'round', 'slug', 'stage', 'startToken']);
    assert.equal(first.round, null);
    assert.equal(JSON.parse(lines[1]).round, 2);
    assert.ok(!lines[0].includes('complained'), 'the reason never reaches the log');
    assert.ok(lines.every((l) => Buffer.byteLength(l) < 4096));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  } finally {
    for (const [k, v] of [['GATE_STATS_DIR', prev.dir], ['TOKEN_LEDGER_NOW', prev.now]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
