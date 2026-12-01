// night-run — queue.lock safety (R-1): stale reclaim never removes a live holder's lock.
// Run: node --test .claude/hooks/night-run-lock.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'night-run.mjs');

const writer = (count) => `
  import { writeNightQueue } from ${JSON.stringify(SCRIPT)};
  const id = process.argv[1];
  for (let i = 0; i < ${count}; i++)
    writeNightQueue((entries) => { entries.push({ slug: 'p' + id + '-' + i, root: '/r/' + id + '/' + i, status: 'queued', nudges: 0, at: '2026-10-29T05:30:00.000Z' }); return entries; }, { dir: process.env.NIGHT_QUEUE_DIR });
`;

const run = (dir, id, count) =>
  new Promise((res) => {
    const c = spawn('node', ['--input-type=module', '-e', writer(count), String(id)], {
      env: { ...process.env, NIGHT_QUEUE_DIR: dir },
      stdio: 'ignore',
    });
    c.on('close', res);
  });

test('night-run R-1: a lock left by a dead owner is reclaimed promptly and the write lands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'night-lock-'));
  // pid of an exited process
  const child = spawnSync('node', ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  const deadPid = Number(child.stdout);
  const lock = join(dir, 'queue.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: deadPid, pidStart: null }));
  const r = spawnSync('node', ['--input-type=module', '-e', writer(1), 'x'], {
    env: { ...process.env, NIGHT_QUEUE_DIR: dir },
    timeout: 8000,
  });
  assert.equal(r.status, 0, 'writer did not finish: stale lock of a dead owner was not reclaimed');
  const entries = JSON.parse(readFileSync(join(dir, 'queue.json'), 'utf8')).entries;
  assert.equal(entries.length, 1);
});

test('night-run R-1: many processes hammering the queue lose no entry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'night-lock-'));
  const N = 16;
  const PER = 15;
  const codes = await Promise.all(Array.from({ length: N }, (_, i) => run(dir, i, PER)));
  assert.deepEqual(codes, Array(N).fill(0));
  const entries = JSON.parse(readFileSync(join(dir, 'queue.json'), 'utf8')).entries;
  assert.equal(entries.length, N * PER);
  assert.equal(new Set(entries.map((x) => x.root)).size, N * PER);
});
