// Fix e2e-rabbitmq-porta-por-worktree — CRLF .env without a final newline (AC-3.b, AC-3.d).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeWorktreePorts } from './worktree-ports.mjs';

test('AC-3.d CRLF .env without final newline keeps CRLF on every line and no lone CR', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ports-crlf-'));
  const root = path.join(base, 'wt');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, '.env'), 'A=1\r\nAPP_PORT=3000');
  const res = writeWorktreePorts(root, { main: path.join(base, 'main'), isBound: () => false, listWorktrees: () => [] });
  assert.equal(res.written, true);
  const out = fs.readFileSync(path.join(root, '.env'), 'utf8');
  assert.ok(!/(?<!\r)\n/.test(out), 'no bare LF');
  assert.ok(!/\r(?!\n)/.test(out), 'no lone CR');
  const lines = out.split('\r\n');
  assert.equal(lines[0], 'A=1');
  assert.match(lines[1], /^APP_PORT=\d+$/);
  assert.equal(lines.length, 9 + 1);
  assert.match(lines[9], /^LANDING_PORT=\d+$/);
});

// The .env is bytes, not necessarily UTF-8: every byte outside the rewritten port lines must
// come back exactly as it was (a decode/encode round trip turns invalid UTF-8 into EF BF BD).
function byteLines(buf) {
  const out = [];
  let from = 0;
  for (let i = buf.indexOf(0x0a); i !== -1; i = buf.indexOf(0x0a, from)) {
    out.push(buf.subarray(from, i));
    from = i + 1;
  }
  out.push(buf.subarray(from));
  return out;
}

function portWorktree(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const root = path.join(base, 'wt-alfa');
  fs.mkdirSync(root);
  return root;
}

const portOpts = { main: '/nonexist', isBound: () => false, listWorktrees: () => [] };

test('e2e-rabbitmq-porta-por-worktree AC-3 a byte that is not valid UTF-8 on a line left alone is written back unchanged', () => {
  const root = portWorktree('ports-bytes-env-');
  const head = Buffer.from('SECRET=caf\xE9', 'latin1');
  const tail = Buffer.from('NOTE=\xFF\xFEok\x80', 'latin1');
  fs.writeFileSync(path.join(root, '.env'), Buffer.concat([head, Buffer.from('\nAPP_PORT=3000\n'), tail, Buffer.from('\n')]));
  const res = writeWorktreePorts(root, portOpts);
  assert.equal(res.written, true);
  const lines = byteLines(fs.readFileSync(path.join(root, '.env')));
  assert.equal(lines.length, 3 + 8 + 1);
  assert.deepEqual(lines[0], head);
  assert.match(lines[1].toString('latin1'), /^APP_PORT=\d+$/);
  assert.deepEqual(lines[2], tail);
  for (const line of lines.slice(3, 11)) assert.match(line.toString('latin1'), /^[A-Z_]+_PORT=\d+$/);
  assert.equal(lines[11].length, 0);
});

test('e2e-rabbitmq-porta-por-worktree AC-3 a .env created from .env.example keeps its non-UTF-8 bytes', () => {
  const root = portWorktree('ports-bytes-example-');
  const head = Buffer.from('GREETING=ol\xE1', 'latin1');
  fs.writeFileSync(path.join(root, '.env.example'), Buffer.concat([head, Buffer.from('\nAPP_PORT=3000\n')]));
  const res = writeWorktreePorts(root, portOpts);
  assert.equal(res.written, true);
  const lines = byteLines(fs.readFileSync(path.join(root, '.env')));
  assert.equal(lines.length, 2 + 8 + 1);
  assert.deepEqual(lines[0], head);
  for (const line of lines.slice(1, 10)) assert.match(line.toString('latin1'), /^[A-Z_]+_PORT=\d+$/);
  assert.equal(lines[10].length, 0);
});

test('e2e-rabbitmq-porta-por-worktree AC-3 valid multi-byte UTF-8 on a line left alone still round-trips', () => {
  const root = portWorktree('ports-bytes-utf8-');
  const head = Buffer.from('SECRET=café ✓ 😀', 'utf8');
  fs.writeFileSync(path.join(root, '.env'), Buffer.concat([head, Buffer.from('\nAPP_PORT=3000\n')]));
  const res = writeWorktreePorts(root, portOpts);
  assert.equal(res.written, true);
  const lines = byteLines(fs.readFileSync(path.join(root, '.env')));
  assert.deepEqual(lines[0], head);
  assert.match(lines[1].toString('utf8'), /^APP_PORT=\d+$/);
});
