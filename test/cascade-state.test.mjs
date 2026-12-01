// Item cascata-seguimento — AC-3 (cascade.lock atomic record), AC-10 (stillActive with
// startToken), AC-11 (startToken written by `wf.mjs start`).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-state.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { rmSync, existsSync, mkdirSync, writeFileSync, utimesSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { scrubEnv } from './heavy-kit.mjs';
import { mutationRepo, strykerEnv, makeRepo, wf, write, read, walkTo, openRound, mutantAt } from './test-kit.mjs';
import { retireRepo, walkRetireTo } from './retire-lane-kit.mjs';
import { pidStartOf } from './heavy-slot.mjs';
import { todayISO } from './state.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
scrubEnv();
const STATE = '.claude/state/current.json';
const LOCK = '.claude/state/cascade.lock';
const EVIDENCE = '.claude/state/retire-evidence.json';
const SRC = 'server/src/plain.ts';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));
const patch = (root, fn) => {
  const s = stateOf(root);
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
};
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const unq = (s) => String(s).replace(/`/g, '').trim();

function feature() {
  const root = mutationRepo({ [SRC]: 'export {};\n', 'server/package.json': '{}\n', 'server/src/plain.spec.ts': "it('p', () => {});\n" });
  temps.push(root);
  walkTo(root, 'validation', 'feature');
  write(root, SRC, body(20));
  const killed = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: [mutantAt(1, 'Killed')] } } } }) };
  const r = openRound((args) => wf(root, args, strykerEnv(root, killed)));
  assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
  return root;
}

// Async wf: several in flight at once.
function wfAsync(root, args) {
  return new Promise((resolve) => {
    const p = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
      cwd: root,
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root) },
    });
    let stderr = '';
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => resolve({ status, stderr }));
  });
}

// ---- AC-3 -------------------------------------------------------------------

// "refute: {1/R1…1/R4: opus}, fix: {…}" -> { 'refute:1/R1': 'opus', … }
function expectedKeys(text) {
  const out = {};
  for (const g of text.matchAll(/(refute|fix): \{([^}]*)\}/g)) {
    const inner = g[2];
    const ids = [...inner.matchAll(/(\d)\/([RS]-?)(\d+)/g)];
    const value = [...inner.matchAll(/: (\w+)/g)].at(-1)[1];
    const nums = ids.map((m) => Number(m[3]));
    for (let n = Math.min(...nums); n <= Math.max(...nums); n++) out[`${g[1]}:${ids[0][1]}/${ids[0][2]}${n}`] = value;
  }
  return out;
}
const recorded = (root) => {
  const c = stateOf(root).cascade ?? {};
  const out = {};
  for (const f of Object.keys(c)) for (const k of Object.keys(c[f])) out[`${f}:${k}`] = c[f][k];
  return out;
};
const lockAbsent = (root) => !existsSync(join(root, LOCK));

for (const row of specRows('cascata-seguimento', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.chamadas}`, async () => {
    const wantExit = Number.parseInt(row['esperado: exit'], 10);
    const wantKeys = row['esperado: chaves gravadas'].startsWith('nenhuma') ? {} : expectedKeys(row['esperado: chaves gravadas']);
    const lockBefore = row['trava antes'];

    if (row.ex === 'g') {
      const root = retireRepo();
      temps.push(root);
      walkRetireTo(root, 'tests');
      write(root, EVIDENCE, '{ not json');
      const r = await wfAsync(root, ['cascade', 'witness', 'P-2', 'found']);
      assert.equal(r.status, wantExit, r.stderr);
      assert.deepEqual(recorded(root), wantKeys);
      assert.equal(lockAbsent(root), row['esperado: trava depois'] === 'ausente');
      return;
    }
    if (row.ex === 'h') {
      const root = makeRepo({ 'server/package.json': '{}\n' });
      temps.push(root);
      const r = await wfAsync(root, ['cascade', 'refute', 'R1', 'missing']);
      assert.equal(r.status, wantExit);
      assert.ok(r.stderr.includes(row.chamadas.match(/stderr `([^`]+)`/)[1]), r.stderr);
      assert.equal(lockAbsent(root), row['esperado: trava depois'] === 'ausente');
      return;
    }

    const root = feature();
    const lockDir = join(root, LOCK);
    let holder = null;
    if (lockBefore.includes('processo morto')) {
      const dead = spawn('node', ['-e', '0']);
      await new Promise((res) => dead.on('close', res));
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: dead.pid, pidStart: 1 }));
    } else if (lockBefore.includes('pidStart') && lockBefore.includes('diferente')) {
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, pidStart: pidStartOf(process.pid) + 12345 }));
    } else if (lockBefore.includes('ilegível')) {
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, 'owner.json'), '{ garbage');
      const old = new Date(Date.now() - 11_000);
      utimesSync(lockDir, old, old);
    } else if (lockBefore.includes('remove o mutex')) {
      holder = spawn('node', ['-e', `setTimeout(()=>require('fs').rmSync(${JSON.stringify(lockDir)},{recursive:true,force:true}),2000);setTimeout(()=>{},20000)`]);
      mkdirSync(lockDir, { recursive: true });
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({ pid: holder.pid, pidStart: pidStartOf(holder.pid) }));
    }

    const calls = [];
    const many = row.chamadas.match(/n = 1…(\d+)/);
    if (many) {
      const n = Number(many[1]);
      for (const m of row.chamadas.matchAll(/(\d+) × `(refute|fix) ([^`]*)`/g)) {
        for (let i = 1; i <= n; i++) calls.push(m[2] === 'refute' ? ['cascade', 'refute', `R${i}`, 'missing'] : ['cascade', 'fix', `S-${i}`, 'survivor', 'passed']);
      }
    } else {
      calls.push(['cascade', 'refute', 'R1', 'missing']);
    }

    const t0 = Date.now();
    const pending = calls.map((c) => wfAsync(root, c));
    if (holder) {
      await new Promise((res) => setTimeout(res, 800));
      assert.deepEqual(recorded(root), {}, 'nothing is recorded while the live owner holds the mutex');
    }
    const results = await Promise.all(pending);
    holder?.kill();
    for (const r of results) assert.equal(r.status, wantExit, r.stderr);
    if (holder) assert.ok(Date.now() - t0 >= 1500, 'recorded only after the owner removed the mutex');
    assert.deepEqual(recorded(root), wantKeys);
    assert.equal(lockAbsent(root), row['esperado: trava depois'] === 'ausente');
  });
}

