// Fix gate-mutate-stdout-cortado, gate round 1 — what exitAfterFlush's ceiling
// measures, and the first call winning while output is still on its way:
//   - HOOK_FLUSH_TIMEOUT_MS is a window with no progress, not a deadline from
//     the call: a reader that keeps reading, however slowly, gets every byte
//     (AC-1: "a reader that reads gets everything"); one that stops reading is
//     given up on that long after its last read (AC-3);
//   - zero or negative means the 30 s default, never "no wait" (AC-3);
//   - a second call made while the first one's output is still on its way —
//     to a stalled reader, or from a callback that runs once it drained —
//     keeps the first code and writes nothing (AC-4);
//   - `wf.mjs get`, which ends every successful command through the helper,
//     gives a slow reader its whole state and ends `wf.mjs get | head` with
//     exit 0 and no EPIPE stack (AC-6.b, AC-2).
// The slow reader is a separate process reading its stdin in fixed chunks with
// naps; the writer's stdout is that very socket, so nothing in between buffers.
// Run: node --test .claude/hooks/exit-after-flush-progresso.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, openSync, closeSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { makeRepo, wf } from './test-kit.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const HELPER_URL = pathToFileURL(join(HOOKS, 'exit-after-flush.mjs')).href;
const WORK = mkdtempSync(join(tmpdir(), 'exit-flush-progress-'));

const num = (s) => Number(String(s).replace(/[\s  ]/g, ''));
const tail = (s) => (s.length > 600 ? `…${s.slice(-600)}` : s);

// Deterministic, order-sensitive ASCII content of exactly n bytes.
function pattern(n, tag) {
  const parts = [];
  let len = 0;
  for (let i = 0; len < n; i++) {
    const line = `${tag}${String(i).padStart(9, '0')}\n`;
    parts.push(line);
    len += line.length;
  }
  return parts.join('').slice(0, n);
}

let seq = 0;
const scratch = (name) => join(WORK, `${++seq}-${name}`);

// The writer: ONE write of OUT_BYTES (as `wf.mjs get` prints its state), then
// exitAfterFlush(CODE).
const WRITER = join(WORK, 'writer.mjs');
writeFileSync(
  WRITER,
  [
    `const pattern = ${pattern.toString()};`,
    'const { exitAfterFlush } = await import(process.env.HELPER_URL);',
    "process.stdout.write(pattern(Number(process.env.OUT_BYTES), 'o'));",
    'exitAfterFlush(Number(process.env.CODE));',
    '',
  ].join('\n')
);

// The reader: reads CHUNK bytes, naps NAP_MS, repeats until EOF — or, with
// STOP_AFTER, stops reading once it has that many bytes and holds the pipe
// open. Keeps what it read in OUT_FILE and reports in REPORT_FILE: bytes
// received, the clock at its last read, its longest gap between two reads.
const READER = join(WORK, 'reader.mjs');
writeFileSync(
  READER,
  [
    "import { readSync, writeFileSync, renameSync } from 'node:fs';",
    'const env = process.env;',
    'const CHUNK = Number(env.CHUNK);',
    'const NAP = Number(env.NAP_MS);',
    'const STOP_AFTER = env.STOP_AFTER ? Number(env.STOP_AFTER) : Infinity;',
    'const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
    'const buf = Buffer.alloc(CHUNK);',
    'const parts = [];',
    'let received = 0;',
    'let lastReadAt = null;',
    'let longestGapMs = 0;',
    'const report = () => {',
    '  writeFileSync(env.OUT_FILE, Buffer.concat(parts));',
    // Renamed into place: the parent never reads a half-written report.
    "  writeFileSync(env.REPORT_FILE + '.part', JSON.stringify({ received, lastReadAt, longestGapMs }));",
    "  renameSync(env.REPORT_FILE + '.part', env.REPORT_FILE);",
    '};',
    'while (received < STOP_AFTER) {',
    '  let n;',
    '  try {',
    '    n = readSync(0, buf, 0, CHUNK, null);',
    '  } catch (e) {',
    "    if (e.code === 'EAGAIN') { nap(5); continue; }",
    '    throw e;',
    '  }',
    '  if (n === 0) break;',
    '  const now = Date.now();',
    '  if (lastReadAt !== null) longestGapMs = Math.max(longestGapMs, now - lastReadAt);',
    '  lastReadAt = now;',
    '  received += n;',
    '  parts.push(Buffer.from(buf.subarray(0, n)));',
    '  nap(NAP);',
    '}',
    'report();',
    // Stopped on purpose: keep the pipe open, read nothing more.
    'if (received >= STOP_AFTER) nap(120000);',
    '',
  ].join('\n')
);

