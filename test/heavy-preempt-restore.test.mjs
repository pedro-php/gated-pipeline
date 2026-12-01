// Fix heavy-queue-hotfix-priority-preempt — putting the tree back after a
// Stryker that died: restoreAfterPreempt(root) (AC-21), the same criterion in
// gate-mutate's restoreDeadRuns at the start of every run (AC-22), never a
// write outside the package (R-9), and one criterion, strykerLeftover (R-10).
// Run: node --test .claude/hooks/heavy-preempt-restore.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync, rmSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { scrubEnv, tmp, existsSync, readFileSync, writeFileSync, mkdirSync, sleeper, childEnv, killAll } from './heavy-kit.mjs';
import { mutantAt } from './test-kit.mjs';
import { specRows, ticks, makeRepoAt, gateEnv, toImplementation, PREEMPT_FAKE_STRYKER, gateMutateLib, rng } from './heavy-preempt-kit.mjs';

scrubEnv();
after(killAll);

const T = 'export const a = 1;\n';
const T_MUT = 'export const a = stryMutAct_9fa48("1") ? 0 : 1;\n';
const NOCHECK = (text) => `// @ts-nocheck\n${text}`;
const T2 = 'export const a = 2;\n';
const BACKUP = 'server/.stryker-tmp/gate-backup.json';
const MARK = 'server/.stryker-tmp/gate-run.json';
const TARGET = 'server/src/a.ts';

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const get = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);

// "T", "texto T", "T com `stryMutAct_`", "`// @ts-nocheck` e T", "T2, sem
// marcador", "T antigo", "T novo, sem marcador (…)" → the text; "ausente" → null.
function textOf(cell) {
  const t = cell.trim();
  if (/^ausente$/.test(t)) return null;
  if (/^(texto )?T$/.test(t) || /^T antigo$/.test(t)) return T;
  if (/^T com `stryMutAct_`$/.test(t)) return T_MUT;
  if (/^`\/\/ @ts-nocheck` e T$/.test(t)) return NOCHECK(T);
  if (/^T2, sem marcador$/.test(t) || /^T novo, sem marcador/.test(t)) return T2;
  throw new Error(`no text for "${cell}"`);
}

