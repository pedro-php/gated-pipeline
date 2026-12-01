// Shared helpers for the heavy-step-queue tests (fix heavy-step-queue). Not a
// test file itself: `node --test` only picks up `*.test.mjs`.
//
// Every test runs on a throwaway queue (HEAVY_SLOT_DIR / opts.dir, or the
// git-common-dir of a throwaway repo), never the machine's real queue, never
// real systemd: HEAVY_SYSTEMD_RUN points at a missing binary unless a test
// installs the fake one below. HEAVY_SLOT_ID is stripped from the inherited
// env: the hook suite itself runs inside the mechanic's slot (P5).
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  chmodSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HOOKS = dirname(fileURLToPath(import.meta.url));
export const HEAVY_LIB = join(HOOKS, 'heavy-slot.mjs');
export const HEAVY_CLI = HEAVY_LIB;
export const NO_SYSTEMD = '/nonexistent/heavy-test/systemd-run';

// The variables that can tighten the heavy-queue configuration
// (pipeline-exemplos-autonomia AC-51), besides every HEAVY_*.
const LIMIT_ENV = ['GATE_MEM_HIGH', 'GATE_MEM_MAX', 'GATE_MUTATE_CONCURRENCY'];

// A roomy fake meminfo (256 GiB available), the default HEAVY_MEMINFO of every
// test (heavy-step-oom-auto-resume AC-7): the queue admits a step only when
// MemAvailable leaves room for memMax per recent admission, so a suite that is
// not about memory must not depend on the host's free RAM. A test of the
// memory admission passes its own HEAVY_MEMINFO (or `undefined`) in `extra`.
export const ROOMY_MEMINFO = join(
  realpathSync(mkdtempSync(join(tmpdir(), 'heavy-meminfo-'))),
  'meminfo',
);
writeFileSync(ROOMY_MEMINFO, 'MemTotal: 268435456 kB\nMemAvailable: 268435456 kB\n');

// Scrub the inherited env once per test file (P5).
export function scrubEnv() {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('HEAVY_') || LIMIT_ENV.includes(k)) delete process.env[k];
  }
  // NODE_TEST_CONTEXT stays: this process's own reporter reads it. Children
  // get it stripped by childEnv().
  process.env.HEAVY_SYSTEMD_RUN = NO_SYSTEMD;
  process.env.HEAVY_MEMINFO = ROOMY_MEMINFO;
}

// Env for a child: the scrubbed parent env plus `extra`; `undefined` deletes.
export function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('HEAVY_') || k === 'NODE_TEST_CONTEXT') delete env[k];
  }
  env.HEAVY_SYSTEMD_RUN = NO_SYSTEMD;
  env.HEAVY_SLOT_POLL_MS = '40';
  env.HEAVY_MEMINFO = ROOMY_MEMINFO;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = String(v);
  }
  return env;
}

// The machine's heavy-queue configuration for a test: <dir>/config.json, where
// <dir> is the queue directory the test passes as HEAVY_SLOT_DIR. A string is
// written as is (a broken file); anything else as JSON.
export function writeConfig(dir, config) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'config.json');
  writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config, null, 2) + '\n');
  return file;
}

