// Fix gate-mutate-stdout-cortado — `exitAfterFlush(code)` ends a hook only
// after stdout and stderr reached the reader (AC-1, R-1), never hangs on a
// reader that closed (AC-2) or stalled (AC-3), and keeps the first code (AC-4).
// Every case runs a child process that imports the helper and writes; the test
// reads both pipes concurrently.
// Run: node --test .claude/hooks/exit-after-flush.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, openSync, closeSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const HELPER_URL = pathToFileURL(join(HOOKS, 'exit-after-flush.mjs')).href;
const WORK = mkdtempSync(join(tmpdir(), 'exit-flush-'));

// "2 000 000" → 2000000 (the spec groups digits with spaces).
const num = (s) => Number(String(s).replace(/[\s  ]/g, ''));
const ms = (value, unit) => num(value) * (unit === 's' ? 1000 : 1);
const STACK = /Unhandled 'error'|EPIPE|^\s+at /m;

// Deterministic, order-sensitive ASCII content of exactly n bytes: numbered
// lines, so a reordered or partial delivery never equals the expected text.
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

// The child: writes OUT_BYTES / ERR_BYTES, optionally destroys stdout, records
// when it calls the helper, calls exitAfterFlush once per code in CODES, and
// schedules a late side effect that must never run (AC-4).
const CHILD = join(WORK, 'child.mjs');
writeFileSync(
  CHILD,
  [
    "import { writeFileSync } from 'node:fs';",
    `const pattern = ${pattern.toString()};`,
    'const env = process.env;',
    'const { exitAfterFlush } = await import(env.HELPER_URL);',
    'const outN = Number(env.OUT_BYTES || 0);',
    'const errN = Number(env.ERR_BYTES || 0);',
    "if (outN) process.stdout.write(pattern(outN, 'o'));",
    "if (errN) process.stderr.write(pattern(errN, 'e'));",
    'if (env.DESTROY_STDOUT) process.stdout.destroy();',
    'const codes = JSON.parse(env.CODES);',
    'if (env.LATE_MARK) {',
    "  setTimeout(() => { writeFileSync(env.LATE_MARK, 'late'); process.stdout.write('late'); }, 2000);",
    '}',
    'if (env.CALL_AT) writeFileSync(env.CALL_AT, String(Date.now()));',
    'exitAfterFlush(codes[0]);',
    'for (const c of codes.slice(1)) exitAfterFlush(c);',
    '',
  ].join('\n')
);

function childEnv(extra) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.HOOK_FLUSH_TIMEOUT_MS;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = String(v);
  }
  return { ...env, HELPER_URL };
}

let seq = 0;
const scratch = (name) => join(WORK, `${++seq}-${name}`);

// What the parent does with one pipe: read to the end (a little slower than the
// writer, like a real consumer), close after N bytes, close before reading, or
// never read and never close.
const READ = { mode: 'read' };
const CLOSE_NOW = { mode: 'close', after: 0 };
const STALL = { mode: 'stall' };
const closeAfter = (bytes) => ({ mode: 'close', after: bytes });

// Spawn the child with both pipes handled concurrently; resolves once it ended
// (or was killed at `limitMs`). `exitAt` is the parent's clock at child exit.
function runChild(env, { out = READ, err = READ, limitMs = 60000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CHILD], { env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
    const got = { out: [], err: [] };
    const handle = (stream, how, key) => {
      if (how.mode === 'stall') {
        stream.pause();
        return;
      }
      if (how.mode === 'close' && how.after === 0) {
        stream.destroy();
        return;
      }
      let n = 0;
      stream.on('data', (d) => {
        got[key].push(d);
        n += d.length;
        if (how.mode === 'close' && n >= how.after) {
          stream.destroy();
          return;
        }
        stream.pause();
        setTimeout(() => stream.resume(), 1);
      });
      stream.on('error', () => {});
    };
    handle(child.stdout, out, 'out');
    handle(child.stderr, err, 'err');
    let killed = false;
    let exitAt = null;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, limitMs);
    const finish = (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        killed,
        exitAt,
        out: Buffer.concat(got.out).toString('latin1'),
        err: Buffer.concat(got.err).toString('latin1'),
      });
    };
    child.once('exit', (code, signal) => {
      exitAt = Date.now();
      // Streams the test never reads would keep 'close' from firing: give the
      // read ones a moment to deliver their tail, then settle.
      let done = false;
      child.once('close', () => {
        if (!done) {
          done = true;
          finish(code, signal);
        }
      });
      setTimeout(() => {
        if (!done) {
          done = true;
          finish(code, signal);
        }
      }, 3000);
    });
  });
}