// The backup cell → { raw } (the file text) | { none, setup } ; key → text.
function backupOf(cell) {
  const t = cell.trim();
  if (/^nenhum backup; `server\/stryker-setup-3\.js` presente$/.test(t)) return { none: true, setup: true };
  let m;
  if ((m = /^`([^`]+)`(?: \(absoluto\))? → (.+)$/.exec(t))) return { key: m[1], value: textOf(m[2]) };
  const tk = ticks(t);
  if (tk.length === 1) return { raw: tk[0] };
  throw new Error(`no backup for "${cell}"`);
}

// A file outside every repo of the test, compared before/after.
const snapshot = (abs) => (existsSync(abs) ? readFileSync(abs, 'utf8') : null);

// --------------------------------------------------------------------- AC-21

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-21')) {
  test(`AC-21.${row.ex}: backup ${row['backup de `server`']}, on disk ${row['arquivo no disco']}, run mark ${row['marca de execução']} → file ${row['esperado: arquivo depois']}, list ${row['esperado: lista']}`, async () => {
    const sandbox = tmp('heavy-rs21-');
    const root = makeRepoAt(join(sandbox, 'up'), 'wt', { [TARGET]: T });
    const b = backupOf(row['backup de `server`']);
    const disk = row['arquivo no disco'].trim();
    if (disk !== '—') {
      const text = textOf(disk);
      if (text === null) rmSync(join(root, TARGET), { force: true });
      else put(root, TARGET, text);
    }
    if (b.raw !== undefined) put(root, BACKUP, b.raw);
    else if (!b.none) put(root, BACKUP, JSON.stringify({ [b.key]: b.value }));
    if (b.setup) put(root, 'server/stryker-setup-3.js', '// runner leftover\n');
    let live = null;
    if (/^de um processo vivo$/.test(row['marca de execução'].trim())) {
      live = sleeper();
      put(root, MARK, JSON.stringify({ pid: live.pid, pidStart: live.start }));
    } else assert.equal(row['marca de execução'].trim(), 'ausente');
    const outside = b.key && (b.key.startsWith('/') ? b.key : join(root, 'server', b.key));
    const outsideBefore = outside ? snapshot(outside) : null;
    const before = get(root, TARGET);

    const gm = await gateMutateLib();
    assert.equal(typeof gm.restoreAfterPreempt, 'function', 'gate-mutate.mjs exports restoreAfterPreempt');
    const res = await gm.restoreAfterPreempt(root);
    assert.ok(res && Array.isArray(res.restored) && Array.isArray(res.discarded) && Array.isArray(res.refused), `{ restored, discarded, refused }: ${JSON.stringify(res)}`);

    const wantFile = row['esperado: arquivo depois'].trim();
    if (/^T$/.test(wantFile)) assert.equal(get(root, TARGET), T);
    else if (/^T2$/.test(wantFile)) assert.equal(get(root, TARGET), T2);
    else if (/^inalterado$/.test(wantFile)) assert.equal(get(root, TARGET), before);
    else if (/^continua ausente$/.test(wantFile)) assert.equal(get(root, TARGET), null);
    else if (/^nada gravado( fora do pacote)?$/.test(wantFile)) {
      assert.equal(snapshot(outside), outsideBefore, `nothing written at ${outside}`);
      assert.equal(get(root, TARGET), before, 'the package file is left alone too');
    } else if (/^intocado; backup mantido$/.test(wantFile)) {
      assert.equal(get(root, TARGET), before, 'a live run is left alone');
      assert.ok(existsSync(join(root, BACKUP)), 'its backup is kept');
    } else if (/^`stryker-setup-3\.js` removido$/.test(wantFile)) {
      assert.ok(!existsSync(join(root, 'server/stryker-setup-3.js')), 'the runner leftover is removed');
    } else assert.equal(wantFile, '—', `AC-21.${row.ex}: no check for "${wantFile}"`);
    if (!live) assert.ok(!existsSync(join(root, BACKUP)), 'the backup is removed');

    const wantList = row['esperado: lista'].trim();
    let m;
    if ((m = /^`(restored|discarded|refused)`$/.exec(wantList))) {
      const others = ['restored', 'discarded', 'refused'].filter((k) => k !== m[1]);
      assert.equal(res[m[1]].length, 1, `the key falls in ${m[1]}: ${JSON.stringify(res)}`);
      if (m[1] !== 'refused') assert.deepEqual(res[m[1]], [TARGET], 'repo-relative path');
      for (const k of others) assert.deepEqual(res[k], [], `${k} empty: ${JSON.stringify(res)}`);
    } else if (/^todas vazias(; backup removido)?$/.test(wantList)) {
      assert.deepEqual(res, { restored: [], discarded: [], refused: [] });
      if (/backup removido/.test(wantList)) assert.ok(!existsSync(join(root, BACKUP)), 'the unreadable backup is removed');
    } else throw new Error(`AC-21.${row.ex}: no check for "${wantList}"`);
    if (live) await live.kill();
  });
}

// --------------------------------------------------------------------- AC-22

const KILLED = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(1, 'Killed')] } } } });

// An item in `implementation` whose pending change is server/src/a.ts.
function pendingRepo(parent) {
  const root = makeRepoAt(parent, 'wt', {
    'fake-stryker.mjs': PREEMPT_FAKE_STRYKER,
    [TARGET]: 'export const a = 0;\n',
    'server/src/a.spec.ts': "it('a', () => {});\n",
  });
  toImplementation(root, { HEAVY_SLOT_DIR: tmp('heavy-rs-q-') });
  return root;
}

function gateMutate(root, args) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    env: childEnv(gateEnv(root, { HEAVY_SLOT_DIR: tmp('heavy-rs-q-'), FAKE_REPORTS: KILLED })),
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-22')) {
  test(`AC-22.${row.ex}: backup ${row['backup de `server`']}, on disk ${row['arquivo no disco']}, ${row['situação']} → file ${row['esperado: arquivo depois']}, exit ${row['esperado: exit']}, ${row['esperado: mensagem']}`, async () => {
    const sandbox = tmp('heavy-rs22-');
    const root = pendingRepo(join(sandbox, 'up'));
    const b = backupOf(row['backup de `server`']);
    const disk = row['arquivo no disco'].trim();
    if (disk !== '—') put(root, TARGET, textOf(disk));
    if (b.raw !== undefined) put(root, BACKUP, b.raw);
    else put(root, BACKUP, JSON.stringify({ [b.key]: b.value }));
    const situation = row['situação'].trim();
    let live = null;
    const args = ['--pending'];
    if (/^marca de execução de outro processo vivo$/.test(situation)) {
      live = sleeper();
      put(root, MARK, JSON.stringify({ pid: live.pid, pidStart: live.start }));
    } else if (/^chamada com `--dry-run`$/.test(situation)) args.push('--dry-run');
    else assert.equal(situation, 'nenhuma execução viva');
    const outside = b.key && !b.key.startsWith('src/') ? join(root, 'server', b.key) : null;
    const outsideBefore = outside ? snapshot(outside) : null;
    const before = get(root, TARGET);

    const r = gateMutate(root, args);

    const wantExit = row['esperado: exit'].trim();
    if (/^\d+$/.test(wantExit)) assert.equal(r.status, Number(wantExit), r.out);
    else {
      assert.equal(wantExit, 'diferente de 2');
      assert.notEqual(r.status, 2, r.out);
    }
    const wantFile = row['esperado: arquivo depois'].trim();
    if (/^T$/.test(wantFile)) assert.equal(get(root, TARGET), T, 'restored from the backup');
    else if (/^T novo$/.test(wantFile)) assert.equal(get(root, TARGET), T2, "the fixer's edit is kept");
    else if (/^inalterado(; backup removido)?$/.test(wantFile)) {
      assert.equal(get(root, TARGET), before);
      if (/backup removido/.test(wantFile)) assert.ok(!existsSync(join(root, BACKUP)), 'the unreadable backup is removed');
    } else if (/^intocado; backup mantido$/.test(wantFile)) {
      assert.equal(get(root, TARGET), before);
      assert.ok(existsSync(join(root, BACKUP)), 'backup kept');
    } else if (/^nada gravado fora do pacote$/.test(wantFile)) {
      assert.equal(snapshot(outside), outsideBefore, `nothing written at ${outside}`);
    } else throw new Error(`AC-22.${row.ex}: no check for "${wantFile}"`);

    const msg = row['esperado: mensagem'].trim();
    for (const clause of msg.split(', ')) {
      const c = clause.trim();
      let m;
      if ((m = /^sem `([^`]+)`$/.exec(c))) assert.ok(!r.out.includes(m[1]), `no "${m[1]}": ${r.out}`);
      else if ((m = /^`([^`]+)`$/.exec(c))) assert.ok(r.out.includes(m[1]), `"${m[1]}" in the output: ${r.out}`);
      else throw new Error(`AC-22.${row.ex}: no check for "${c}"`);
    }
    if (live) await live.kill();
  });
}

// ---------------------------------------------------------------------- R-10

const firstLine = (s) => s.split('\n')[0];
const formula = (c, b) => c !== b && (c.includes('stryMutAct_') || (firstLine(c) === '// @ts-nocheck' && firstLine(b) !== '// @ts-nocheck'));

const PIECES = ['// @ts-nocheck', '// @ts-nocheck ', ' // @ts-nocheck', '//@ts-nocheck', 'export const a = 1;', 'stryMutAct_9fa48("x")', 'const stryMutAct_ = 1;', 'x', '', '// stryMutAct', 'export const b = 2;'];
function randomText(r) {
  return Array.from({ length: 1 + r(4) }, () => PIECES[r(PIECES.length)]).join('\n') + (r(2) ? '\n' : '');
}
function pairs(r, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const b = randomText(r);
    const c = r(5) === 0 ? b : r(4) === 0 ? `// @ts-nocheck\n${b}` : r(4) === 0 ? `${b}stryMutAct_0\n` : randomText(r);
    out.push([c, b]);
  }
  return out;
}

