// Feature pipeline-exemplos-autonomia, part L — the heavy-queue configuration:
// `heavy-slot.mjs config` (AC-51), its consumers (AC-52), `config-question`
// and the answer that writes the file (AC-53), and the user-only skill (AC-54).
//
// The file is <git-common-dir>/gated-heavy/config.json. Tests point the queue
// directory at a throwaway one with HEAVY_SLOT_DIR and put config.json there —
// never this machine's file. Every child gets the env scrubbed of HEAVY_* and
// of the variables that can tighten a limit.
// Run: node --test .claude/hooks/heavy-config.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, HOOK_MODULES } from './test-kit.mjs';
import {
  HOOKS,
  scrubEnv,
  childEnv,
  killAll,
  heavyLib,
  gitRepo,
  git,
  tmp,
  join,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  heldEntry,
  writeQueue,
  entriesOf,
  waitFor,
  spawnOwner,
  fakeSystemd,
  runCli,
  sleep,
  alive,
  writeConfig,
  readConfig,
} from './heavy-kit.mjs';
import { gateConcurrency } from './stryker-gate-options.mjs';

scrubEnv();
const running = new Set();
after(async () => {
  for (const c of running) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAll();
});

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEYS = ['slots', 'memHigh', 'memMax', 'mutateConcurrency', 'waitCeilingHours', 'warnMinutes'];
const DEFAULTS = { slots: 2, memHigh: '10G', memMax: '13G', mutateConcurrency: 4, waitCeilingHours: 12, warnMinutes: 20 };
// The variables of AC-51 that may tighten a limit; none is set unless a test says so.
const NO_LIMIT_ENV = { HEAVY_SLOTS: undefined, GATE_MEM_HIGH: undefined, GATE_MEM_MAX: undefined, GATE_MUTATE_CONCURRENCY: undefined };

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pick = (o) => Object.fromEntries(KEYS.map((k) => [k, o[k]]));

// A queue directory holding `config` (undefined = no file) as config.json.
function queueDir(config) {
  const dir = tmp('heavy-cfg-');
  if (config !== undefined) writeConfig(dir, config);
  return dir;
}

// `heavy-slot.mjs config` → { values, origin, invalid, out }.
// The spec names the six keys, the three origins and `invalid`, not the name
// of the property holding the origins: it is found by its shape — the one
// object whose six keys each map to `default`, `file` or `env`.
function config(dir, env = {}, cwd) {
  const r = runCli(['config'], { env: { HEAVY_SLOT_DIR: dir, ...NO_LIMIT_ENV, ...env }, cwd });
  assert.equal(r.status, 0, `heavy-slot.mjs config exits 0: ${r.stderr}`);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, `one JSON line on stdout: ${r.stdout}`);
  const out = JSON.parse(lines[0]);
  const isOrigins = (v) => isObject(v) && KEYS.every((k) => ['default', 'file', 'env'].includes(v[k]));
  const isValues = (v) => isObject(v) && KEYS.every((k) => k in v) && !isOrigins(v);
  const values = isValues(out) ? out : Object.values(out).find(isValues);
  assert.ok(values, `the effective configuration carries the six keys: ${r.stdout}`);
  const origin = Object.values(out).find(isOrigins);
  assert.ok(origin, `the origin (default | file | env) of each of the six keys: ${r.stdout}`);
  assert.ok('invalid' in out, `the output carries \`invalid\`: ${r.stdout}`);
  return { values: pick(values), origin: pick(origin), invalid: out.invalid, invalidText: JSON.stringify(out.invalid), out };
}

const allDefault = Object.fromEntries(KEYS.map((k) => [k, 'default']));
const nothingInvalid = (c) => {
  for (const word of [...KEYS, 'HEAVY_SLOTS', 'GATE_', 'config.json']) {
    assert.ok(!c.invalidText.includes(word), `nothing is invalid, but \`invalid\` cites ${word}: ${c.invalidText}`);
  }
};

// ----------------------------------------------------------------- AC-51

test('AC-51.a: no file and an empty environment — slots 2, memHigh 10G, memMax 13G, mutateConcurrency 4, waitCeilingHours 12, warnMinutes 20, all `default`', () => {
  const c = config(queueDir());
  assert.deepEqual(c.values, DEFAULTS);
  assert.deepEqual(c.origin, allDefault);
  nothingInvalid(c);
});

test('AC-51.b: a file with slots 3 — slots 3, origin `file`; the other keys stay default', () => {
  const c = config(queueDir({ slots: 3 }));
  assert.deepEqual(c.values, { ...DEFAULTS, slots: 3 });
  assert.deepEqual(c.origin, { ...allDefault, slots: 'file' });
  nothingInvalid(c);
});

test('AC-51.c: a file with slots 3 and HEAVY_SLOTS=1 — slots 1, origin `env`', () => {
  const c = config(queueDir({ slots: 3 }), { HEAVY_SLOTS: '1' });
  assert.equal(c.values.slots, 1);
  assert.equal(c.origin.slots, 'env');
  nothingInvalid(c);
});