function baseEnv(extra) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.HOOK_FLUSH_TIMEOUT_MS;
  for (const [k, v] of Object.entries(extra)) env[k] = String(v);
  return env;
}

// The least time the reader needs for `bytes`: one nap per chunk.
const readingMs = (bytes, chunk, napMs) => Math.floor(bytes / chunk) * napMs;

// Runs `node <script>` with its stdout wired straight into a reader process.
// Resolves once the writer ended (or was killed at limitMs) and the reader
// reported; `exitAt` is the parent's clock when the writer ended.
function runWithReader(script, { args = [], cwd, env, reader, limitMs = 60000 }) {
  return new Promise((resolve) => {
    const outFile = scratch('received');
    const reportFile = scratch('report.json');
    const rd = spawn(process.execPath, [READER], {
      env: baseEnv({ ...reader, OUT_FILE: outFile, REPORT_FILE: reportFile }),
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const wr = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', rd.stdin, 'pipe'] });
    // The writer holds its own copy: the reader sees EOF when the writer ends.
    rd.stdin.destroy();
    let err = '';
    let readerErr = '';
    wr.stderr.on('data', (d) => (err += d));
    rd.stderr.on('data', (d) => (readerErr += d));
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      wr.kill('SIGKILL');
    }, limitMs);
    wr.once('exit', (code, signal) => {
      const exitAt = Date.now();
      clearTimeout(timer);
      // A reader that stopped on purpose never ends by itself: once it has
      // reported, it is no longer needed.
      const settle = () => {
        rd.kill('SIGKILL');
        const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : null;
        const out = existsSync(outFile) ? readFileSync(outFile, 'latin1') : '';
        resolve({ code, signal, killed, exitAt, err, readerErr, report, out });
      };
      const started = Date.now();
      const wait = () => {
        if (existsSync(reportFile) || rd.exitCode !== null || Date.now() - started > 15000) settle();
        else setTimeout(wait, 20);
      };
      wait();
    });
  });
}

// Runs a node child with both pipes in the parent: stdout read a little slower
// than the writer (`read`) or never read and never closed (`stall`).
function runPiped(args, { env, out = 'read', limitMs = 60000 }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const got = { out: [], err: [] };
    if (out === 'stall') child.stdout.pause();
    else
      child.stdout.on('data', (d) => {
        got.out.push(d);
        child.stdout.pause();
        setTimeout(() => child.stdout.resume(), 1);
      });
    child.stderr.on('data', (d) => got.err.push(d));
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, limitMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      // A stalled stdout never closes: give stderr a moment, then settle.
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve({ code, signal, killed, out: Buffer.concat(got.out).toString('latin1'), err: Buffer.concat(got.err).toString('latin1') });
      };
      child.once('close', finish);
      setTimeout(finish, 2000);
    });
  });
}

// ------------------------------------------------- the window is no progress