test('R-10: strykerLeftover(c, b) ⇔ c ≠ b ∧ (c contains stryMutAct_ ∨ (c starts with a line `// @ts-nocheck` that b does not)) — 3000 seeded pairs', async () => {
  const gm = await gateMutateLib();
  assert.equal(typeof gm.strykerLeftover, 'function', 'gate-mutate.mjs exports strykerLeftover');
  const r = rng(1010);
  let yes = 0;
  for (const [c, b] of pairs(r, 3000)) {
    const want = formula(c, b);
    if (want) yes += 1;
    assert.equal(gm.strykerLeftover(c, b), want, JSON.stringify({ c, b }));
  }
  assert.ok(yes > 300 && yes < 2700, `both answers are exercised (${yes} true)`);
});

test('R-10: restoreAfterPreempt rewrites a target exactly when strykerLeftover is true — 80 seeded pairs', async () => {
  const gm = await gateMutateLib();
  assert.equal(typeof gm.restoreAfterPreempt, 'function', 'gate-mutate.mjs exports restoreAfterPreempt');
  const r = rng(1011);
  const root = makeRepoAt(tmp('heavy-r10-'), 'wt', { [TARGET]: T });
  for (const [c, b] of pairs(r, 80)) {
    put(root, TARGET, c);
    put(root, BACKUP, JSON.stringify({ 'src/a.ts': b }));
    await gm.restoreAfterPreempt(root);
    assert.equal(get(root, TARGET), formula(c, b) ? b : c, JSON.stringify({ c, b }));
  }
});