// Child writing to two files instead of pipes (AC-1.e).
function runChildToFiles(env) {
  return new Promise((resolve) => {
    const outFile = scratch('out.txt');
    const errFile = scratch('err.txt');
    const fdOut = openSync(outFile, 'w');
    const fdErr = openSync(errFile, 'w');
    const child = spawn(process.execPath, [CHILD], { env: childEnv(env), stdio: ['ignore', fdOut, fdErr] });
    child.once('exit', (code, signal) => {
      closeSync(fdOut);
      closeSync(fdErr);
      resolve({
        code,
        signal,
        killed: false,
        outBytes: statSync(outFile).size,
        errBytes: statSync(errFile).size,
        err: readFileSync(errFile, 'latin1'),
      });
    });
  });
}

const tail = (s) => (s.length > 600 ? `…${s.slice(-600)}` : s);

// ---------------------------------------------------------------------- AC-1

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['bytes no stdout']} B stdout + ${row['bytes no stderr']} B stderr to "${row.destino}", exitAfterFlush(${row['código pedido']})`, async () => {
    const env = {
      OUT_BYTES: num(row['bytes no stdout']),
      ERR_BYTES: num(row['bytes no stderr']),
      CODES: JSON.stringify([num(row['código pedido'])]),
    };
    if (/arquivo/.test(row.destino)) {
      const r = await runChildToFiles(env);
      assert.equal(r.code, num(row['esperado: código de saída']), `exit code; stderr: ${tail(r.err)}`);
      assert.equal(r.outBytes, num(row['esperado: bytes recebidos no stdout']), 'stdout bytes in the file');
      assert.equal(r.errBytes, num(row['esperado: bytes recebidos no stderr']), `stderr bytes in the file: ${tail(r.err)}`);
      return;
    }
    assert.match(row.destino, /pipe/, `AC-1.${row.ex}: unknown destination "${row.destino}"`);
    const r = await runChild(env);
    assert.equal(r.killed, false, 'the child ended on its own');
    assert.equal(r.code, num(row['esperado: código de saída']), `exit code; stderr: ${tail(r.err)}`);
    assert.equal(r.out.length, num(row['esperado: bytes recebidos no stdout']), `stdout bytes received; stderr: ${tail(r.err)}`);
    assert.equal(r.err.length, num(row['esperado: bytes recebidos no stderr']), `stderr bytes received: ${tail(r.err)}`);
    assert.equal(r.out, pattern(r.out.length, 'o'), 'stdout arrives in order');
    assert.equal(r.err, pattern(r.err.length, 'e'), 'stderr arrives in order');
  });
}

// ---------------------------------------------------------------------- AC-2

// "leitor do stdout fecha após 1 024 bytes", "os dois leitores fecham antes
// de ler", "stdout já destruído antes da chamada"… → what each side does.
function destination(text) {
  const after = /após\s+([\d\s]+?)\s*bytes/.exec(text);
  const how = after ? closeAfter(num(after[1])) : /antes de ler/.test(text) ? CLOSE_NOW : null;
  if (/já destruído/.test(text)) return { out: READ, err: READ, destroyStdout: true };
  if (/os dois/.test(text) && how) return { out: how, err: how };
  if (/leitor do stdout/.test(text) && how) return { out: how, err: READ };
  if (/leitor do stderr/.test(text) && how) return { out: READ, err: how };
  throw new Error(`AC-2: no setup for destination "${text}"`);
}

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['o que o destino faz']} — exitAfterFlush(${row['código pedido']}) neither hangs nor crashes`, async () => {
    const dest = destination(row['o que o destino faz']);
    // The bound lives in the column name: "esperado: termina em até 10 s".
    const ENDS = 'esperado: termina em até 10 s';
    const bound = /até\s+([\d\s]+?)\s*(ms|s)$/.exec(ENDS);
    const limitMs = ms(bound[1], bound[2]);
    const r = await runChild(
      {
        OUT_BYTES: num(row['bytes escritos no stdout']),
        ERR_BYTES: num(row['bytes escritos no stderr']),
        CODES: JSON.stringify([num(row['código pedido'])]),
        DESTROY_STDOUT: dest.destroyStdout ? '1' : undefined,
      },
      { out: dest.out, err: dest.err, limitMs }
    );
    const ended = !r.killed;
    assert.equal(ended ? 'sim' : 'não', row[ENDS], `ended within ${limitMs} ms`);
    assert.equal(r.code, num(row['esperado: código de saída']), `exit code; stderr: ${tail(r.err)}`);
    assert.equal(STACK.test(r.err) ? 'sim' : 'não', row['esperado: pilha de erro no stderr'], `error stack on stderr: ${tail(r.err)}`);
  });
}