test('AC-51.d: a file with slots "abc" — slots 2, origin `default`, `invalid` cites slots', () => {
  const c = config(queueDir({ slots: 'abc' }));
  assert.deepEqual(c.values, DEFAULTS);
  assert.deepEqual(c.origin, allDefault);
  assert.ok(c.invalidText.includes('slots'), c.invalidText);
});

test('AC-51.e: a file with memHigh 14G above memMax 13G — both at the default, `invalid` cites the pair', () => {
  const c = config(queueDir({ memHigh: '14G', memMax: '13G' }));
  assert.equal(c.values.memHigh, '10G');
  assert.equal(c.values.memMax, '13G');
  assert.equal(c.origin.memHigh, 'default');
  assert.equal(c.origin.memMax, 'default');
  assert.ok(c.invalidText.includes('memHigh') && c.invalidText.includes('memMax'), c.invalidText);
});

test('AC-51.f: a file that is not JSON — everything at the default, `invalid` cites the file', () => {
  const c = config(queueDir('{ "slots": 3, '));
  assert.deepEqual(c.values, DEFAULTS);
  assert.deepEqual(c.origin, allDefault);
  assert.ok(c.invalidText.includes('config.json'), c.invalidText);
});

test('AC-51.g: no file and HEAVY_SLOTS=8 (above the default) — slots 2, origin `default`, `invalid` cites HEAVY_SLOTS', () => {
  const c = config(queueDir(), { HEAVY_SLOTS: '8' });
  assert.equal(c.values.slots, 2);
  assert.equal(c.origin.slots, 'default');
  assert.ok(c.invalidText.includes('HEAVY_SLOTS'), c.invalidText);
});

test('AC-51.h: no file and HEAVY_SLOTS=abc — slots 2, origin `default`, `invalid` cites HEAVY_SLOTS', () => {
  const c = config(queueDir(), { HEAVY_SLOTS: 'abc' });
  assert.equal(c.values.slots, 2);
  assert.equal(c.origin.slots, 'default');
  assert.ok(c.invalidText.includes('HEAVY_SLOTS'), c.invalidText);
});

test('AC-51.i: a file with memHigh "10g" (lower case) — memHigh 10G, origin `default`, `invalid` cites memHigh', () => {
  const c = config(queueDir({ memHigh: '10g' }));
  assert.equal(c.values.memHigh, '10G');
  assert.equal(c.origin.memHigh, 'default');
  assert.ok(c.invalidText.includes('memHigh'), c.invalidText);
});

test('AC-51.j: a file with slots "3" (a string) — slots 2, origin `default`, `invalid` cites slots', () => {
  const c = config(queueDir({ slots: '3' }));
  assert.equal(c.values.slots, 2);
  assert.equal(c.origin.slots, 'default');
  assert.ok(c.invalidText.includes('slots'), c.invalidText);
});

test('AC-51: the file wins over the default for every key, including values above the default', () => {
  const file = { slots: 5, memHigh: '20G', memMax: '24G', mutateConcurrency: 8, waitCeilingHours: 48, warnMinutes: 45 };
  const c = config(queueDir(file));
  assert.deepEqual(c.values, file);
  assert.deepEqual(c.origin, Object.fromEntries(KEYS.map((k) => [k, 'file'])));
  nothingInvalid(c);
});

test('AC-51: the ends of each range are valid — slots 1 and 8, memory 1G and 64G, mutateConcurrency 1 and 16, waitCeilingHours 1 and 72, warnMinutes 1 and 240', () => {
  const low = { slots: 1, memHigh: '1G', memMax: '1G', mutateConcurrency: 1, waitCeilingHours: 1, warnMinutes: 1 };
  const high = { slots: 8, memHigh: '64G', memMax: '64G', mutateConcurrency: 16, waitCeilingHours: 72, warnMinutes: 240 };
  for (const file of [low, high]) {
    const c = config(queueDir(file));
    assert.deepEqual(c.values, file);
    nothingInvalid(c);
  }
});

test('AC-51: a file value out of its range falls back to the default and is cited in `invalid`; the valid keys of the same file still apply', () => {
  const cases = [
    ['slots', 0],
    ['slots', 9],
    ['slots', 2.5],
    ['memHigh', '0G'],
    ['memHigh', '10'],
    ['memHigh', 10],
    ['memMax', '65G'],
    ['memMax', '13GB'],
    ['mutateConcurrency', 0],
    ['mutateConcurrency', 17],
    ['waitCeilingHours', 0],
    ['waitCeilingHours', 73],
    ['warnMinutes', 0],
    ['warnMinutes', 241],
  ];
  for (const [key, bad] of cases) {
    // A valid neighbour of another key, to see the file is still read.
    const other = key === 'warnMinutes' ? { waitCeilingHours: 30 } : { warnMinutes: 30 };
    const [otherKey] = Object.keys(other);
    const c = config(queueDir({ [key]: bad, ...other }));
    const what = `${key}=${JSON.stringify(bad)}`;
    assert.deepEqual(c.values[key], DEFAULTS[key], what);
    assert.equal(c.origin[key], 'default', what);
    assert.ok(c.invalidText.includes(key), `${what}: ${c.invalidText}`);
    assert.equal(c.values[otherKey], 30, `${what}: ${otherKey} of the same file still applies`);
    assert.equal(c.origin[otherKey], 'file', what);
  }
});