export function readConfig(dir) {
  const file = join(dir, 'config.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

// Turn the item `wf.mjs start` just created into one from before flow 2
// (pipeline-exemplos-autonomia, "Fluxo novo × item antigo"): a fixture that
// only needs to reach a later stage is not asked for a published and approved
// spec. Call it right after `start`.
export function legacyItem(root) {
  const file = join(root, '.claude', 'state', 'current.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  delete state.flow;
  state.mode = 'auto';
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function tmp(prefix = 'heavy-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

// A throwaway git repo named `name` (the basename is what queue lines show).
export function gitRepo(name = 'wt-repo', { branch = 'main' } = {}) {
  const parent = tmp('heavy-repo-');
  const root = join(parent, name);
  mkdirSync(root, { recursive: true });
  git(root, ['init', '-q', '-b', branch]);
  writeFileSync(join(root, 'README.md'), 'x\n');
  git(root, ['add', '-A']);
  git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base']);
  return root;
}

export function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// Field 22 of /proc/<pid>/stat, counted after the last ')' — the tests' own
// reading, independent of the module's parsePidStart.
export function procStart(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return Number(rest[19]);
  } catch {
    return null;
  }
}

export function procPgid(pid) {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return Number(text.slice(text.lastIndexOf(')') + 2).split(' ')[2]);
}

// Alive = /proc entry present and not a zombie.
export function alive(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return text.slice(text.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    return false;
  }
}

// A pid that existed and is gone (reaped by spawnSync).
export function deadPid() {
  return spawnSync('true').pid;
}

const procs = new Set();

// A live process the test owns: `sleep 300` in its own process group.
export function sleeper(args = ['300'], opts = {}) {
  const child = spawn('sleep', args, { detached: true, stdio: 'ignore', ...opts });
  procs.add(child);
  const exited = new Promise((r) => child.once('exit', r));
  return {
    pid: child.pid,
    start: procStart(child.pid),
    child,
    exited,
    async kill(sig = 'SIGKILL') {
      try {
        process.kill(child.pid, sig);
      } catch {
        /* already gone */
      }
      await exited;
    },
  };
}

export async function killAll() {
  const waits = [];
  for (const c of procs) {
    if (c.exitCode === null && c.signalCode === null) {
      waits.push(new Promise((r) => c.once('exit', r)));
      try {
        process.kill(c.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  procs.clear();
  await Promise.race([Promise.all(waits), sleep(3000)]);
}

// One queue.json entry; every field of AC-8.
let fixtureSeq = 0;
export function entry(over = {}) {
  fixtureSeq += 1;
  const now = Date.now();
  return {
    id: `fixture-${fixtureSeq}`,
    seq: fixtureSeq,
    worktree: '/tmp/other-worktree',
    branch: 'fix/other',
    kind: 'mechanic',
    pid: 1,
    pidStart: 0,
    pgid: null,
    pgidStart: null,
    scope: null,
    state: 'running',
    enqueuedAt: new Date(now - 60_000).toISOString(),
    startedAt: new Date(now - 30_000).toISOString(),
    ...over,
  };
}

// A running entry held by a live process the test controls.
export function heldEntry(over = {}) {
  const s = sleeper();
  return { s, e: entry({ pid: s.pid, pidStart: s.start, ...over }) };
}

export function writeQueue(dir, entries, seq) {
  mkdirSync(dir, { recursive: true });
  const top = seq ?? entries.reduce((m, e) => Math.max(m, e.seq ?? 0), 0);
  writeFileSync(join(dir, 'queue.json'), JSON.stringify({ v: 1, seq: top, entries }, null, 2));
}

export function readQueue(dir) {
  const file = join(dir, 'queue.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

export const entriesOf = (dir) => readQueue(dir)?.entries ?? [];

// Poll until `pred()` is truthy. Fails fast (as an assertion) when an owner
// the test is waiting on has already exited — a crashed child never makes the
// test sit out the whole timeout.
export async function waitFor(pred, { timeout = 10000, what = 'condition', owners = [], every = 25 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await pred();
    if (v) return v;
    const dead = owners.find((o) => o.done);
    if (dead) {
      assert.fail(`${what}: owner ${dead.name} exited (${dead.code}/${dead.signal}) first\nstderr: ${dead.stderr()}\nlog: ${JSON.stringify(dead.log())}`);
    }
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(every);
  }
}

// --------------------------------------------------------------- owner child
// A process that takes a slot through withHeavySlot and does what its env says:
//   OWNER_KIND, OWNER_ROOT (opts.root), OWNER_GO (wait for this file before
//   asking), OWNER_SKEW_MS (clock skew), OWNER_RUNS (JSON list of
//   {cmd,args,opts,detach,ready}), OWNER_HOLD (wait for this file before fn
//   returns), OWNER_THROW (fn throws this), OWNER_REPEAT (take the slot n times).
// It logs JSON lines to OWNER_LOG and never writes to stdout.
const OWNER_SRC = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const skew = Number(process.env.OWNER_SKEW_MS || 0);
if (skew) {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...a) { if (a.length === 0) super(Real.now() + skew); else super(...a); }
    static now() { return Real.now() + skew; }
  };
}
const logFile = process.env.OWNER_LOG;
const log = (o) => appendFileSync(logFile, JSON.stringify({ t: Date.now(), name: process.env.OWNER_NAME, ...o }) + '\\n');
const until = async (p) => { while (!p()) await new Promise((r) => setTimeout(r, 15)); };
const snap = () => {
  const dir = process.env.HEAVY_SLOT_DIR;
  try { return dir ? JSON.parse(readFileSync(join(dir, 'queue.json'), 'utf8')) : null; } catch { return 'unreadable'; }
};
const selfPgid = () => { const t = readFileSync('/proc/self/stat', 'utf8'); return Number(t.slice(t.lastIndexOf(')') + 2).split(' ')[2]); };
const { withHeavySlot } = await import(process.env.HEAVY_LIB_URL);
if (process.env.OWNER_GO) await until(() => existsSync(process.env.OWNER_GO));
const runs = JSON.parse(process.env.OWNER_RUNS || '[]');
const opts = process.env.OWNER_ROOT ? { root: process.env.OWNER_ROOT } : {};
const repeat = Number(process.env.OWNER_REPEAT || 1);
log({ ev: 'asking', pid: process.pid, pgid: selfPgid() });
try {
  for (let i = 0; i < repeat; i++) {
    await withHeavySlot(process.env.OWNER_KIND || 'run', async (slot) => {
      log({ ev: 'start', id: slot.id, reentrant: slot.reentrant, pid: process.pid, pgid: selfPgid(), queue: snap() });
      for (const r of runs) {
        if (r.detach) {
          const p = slot.run(r.cmd, r.args || [], r.opts || {});
          p.catch(() => {});
          await until(() => existsSync(r.ready));
          log({ ev: 'launched' });
          continue;
        }
        const res = await slot.run(r.cmd, r.args || [], r.opts || {});
        log({ ev: 'ran', res });
      }
      if (process.env.OWNER_HOLD) await until(() => existsSync(process.env.OWNER_HOLD));
      if (process.env.OWNER_HOLD_MS) await new Promise((r) => setTimeout(r, Number(process.env.OWNER_HOLD_MS)));
      if (process.env.OWNER_THROW) throw new Error(process.env.OWNER_THROW);
      log({ ev: 'end', id: slot.id });
    }, opts);
  }
  log({ ev: 'done' });
} catch (err) {
  log({ ev: 'error', message: String(err && err.message) });
  process.exitCode = 1;
}
`;

let ownerFile = null;
function ownerScript() {
  if (!ownerFile) {
    const dir = tmp('heavy-owner-');
    ownerFile = join(dir, 'owner.mjs');
    writeFileSync(ownerFile, OWNER_SRC);
  }
  return ownerFile;
}

export function spawnOwner(name, { env = {}, cwd, log } = {}) {
  const logFile = log ?? join(tmp('heavy-log-'), `${name}.jsonl`);
  const child = spawn(process.execPath, [ownerScript()], {
    cwd: cwd ?? process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ HEAVY_LIB_URL: pathToFileURL(HEAVY_LIB).href, OWNER_LOG: logFile, OWNER_NAME: name, ...env }),
  });
  procs.add(child);
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const o = {
    name,
    child,
    pid: child.pid,
    logFile,
    done: false,
    code: null,
    signal: null,
    stdout: () => out,
    stderr: () => err,
    log: () =>
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
    ev: (name2) => o.log().find((l) => l.ev === name2),
  };
  o.exited = new Promise((r) =>
    child.once('exit', (code, signal) => {
      o.done = true;
      o.code = code;
      o.signal = signal;
      r({ code, signal });
    })
  );
  return o;
}

// ------------------------------------------------------ fake systemd binaries
// Fake systemd-run: logs its argv (fields end in \x1f, records in \x1e), fails when
// FAKE_SDR_FAIL=1, answers the probe, and otherwise records its pid in the
// fake cgroup of the unit and execs the command after `--` (same pid, P2).
export function fakeSystemd() {
  const dir = tmp('heavy-sd-');
  const cg = join(dir, 'cgroupfs');
  mkdirSync(cg, { recursive: true });
  const sdrLog = join(dir, 'systemd-run.log');
  const sctlLog = join(dir, 'systemctl.log');
  const sdr = join(dir, 'systemd-run');
  writeFileSync(
    sdr,
    [
      '#!/bin/sh',
      `{ for a in "$@"; do printf '%s\\037' "$a"; done; printf '\\036'; } >> "${sdrLog}"`,
      'if [ "$FAKE_SDR_FAIL" = 1 ]; then exit 1; fi',
      'unit=""',
      'has=0',
      'for a in "$@"; do',
      '  case "$a" in',
      '    --unit=*) unit="${a#--unit=}" ;;',
      '    --) has=1 ;;',
      '  esac',
      'done',
      'if [ "$has" = 0 ]; then exit 0; fi',
      'if [ -n "$unit" ]; then',
      `  mkdir -p "${cg}/fake/$unit.scope"`,
      `  echo $$ > "${cg}/fake/$unit.scope/cgroup.procs"`,
      'fi',
      'while [ "$1" != "--" ]; do shift; done',
      'shift',
      'exec "$@"',
      '',
    ].join('\n')
  );
  chmodSync(sdr, 0o755);
  const sctl = join(dir, 'systemctl');
  writeFileSync(
    sctl,
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      `fs.appendFileSync(${JSON.stringify(sctlLog)}, JSON.stringify(args) + '\\n');`,
      'const unit = args[args.length - 1];',
      `const procs = ${JSON.stringify(cg)} + '/fake/' + unit + '/cgroup.procs';`,
      "if (args.includes('show')) { process.stdout.write('/fake/' + unit + '\\n'); process.exit(0); }",
      "const sigArg = args.find((a) => a.startsWith('--signal='));",
      "if (args.includes('kill') && sigArg) {",
      "  let sig = sigArg.slice('--signal='.length);",
      "  if (!sig.startsWith('SIG')) sig = 'SIG' + sig;",
      "  let pids = [];",
      "  try { pids = fs.readFileSync(procs, 'utf8').split('\\n').filter(Boolean).map(Number); } catch {}",
      // A cgroup holds the whole tree: signal every descendant of a listed pid too.
      '  const kids = new Map();',
      "  for (const d of fs.readdirSync('/proc')) {",
      '    if (!/^\\d+$/.test(d)) continue;',
      '    try { const t = fs.readFileSync(`/proc/${d}/stat`, "utf8"); const pp = Number(t.slice(t.lastIndexOf(")") + 2).split(" ")[1]); if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(Number(d)); } catch {}',
      '  }',
      '  const all = [];',
      '  const walk = (p) => { all.push(p); for (const k of kids.get(p) || []) walk(k); };',
      '  for (const p of pids) walk(p);',
      '  for (const p of all) { try { process.kill(p, sig); } catch {} }',
      '  const isAlive = (p) => { try { const t = fs.readFileSync(`/proc/${p}/stat`, "utf8"); return t.slice(t.lastIndexOf(")") + 2)[0] !== "Z"; } catch { return false; } };',
      "  setTimeout(() => { try { fs.writeFileSync(procs, pids.filter(isAlive).map((p) => p + '\\n').join('')); } catch {} }, 150);",
      '}',
      '',
    ].join('\n')
  );
  chmodSync(sctl, 0o755);
  const calls = (file) =>
    existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
      : [];
  return {
    dir,
    cgroupFs: cg,
    systemdRun: sdr,
    systemctl: sctl,
    env: { HEAVY_SYSTEMD_RUN: sdr, HEAVY_SYSTEMCTL: sctl, HEAVY_CGROUP_FS: cg },
    runCalls: () =>
      existsSync(sdrLog)
        ? readFileSync(sdrLog, 'utf8')
            .split('\x1e')
            .filter(Boolean)
            .map((l) => l.split('\x1f').slice(0, -1))
        : [],
    ctlCalls: () => calls(sctlLog).map((l) => JSON.parse(l)),
    procsFile: (scope) => join(cg, 'fake', scope, 'cgroup.procs'),
    setProcs(scope, pids) {
      mkdirSync(join(cg, 'fake', scope), { recursive: true });
      writeFileSync(join(cg, 'fake', scope, 'cgroup.procs'), pids.map((p) => `${p}\n`).join(''));
    },
  };
}

// A node one-liner, as [cmd, args], that prints JSON about itself: its pid,
// pgid, pidStart, oom_score_adj, HEAVY_SLOT_ID, the oom_score_adj of a child it
// spawns, and the queue entry `id` it reads from `queueDir`.
export function probeCommand(queueDir = '') {
  const src = `
const fs = require('node:fs');
const cp = require('node:child_process');
const stat = fs.readFileSync('/proc/self/stat', 'utf8');
const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
let q = null;
try { q = JSON.parse(fs.readFileSync(${JSON.stringify(queueDir)} + '/queue.json', 'utf8')); } catch {}
const id = process.env.HEAVY_SLOT_ID;
process.stdout.write(JSON.stringify({
  pid: process.pid,
  pgid: Number(rest[2]),
  start: Number(rest[19]),
  slotId: id ?? null,
  oom: fs.readFileSync('/proc/self/oom_score_adj', 'utf8').trim(),
  childOom: cp.execFileSync('cat', ['/proc/self/oom_score_adj'], { encoding: 'utf8' }).trim(),
  entry: q ? (q.entries || []).find((e) => e.id === id) ?? null : null,
}));
`;
  return [process.execPath, ['-e', src]];
}

export function runCli(args, { env = {}, cwd, timeout = 30000 } = {}) {
  const r = spawnSync(process.execPath, [HEAVY_CLI, ...args], {
    cwd: cwd ?? process.cwd(),
    encoding: 'utf8',
    timeout,
    env: childEnv(env),
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// Promise state tracker: lets a test check "not settled yet" without an
// unhandled rejection, and rethrows the rejection (e.g. NotImplemented) when
// asked about a promise that already failed.
export function track(p) {
  const t = { settled: false, value: undefined, error: undefined, p };
  p.then(
    (v) => {
      t.settled = true;
      t.value = v;
    },
    (e) => {
      t.settled = true;
      t.error = e;
    }
  );
  t.pending = () => {
    if (t.error) throw t.error;
    return !t.settled;
  };
  return t;
}

export function withTimeout(p, ms, what) {
  let timer;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new assert.AssertionError({ message: `timed out: ${what}` })), ms);
    }),
  ]);
}

export const heavyLib = () => import(pathToFileURL(HEAVY_LIB).href);
export { join, existsSync, readFileSync, writeFileSync, mkdirSync };
