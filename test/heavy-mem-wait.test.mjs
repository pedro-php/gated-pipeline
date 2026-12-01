// Fix heavy-step-oom-auto-resume — the `wait-mem` CLI: what it leaves in the
// worktree (AC-4), the single resume (AC-5), the file's life cycle in
// `wf.mjs bail`/`start` (AC-13) and the registration under concurrency (R-2).
// Every row runs the repo's own copy of heavy-slot.mjs in a throwaway git repo,
// on a throwaway queue (HEAVY_SLOT_DIR) and a throwaway meminfo (HEAVY_MEMINFO).
// Run: node --test .claude/hooks/heavy-mem-wait.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { scrubEnv, killAll, tmp, childEnv, sleeper, heldEntry, deadPid, writeQueue, readQueue, writeConfig, sleep, alive, git } from './heavy-kit.mjs';
import { makeRepoAt, wfRun, toImplementation } from './heavy-preempt-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'heavy-step-oom-auto-resume';
const GIB_KB = 1024 * 1024;

scrubEnv();
const children = new Set();
after(async () => {
  for (const c of children) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAll();
});

const T = 'export const a = 1;\n';
const T2 = 'export const a = 2;\n';
const T_MUT = 'export const a = stryMutAct_9fa48("1") ? 0 : 1;\n';
const BACKUP = 'server/.stryker-tmp/gate-backup.json';
const MARK = 'server/.stryker-tmp/gate-run.json';
const RESUMES = '.claude/state/mem-resumes.json';

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const get = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
const ticks = (t) => [...String(t).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const meminfo = (file, availGiB, totalGiB = 30) =>
  writeFileSync(file, `MemTotal:       ${totalGiB * GIB_KB} kB\nMemFree:        1 kB\nMemAvailable:   ${Math.round(availGiB * GIB_KB)} kB\n`);
const commit = (root, msg) => {
  git(root, ['add', '-A']);
  git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg]);
};

// ------------------------------------------------------------------ fixtures

// A repo (the hooks copied in) with a committed server/src/a.ts, an item in
// `validation` round 1, a throwaway queue and an ample meminfo.
function world(files = {}) {
  const parent = tmp('heavy-mw-');
  const root = makeRepoAt(parent, 'wt', { 'server/src/a.ts': T, ...files });
  const dir = tmp('heavy-mw-q-');
  const info = join(tmp('heavy-mw-m-'), 'meminfo');
  meminfo(info, 20);
  const w = { parent, root, dir, info };
  setItem(w, { stage: 'validation', round: 1 });
  return w;
}