test('AC-51: an environment variable only tightens — below the file it wins, above the file it is ignored and cited', () => {
  const below = config(queueDir({ slots: 5 }), { HEAVY_SLOTS: '3' });
  assert.equal(below.values.slots, 3, 'above the default but below the file: still a tightening');
  assert.equal(below.origin.slots, 'env');
  nothingInvalid(below);

  const above = config(queueDir({ slots: 3 }), { HEAVY_SLOTS: '5' });
  assert.equal(above.values.slots, 3);
  assert.equal(above.origin.slots, 'file');
  assert.ok(above.invalidText.includes('HEAVY_SLOTS'), above.invalidText);

  for (const bad of ['0', '-1', '1.5', '']) {
    const c = config(queueDir(), { HEAVY_SLOTS: bad });
    assert.equal(c.values.slots, 2, `HEAVY_SLOTS=${JSON.stringify(bad)}`);
    assert.equal(c.origin.slots, 'default', `HEAVY_SLOTS=${JSON.stringify(bad)}`);
  }
});

test('AC-51: GATE_MEM_HIGH / GATE_MEM_MAX and GATE_MUTATE_CONCURRENCY tighten memHigh / memMax and mutateConcurrency, and never raise them', () => {
  const tight = config(queueDir(), { GATE_MEM_HIGH: '7G', GATE_MEM_MAX: '9G', GATE_MUTATE_CONCURRENCY: '2' });
  assert.deepEqual(tight.values, { ...DEFAULTS, memHigh: '7G', memMax: '9G', mutateConcurrency: 2 });
  assert.deepEqual(tight.origin, { ...allDefault, memHigh: 'env', memMax: 'env', mutateConcurrency: 'env' });
  nothingInvalid(tight);

  const raised = config(queueDir(), { GATE_MEM_HIGH: '12G', GATE_MEM_MAX: '32G', GATE_MUTATE_CONCURRENCY: '9' });
  assert.deepEqual(raised.values, DEFAULTS, 'an agent cannot raise a limit through the environment');
  assert.deepEqual(raised.origin, allDefault);
  for (const name of ['GATE_MEM_HIGH', 'GATE_MEM_MAX', 'GATE_MUTATE_CONCURRENCY']) {
    assert.ok(raised.invalidText.includes(name), `${name} is cited: ${raised.invalidText}`);
  }

  const overFile = config(queueDir({ memHigh: '20G', memMax: '24G', mutateConcurrency: 8 }), { GATE_MEM_HIGH: '16G', GATE_MEM_MAX: '30G', GATE_MUTATE_CONCURRENCY: '6' });
  assert.equal(overFile.values.memHigh, '16G');
  assert.equal(overFile.origin.memHigh, 'env');
  assert.equal(overFile.values.memMax, '24G', 'GATE_MEM_MAX above the file is ignored');
  assert.equal(overFile.origin.memMax, 'file');
  assert.equal(overFile.values.mutateConcurrency, 6);
  assert.equal(overFile.origin.mutateConcurrency, 'env');
});

test('AC-51: without the test override the file is <git-common-dir>/gated-heavy/config.json — the same for the main checkout and every worktree', () => {
  const main = gitRepo('cfg-main');
  const wt = join(tmp('heavy-cfg-wt-'), 'wt-item');
  git(main, ['worktree', 'add', '-q', '-b', 'fix/item', wt]);
  const dir = join(main, '.git', 'gated-heavy');
  writeConfig(dir, { slots: 3, warnMinutes: 45 });
  for (const cwd of [main, wt]) {
    const c = config(undefined, {}, cwd);
    assert.equal(c.values.slots, 3, cwd);
    assert.equal(c.values.warnMinutes, 45, cwd);
    assert.equal(c.origin.slots, 'file', cwd);
  }
  assert.ok(!existsSync(join(wt, 'gated-heavy')), 'nothing is created inside the worktree');
  assert.deepEqual(readConfig(dir), { slots: 3, warnMinutes: 45 }, '`config` never rewrites the file');
});

test('AC-51: `config` only reads — a broken or invalid file is left byte for byte as it was', () => {
  for (const content of ['{ "slots": 3, ', JSON.stringify({ slots: 'abc', memHigh: '14G', memMax: '13G' })]) {
    const dir = queueDir(content);
    config(dir);
    assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), content);
    assert.deepEqual(readdirSync(dir), ['config.json']);
  }
});

// ----------------------------------------------------------------- AC-52