// ---- AC-10 ------------------------------------------------------------------

const TROCA = 'troca.test.mjs';
// The --test file: rewrites the state while it runs, then fails by assertion.
function trocaSource(op) {
  return (
    `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync, writeFileSync, rmSync } from 'node:fs';\n` +
    `test('soma', () => {\n  const file = process.cwd() + '/${STATE}';\n  const op = ${JSON.stringify(op)};\n` +
    `  if (op.remove) rmSync(file);\n  else {\n    const s = JSON.parse(readFileSync(file, 'utf8'));\n    if (op.token === null) delete s.startToken; else if (op.token) s.startToken = op.token;\n` +
    `    writeFileSync(file, JSON.stringify(s, null, 2) + '\\n');\n  }\n  assert.equal(1, 2);\n});\n`
  );
}
// null = no startToken; undefined = unchanged; string = that token.
const tokenOf = (text) => {
  if (text.includes('sem `startToken`')) return null;
  const m = text.match(/\b(t\d)\b/);
  return m ? m[1] : undefined;
};

for (const row of specRows('cascata-seguimento', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row['state no início']} -> ${row['state ao gravar']}`, () => {
    const root = feature();
    const start = tokenOf(row['state no início']);
    patch(root, (s) => {
      s.item = 'demo';
      s.created = todayISO();
      if (start === null) delete s.startToken;
      else s.startToken = start;
    });
    const later = row['state ao gravar'];
    const op = later.includes('nenhum item') ? { remove: true } : { token: later.includes('o mesmo') ? undefined : tokenOf(later) };
    write(root, TROCA, trocaSource(op));
    const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', TROCA, '--name', 'soma'], strykerEnv(root));
    assert.equal(r.status, Number(row['esperado: exit']), r.stderr);
    assert.deepEqual(r.json, JSON.parse(unq(row['esperado: saída'])));
    const wantStderr = row['esperado: stderr'] === 'vazio' ? '' : unq(row['esperado: stderr']);
    if (wantStderr === '') assert.equal(r.stderr.trim(), '');
    else assert.ok(r.stderr.includes(wantStderr), r.stderr);
    const saved = existsSync(join(root, STATE)) && stateOf(root).cascade?.refute?.['1/R1'] !== undefined;
    assert.equal(saved, unq(row['esperado: registro gravado']) === 'true');
  });
}

// ---- AC-11 ------------------------------------------------------------------

const HEX = /^[0-9a-f]{32}$/;
const startItem = (root) => {
  const r = wf(root, ['start', 'demo', 'fix']);
  assert.equal(r.status, 0, r.stderr);
  return stateOf(root).startToken;
};
const archived = (root) => {
  const dir = join(root, '.claude/state/archive');
  const f = readdirSync(dir).filter((n) => n.endsWith('-demo.json'));
  assert.ok(f.length >= 1, 'an archive file of demo');
  return JSON.parse(read(root, `.claude/state/archive/${f[0]}`));
};

for (const row of specRows('cascata-seguimento', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row['sequência']} -> ${row['esperado: `startToken`']}`, () => {
    const root = makeRepo({ 'server/package.json': '{}\n' });
    temps.push(root);
    const t1 = startItem(root);
    assert.match(String(t1), HEX, row['esperado: `startToken`']);
    if (row.ex === 'b') {
      assert.equal(wf(root, ['abandon']).status, 0);
      const t2 = startItem(root);
      assert.match(String(t2), HEX);
      assert.notEqual(t2, t1);
    } else if (row.ex === 'c') {
      assert.equal(wf(root, ['model', 'spec-writer', 'm1']).status, 0);
      assert.equal(wf(root, ['resume']).status, 0);
      assert.equal(stateOf(root).startToken, t1);
    } else if (row.ex === 'd') {
      assert.equal(wf(root, ['abandon']).status, 0);
      assert.equal(archived(root).startToken, t1);
    } else if (row.ex === 'e') {
      const seen = new Set([t1]);
      assert.equal(wf(root, ['abandon']).status, 0);
      for (let i = 1; i < 20; i++) {
        seen.add(startItem(root));
        assert.equal(wf(root, ['abandon']).status, 0);
      }
      assert.equal(seen.size, 20);
    }
  });
}