test('AC-3: a reader that keeps reading slowly is not a stalled one — one 1 000 000-byte write, HOOK_FLUSH_TIMEOUT_MS=1000, reader 16 KiB every 100 ms (~6 s) → every byte in order, exit 2', { timeout: 90000 }, async () => {
  const N = 1_000_000;
  const WINDOW = 1000;
  const CHUNK = 16384;
  const NAP_MS = 100;
  assert.ok(readingMs(N, CHUNK, NAP_MS) > 3 * WINDOW, 'fixture: reading everything takes several windows — a deadline from the call would cut it');
  const r = await runWithReader(WRITER, {
    env: baseEnv({ HELPER_URL, OUT_BYTES: N, CODE: 2, HOOK_FLUSH_TIMEOUT_MS: WINDOW }),
    reader: { CHUNK, NAP_MS },
  });
  assert.equal(r.killed, false, `the writer ended on its own; stderr: ${tail(r.err)}`);
  assert.ok(r.report, `the reader reported; reader stderr: ${tail(r.readerErr)}`);
  assert.equal(r.report.received, N, `every byte reached the live reader (${r.report.received} of ${N})`);
  assert.equal(r.out, pattern(N, 'o'), 'the bytes arrived whole and in order');
  assert.equal(r.code, 2, `exit code; stderr: ${tail(r.err)}`);
  assert.ok(r.report.longestGapMs < WINDOW / 2, `fixture: the reader never paused near the window (longest gap ${r.report.longestGapMs} ms)`);
});

test('AC-3: a reader that reads for 3 windows then stops gets all it asked for and is given up on HOOK_FLUSH_TIMEOUT_MS after its last read — 4 000 000 bytes, window 1000 ms → exit 2, the rest dropped', { timeout: 90000 }, async () => {
  const N = 4_000_000;
  const WINDOW = 1000;
  const CHUNK = 65536;
  const NAP_MS = 100;
  const STOP_AFTER = 30 * CHUNK;
  assert.ok(readingMs(STOP_AFTER, CHUNK, NAP_MS) > 2.5 * WINDOW, 'fixture: the reader reads well past one window from the call before it stops');
  const r = await runWithReader(WRITER, {
    env: baseEnv({ HELPER_URL, OUT_BYTES: N, CODE: 2, HOOK_FLUSH_TIMEOUT_MS: WINDOW }),
    reader: { CHUNK, NAP_MS, STOP_AFTER },
    limitMs: 60000,
  });
  assert.equal(r.killed, false, `the writer ended on its own after the reader stopped; stderr: ${tail(r.err)}`);
  assert.ok(r.report, `the reader reported; reader stderr: ${tail(r.readerErr)}`);
  assert.ok(r.report.received >= STOP_AFTER, `the writer kept delivering while the reader read: it stopped by itself, at ${r.report.received} bytes (asked ${STOP_AFTER})`);
  assert.ok(r.report.received < N, `the rest was dropped (${r.report.received} of ${N})`);
  assert.equal(r.code, 2, `exit code; stderr: ${tail(r.err)}`);
  // The writer sees a read only once the kernel frees socket buffer, a whole
  // segment of it (up to ~64 KiB: about one read here), so its last sight of
  // progress can come a nap or so before the reader's last read.
  const lag = 5 * NAP_MS;
  const sinceLastRead = r.exitAt - r.report.lastReadAt;
  assert.ok(sinceLastRead >= WINDOW - lag, `the writer gave the reader a whole window after its last read: ${sinceLastRead} ms`);
  assert.ok(sinceLastRead < WINDOW + 3000, `and then gave up: ${sinceLastRead} ms`);
});

// ------------------------------------------------- zero or negative → default

for (const value of ['0', '-5']) {
  test(`AC-3: HOOK_FLUSH_TIMEOUT_MS=${value} means the 30 s default, not "no wait" — 2 000 000 bytes to a slow reader → every byte, exit 2`, { timeout: 90000 }, async () => {
    const N = 2_000_000;
    const CHUNK = 65536;
    const NAP_MS = 10;
    assert.ok(readingMs(N, CHUNK, NAP_MS) >= 200, 'fixture: the reader is much slower than the writer — "no wait" would cut it');
    const r = await runWithReader(WRITER, {
      env: baseEnv({ HELPER_URL, OUT_BYTES: N, CODE: 2, HOOK_FLUSH_TIMEOUT_MS: value }),
      reader: { CHUNK, NAP_MS },
    });
    assert.equal(r.killed, false, `the writer ended on its own; stderr: ${tail(r.err)}`);
    assert.ok(r.report, `the reader reported; reader stderr: ${tail(r.readerErr)}`);
    assert.equal(r.report.received, N, `every byte reached the reader (${r.report.received} of ${N})`);
    assert.equal(r.out, pattern(N, 'o'), 'the bytes arrived whole and in order');
    assert.equal(r.code, 2, `exit code; stderr: ${tail(r.err)}`);
  });
}