function setItem(w, { stage = 'validation', round = 1, item = 'x' } = {}) {
  const file = join(w.root, '.claude', 'state', 'current.json');
  if (stage === null) return rmSync(file, { force: true });
  const state = { item, slug: item, type: 'fix', stage };
  if (round !== null) state.gate = { round };
  put(w.root, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
}

const envOf = (w, extra = {}) => childEnv({ HEAVY_SLOT_DIR: w.dir, HEAVY_MEMINFO: w.info, ...extra });
const cliOf = (root) => join(root, '.claude', 'hooks', 'heavy-slot.mjs');

function waitMem(w, args, { root = w.root, env = {}, timeout = 20000 } = {}) {
  const r = spawnSync(process.execPath, [cliOf(root), 'wait-mem', ...args], { cwd: root, encoding: 'utf8', timeout, env: envOf(w, env) });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const MECH = ['--step', 'mechanic'];

// Preload: after 300 ms of real time every clock reads 2 h ahead.
const JUMP_CLOCK = `
const H2 = 2 * 3600 * 1000;
const realNow = Date.now.bind(Date);
const start = realNow();
const jumped = () => realNow() - start > 300;
Date.now = () => realNow() + (jumped() ? H2 : 0);
const realPerf = performance.now.bind(performance);
const p0 = realPerf();
performance.now = () => realPerf() + (realPerf() - p0 > 300 ? H2 : 0);
const realHr = process.hrtime;
const h0 = realHr.bigint();
const hr = (prev) => {
  const j = realHr.bigint() - h0 > 300_000_000n;
  const [s, n] = realHr(prev);
  return prev ? [s, n] : [s + (j ? 7200 : 0), n];
};
hr.bigint = () => realHr.bigint() + (realHr.bigint() - h0 > 300_000_000n ? 7200_000_000_000n : 0n);
process.hrtime = hr;
`;

// ---------------------------------------------------------------------- AC-4

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-4')) {
  test(`${SLUG} AC-4.${row.ex}: ${row['estado deixado nesta worktree']} / outra: ${row['outra worktree']} → ${row['esperado: exit']}`, async () => {
    const state = row['estado deixado nesta worktree'].trim();
    const other = row['outra worktree'].trim();
    const wantExit = Number(/^\d+/.exec(row['esperado: exit'].trim())[0]);
    const w = world();
    const check = {}; // what to assert after the call
    const afterCell = row['esperado: depois'].trim();

    if (state === 'nada') {
      check.porcelain = git(w.root, ['status', '--porcelain']);
    } else if (/^`gate-backup\.json` \+ 2 arquivos com sobra do Stryker$/.test(state)) {
      put(w.root, 'server/src/b.ts', 'export const b = 1;\n');
      commit(w.root, 'b');
      put(w.root, 'server/src/a.ts', T_MUT);
      put(w.root, 'server/src/b.ts', 'export const b = stryMutAct_1("1") ? 0 : 1;\n');
      put(w.root, BACKUP, JSON.stringify({ 'src/a.ts': T, 'src/b.ts': 'export const b = 1;\n' }));
      check.files = { 'server/src/a.ts': T, 'server/src/b.ts': 'export const b = 1;\n' };
      check.noBackup = true;
    } else if (/^marca `gate-run\.json` de pid morto$/.test(state)) {
      put(w.root, MARK, JSON.stringify({ pid: deadPid(), pidStart: 1 }));
      check.noMark = true;
    } else if (/^entrada viva desta worktree na fila/.test(state)) {
      const h = heldEntry({ worktree: w.root, state: 'running' });
      writeQueue(w.dir, [h.e]);
      check.orphan = h;
    } else if (/^arquivo `server\/src\/a\.ts` alterado com `stryMutAct_`, sem backup$/.test(state)) {
      put(w.root, 'server/src/a.ts', T_MUT);
      check.stderr = [/instrumented source without backup/, /server\/src\/a\.ts/];
    } else if (/^`gate-backup\.json` ilegível, árvore limpa$/.test(state)) {
      put(w.root, BACKUP, '{not json');
      check.noBackup = true;
    } else if (/^backup lista arquivo editado depois/.test(state)) {
      put(w.root, 'server/src/a.ts', T2);
      put(w.root, BACKUP, JSON.stringify({ 'src/a.ts': T }));
      check.files = { 'server/src/a.ts': T2 };
    } else if (/^marca `gate-run\.json` de pid vivo fora da fila$/.test(state)) {
      const s = sleeper();
      put(w.root, MARK, JSON.stringify({ pid: s.pid, pidStart: s.start }));
      check.markKept = true;
      check.stderr = [/a gate-mutate run is live/];
    } else if (/^`stryMutAct_` só em `\.claude\/hooks\/gate-mutate\.test\.mjs`$/.test(state)) {
      put(w.root, '.claude/hooks/gate-mutate.test.mjs', '// plain\n');
      commit(w.root, 't');
      put(w.root, '.claude/hooks/gate-mutate.test.mjs', '// stryMutAct_ fixture\n');
    } else if (/^12 arquivos alterados com `stryMutAct_`$/.test(state)) {
      for (let i = 0; i < 12; i++) put(w.root, `server/src/f${i}.ts`, `export const f${i} = ${i};\n`);
      commit(w.root, 'f');
      for (let i = 0; i < 12; i++) put(w.root, `server/src/f${i}.ts`, `export const f${i} = stryMutAct_1(${i});\n`);
      check.listed = 10;
      check.stderr = [/instrumented source without backup/, /\(\+2 more\)/];
    } else if (/^outro `wait-mem` vivo desta worktree$/.test(state)) {
      const low = join(tmp('heavy-mw-low-'), 'meminfo');
      meminfo(low, 1);
      const first = spawn(process.execPath, [cliOf(w.root), 'wait-mem', ...MECH], { cwd: w.root, env: envOf(w, { HEAVY_MEMINFO: low }), stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(first);
      let err = '';
      let exited = false;
      first.stderr.on('data', (d) => (err += d));
      first.once('exit', () => (exited = true));
      for (let i = 0; i < 200 && !/waiting for memory/.test(err) && !exited; i++) await sleep(40);
      assert.ok(!exited, `the first wait-mem is waiting, not gone: ${err}`);
      assert.match(err, /waiting for memory/);
      check.first = first;
    } else throw new Error(`AC-4.${row.ex}: no setup for "${state}"`);

    let otherW = null;
    if (/^entrada viva e backup na outra$/.test(other)) {
      const dirOther = join(w.parent, 'other');
      git(w.root, ['worktree', 'add', '-q', '-b', 'other-branch', dirOther]);
      put(dirOther, 'server/src/a.ts', T_MUT);
      put(dirOther, BACKUP, JSON.stringify({ 'src/a.ts': T }));
      const h = heldEntry({ worktree: dirOther, state: 'running' });
      writeQueue(w.dir, [h.e]);
      otherW = { dirOther, h };
    } else assert.equal(other, '—');

    const r = waitMem(w, MECH);
    assert.equal(r.status, wantExit, `exit: ${r.stderr}`);

    for (const re of check.stderr ?? []) assert.match(r.stderr, re);
    if (check.listed !== undefined) assert.equal((r.stderr.match(/server\/src\/f\d+\.ts/g) ?? []).length, check.listed, r.stderr);
    for (const [rel, text] of Object.entries(check.files ?? {})) assert.equal(get(w.root, rel), text, rel);
    if (check.noBackup) assert.ok(!existsSync(join(w.root, BACKUP)), 'the backup is gone');
    if (check.noMark) assert.ok(!existsSync(join(w.root, MARK)), 'the dead mark is gone');
    if (check.markKept) assert.ok(existsSync(join(w.root, MARK)), 'the live mark is untouched');
    if (check.porcelain !== undefined) assert.equal(git(w.root, ['status', '--porcelain']), check.porcelain, 'nothing changed');
    if (check.orphan) {
      assert.equal(alive(check.orphan.s.pid), false, 'the orphan command is ended');
      assert.ok(!(readQueue(w.dir)?.entries ?? []).some((e) => e.id === check.orphan.e.id), 'its entry is removed');
    }
    if (check.first) {
      assert.equal(check.first.exitCode, null, 'the other wait-mem is still alive');
      assert.equal(check.first.signalCode, null);
    }
    assert.ok(afterCell.length > 0, 'the row states what is left after');
    if (otherW) {
      assert.equal(alive(otherW.h.s.pid), true, 'the other worktree command lives');
      assert.ok((readQueue(w.dir)?.entries ?? []).some((e) => e.id === otherW.h.e.id), 'its entry stays');
      assert.ok(existsSync(join(otherW.dirOther, BACKUP)), 'its backup stays');
      assert.equal(get(otherW.dirOther, 'server/src/a.ts'), T_MUT, 'its file is not restored');
    }
  });
}

// ---------------------------------------------------------------------- AC-5

// "mechanic/validation/1" | "run/tests/null" → { step, stage, round }
function registered(cell) {
  const t = cell.trim().replace(/`/g, '');
  if (t === 'nada' || t === 'arquivo corrompido') return null;
  const m = /^(\w+)\/(\w+)\/(\w+)( de outro item)?$/.exec(t);
  assert.ok(m, `no registration in "${cell}"`);
  return { step: m[1], stage: m[2], round: m[3] === 'null' ? null : Number(m[3]), foreign: Boolean(m[4]) };
}

function itemOf(cell) {
  const t = cell.trim();
  if (/^sem `current\.json`$/.test(t)) return { stage: null };
  const m = /^(\w+), (?:round (\d+)|sem `gate`)$/.exec(t);
  assert.ok(m, `no item state in "${cell}"`);
  return { stage: m[1], round: m[2] ? Number(m[2]) : null };
}

function argsOf(cell) {
  const t = cell.trim();
  if (/^sem argumento$/.test(t)) return [];
  const tk = ticks(t);
  assert.ok(tk.length >= 1, `no call in "${cell}"`);
  return tk[0].split(' ');
}

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-5')) {
  test(`${SLUG} AC-5.${row.ex}: já registrado ${row['já registrado']}, ${row.chamada}, ${row['estado do item']} → ${row['esperado: exit']}`, () => {
    const w = world();
    const wantExit = Number(/^\d+/.exec(row['esperado: exit'].trim())[0]);
    const prior = registered(row['já registrado']);
    const item = itemOf(row['estado do item']);
    const low = join(tmp('heavy-mw-low-'), 'meminfo');
    meminfo(low, 1);

    if (prior) {
      setItem(w, { stage: prior.stage, round: prior.round, item: prior.foreign ? 'old-item' : 'x' });
      const reg = waitMem(w, ['--step', prior.step]);
      assert.equal(reg.status, 0, `fixture: the first call registers: ${reg.stderr}`);
      assert.ok(existsSync(join(w.root, RESUMES)), 'fixture: the registration is on disk');
    } else if (/corrompido/.test(row['já registrado'])) {
      put(w.root, RESUMES, '{not json ][');
    }
    setItem(w, item);
    if (wantExit === 4) put(w.root, BACKUP, '{}');

    const env = {};
    if (wantExit === 4) env.HEAVY_MEMINFO = low; // a resumed step is refused before any wait
    if (wantExit === 3) {
      // waitCeilingHours stays a valid 1; a preload jumps every clock 2 h ahead 300 ms after start.
      meminfo(w.info, 1);
      writeConfig(w.dir, { waitCeilingHours: 1 });
      const preload = join(tmp('heavy-mw-pre-'), 'preload.mjs');
      writeFileSync(preload, JUMP_CLOCK);
      env.NODE_OPTIONS = `--import ${preload}`;
    }
    const r = waitMem(w, argsOf(row.chamada), { env, timeout: 15000 });
    assert.equal(r.status, wantExit, `exit: ${r.stderr}`);

    if (wantExit === 2 && /sem `current\.json`/.test(row['estado do item'])) assert.match(r.stderr, /no active pipeline item/);
    else if (wantExit === 2) assert.match(r.stderr, /usage|heavy-slot\.mjs/i);
    if (wantExit === 3) assert.match(r.stderr, /did not come back in 1h/);
    if (wantExit === 4) {
      assert.match(r.stderr, /was already resumed once after a memory kill — end the run with wf\.mjs bail/);
      assert.ok(existsSync(join(w.root, BACKUP)), 'the backup is not cleaned on exit 4');
    }
    if (wantExit === 0) {
      const file = get(w.root, RESUMES);
      assert.ok(file !== null, 'the registration file exists');
      assert.doesNotThrow(() => JSON.parse(file), 'the file is valid JSON');
      if (!prior) {
        const again = waitMem(w, argsOf(row.chamada));
        assert.equal(again.status, 4, 'the same step in the same state is now refused');
        assert.match(file, new RegExp(argsOf(row.chamada)[1]));
        assert.match(file, new RegExp(item.stage));
      }
    }
    if (wantExit === 2 || wantExit === 3) {
      // Nothing was consumed: a valid call right after still goes through.
      setItem(w, { stage: 'validation', round: 1 });
      meminfo(w.info, 20);
      rmSync(join(w.dir, 'config.json'), { force: true });
      const next = waitMem(w, MECH);
      assert.equal(next.status, 0, `a failed call registers nothing: ${next.stderr}`);
    }
  });
}

// --------------------------------------------------------------------- AC-13

const resumesText = (cell) => JSON.stringify({ records: Array.from({ length: Number(/\d+/.exec(cell)[0]) }, (_, i) => ({ n: i })) });

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-13')) {
  test(`${SLUG} AC-13.${row.ex}: ${row.comando}, antes ${row['arquivo antes']}, outra ${row['outra worktree']}`, () => {
    const parent = tmp('heavy-mw13-');
    const dir = tmp('heavy-mw13-q-');
    const root = makeRepoAt(parent, 'wt', {});
    const extra = { HEAVY_SLOT_DIR: dir };
    const cmd = ticks(row.comando)[0];
    let args;
    if (/^wf\.mjs bail /.test(cmd)) {
      toImplementation(root, extra);
      args = ['bail', 'x'];
    } else if (/^wf\.mjs start (\S+) (\S+)$/.test(cmd)) {
      const m = /^wf\.mjs start (\S+) (\S+)$/.exec(cmd);
      args = ['start', m[1], m[2], 'auto'];
    } else throw new Error(`AC-13.${row.ex}: no setup for ${cmd}`);

    const before = row['arquivo antes'].trim();
    if (/^com \d+ registros?$/.test(before)) put(root, RESUMES, resumesText(before));
    else assert.equal(before, 'ausente');

    let otherDir = null;
    let otherText = null;
    if (/^com \d+ registro$/.test(row['outra worktree'].trim())) {
      otherDir = join(parent, 'other');
      git(root, ['worktree', 'add', '-q', '-b', 'other-branch', otherDir]);
      otherText = resumesText(row['outra worktree']);
      put(otherDir, RESUMES, otherText);
    } else assert.equal(row['outra worktree'].trim(), '—');

    const r = wfRun(root, args, extra);
    assert.ok(row['esperado'].trim().length > 0, 'the row states the expected outcome');
    assert.equal(r.status, 0, `wf ${args.join(' ')}: ${r.stderr}${r.stdout}`);
    assert.ok(!existsSync(join(root, RESUMES)), 'the own mem-resumes.json is gone (or was never there)');
    if (otherDir) assert.equal(get(otherDir, RESUMES), otherText, 'the other worktree keeps its file');
  });
}

// ------------------------------------------------------------------------ R-2

test(`${SLUG} R-2: concurrent heavyMemResume calls with one key register at most once`, async () => {
  const lib = join(dirname(new URL(import.meta.url).pathname), 'heavy-slot.mjs');
  for (const n of [2, 4, 6, 6, 8]) {
    const w = world();
    const go = join(tmp('heavy-mw-go-'), 'go');
    const src = `
      import { existsSync } from 'node:fs';
      const { heavyMemResume } = await import(${JSON.stringify('file://' + lib)});
      while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 5));
      const r = await heavyMemResume(${JSON.stringify(w.root)}, { step: 'mechanic' });
      process.stdout.write(JSON.stringify(r));
    `;
    const runs = Array.from({ length: n }, () => {
      const c = spawn(process.execPath, ['--input-type=module', '-e', src], { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(c);
      let out = '';
      let err = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => (err += d));
      return new Promise((res) => c.once('exit', () => res({ out, err })));
    });
    await sleep(300);
    writeFileSync(go, '');
    const results = await Promise.all(runs);
    const parsed = results.map((r) => {
      try {
        return JSON.parse(r.out);
      } catch {
        return { failed: r.err.slice(-300) };
      }
    });
    assert.ok(parsed.every((p) => typeof p.registered === 'boolean'), `every call answers: ${JSON.stringify(parsed)}`);
    assert.equal(parsed.filter((p) => p.registered).length, 1, `exactly one registers among ${n}: ${JSON.stringify(parsed)}`);
    assert.equal(new Set(parsed.map((p) => JSON.stringify(p.key))).size, 1, 'one key');
    assert.doesNotThrow(() => JSON.parse(get(w.root, RESUMES)));
  }
});