test('R-10: gate-mutate\'s restoreDeadRuns rewrites a target exactly when strykerLeftover is true — and exits 2 then (12 seeded pairs)', async () => {
  const r = rng(1012);
  const root = pendingRepo(tmp('heavy-r10cli-'));
  const list = pairs(r, 12);
  list.push([NOCHECK(T), T]); // the behaviour change of R-10 (AC-22.a)
  for (const [c, b] of list) {
    put(root, TARGET, c);
    put(root, BACKUP, JSON.stringify({ 'src/a.ts': b }));
    const res = gateMutate(root, ['--pending']);
    const restored = formula(c, b);
    assert.equal(get(root, TARGET), restored ? b : c, JSON.stringify({ c, b, out: res.out.slice(0, 400) }));
    if (restored) assert.equal(res.status, 2, `a restore fails the run: ${res.out.slice(0, 400)}`);
    rmSync(join(root, BACKUP), { force: true });
  }
});

// ----------------------------------------------------------------------- R-9

// Every file under `dir` → { rel: content }, skipping the subtrees in `skip`.
function tree(dir, skip = []) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const abs = join(d, name);
      if (skip.some((s) => abs === s || abs.startsWith(`${s}/`))) continue;
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs);
      else out[relative(dir, abs)] = readFileSync(abs, 'utf8');
    }
  };
  walk(dir);
  return out;
}

// Keys of every shape; the ones that leave the package point at files that
// exist and hold `stryMutAct_` (so a careless restore would write them).
function hostileKeys(r, sandbox, i) {
  const shapes = [
    () => `src/in-${i}.ts`,
    () => `src//dbl-${i}.ts`,
    () => `../outside-${i}.ts`,
    () => `../../escape-${i}.ts`,
    () => `../../../escape2-${i}.ts`,
    () => `src/../../frontend/x-${i}.ts`,
    () => `../server2/y-${i}.ts`,
    () => `${sandbox}/abs-${i}.ts`,
    () => `${sandbox}//double-${i}.ts`,
    () => `/${sandbox}/abs2-${i}.ts`,
    () => `./../../dot-${i}.ts`,
  ];
  return Array.from({ length: 2 + r(4) }, () => shapes[r(shapes.length)]());
}

test('R-9: restoreAfterPreempt never creates or changes a file outside the package, whatever the backup keys (relative, .., absolute, doubled /) — 40 seeded backups', async () => {
  const gm = await gateMutateLib();
  assert.equal(typeof gm.restoreAfterPreempt, 'function', 'gate-mutate.mjs exports restoreAfterPreempt');
  const r = rng(909);
  const sandbox = tmp('heavy-r9-');
  const root = makeRepoAt(join(sandbox, 'a', 'b'), 'wt', { [TARGET]: T });
  const pkg = join(root, 'server');
  for (let i = 0; i < 40; i++) {
    const keys = hostileKeys(r, sandbox, i);
    for (const k of keys) {
      const abs = k.startsWith('/') ? k : join(pkg, k);
      if (!(abs === pkg || abs.startsWith(`${pkg}/`)) && r(2)) put('/', abs, `left alone stryMutAct_${i}\n`);
    }
    put(root, BACKUP, JSON.stringify(Object.fromEntries(keys.map((k) => [k, `restored ${i}\n`]))));
    const before = tree(sandbox, [pkg, join(root, '.git')]);
    await gm.restoreAfterPreempt(root);
    assert.deepEqual(tree(sandbox, [pkg, join(root, '.git')]), before, `backup ${i}: ${JSON.stringify(keys)}`);
  }
});

test('R-9: gate-mutate\'s restoreDeadRuns never creates or changes a file outside the package either — 6 seeded backups through the CLI', async () => {
  const r = rng(910);
  const sandbox = tmp('heavy-r9cli-');
  const root = pendingRepo(join(sandbox, 'a', 'b'));
  const pkg = join(root, 'server');
  for (let i = 0; i < 6; i++) {
    const keys = hostileKeys(r, sandbox, i).filter((k) => !k.startsWith('src/'));
    const targets = keys.map((k) => (k.startsWith('/') ? k : join(pkg, k))).filter((abs) => !(abs === pkg || abs.startsWith(`${pkg}/`)));
    for (const abs of targets) put('/', abs, `left alone stryMutAct_${i}\n`);
    const before = Object.fromEntries(targets.map((abs) => [abs, snapshot(abs)]));
    const outsideRoot = tree(sandbox, [root]);
    put(root, BACKUP, JSON.stringify(Object.fromEntries(keys.map((k) => [k, `restored ${i}\n`]))));
    gateMutate(root, ['--pending']);
    for (const abs of targets) assert.equal(snapshot(abs), before[abs], `backup ${i}: ${abs} written (${JSON.stringify(keys)})`);
    assert.deepEqual(tree(sandbox, [root]), outsideRoot, `backup ${i}: nothing created outside the repo`);
    rmSync(join(root, BACKUP), { force: true });
  }
});