test('AC-52: the number of slots of the queue comes from the config file — status header and heavyQueueStatus', async () => {
  const dir = queueDir({ slots: 3 });
  const r = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'heavy slots: 3 · used: 0 · waiting: 0');
  const { heavyQueueStatus } = await heavyLib();
  assert.equal(heavyQueueStatus({ dir }).slots, 3);

  // The environment cannot raise it, only tighten it.
  const raised = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '6' } });
  assert.equal(raised.stdout.trim(), 'heavy slots: 3 · used: 0 · waiting: 0');
  const bare = runCli(['status'], { env: { HEAVY_SLOT_DIR: queueDir(), HEAVY_SLOTS: '6' } });
  assert.equal(bare.stdout.trim(), 'heavy slots: 2 · used: 0 · waiting: 0', 'HEAVY_SLOTS above the default is ignored');
  const tight = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1' } });
  assert.equal(tight.stdout.trim(), 'heavy slots: 1 · used: 0 · waiting: 0');
});

test('AC-52: with slots 1 in the config file the 2nd owner waits for the 1st; with slots 3 a 3rd owner runs beside two', async () => {
  const one = queueDir({ slots: 1 });
  const root = gitRepo('cfg-slots');
  const ctl = tmp('heavy-cfg-ctl-');
  const env = (dir, n) => ({ HEAVY_SLOT_DIR: dir, OWNER_HOLD: join(ctl, `release-${n}`) });
  const a = spawnOwner('a', { cwd: root, env: env(one, 'a') });
  await waitFor(() => a.ev('start'), { owners: [a], what: 'a starts' });
  const b = spawnOwner('b', { cwd: root, env: env(one, 'b') });
  await waitFor(() => entriesOf(one).some((e) => e.pid === b.pid), { owners: [a, b], what: 'b is in the queue' });
  await sleep(600);
  assert.equal(b.ev('start'), undefined, 'one slot: b waits for a');
  assert.equal(entriesOf(one).find((e) => e.pid === b.pid)?.state, 'waiting');
  writeFileSync(join(ctl, 'release-a'), '');
  await waitFor(() => b.ev('start'), { owners: [b], what: 'b starts after a' });
  writeFileSync(join(ctl, 'release-b'), '');
  await Promise.all([a.exited, b.exited]);

  const three = queueDir({ slots: 3 });
  const owners = ['x', 'y', 'z'].map((n) => spawnOwner(n, { cwd: root, env: env(three, n) }));
  await waitFor(() => owners.every((o) => entriesOf(three).some((e) => e.pid === o.pid)), { owners, what: 'three owners in the queue' });
  await sleep(600);
  assert.equal(owners.filter((o) => o.ev('start')).length, 3, 'three slots: all three run at once');
  for (const n of ['x', 'y', 'z']) writeFileSync(join(ctl, `release-${n}`), '');
  await Promise.all(owners.map((o) => o.exited));
});

// The systemd-run argv before `--`, for the one command an owner ran.
async function scopeArgs(name, config, env = {}) {
  const sd = fakeSystemd();
  const dir = queueDir(config);
  const o = spawnOwner(name, {
    cwd: gitRepo(`cfg-${name}`),
    env: { HEAVY_SLOT_DIR: dir, OWNER_RUNS: JSON.stringify([{ cmd: 'true', args: [] }]), ...sd.env, ...env },
  });
  await o.exited;
  assert.equal(o.log().filter((l) => l.ev === 'ran').length, 1, `owner ${name} ran its command: ${JSON.stringify(o.log())}`);
  const [c] = sd.runCalls().filter((call) => call.includes('--'));
  assert.ok(c, JSON.stringify(sd.runCalls()));
  return c.slice(0, c.indexOf('--')).filter((a) => a.startsWith('Memory'));
}

test('AC-52: MemoryHigh / MemoryMax of the scope come from memHigh / memMax of the config file', async () => {
  assert.deepEqual(await scopeArgs('mem-low', { memHigh: '6G', memMax: '8G' }), ['MemoryHigh=6G', 'MemoryMax=8G']);
  assert.deepEqual(await scopeArgs('mem-high', { memHigh: '20G', memMax: '24G' }), ['MemoryHigh=20G', 'MemoryMax=24G'], 'the file may go above the default');
});

test('AC-52: over the config file GATE_MEM_HIGH / GATE_MEM_MAX only tighten the scope — above the file they are ignored', async () => {
  const file = { memHigh: '8G', memMax: '12G' };
  assert.deepEqual(await scopeArgs('mem-env-up', file, { GATE_MEM_HIGH: '30G', GATE_MEM_MAX: '40G' }), ['MemoryHigh=8G', 'MemoryMax=12G']);
  assert.deepEqual(await scopeArgs('mem-env-down', file, { GATE_MEM_HIGH: '5G', GATE_MEM_MAX: '9G' }), ['MemoryHigh=5G', 'MemoryMax=9G']);
  assert.deepEqual(await scopeArgs('mem-env-default', undefined, { GATE_MEM_HIGH: '30G', GATE_MEM_MAX: '40G' }), ['MemoryHigh=10G', 'MemoryMax=13G']);
});