// ---------------------------------------------------------------------- AC-3

// "entre 500 ms e 5 s" / "menos de 5 s, saída inteira" / "menos de 500 ms".
function window(text) {
  const between = /entre\s+([\d\s]+?)\s*(ms|s)\s+e\s+([\d\s]+?)\s*(ms|s)\b/.exec(text);
  if (between) return { min: ms(between[1], between[2]), max: ms(between[3], between[4]), whole: /saída inteira/.test(text) };
  const under = /menos de\s+([\d\s]+?)\s*(ms|s)\b/.exec(text);
  if (under) return { min: 0, max: ms(under[1], under[2]), whole: /saída inteira/.test(text) };
  throw new Error(`AC-3: no time window in "${text}"`);
}

function reader(text) {
  if (/nunca lê/.test(text)) return STALL;
  if (/lê tudo/.test(text)) return READ;
  throw new Error(`AC-3: no setup for reader "${text}"`);
}

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-3')) {
  const timeout = row['`HOOK_FLUSH_TIMEOUT_MS`'].replace(/`/g, '');
  const win = window(row['esperado: tempo até sair']);
  const slow = win.min >= 10000 ? ' (slow: waits the 30 s default)' : '';
  test(
    `AC-3.${row.ex}: HOOK_FLUSH_TIMEOUT_MS=${timeout}, reader "${row.leitor}" — exits ${row['esperado: tempo até sair']}${slow}`,
    { timeout: win.max + 60000 },
    async () => {
      const callAt = scratch('call-at');
      const r = await runChild(
        {
          OUT_BYTES: num(row['bytes escritos no stdout']),
          CODES: JSON.stringify([num(row['código pedido'])]),
          HOOK_FLUSH_TIMEOUT_MS: timeout,
          CALL_AT: callAt,
        },
        { out: reader(row.leitor), err: READ, limitMs: win.max + 15000 }
      );
      assert.equal(r.killed, false, `the child ended on its own; stderr: ${tail(r.err)}`);
      assert.equal(r.code, num(row['esperado: código de saída']), `exit code; stderr: ${tail(r.err)}`);
      assert.ok(existsSync(callAt), 'the child reached the exitAfterFlush call');
      const elapsed = r.exitAt - Number(readFileSync(callAt, 'utf8'));
      assert.ok(elapsed >= win.min && elapsed < win.max, `from the call to exit: ${elapsed} ms, expected [${win.min}, ${win.max}); stderr: ${tail(r.err)}`);
      if (win.whole) assert.equal(r.out.length, num(row['bytes escritos no stdout']), 'the whole stdout arrived');
    }
  );
}

// ---------------------------------------------------------------------- AC-4

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-4')) {
  test(`AC-4.${row.ex}: exitAfterFlush(${row['primeira chamada']}) then exitAfterFlush(${row['segunda chamada']}) — the first code wins, the second writes nothing`, async () => {
    const late = scratch('late-mark');
    const r = await runChild({
      OUT_BYTES: 4096,
      CODES: JSON.stringify([num(row['primeira chamada']), num(row['segunda chamada'])]),
      LATE_MARK: late,
    });
    assert.equal(r.code, num(row['esperado: código de saída']), `exit code; stderr: ${tail(r.err)}`);
    assert.equal(r.out, pattern(4096, 'o'), 'stdout holds only what was written before the first call');
    assert.equal(r.err, '', 'the second call writes nothing');
    assert.equal(existsSync(late), false, 'no effect of the caller runs after the call');
  });
}

// ----------------------------------------------------------------------- R-1

const SIZES = [0, 1, 65535, 65536, 65537, 146176, 146177, 1000000, 8000000];
const CODES = [0, 1, 2, 3];
for (const n of SIZES) {
  for (const c of CODES) {
    test(`R-1: ${n} bytes on stdout, exitAfterFlush(${c}) → exactly ${n} bytes through the pipe, exit ${c}`, async () => {
      const r = await runChild({ OUT_BYTES: n, CODES: JSON.stringify([c]) });
      assert.equal(r.killed, false, 'the child ended on its own');
      assert.equal(r.code, c, `exit code; stderr: ${tail(r.err)}`);
      assert.equal(r.out.length, n, `stdout bytes received; stderr: ${tail(r.err)}`);
      assert.equal(r.out, pattern(n, 'o'), 'stdout arrives whole and in order');
      assert.equal(r.err, '', 'the helper writes nothing of its own');
    });
  }
}