// ------------------------------------------ AC-4 with output still on its way

// The child writes 2 000 000 bytes and asks to end with the first code; the
// second call is reached while that ending is in progress — right after the
// first, with the reader stalled, or from the write's own callback, which runs
// once the output was handed over but before the first call's wait settles.
// REACHED proves the second call ran.
function ac4Child(when) {
  const lines = ["import { writeFileSync } from 'node:fs';", 'const { exitAfterFlush } = await import(process.env.HELPER_URL);', `const pattern = ${pattern.toString()};`, 'const [first, second] = JSON.parse(process.env.CODES);'];
  if (when === 'stalled') {
    lines.push("process.stdout.write(pattern(2000000, 'o'));", 'exitAfterFlush(first);', "writeFileSync(process.env.REACHED, 'yes');", 'exitAfterFlush(second);');
  } else {
    lines.push(
      "process.stdout.write(pattern(2000000, 'o'), () => {",
      "  writeFileSync(process.env.REACHED, 'yes');",
      '  exitAfterFlush(second);',
      '});',
      'exitAfterFlush(first);'
    );
  }
  const file = scratch(`ac4-${when}.mjs`);
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-4')) {
  const first = num(row['primeira chamada']);
  const second = num(row['segunda chamada']);
  const expected = num(row['esperado: código de saída']);

  test(`AC-4.${row.ex} (output still on its way, reader stalled): exitAfterFlush(${first}) then exitAfterFlush(${second}) → exit ${expected}, the second writes nothing`, { timeout: 60000 }, async () => {
    const reached = scratch('reached');
    const r = await runPiped([ac4Child('stalled')], {
      env: baseEnv({ HELPER_URL, CODES: JSON.stringify([first, second]), REACHED: reached, HOOK_FLUSH_TIMEOUT_MS: 500 }),
      out: 'stall',
      limitMs: 20000,
    });
    assert.equal(r.killed, false, `the child ended on its own; stderr: ${tail(r.err)}`);
    assert.equal(existsSync(reached), true, 'fixture: the first call returned while its output was on its way, so the second was reached');
    assert.equal(r.code, expected, `exit code; stderr: ${tail(r.err)}`);
    assert.equal(r.err, '', 'the second call writes nothing');
  });

  test(`AC-4.${row.ex} (output still on its way, second call once it drained): exitAfterFlush(${first}) then exitAfterFlush(${second}) from the write callback → exit ${expected}, output whole`, { timeout: 60000 }, async () => {
    const reached = scratch('reached');
    const r = await runPiped([ac4Child('drained')], {
      env: baseEnv({ HELPER_URL, CODES: JSON.stringify([first, second]), REACHED: reached }),
      out: 'read',
    });
    assert.equal(r.killed, false, `the child ended on its own; stderr: ${tail(r.err)}`);
    assert.equal(existsSync(reached), true, 'fixture: the second call was reached while the first ending was in progress');
    assert.equal(r.code, expected, `exit code; stderr: ${tail(r.err)}`);
    assert.equal(r.out, pattern(2000000, 'o'), 'the output written before the first call arrived whole');
    assert.equal(r.err, '', 'the second call writes nothing');
  });
}

// ------------------------------------------------------------- wf.mjs get

