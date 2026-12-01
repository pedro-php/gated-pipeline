// Fix e2e-rabbitmq-porta-por-worktree — deriveWorktreePorts (AC-2, R-1..R-4).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/worktree-ports.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WORKTREE_PORT_KEYS, deriveWorktreePorts, writeWorktreePorts } from './worktree-ports.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const LO = 20000;
const HI = 32767;
const none = () => false;

// --- cell parsers (the rows are the source of the values) ---
const pairs = (s) => [...s.matchAll(/([A-Z_]+)=(\d+|[a-z]+)/g)].map((m) => [m[1], /^\d+$/.test(m[2]) ? Number(m[2]) : m[2]]);
function rowA() {
  const a = specRows('e2e-rabbitmq-porta-por-worktree', 'AC-2').find((r) => r.ex === 'a');
  return Object.fromEntries(pairs(a.esperado));
}
function expandRange(txt) {
  // "{32752, 32761…32767}" -> Set; "todas as portas 20000–32767" -> full range
  if (/todas as portas/.test(txt)) {
    const [lo, hi] = txt.match(/(\d+)–(\d+)/).slice(1).map(Number);
    return new Set(Array.from({ length: hi - lo + 1 }, (_, i) => lo + i));
  }
  const out = new Set();
  for (const part of txt.replace(/[{}]/g, '').split(',')) {
    const m = part.trim().match(/^(\d+)(?:…(\d+))?$/);
    if (!m) continue;
    const lo = Number(m[1]);
    const hi = m[2] ? Number(m[2]) : lo;
    for (let p = lo; p <= hi; p++) out.add(p);
  }
  return out;
}
function parseCurrent(cell, a) {
  if (cell === 'vazio') return {};
  if (cell.startsWith('as 9 da linha a')) return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, String(v)]));
  if (cell.startsWith('as 9 no padrão')) {
    // out-of-range defaults: the cell cites APP_PORT=3000; the rest use the same shape (below 20000)
    return Object.fromEntries(WORKTREE_PORT_KEYS.map((k, i) => [k, String(3000 + i)]));
  }
  return Object.fromEntries(pairs(cell).map(([k, v]) => [k, String(v)]));
}
function parseBound(cell, a) {
  if (cell === 'nenhuma') return new Set();
  if (cell.startsWith('as 9 da linha a')) return new Set(Object.values(a));
  return new Set((cell.match(/\d+/g) ?? []).map(Number));
}
function parseExpected(cell, a) {
  if (cell.startsWith('igual à linha a')) return { ...a };
  if (cell.startsWith('lança erro')) return { error: cell.match(/"([^"]+)"/)[1] };
  const whole = cell.match(/^([A-Z_]+)=(\d+) … ([A-Z_]+)=(\d+) \(base/);
  if (whole) {
    // wt-beta: "APP_PORT=27936 … LANDING_PORT=27944 (base 27936, mesma ordem)"
    const base = Number(whole[2]);
    return Object.fromEntries(WORKTREE_PORT_KEYS.map((k, i) => [k, base + i]));
  }
  const expected = { ...a };
  const tail = cell.match(/([A-Z_]+)=(\d+) … ([A-Z_]+)=(\d+)\s*$/);
  if (tail) {
    // wt-847: "APP_PORT=20000 (...); FRONTEND_PORT=32753 … LANDING_PORT=32760"
    const i0 = WORKTREE_PORT_KEYS.indexOf(tail[1]);
    const first = Number(tail[2]);
    WORKTREE_PORT_KEYS.slice(i0).forEach((k, j) => {
      expected[k] = first + j;
    });
    for (const [k, v] of pairs(cell.slice(0, tail.index))) expected[k] = v;
    return expected;
  }
  for (const [k, v] of pairs(cell)) expected[k] = v;
  return expected;
}

for (const row of specRows('e2e-rabbitmq-porta-por-worktree', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.nome} current=${row.current} claimed=${row.claimed} → ${row.esperado}`, () => {
    const a = rowA();
    const bound = parseBound(row['isBound verdadeiro para'], a);
    const args = {
      name: row.nome,
      current: parseCurrent(row.current, a),
      claimed: expandRange(row.claimed === 'vazio' ? '' : row.claimed),
      isBound: (p) => bound.has(p),
    };
    const exp = parseExpected(row.esperado, a);
    if (exp.error) {
      assert.throws(() => deriveWorktreePorts(args), (e) => e instanceof Error && e.message.includes(exp.error));
      return;
    }
    const got = deriveWorktreePorts(args);
    assert.deepEqual(Object.keys(got), [...WORKTREE_PORT_KEYS]);
    assert.deepEqual(got, exp);
  });
}

// --- R-1 / R-2: seeded property loops (fast-check is not resolvable from .claude/hooks) ---
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function genCase(r) {
  const name = `wt-${Math.floor(r() * 1e6).toString(36)}`;
  const baseGuess = LO + Math.floor(r() * (HI - LO));
  const claimed = new Set();
  const nClaim = Math.floor(r() * 60);
  for (let i = 0; i < nClaim; i++) claimed.add(baseGuess + Math.floor(r() * 40) - 10);
  for (let i = 0; i < 10; i++) claimed.add(LO + Math.floor(r() * (HI - LO)));
  const boundSet = new Set();
  for (let i = 0; i < 30; i++) boundSet.add(baseGuess + Math.floor(r() * 40) - 10);
  const current = {};
  for (const k of WORKTREE_PORT_KEYS) {
    const x = r();
    if (x < 0.3) current[k] = String(LO + Math.floor(r() * (HI - LO + 1)));
    else if (x < 0.4) current[k] = String(Math.floor(r() * 70000));
    else if (x < 0.5) current[k] = 'abc';
  }
  return { name, current, claimed, boundSet };
}

test('R-1: every port is within 20000–32767 and the 9 ports are distinct', () => {
  const r = rng(12345);
  for (let n = 0; n < 300; n++) {
    const c = genCase(r);
    const out = deriveWorktreePorts({ name: c.name, current: c.current, claimed: c.claimed, isBound: (p) => c.boundSet.has(p) });
    const vals = WORKTREE_PORT_KEYS.map((k) => out[k]);
    for (const v of vals) assert.ok(Number.isInteger(v) && v >= LO && v <= HI, `${c.name}: ${v}`);
    assert.equal(new Set(vals).size, 9, c.name);
  }
});

test('R-2: no port is in claimed; every port not kept from current is not bound', () => {
  const r = rng(98765);
  for (let n = 0; n < 300; n++) {
    const c = genCase(r);
    const out = deriveWorktreePorts({ name: c.name, current: c.current, claimed: c.claimed, isBound: (p) => c.boundSet.has(p) });
    for (const k of WORKTREE_PORT_KEYS) {
      assert.ok(!c.claimed.has(out[k]), `${c.name} ${k} claimed`);
      if (String(out[k]) !== c.current[k]) assert.ok(!c.boundSet.has(out[k]), `${c.name} ${k} bound`);
    }
  }
});

// --- R-3: base = 20000 + 16 * (uint32be(sha256(name)[0..4]) mod 798) ---
const baseOf = (name) => LO + 16 * (createHash('sha256').update(name).digest().readUInt32BE(0) % 798);

test('R-3: with nothing claimed or bound the ports are base+i, base from sha256', () => {
  for (const name of ['wt-alfa', 'wt-beta', 'wt-847', 'x', 'e2e-rabbitmq-porta-por-worktree', 'ajuda-capturas-onde-distintas', 'ñ-é']) {
    const base = baseOf(name);
    const got = deriveWorktreePorts({ name, current: {}, claimed: new Set(), isBound: none });
    assert.deepEqual(
      WORKTREE_PORT_KEYS.map((k) => got[k]),
      WORKTREE_PORT_KEYS.map((_, i) => base + i),
      name,
    );
  }
});

test('R-3: a taken base+i falls back to the first free port from base+9, upward, skipping used ones', () => {
  const name = 'wt-beta';
  const base = baseOf(name);
  const claimed = new Set([base, base + 1, base + 9, base + 10]);
  const got = deriveWorktreePorts({ name, current: {}, claimed, isBound: (p) => p === base + 11 });
  assert.equal(got.APP_PORT, base + 12);
  assert.equal(got.FRONTEND_PORT, base + 13);
  assert.equal(got.SOCKET_PORT, base + 2);
});

test('R-3: the fallback search wraps from 32767 to 20000 and errors when nothing is free', () => {
  const name = 'wt-847';
  const base = baseOf(name);
  const claimed = new Set([base]);
  for (let p = base + 9; p <= HI; p++) claimed.add(p);
  const got = deriveWorktreePorts({ name, current: {}, claimed, isBound: none });
  assert.equal(got.APP_PORT, LO);
  const all = new Set(Array.from({ length: HI - LO + 1 }, (_, i) => LO + i));
  assert.throws(() => deriveWorktreePorts({ name, current: {}, claimed: all, isBound: none }), /sem porta livre/);
});

test('R-3: a valid current value is kept in order; an earlier key wins a duplicate; out-of-range/claimed/non-integer are replaced', () => {
  const name = 'wt-alfa';
  const base = baseOf(name);
  const got = deriveWorktreePorts({
    name,
    current: { APP_PORT: '25000', FRONTEND_PORT: '25000', SOCKET_PORT: '19999', POSTGRES_PORT: '32768', REDIS_PORT: '2.5e4', RABBITMQ_PORT: '26000' },
    claimed: new Set([26000]),
    isBound: none,
  });
  assert.equal(got.APP_PORT, 25000);
  assert.equal(got.FRONTEND_PORT, base + 1);
  assert.equal(got.SOCKET_PORT, base + 2);
  assert.equal(got.POSTGRES_PORT, base + 3);
  assert.equal(got.REDIS_PORT, base + 4);
  assert.equal(got.RABBITMQ_PORT, base + 5);
});

// --- R-4: the default isBound reads LISTEN sockets from /proc/net/tcp{,6} ---
// The fixture name is picked at run time so the test never depends on a fixed host port:
// another process (or another worktree whose name hashes to the same block) may hold one.
const listenOn = (port, host, opts = {}) =>
  new Promise((res) => {
    const srv = createServer();
    srv.once('error', () => res(null));
    srv.listen({ port, host, ...opts }, () => res(srv));
  });
const closeSrv = (srv) => new Promise((res) => srv.close(res));
const v6Loopback = await (async () => {
  const s = await listenOn(0, '::1', { ipv6Only: true });
  if (!s) return false;
  await closeSrv(s);
  return true;
})();
// Wildcard probe: a dual-stack '::' bind fails when the port is held on any v4 or v6 address.
const probeHost = v6Loopback ? '::' : '0.0.0.0';
async function isFree(port) {
  const s = await listenOn(port, probeHost);
  if (!s) return false;
  await closeSrv(s);
  return true;
}
// First candidate name whose base..base+9 are all free, then holds base+2 on `host`.
async function holdSlotOfFreshName(prefix, host, opts) {
  for (let n = 0; n < 200; n++) {
    const name = `${prefix}-${n}`;
    const base = baseOf(name);
    let free = true;
    for (let p = base; p <= base + 9 && free; p++) free = await isFree(p);
    if (!free) continue;
    const srv = await listenOn(base + 2, host, opts);
    if (srv) return { name, base, srv };
  }
  throw new Error(`no candidate name with a free port block (${prefix})`);
}
async function checkDefaultIsBound(prefix, host, opts) {
  const { name, base, srv } = await holdSlotOfFreshName(prefix, host, opts);
  try {
    const got = deriveWorktreePorts({ name, current: {}, claimed: new Set() });
    WORKTREE_PORT_KEYS.forEach((k, i) => {
      if (k !== 'SOCKET_PORT') assert.equal(got[k], base + i, `${name} ${k}`);
    });
    assert.notEqual(got.SOCKET_PORT, base + 2);
    assert.ok(got.SOCKET_PORT >= base + 9);
    // base+9 was free when probed, so the first free port from base+9 is base+9 itself
    assert.equal(got.SOCKET_PORT, base + 9);
  } finally {
    await closeSrv(srv);
  }
}

test('R-4: without an isBound option a port in LISTEN is skipped (first free from base+9)', async () => {
  assert.equal(WORKTREE_PORT_KEYS[2], 'SOCKET_PORT');
  await checkDefaultIsBound(`r4-${process.pid}-${randomBytes(4).toString('hex')}`, '127.0.0.1');
});

test('R-4: without an isBound option an IPv6-only LISTEN port (/proc/net/tcp6) is skipped', { skip: !v6Loopback && 'no IPv6 loopback' }, async () => {
  await checkDefaultIsBound(`r4v6-${process.pid}-${randomBytes(4).toString('hex')}`, '::1', { ipv6Only: true });
});

// --- AC-3: writeWorktreePorts ---
const fx = (name = 'wt-alfa') => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wports-')));
  const root = path.join(base, name);
  const main = path.join(base, 'main');
  fs.mkdirSync(root);
  fs.mkdirSync(main);
  return { base, root, main, env: path.join(root, '.env') };
};
const exampleText = () => ['JWT_SECRET=exemplo', ...WORKTREE_PORT_KEYS.map((k, i) => `${k}=${3000 + i}`), 'TAIL=1', ''].join('\n');
const parseEnv = (text) => Object.fromEntries(text.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]));
const call = (f, opts = {}) => writeWorktreePorts(f.root, { main: f.main, isBound: none, listWorktrees: () => [f.root, f.main], ...opts });
const derivedLines = (a) => WORKTREE_PORT_KEYS.map((k) => `${k}=${a[k]}`);
const mode = (p) => fs.statSync(p).mode & 0o777;
const wantWritten = (row) => row['esperado: retorno'].match(/written=(true|false)/)[1] === 'true';
const wantCites = (row) => row['esperado: retorno'].match(/warning cita `([^`]+)`/)?.[1];
function checkReturn(row, ret) {
  assert.equal(ret.written, wantWritten(row));
  const cites = wantCites(row);
  if (cites) assert.ok(ret.warning && ret.warning.includes(cites), `warning cites ${cites}: ${ret.warning}`);
  else if (/sem warning/.test(row['esperado: retorno'])) assert.equal(ret.warning, undefined);
}

for (const row of specRows('e2e-rabbitmq-porta-por-worktree', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['estado']} → ${row['esperado: retorno']}`, () => {
    const a = rowA();
    const f = fx();
    const exp = row['esperado: .env'];
    const ex = row.ex;
    if (ex !== 'i') fs.writeFileSync(path.join(f.root, '.env.example'), exampleText());
    if (ex === 'a') {
      const ret = call(f);
      checkReturn(row, ret);
      const text = fs.readFileSync(f.env, 'utf8');
      for (const l of derivedLines(a)) assert.ok(text.split('\n').includes(l), l);
      assert.equal(parseEnv(text).JWT_SECRET, 'exemplo');
      assert.ok(text.includes('TAIL=1'));
      assert.equal(mode(f.env), parseInt(exp.match(/modo (0\d+)/)[1], 8));
    } else if (ex === 'b') {
      fs.writeFileSync(f.env, 'FOO=bar\nAPP_PORT=3000\nZED=z');
      checkReturn(row, call(f));
      const lines = fs.readFileSync(f.env, 'utf8').split('\n');
      assert.equal(lines[0], 'FOO=bar');
      assert.equal(lines[1], `APP_PORT=${a.APP_PORT}`);
      assert.equal(lines[2], 'ZED=z');
      assert.equal(lines[lines.length - 1] === '' ? lines[lines.length - 2] : lines[lines.length - 1], `LANDING_PORT=${a.LANDING_PORT}`);
      assert.equal(lines.filter((l) => l.startsWith('LANDING_PORT=')).length, 1);
    } else if (ex === 'c') {
      fs.writeFileSync(f.env, `FOO=bar\n${derivedLines(a).join('\n')}\n`);
      const old = new Date(2020, 0, 1);
      fs.utimesSync(f.env, old, old);
      const bytes = fs.readFileSync(f.env);
      const m = fs.statSync(f.env).mtimeMs;
      checkReturn(row, call(f));
      assert.ok(fs.readFileSync(f.env).equals(bytes), exp);
      assert.equal(fs.statSync(f.env).mtimeMs, m);
    } else if (ex === 'd') {
      fs.writeFileSync(f.env, '# APP_PORT=1\r\nAPP_PORT=3000\r\nX=1\r\nAPP_PORT=3000\r\n');
      checkReturn(row, call(f));
      const text = fs.readFileSync(f.env, 'utf8');
      const lines = text.split('\r\n');
      assert.equal(lines[0], '# APP_PORT=1');
      assert.equal(lines.filter((l) => l === `APP_PORT=${a.APP_PORT}`).length, 2);
      assert.ok(!text.replace(/\r\n/g, '').includes('\n'), 'CRLF kept, no bare LF');
      assert.ok(!text.includes('APP_PORT=3000'));
    } else if (ex === 'e') {
      fs.writeFileSync(f.env, 'APP_PORT=3000\n');
      fs.chmodSync(f.env, 0o640);
      checkReturn(row, call(f));
      assert.equal(mode(f.env), parseInt(exp.match(/modo (0\d+)/)[1], 8));
      assert.ok(fs.readFileSync(f.env, 'utf8').includes(`APP_PORT=${a.APP_PORT}`));
    } else if (ex === 'f') {
      const target = path.join(f.base, 'alvo.env');
      fs.writeFileSync(target, 'APP_PORT=3000\n');
      fs.symlinkSync(target, f.env);
      checkReturn(row, call(f));
      assert.equal(fs.readFileSync(target, 'utf8'), 'APP_PORT=3000\n');
      assert.equal(fs.readlinkSync(f.env), target);
      fs.rmSync(f.env);
      const missing = path.join(f.base, 'inexistente');
      fs.symlinkSync(missing, f.env);
      checkReturn(row, call(f));
      assert.equal(fs.readlinkSync(f.env), missing);
      assert.ok(!fs.existsSync(missing));
    } else if (ex === 'g') {
      fs.mkdirSync(f.env);
      checkReturn(row, call(f));
      assert.ok(fs.statSync(f.env).isDirectory());
      assert.deepEqual(fs.readdirSync(f.env), []);
    } else if (ex === 'h') {
      fs.writeFileSync(path.join(f.main, '.env.example'), exampleText());
      for (const m of [f.main, `${f.main}/`]) {
        const ret = writeWorktreePorts(m, { main: f.main, isBound: none, listWorktrees: () => [f.main] });
        checkReturn(row, ret);
        assert.ok(!fs.existsSync(path.join(f.main, '.env')), exp);
      }
    } else if (ex === 'i') {
      checkReturn(row, call(f));
      assert.ok(!fs.existsSync(f.env), exp);
    } else if (ex === 'j') {
      const other = path.join(f.base, 'outro');
      fs.mkdirSync(other);
      fs.writeFileSync(path.join(other, '.env'), `APP_PORT=${a.APP_PORT}\n`);
      checkReturn(row, call(f, { listWorktrees: () => [f.root, f.main, other] }));
      const want = exp.match(/APP_PORT=(\d+)/)[1];
      assert.equal(parseEnv(fs.readFileSync(f.env, 'utf8')).APP_PORT, want);
    } else if (ex === 'k') {
      const cases = {
        link: (g, d) => {
          fs.writeFileSync(path.join(g.base, 'real.env'), `APP_PORT=${a.APP_PORT}\n`);
          fs.symlinkSync(path.join(g.base, 'real.env'), path.join(d, '.env'));
        },
        ilegivel: (g, d) => {
          if (process.getuid?.() === 0) fs.mkdirSync(path.join(d, '.env'));
          else {
            fs.writeFileSync(path.join(d, '.env'), `APP_PORT=${a.APP_PORT}\n`);
            fs.chmodSync(path.join(d, '.env'), 0o000);
          }
        },
        lixo: (g, d) => fs.writeFileSync(path.join(d, '.env'), 'APP_PORT=lixo\n'),
        inexistente: () => {},
      };
      for (const [nome, setup] of Object.entries(cases)) {
        const g = fx();
        fs.writeFileSync(path.join(g.root, '.env.example'), exampleText());
        const other = path.join(g.base, 'outro');
        if (nome !== 'inexistente') {
          fs.mkdirSync(other);
          setup(g, other);
        }
        const ret = call(g, { listWorktrees: () => [g.root, g.main, other] });
        checkReturn(row, ret);
        const got = parseEnv(fs.readFileSync(g.env, 'utf8'));
        for (const k of WORKTREE_PORT_KEYS) assert.equal(got[k], String(a[k]), `${nome} ${k}`);
        if (nome === 'ilegivel' && process.getuid?.() !== 0) fs.chmodSync(path.join(other, '.env'), 0o600);
      }
    } else if (ex === 'l') {
      const ret = call(f, {
        listWorktrees: () => {
          throw new Error('git quebrou');
        },
      });
      checkReturn(row, ret);
      const got = parseEnv(fs.readFileSync(f.env, 'utf8'));
      for (const k of WORKTREE_PORT_KEYS) assert.equal(got[k], String(a[k]));
    } else if (ex === 'm') {
      // every port is bound, so deriveWorktreePorts has no free port
      const ret = call(f, { isBound: () => true });
      checkReturn(row, ret);
      assert.ok(!fs.existsSync(f.env), exp);
      // and with an existing .env: untouched
      fs.writeFileSync(f.env, 'FOO=bar\n');
      checkReturn(row, call(f, { isBound: () => true }));
      assert.equal(fs.readFileSync(f.env, 'utf8'), 'FOO=bar\n');
    } else if (ex === 'n') {
      const target = path.join(f.base, 'alvo.env');
      fs.writeFileSync(target, 'JWT_SECRET=s3gr3do-x\n');
      fs.symlinkSync(target, f.env);
      const ret = call(f);
      assert.equal(ret.written, false);
      assert.ok(ret.warning, 'has a warning');
      assert.ok(!ret.warning.includes('s3gr3do-x'));
      assert.ok(!ret.warning.includes('JWT_SECRET'));
      assert.equal(fs.readFileSync(target, 'utf8'), 'JWT_SECRET=s3gr3do-x\n');
    } else {
      assert.fail(`unhandled row ${ex}`);
    }
  });
}