test('AC-52: gateConcurrency reads mutateConcurrency from the config file; GATE_MUTATE_CONCURRENCY only tightens it', () => {
  const env = (dir, extra = {}) => ({ HEAVY_SLOT_DIR: dir, ...extra });
  assert.equal(gateConcurrency(env(queueDir())), 4, 'no file: the default');
  assert.equal(gateConcurrency(env(queueDir({ mutateConcurrency: 2 }))), 2);
  assert.equal(gateConcurrency(env(queueDir({ mutateConcurrency: 12 }))), 12);
  assert.equal(gateConcurrency(env(queueDir({ mutateConcurrency: 12 }), { GATE_MUTATE_CONCURRENCY: '3' })), 3);
  assert.equal(gateConcurrency(env(queueDir({ mutateConcurrency: 2 }), { GATE_MUTATE_CONCURRENCY: '3' })), 2, 'the environment cannot raise it');
  assert.equal(gateConcurrency(env(queueDir(), { GATE_MUTATE_CONCURRENCY: '9' })), 4, 'nor above the default');
  assert.equal(gateConcurrency(env(queueDir({ mutateConcurrency: 17 }))), 4, 'an invalid file value is the default');
});

test('AC-52: the `held` warning follows warnMinutes of the config file — " held >5m" after 6 minutes with warnMinutes 5, nothing with the default 20', async () => {
  const six = () => heldEntry({ seq: 1, worktree: '/x/wt-six', kind: 'mutate', startedAt: iso(6 * 60_000) });
  const dir = queueDir({ warnMinutes: 5 });
  const held = six();
  writeQueue(dir, [held.e]);
  const st = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir } });
  assert.equal(st.status, 0, st.stderr);
  const line = st.stdout.split('\n').find((l) => l.startsWith('#1'));
  assert.ok(line, st.stdout);
  assert.match(line, / held >5m$/);

  // The waiter's notice carries it too.
  writeConfig(dir, { warnMinutes: 5, slots: 1 });
  const w = spawnOwner('w-held', { cwd: gitRepo('cfg-held'), env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOT_NOTICE_MS: '200' } });
  await waitFor(() => /heavy: #1 in queue/.test(w.stderr()), { owners: [w], what: 'waiter notice' });
  assert.match(w.stderr(), /heavy: #1 in queue, behind wt-six \(mutate, 6m\d\ds\) — held >5m/);
  assert.ok(alive(held.s.pid), 'a long hold is never killed');

  // Control: the default (20 min) and a longer configured warning say nothing at 6 minutes.
  for (const cfg of [undefined, { warnMinutes: 30 }]) {
    const d = queueDir(cfg);
    writeQueue(d, [six().e]);
    assert.doesNotMatch(runCli(['status'], { env: { HEAVY_SLOT_DIR: d } }).stdout, /held/);
  }
  // And with warnMinutes 30 an entry 25 minutes old — past the default — is not flagged.
  const d30 = queueDir({ warnMinutes: 30 });
  writeQueue(d30, [heldEntry({ seq: 1, worktree: '/x/wt-25', kind: 'mutate', startedAt: iso(25 * 60_000) }).e]);
  assert.doesNotMatch(runCli(['status'], { env: { HEAVY_SLOT_DIR: d30 } }).stdout, /held/);
});

// --- the Stop hook's wait ceiling -------------------------------------------

const SLEEPER = 'setTimeout(() => {}, 120000);\n';
const SESSION = 's-1';
const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();

// A tree with its own copy of the hooks, a live item waiting on a heavy step
// since `hours` ago, and that heavy step "running" (a sleeper at the mechanic's path).
async function waitingTree(hours) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heavy-cfg-stop-')));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  for (const f of HOOK_MODULES) copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  for (const f of ['gate-mechanic.mjs', 'gate-mutate.mjs']) writeFileSync(join(root, '.claude', 'hooks', f), SLEEPER);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    stage: 'implementation',
    mode: 'auto',
    session: SESSION,
    touched: new Date().toISOString(),
    heavyWait: { stage: 'implementation', since: hoursAgo(hours) },
  };
  writeFileSync(join(root, '.claude', 'state', 'current.json'), JSON.stringify(state, null, 2) + '\n');
  const c = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs')], { cwd: root, stdio: 'ignore' });
  running.add(c);
  await sleep(150);
  return {
    root,
    step: c,
    async stop() {
      c.kill('SIGKILL');
      await new Promise((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once('exit', r)));
      running.delete(c);
    },
  };
}