// A repo with an active item whose state is ~2 000 000 bytes — the size of
// one that recorded a big `round premutate` result.
function bigStateRepo() {
  const root = makeRepo();
  const started = wf(root, ['start', 'x', 'fix']);
  assert.equal(started.status, 0, `fixture: wf start; ${started.stderr}`);
  const file = join(root, '.claude', 'state', 'current.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.gate = { ...state.gate, round: 0, snapshots: [], premutate: { round: 0, tree: null, exit: 1, result: { survivors: 'p'.repeat(2_000_000) } } };
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
  return root;
}

function wfEnv(extra = {}) {
  return baseEnv({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...extra });
}

// What `wf.mjs get` prints when its stdout is a file: written synchronously,
// never cut — the reference a pipe reader must receive.
function wfGetToFile(root) {
  return new Promise((resolve) => {
    const path = scratch('wf-get.json');
    const fd = openSync(path, 'w');
    const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'wf.mjs'), 'get'], { cwd: root, env: wfEnv(), stdio: ['ignore', fd, 'ignore'] });
    child.once('exit', (code) => {
      closeSync(fd);
      resolve({ code, out: readFileSync(path, 'latin1') });
    });
  });
}

test('AC-6.b: wf.mjs get with a ~2 MB state to a reader that keeps reading 32 KiB every 100 ms, HOOK_FLUSH_TIMEOUT_MS=1000 → the whole state, valid JSON, exit 0', { timeout: 120000 }, async () => {
  const WINDOW = 1000;
  const CHUNK = 32768;
  const NAP_MS = 100;
  const root = bigStateRepo();
  try {
    const ref = await wfGetToFile(root);
    assert.equal(ref.code, 0, 'fixture: wf get to a file');
    assert.ok(ref.out.length > 2_000_000, `fixture: the state is ~2 MB (${ref.out.length} bytes)`);
    assert.ok(readingMs(ref.out.length, CHUNK, NAP_MS) > 3 * WINDOW, 'fixture: reading the state takes several windows');
    const r = await runWithReader(join(root, '.claude', 'hooks', 'wf.mjs'), {
      args: ['get'],
      cwd: root,
      env: wfEnv({ HOOK_FLUSH_TIMEOUT_MS: WINDOW }),
      reader: { CHUNK, NAP_MS },
    });
    assert.equal(r.killed, false, `wf ended on its own; stderr: ${tail(r.err)}`);
    assert.ok(r.report, `the reader reported; reader stderr: ${tail(r.readerErr)}`);
    assert.equal(r.report.received, ref.out.length, `every byte of the state reached the reader (${r.report.received} of ${ref.out.length})`);
    assert.equal(r.out, ref.out, 'the reader got the same state as a file does');
    assert.doesNotThrow(() => JSON.parse(r.out), 'the state parses');
    assert.equal(r.code, 0, `exit code; stderr: ${tail(r.err)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-2: wf.mjs get with a ~2 MB state, reader closes after 1 024 bytes (`wf.mjs get | head`) → exit 0, no EPIPE stack', { timeout: 60000 }, async () => {
  const root = bigStateRepo();
  try {
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'wf.mjs'), 'get'], { cwd: root, env: wfEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
      let n = 0;
      let err = '';
      child.stdout.on('data', (d) => {
        n += d.length;
        if (n >= 1024) child.stdout.destroy();
      });
      child.stdout.on('error', () => {});
      child.stderr.on('data', (d) => (err += d));
      let killed = false;
      const timer = setTimeout(() => {
        killed = true;
        child.kill('SIGKILL');
      }, 30000);
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve({ code, err, killed, n });
      });
    });
    assert.equal(r.killed, false, `wf ended on its own; stderr: ${tail(r.err)}`);
    assert.ok(r.n >= 1024, `fixture: the reader got the start of the state (${r.n} bytes) before closing`);
    assert.equal(r.code, 0, `exit code; stderr: ${tail(r.err)}`);
    assert.doesNotMatch(r.err, /Unhandled 'error'|EPIPE|^\s+at /m, `no error stack: ${tail(r.err)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