function runStop(root, dir) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'guard-completion.mjs')], {
    input: JSON.stringify({ cwd: root, session_id: SESSION }),
    encoding: 'utf8',
    env: childEnv({ HEAVY_SLOT_DIR: dir }),
  });
  let out = {};
  try {
    out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  } catch {
    /* non-JSON stdout => allow */
  }
  return { decision: out.decision === 'block' ? 'block' : 'allow', reason: out.reason ?? '', status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('AC-52: the Stop hook reads waitCeilingHours — with 1 h configured, a heavy wait of 1.5 h blocks the stop and the step is not killed', async () => {
  const t = await waitingTree(1.5);
  try {
    const r = runStop(t.root, queueDir({ waitCeilingHours: 1 }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.decision, 'block', `past the configured ceiling: ${r.stdout}`);
    assert.match(r.reason, /fila pesada há 1h/);
    await sleep(100);
    assert.ok(alive(t.step.pid), 'the heavy step is never killed');
  } finally {
    await t.stop();
  }
});

test('AC-52: with waitCeilingHours 30 a heavy wait of 20 h — past the default 12 h — still releases the stop; the ceiling is read at each check', async () => {
  const t = await waitingTree(20);
  try {
    const dir = queueDir({ waitCeilingHours: 30 });
    const r = runStop(t.root, dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.decision, 'allow', `under the configured ceiling: ${r.stdout}`);
    // The user lowers the ceiling while the step waits: the next check sees it.
    writeConfig(dir, { waitCeilingHours: 10 });
    const next = runStop(t.root, dir);
    assert.equal(next.decision, 'block', `the new ceiling applies at once: ${next.stdout}`);
    assert.match(next.reason, /fila pesada há 20h/);
  } finally {
    await t.stop();
  }
});

// ----------------------------------------------------------------- AC-53

const question = (key, value, current) => `Definir ${key} = ${value} na fila pesada desta máquina? (atual: ${current})`;

function configQuestion(dir, key, value) {
  const before = existsSync(join(dir, 'config.json')) ? readFileSync(join(dir, 'config.json'), 'utf8') : null;
  const r = runCli(['config-question', key, value], { env: { HEAVY_SLOT_DIR: dir, ...NO_LIMIT_ENV } });
  const after = existsSync(join(dir, 'config.json')) ? readFileSync(join(dir, 'config.json'), 'utf8') : null;
  assert.equal(after, before, 'config-question never writes the file');
  return r;
}

function printed(dir, key, value, current) {
  const r = configQuestion(dir, key, value);
  assert.equal(r.status, 0, `config-question ${key} ${value}: ${r.stderr}`);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, `one JSON line on stdout: ${r.stdout}`);
  assert.deepEqual(JSON.parse(lines[0]), { question: question(key, value, current), approve: 'Definir', reject: 'Manter' });
}

// A refusal: exit 1, a message on stderr, no question on stdout, no file
// changed. `valid` is a value of the same key the command accepts from the
// same directory — so the refusal is about the value, not about the command.
function refused(dir, key, value, valid) {
  if (valid) printed(dir, key, valid.value, valid.current);
  const r = configQuestion(dir, key, value);
  assert.equal(r.status, 1, `config-question ${key} ${value} is refused with exit 1: ${r.stdout}${r.stderr}`);
  assert.notEqual(r.stderr.trim(), '', 'the refusal explains itself on stderr');
  assert.equal(r.stdout.trim(), '', 'no question is printed');
}

test('AC-53.a: `config-question slots 3` prints the question, with the current value', () => {
  printed(queueDir(), 'slots', '3', '2');
});

test('AC-53.b: `config-question slots 0` is refused — range 1–8', () => {
  refused(queueDir(), 'slots', '0', { value: '1', current: '2' });
  refused(queueDir(), 'slots', '9', { value: '8', current: '2' });
});

test('AC-53.c: `config-question memMax 8G` with memHigh at 10G is refused — the maximum below the high mark', () => {
  refused(queueDir(), 'memMax', '8G', { value: '11G', current: '13G' });
  // The same value is fine once the file puts memHigh under it.
  printed(queueDir({ memHigh: '6G' }), 'memMax', '8G', '13G');
});

test('AC-53.d: `config-question mutateConcurrency 17` is refused — range 1–16', () => {
  refused(queueDir(), 'mutateConcurrency', '17', { value: '16', current: '4' });
  refused(queueDir(), 'mutateConcurrency', '0', { value: '1', current: '4' });
});

test('AC-53.e: `config-question waitCeilingHours 100` is refused — range 1–72', () => {
  refused(queueDir(), 'waitCeilingHours', '100', { value: '72', current: '12' });
  refused(queueDir(), 'waitCeilingHours', '0', { value: '1', current: '12' });
});

test('AC-53.f: `config-question warnMinutes 30` prints the question', () => {
  printed(queueDir(), 'warnMinutes', '30', '20');
});

test('AC-53.g: `config-question cores 4` is refused — unknown key', () => {
  const dir = queueDir();
  printed(dir, 'slots', '4', '2');
  refused(dir, 'cores', '4');
});

test('AC-53.h: `config-question slots 1.5` is refused — not an integer', () => {
  refused(queueDir(), 'slots', '1.5', { value: '1', current: '2' });
  refused(queueDir(), 'slots', 'abc', { value: '1', current: '2' });
});

test('AC-53.i: `config-question memHigh 10` (no unit) is refused', () => {
  refused(queueDir(), 'memHigh', '10', { value: '9G', current: '10G' });
  refused(queueDir(), 'memHigh', '9g', { value: '9G', current: '10G' });
  refused(queueDir(), 'memHigh', '65G', { value: '9G', current: '10G' });
});

test('AC-53.j: `config-question memMax 10G` with memHigh at 10G prints the question — equal is accepted', () => {
  printed(queueDir(), 'memMax', '10G', '13G');
});

test('AC-53.k: `config-question warnMinutes 0` is refused — range 1–240', () => {
  refused(queueDir(), 'warnMinutes', '0', { value: '1', current: '20' });
  refused(queueDir(), 'warnMinutes', '241', { value: '240', current: '20' });
});

test('AC-53: memHigh above the current memMax is refused too, and a missing key or value is a refusal', () => {
  refused(queueDir(), 'memHigh', '14G', { value: '13G', current: '10G' });
  const dir = queueDir();
  printed(dir, 'slots', '3', '2');
  for (const args of [['config-question'], ['config-question', 'slots']]) {
    const r = runCli(args, { env: { HEAVY_SLOT_DIR: dir, ...NO_LIMIT_ENV } });
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout.trim(), '');
  }
});

test('AC-53: `(atual: …)` is the value in force now — the one of the file, or the environment\'s tightening', () => {
  printed(queueDir({ slots: 5, memHigh: '20G', memMax: '24G' }), 'slots', '6', '5');
  printed(queueDir({ slots: 5, memHigh: '20G', memMax: '24G' }), 'memMax', '22G', '24G');
  printed(queueDir({ warnMinutes: 45 }), 'warnMinutes', '60', '45');
});

// --- the answer writes the file ---------------------------------------------

// The PostToolUse payload of AskUserQuestion: `answers` maps each question's
// text to the chosen label.
function answer(root, dir, answers, extra = {}) {
  const payload = {
    session_id: SESSION,
    hook_event_name: 'PostToolUse',
    cwd: root,
    tool_name: 'AskUserQuestion',
    tool_input: {
      questions: Object.keys(answers).map((q) => ({ question: q, header: 'Fila pesada', multiSelect: false, options: [{ label: 'Definir' }, { label: 'Manter' }] })),
    },
    tool_response: { answers },
    ...extra,
  };
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'answer-gate.mjs')], {
    cwd: root,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: childEnv({ HEAVY_SLOT_DIR: dir, ...NO_LIMIT_ENV }),
  });
  assert.equal(r.status, 0, 'answer-gate.mjs always exits 0');
  assert.equal((r.stdout ?? '').trim(), '', 'answer-gate.mjs prints nothing');
  return r;
}

// The question the CLI builds right now for (key, value) in `dir`.
function ask(dir, key, value) {
  const r = runCli(['config-question', key, value], { env: { HEAVY_SLOT_DIR: dir, ...NO_LIMIT_ENV } });
  try {
    return JSON.parse(r.stdout).question;
  } catch {
    return null;
  }
}

const rawConfig = (dir) => (existsSync(join(dir, 'config.json')) ? readFileSync(join(dir, 'config.json'), 'utf8') : null);

test('AC-53: answering `Definir` to the exact question writes the key to config.json, and `config` then shows it from the file', () => {
  const root = makeRepo();
  const dir = queueDir();
  answer(root, dir, { [question('slots', '3', '2')]: 'Definir' });
  assert.deepEqual(readConfig(dir), { slots: 3 }, 'the file holds only the key asked for, as a number');
  assert.deepEqual(readdirSync(dir), ['config.json'], 'written through a temporary + rename: nothing else is left behind');
  const c = config(dir);
  assert.equal(c.values.slots, 3);
  assert.equal(c.origin.slots, 'file');

  const mem = queueDir();
  answer(root, mem, { [question('memMax', '16G', '13G')]: 'Definir' });
  assert.deepEqual(readConfig(mem), { memMax: '16G' }, 'a memory value is kept as `<n>G`');
  rmSync(root, { recursive: true, force: true });
});

test('AC-53: the question `config-question` prints is the one the hook accepts', () => {
  const root = makeRepo();
  const dir = queueDir({ warnMinutes: 45 });
  const q = ask(dir, 'warnMinutes', '60');
  assert.equal(q, question('warnMinutes', '60', '45'));
  answer(root, dir, { [q]: 'Definir' });
  assert.deepEqual(readConfig(dir), { warnMinutes: 60 });
  rmSync(root, { recursive: true, force: true });
});

test('AC-53: only the key asked for changes — the other valid keys of the file are preserved', () => {
  const root = makeRepo();
  const before = { slots: 2, memHigh: '8G', memMax: '12G', warnMinutes: 30 };
  const dir = queueDir(before);
  answer(root, dir, { [question('slots', '4', '2')]: 'Definir' });
  assert.deepEqual(readConfig(dir), { ...before, slots: 4 });
  answer(root, dir, { [question('waitCeilingHours', '24', '12')]: 'Definir' });
  assert.deepEqual(readConfig(dir), { ...before, slots: 4, waitCeilingHours: 24 });
  assert.deepEqual(readdirSync(dir), ['config.json']);
  rmSync(root, { recursive: true, force: true });
});

test('AC-53: a broken config.json is replaced by a file with only the key asked for', () => {
  const root = makeRepo();
  const dir = queueDir('{ "slots": 3, "warnMinutes": ');
  // With the file unreadable everything is at the default: the current value is 2.
  answer(root, dir, { [question('slots', '5', '2')]: 'Definir' });
  let parsed;
  try {
    parsed = JSON.parse(rawConfig(dir));
  } catch {
    parsed = 'still broken';
  }
  assert.deepEqual(parsed, { slots: 5 });
  assert.deepEqual(readdirSync(dir), ['config.json']);
  rmSync(root, { recursive: true, force: true });
});

test('AC-53: several questions in one call — the exact config question answered `Definir` is written, the others are ignored', () => {
  const root = makeRepo();
  const dir = queueDir();
  answer(root, dir, { 'Qual caixa usar?': 'Mia', [question('warnMinutes', '30', '20')]: 'Definir' });
  assert.deepEqual(readConfig(dir), { warnMinutes: 30 });
  rmSync(root, { recursive: true, force: true });
});

test('AC-53: nothing is written for `Manter`, a free-text answer, a question with more or less text, a stale current value, a value out of range, an unknown key or a subagent', () => {
  const root = makeRepo();
  const exact = question('slots', '3', '2');
  const cases = [
    ['Manter', { [exact]: 'Manter' }],
    ['free text containing the label', { [exact]: 'Definir, mas só amanhã' }],
    ['label in another case', { [exact]: 'definir' }],
    ['question with text after', { [`${exact} Confirma?`]: 'Definir' }],
    ['question with text before', { [`Atenção: ${exact}`]: 'Definir' }],
    ['question without the current value', { 'Definir slots = 3 na fila pesada desta máquina?': 'Definir' }],
    ['stale current value', { [question('slots', '3', '4')]: 'Definir' }],
    ['value out of range', { [question('slots', '9', '2')]: 'Definir' }],
    ['value that is not an integer', { [question('slots', '1.5', '2')]: 'Definir' }],
    ['memMax below memHigh', { [question('memMax', '8G', '13G')]: 'Definir' }],
    ['unknown key', { [question('cores', '4', '2')]: 'Definir' }],
  ];
  for (const [what, answers] of cases) {
    const dir = queueDir();
    answer(root, dir, answers);
    assert.equal(rawConfig(dir), null, `${what}: no file is written`);
    assert.deepEqual(readdirSync(dir), [], `${what}: nothing is left in the directory`);
  }
  // A subagent's payload is ignored even with the exact question and answer.
  const sub = queueDir();
  answer(root, sub, { [exact]: 'Definir' }, { agent_id: 'agent-3', agent_type: 'implementer' });
  assert.equal(rawConfig(sub), null, 'payload with agent_type: no file is written');
  // No answers at all: nothing, and still exit 0 (asserted in answer()).
  const none = queueDir();
  answer(root, none, {}, { tool_response: {} });
  assert.equal(rawConfig(none), null);
  rmSync(root, { recursive: true, force: true });
});

test('AC-53: a refused answer leaves an existing file byte for byte; the current value is read when the answer arrives', () => {
  const root = makeRepo();
  const content = JSON.stringify({ slots: 4, warnMinutes: 30 }, null, 2) + '\n';
  const dir = queueDir(content);
  // The question was built when slots was 2; the file says 4 now.
  answer(root, dir, { [question('slots', '3', '2')]: 'Definir' });
  assert.equal(rawConfig(dir), content, 'stale question: untouched');
  answer(root, dir, { [question('slots', '3', '4')]: 'Manter' });
  assert.equal(rawConfig(dir), content, 'Manter: untouched');
  // Control: the same question, exact for the file as it is now, answered `Definir`.
  answer(root, dir, { [question('slots', '3', '4')]: 'Definir' });
  assert.deepEqual(readConfig(dir), { slots: 3, warnMinutes: 30 });
  rmSync(root, { recursive: true, force: true });
});

// ----------------------------------------------------------------- AC-54

test('AC-54: the skill heavy-config is user-only (disable-model-invocation: true) and tells to show `config`, build the question with `config-question` and ask it in the chat', () => {
  const file = join(REPO, '.claude', 'skills', 'heavy-config', 'SKILL.md');
  assert.ok(existsSync(file), '.claude/skills/heavy-config/SKILL.md exists');
  const md = readFileSync(file, 'utf8');
  const fm = md.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(fm, 'the skill has a frontmatter');
  assert.match(fm[1], /^disable-model-invocation:\s*true\s*$/m, 'only the user invokes it');
  const body = md.slice(fm[0].length);
  assert.match(body, /node \.claude\/hooks\/heavy-slot\.mjs config(?![-\w])/, 'shows the current configuration');
  assert.match(body, /heavy-slot\.mjs config-question/, 'builds the question with config-question');
  assert.match(body, /AskUserQuestion/, 'asks the question in the chat, where answer-gate.mjs sees the answer');
  assert.ok(body.indexOf('heavy-slot.mjs config-question') < body.indexOf('AskUserQuestion'), 'the question is built before it is asked');
  assert.doesNotMatch(body, /(>|tee|Write|Edit)[^\n]*config\.json/, 'the skill never tells to write config.json by hand');
});
