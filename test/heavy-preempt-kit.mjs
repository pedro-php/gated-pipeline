// Shared helpers for the hotfix-priority/preemption tests of the heavy queue
// (fix heavy-queue-hotfix-priority-preempt). Not a test file itself:
// `node --test` only picks up `*.test.mjs`. Built on heavy-kit.mjs and
// test-kit.mjs, which stay untouched (existing tests are locked).
//
// What it adds (the names the spec's Interface gives to test support):
//   - OWNER_OPTS: a kit owner whose env carries JSON merged into the opts of
//     withHeavySlot (`preemptGraceMs`, `slots`) — spawnPreemptOwner();
//   - editQueue(dir, fn): edit queue.json under the queue's own mutex
//     (`lock/` + `owner.json` of this test process), written through a
//     temporary file + rename;
//   - FAKE_STRYKER_ON_TERM: the fake Stryker's behaviour on SIGTERM
//     (`exit-clean`, `ignore-mutated`, `ignore-nocheck`) — PREEMPT_FAKE_STRYKER.
//
// Every test runs on a throwaway queue (HEAVY_SLOT_DIR or a throwaway repo's
// git-common-dir), never the machine's queue, never real systemd.
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendFileSync as appendExclude, copyFileSync, symlinkSync } from 'node:fs';
import { HOOKS, HEAVY_LIB, childEnv, tmp, gitRepo, procStart, sleep, heldEntry, entry, legacyItem } from './heavy-kit.mjs';
import { HOOK_MODULES, STRYKER_IGNORES, featureDoc, FIXTURE_WAIVER } from './test-kit.mjs';

const kitWrite = (root, rel, content) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
};

export const SLUG = 'heavy-queue-hotfix-priority-preempt';
export const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

export const GATE_MUTATE = join(HOOKS, 'gate-mutate.mjs');
export const heavyLibUrl = pathToFileURL(HEAVY_LIB).href;
export const gateMutateLib = () => import(pathToFileURL(GATE_MUTATE).href);

// ------------------------------------------------------------- cell parsing

// The backtick segments of a table cell, in order.
export const ticks = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
// A cell that is one backticked value: its text.
export const unticked = (cell) => {
  const t = ticks(cell);
  return t.length ? t[0] : String(cell).trim();
};
// A cell that is one backticked JSON value: the value.
export const jsonCell = (cell) => JSON.parse(unticked(cell));

// "6 min", "30 s", "6 h", "90 s", "2 min" → ms. Throws on anything else.
export function durationMs(text) {
  const m = /(\d+(?:[.,]\d+)?)\s*(ms|s|min|h)\b/.exec(String(text));
  if (!m) throw new Error(`no duration in "${text}"`);
  const n = Number(m[1].replace(',', '.'));
  return n * { ms: 1, s: 1000, min: 60_000, h: 3_600_000 }[m[2]];
}

// ---------------------------------------------------------------- queue file

export const queueFile = (dir) => join(dir, 'queue.json');
export const ticketsFile = (dir) => join(dir, 'tickets.json');

export function readQueueFile(dir) {
  try {
    return JSON.parse(readFileSync(queueFile(dir), 'utf8'));
  } catch {
    return null;
  }
}

// The raw tickets.json (null when absent); `parsed` when it is JSON.
export function readTicketsRaw(dir) {
  return existsSync(ticketsFile(dir)) ? readFileSync(ticketsFile(dir), 'utf8') : null;
}
export function readTickets(dir) {
  const raw = readTicketsRaw(dir);
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return { unreadable: raw };
  }
}
export const ticketList = (dir) => {
  const t = readTickets(dir);
  return Array.isArray(t?.tickets) ? t.tickets : [];
};

function atomicWrite(file, text) {
  const tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpFile, text);
  renameSync(tmpFile, file);
}

// The queue's mutex, taken by this test process: `lock/` made with mkdir,
// `owner.json` = { pid, pidStart } of this process. Waits for a held lock.
async function withMutex(dir, fn) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'lock');
  const end = Date.now() + 15000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() > end) assert.fail(`editQueue: the mutex ${lock} stayed taken for 15 s`);
      await sleep(5);
    }
  }
  try {
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, pidStart: procStart(process.pid) }));
    return await fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// editQueue(dir, fn): fn gets `{ v, seq, entries }` (a missing file reads as
// an empty queue) and may change it in place or return a new one.
export async function editQueue(dir, fn) {
  return withMutex(dir, async () => {
    const q = readQueueFile(dir) ?? { v: 1, seq: 0, entries: [] };
    if (!Array.isArray(q.entries)) q.entries = [];
    const out = (await fn(q)) ?? q;
    atomicWrite(queueFile(dir), JSON.stringify(out, null, 2));
    return out;
  });
}

// The same, for tickets.json: fn gets the parsed file (or `{ tickets: [] }`).
// `raw` (a string) replaces the file as is.
export async function editTickets(dir, fn) {
  return withMutex(dir, async () => {
    let t = readTickets(dir);
    if (!t || !Array.isArray(t.tickets)) t = { tickets: [] };
    const out = (await fn(t)) ?? t;
    atomicWrite(ticketsFile(dir), typeof out === 'string' ? out : JSON.stringify(out, null, 2));
    return out;
  });
}

export function writeTicketsRaw(dir, raw) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(ticketsFile(dir), typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2));
}

export const TTL_MS = 30 * 60_000;
// A ticket whose expiry is `expiresInMs` from now (negative = expired).
export function ticket({ worktree, kind = 'run', seq = 12, expiresInMs = 20 * 60_000, by = 'requester-x' } = {}) {
  const expiresAt = Date.now() + expiresInMs;
  return {
    worktree,
    kind,
    seq,
    preemptedAt: new Date(expiresAt - TTL_MS).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    by,
  };
}

// ------------------------------------------------------------- repos/state

// A throwaway repo named `name` whose .claude/state/current.json holds
// `state` (an object, a raw string, or undefined for no file).
export function stateRepo(name, state, { branch = 'main' } = {}) {
  const root = gitRepo(name, { branch });
  setState(root, state);
  return root;
}

export function setState(root, state) {
  const file = join(root, '.claude', 'state', 'current.json');
  if (state === undefined) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  writeFileSync(file, typeof state === 'string' ? state : JSON.stringify(state, null, 2) + '\n');
}

export const HOTFIX_INCIDENT = { type: 'hotfix', hotfixKind: 'incident', stage: 'validation' };
export const HOTFIX_SMALL = { type: 'hotfix', hotfixKind: 'small', stage: 'validation' };
export const FIX_STATE = { type: 'fix', stage: 'validation' };

// ------------------------------------------------------------ fixture entries

// A live waiting requester (fixture): a hotfix `incident` entry held by a
// process the test owns, that never takes a slot by itself.
export function waitingRequester(over = {}) {
  return heldEntry({
    state: 'waiting',
    startedAt: null,
    lane: 'hotfix',
    hotfixKind: 'incident',
    branch: 'fix/hot-a',
    worktree: '/x/wt-hot',
    ...over,
  });
}

// Write a preemption request on the entry `victimId`, on behalf of the
// requester entry `req` (added to the queue when missing), under the mutex.
export async function requestPreempt(dir, victimId, req) {
  return editQueue(dir, (q) => {
    if (req && !q.entries.some((e) => e.id === req.id)) q.entries.push(req);
    const v = q.entries.find((e) => e.id === victimId);
    assert.ok(v, `requestPreempt: no entry ${victimId} in the queue`);
    v.preemptBy = { id: req ? req.id : 'nobody', branch: req?.branch ?? null, at: new Date().toISOString() };
    const r = q.entries.find((e) => e.id === req?.id);
    if (r) r.preemptRequestedAt = v.preemptBy.at;
  });
}

// ---------------------------------------------------------------- owner child
// Like heavy-kit's owner, plus:
//   OWNER_OPTS     JSON merged into the opts of withHeavySlot;
//   OWNER_FINALLY  file written in a `finally` of the closure;
//   OWNER_RUNS     entries { cmd, args, opts } run in order; { waitMs } waits in
//                  JS; { waitFile } waits for a file; `catch: true` keeps going
//                  after a refused slot.run. Every slot.run is logged before
//                  ('run'), after ('ran') or on rejection ('refused').
// It logs JSON lines to OWNER_LOG and never writes to stdout.
const OWNER_SRC = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const logFile = process.env.OWNER_LOG;
const log = (o) => appendFileSync(logFile, JSON.stringify({ t: Date.now(), name: process.env.OWNER_NAME, ...o }) + '\\n');
const until = async (p) => { while (!p()) await new Promise((r) => setTimeout(r, 15)); };
const snap = () => {
  const dir = process.env.HEAVY_SLOT_DIR;
  try { return dir ? JSON.parse(readFileSync(join(dir, 'queue.json'), 'utf8')) : null; } catch { return 'unreadable'; }
};
const { withHeavySlot } = await import(process.env.HEAVY_LIB_URL);
if (process.env.OWNER_GO) await until(() => existsSync(process.env.OWNER_GO));
const runs = JSON.parse(process.env.OWNER_RUNS || '[]');
const opts = { ...(process.env.OWNER_ROOT ? { root: process.env.OWNER_ROOT } : {}), ...JSON.parse(process.env.OWNER_OPTS || '{}') };
log({ ev: 'asking', pid: process.pid });
try {
  await withHeavySlot(process.env.OWNER_KIND || 'run', async (slot) => {
    log({ ev: 'start', id: slot.id, reentrant: slot.reentrant, queue: snap() });
    try {
      for (const r of runs) {
        if (r.waitMs) { await new Promise((res) => setTimeout(res, r.waitMs)); log({ ev: 'waited' }); continue; }
        if (r.waitFile) { await until(() => existsSync(r.waitFile)); log({ ev: 'waited' }); continue; }
        log({ ev: 'run', cmd: r.cmd, args: r.args || [] });
        try {
          const res = await slot.run(r.cmd, r.args || [], r.opts || {});
          log({ ev: 'ran', res });
        } catch (err) {
          log({ ev: 'refused', message: String(err && err.message) });
          if (!r.catch) throw err;
        }
      }
      if (process.env.OWNER_HOLD) await until(() => existsSync(process.env.OWNER_HOLD));
    } finally {
      if (process.env.OWNER_FINALLY) writeFileSync(process.env.OWNER_FINALLY, String(Date.now()));
    }
    log({ ev: 'end', id: slot.id });
  }, opts);
  log({ ev: 'done' });
} catch (err) {
  log({ ev: 'error', message: String(err && err.message) });
  process.exitCode = 1;
}
`;

let ownerFile = null;
function ownerScript() {
  if (!ownerFile) {
    ownerFile = join(tmp('heavy-pre-owner-'), 'owner.mjs');
    writeFileSync(ownerFile, OWNER_SRC);
  }
  return ownerFile;
}

const procs = new Set();

function track(child, name, logFile) {
  procs.add(child);
  let out = '';
  let err = '';
  child.stdout?.on('data', (d) => (out += d));
  child.stderr?.on('data', (d) => (err += d));
  const o = {
    name,
    child,
    pid: child.pid,
    logFile,
    done: false,
    code: null,
    signal: null,
    exitAt: null,
    stdout: () => out,
    stderr: () => err,
    log: () =>
      logFile && existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
  };
  o.ev = (name2) => o.log().find((l) => l.ev === name2);
  o.evs = (name2) => o.log().filter((l) => l.ev === name2);
  o.exited = new Promise((r) =>
    child.once('exit', (code, signal) => {
      o.done = true;
      o.code = code;
      o.signal = signal;
      o.exitAt = Date.now();
      r({ code, signal });
    })
  );
  return o;
}

// A kit owner (withHeavySlot in a child) — `cwd` is its worktree.
export function spawnPreemptOwner(name, { env = {}, cwd } = {}) {
  const logFile = join(tmp('heavy-pre-log-'), `${name}.jsonl`);
  const child = spawn(process.execPath, [ownerScript()], {
    cwd: cwd ?? process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ HEAVY_LIB_URL: heavyLibUrl, OWNER_LOG: logFile, OWNER_NAME: name, ...env }),
  });
  return track(child, name, logFile);
}

// `node heavy-slot.mjs <args>` in the background.
export function spawnCli(name, args, { env = {}, cwd } = {}) {
  const child = spawn(process.execPath, [HEAVY_LIB, ...args], {
    cwd: cwd ?? process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv(env),
  });
  return track(child, name, null);
}

// Any node script in the background (gate-mechanic, gate-mutate, wf…).
export function spawnNode(name, script, args, { env = {}, cwd } = {}) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: cwd ?? process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv(env),
  });
  return track(child, name, null);
}

// Pids of commands a test started through a slot (their own process group):
// killed in killAllPreempt.
const extraPids = new Set();
export function trackPid(pid) {
  if (pid) extraPids.add(pid);
}

// A seeded generator: r() in [0, 1), r(n) an integer in [0, n).
export function rng(seed) {
  let s = seed >>> 0;
  return (n) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const x = ((s >>> 8) & 0xffffff) / 0x1000000;
    return n === undefined ? x : Math.floor(x * n);
  };
}

export async function killAllPreempt() {
  for (const pid of extraPids) killTree(pid);
  extraPids.clear();
  const waits = [];
  for (const o of procs) {
    const c = o;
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
  await within(Promise.all(waits), 3000);
}

// The process-group-wide kill of a spawned child and whatever it started in
// its own group (best effort, for cleanup).
export function killTree(pid) {
  for (const sig of ['SIGKILL']) {
    try {
      process.kill(-pid, sig);
    } catch {
      /* not a group leader */
    }
    try {
      process.kill(pid, sig);
    } catch {
      /* gone */
    }
  }
}

// `p`, or `fallback` after `ms` — the timer is cleared either way, so a race
// never keeps the test process alive.
export function within(p, ms, fallback = null) {
  let timer;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise((r) => {
      timer = setTimeout(() => r(fallback), ms);
    }),
  ]);
}

// Poll until `pred()`; fails as an assertion on timeout or when one of
// `owners` exits first.
export async function until(pred, { timeout = 10000, what = 'condition', owners = [], every = 20 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await pred();
    if (v) return v;
    const dead = owners.find((o) => o.done);
    if (dead) {
      assert.fail(`${what}: ${dead.name} exited (${dead.code}/${dead.signal}) first\nstderr: ${dead.stderr()}\nlog: ${JSON.stringify(dead.log()).slice(0, 1500)}`);
    }
    if (Date.now() > end) assert.fail(`timed out (${timeout} ms) waiting for ${what}`);
    await sleep(every);
  }
}

// "Observa 2 s": at least 50 polls of 40 ms; `seen()` sampled every 40 ms.
// Returns the first truthy sample, or null.
export async function observe(seen, { polls = 55, every = 40 } = {}) {
  for (let i = 0; i < polls; i++) {
    const v = await seen();
    if (v) return v;
    await sleep(every);
  }
  return null;
}

// Watches the queue every `every` ms in the background and keeps every
// snapshot where `pick(q)` is truthy (bounded). Stop it with `.stop()`.
export function watchQueue(dir, pick, every = 8) {
  const seen = [];
  let on = true;
  (async () => {
    while (on) {
      const q = readQueueFile(dir);
      if (q) {
        const v = pick(q);
        if (v && seen.length < 200) seen.push(v);
      }
      await sleep(every);
    }
  })();
  return {
    seen,
    stop() {
      on = false;
    },
  };
}

export const alivePid = (pid) => {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return text.slice(text.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    return false;
  }
};

// A shell command that records its pid in `pidFile` and then becomes
// `sleep 300` (exec: same pid). `ignoreTerm` makes it ignore SIGTERM.
export function sleepCmd(pidFile, { ignoreTerm = false, seconds = 300 } = {}) {
  const trap = ignoreTerm ? `trap '' TERM; ` : '';
  return { cmd: 'sh', args: ['-c', `${trap}echo $$ > '${pidFile}'; exec sleep ${seconds}`] };
}

export const readPid = (file) => {
  try {
    const n = Number(readFileSync(file, 'utf8').trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};

// --------------------------------------------------------------- fake Stryker
// FAKE_STRYKER_ON_TERM selects what it does on SIGTERM while it blocks:
//   exit-clean     → puts every target back as it found it and exits;
//   ignore-mutated → ignores the signal; the targets hold `stryMutAct_`;
//   ignore-nocheck → ignores the signal; the targets only gained a first line
//                    `// @ts-nocheck`.
// It blocks (instrumented, waiting for a signal) only when FAKE_BLOCK is set
// and names its package (or is `*`). Otherwise it instruments, puts the
// targets back, writes FAKE_REPORTS for its package and exits FAKE_EXIT —
// a Stryker that ran to the end. FAKE_HOLD_FIRST (a file): the first call
// of the run, after putting the targets back, logs `finishing` and waits for
// that file before it exits. It always leaves `stryker-setup-3.js` in its
// package (a runner leftover) and logs JSON lines to FAKE_LOG.
export const PREEMPT_FAKE_STRYKER = [
  "import { appendFileSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';",
  "const mode = process.env.FAKE_STRYKER_ON_TERM || 'exit-clean';",
  "const pkg = process.cwd().split('/').pop();",
  "const logFile = process.env.FAKE_LOG;",
  "const prior = logFile && existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\\n').filter((l) => l.includes('\"ev\":\"start\"')).length : 0;",
  "const log = (o) => { if (logFile) appendFileSync(logFile, JSON.stringify({ pkg, pid: process.pid, t: Date.now(), ...o }) + '\\n'); };",
  "log({ ev: 'start', args: process.argv.slice(2), slotId: process.env.HEAVY_SLOT_ID ?? null });",
  "const files = JSON.parse(process.env.GATE_MUTATE_FILES || '[]');",
  "const originals = new Map();",
  "for (const f of files) {",
  "  if (!existsSync(f)) continue;",
  "  const text = readFileSync(f, 'utf8');",
  "  originals.set(f, text);",
  "  writeFileSync(f, mode === 'ignore-nocheck' ? '// @ts-nocheck\\n' + text : 'const stryMutAct_9fa48 = () => true; // instrumented\\n' + text);",
  "}",
  "writeFileSync('stryker-setup-3.js', '// runner leftover\\n');",
  "const restore = () => { for (const [f, text] of originals) writeFileSync(f, text); };",
  "const holdFirst = Boolean(process.env.FAKE_HOLD_FIRST) && prior === 0;",
  "const blocks = !holdFirst && process.env.FAKE_BLOCK && (process.env.FAKE_BLOCK === '*' || process.env.FAKE_BLOCK.split(',').includes(pkg));",
  "if (blocks) {",
  "  process.on('SIGTERM', () => {",
  "    log({ ev: 'term' });",
  "    if (mode === 'exit-clean') { restore(); log({ ev: 'cleaned' }); process.exit(143); }",
  "  });",
  "  log({ ev: 'instrumented', files });",
  "  setInterval(() => {}, 1000);",
  "} else {",
  "  restore();",
  "  const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');",
  "  if (reports[pkg]) {",
  "    mkdirSync('reports/mutation', { recursive: true });",
  "    writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  "  }",
  "  const hold = process.env.FAKE_HOLD_FIRST;",
  "  if (holdFirst) {",
  "    log({ ev: 'finishing' });",
  "    const wait = () => (existsSync(hold) ? process.exit(Number(process.env.FAKE_EXIT || 0)) : setTimeout(wait, 10));",
  "    wait();",
  "  } else {",
  "    log({ ev: 'exit' });",
  "    process.exit(Number(process.env.FAKE_EXIT || 0));",
  "  }",
  "}",
  '',
].join('\n');

// ------------------------------------------------------------ gate fixtures

// test-kit's makeRepo, at a chosen place: `<parent>/<name>` (so a path that
// climbs out of the repo still lands inside a directory the test owns).
export function makeRepoAt(parent, name, files = {}, { branch = 'feature/x' } = {}) {
  const root = join(parent, name);
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of HOOK_MODULES) copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  kitWrite(root, '.gitignore', `${STRYKER_IGNORES}stryker-setup-*.js\n`);
  for (const [rel, content] of Object.entries(files)) kitWrite(root, rel, content);
  const g = (args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };
  g(['init', '-q', '-b', 'development']);
  g(['config', 'user.email', 't@t']);
  g(['config', 'user.name', 't']);
  g(['config', 'commit.gpgsign', 'false']);
  g(['add', '-A']);
  g(['commit', '-qm', 'base']);
  if (branch) g(['checkout', '-qb', branch]);
  return root;
}

// The env every gate child of these tests gets: the fake Stryker of the repo,
// its log, a throwaway queue, and `extra`. GATE_LLM_MUTANTS=off: these
// fixtures prove the queue around the gate, and their risk-axis source has no
// LLM mutant submitted (llm-mutants.test.mjs covers that step of the mechanic).
export function gateEnv(root, extra = {}) {
  return {
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
    FAKE_LOG: join(root, 'fake.log'),
    GATE_LLM_MUTANTS: 'off',
    ...extra,
  };
}

// `wf.mjs <args>` of the repo, synchronously.
export function wfRun(root, args, extra = {}) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: childEnv(gateEnv(root, extra)),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* stderr */
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json };
}

// Item `x` (fix) walked to `implementation` with the red check waived.
export function toImplementation(root, extra = {}) {
  const ok = (r, what) => {
    assert.equal(r.status, 0, `fixture: wf ${what}: ${r.stderr}${r.stdout}`);
    return r;
  };
  const started = ok(wfRun(root, ['start', 'x', 'fix', 'auto'], extra), 'start');
  legacyItem(root);
  kitWrite(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  ok(wfRun(root, ['stage', 'tests'], extra), 'stage tests');
  ok(wfRun(root, ['stage', 'implementation', '--no-red-check', 'fixture'], extra), 'stage implementation');
  return started.json.artifacts.doc;
}

// …and on to `validation` with round 1 open (a premutate before each gate).
export function toValidation(root, extra = {}) {
  const ok = (r, what) => {
    assert.equal(r.status, 0, `fixture: wf ${what}: ${r.stderr}${r.stdout}`);
    return r;
  };
  toImplementation(root, extra);
  ok(wfRun(root, ['model', 'preflight', 'fixture-model'], extra), 'model preflight');
  const p1 = wfRun(root, ['round', 'premutate'], extra);
  assert.ok(p1.status === 0 || p1.status === 1, `fixture: premutate: ${p1.stderr}${p1.stdout}`);
  ok(wfRun(root, p1.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation'], extra), 'stage validation');
  const p2 = wfRun(root, ['round', 'premutate'], extra);
  assert.ok(p2.status === 0 || p2.status === 1, `fixture: premutate 2: ${p2.stderr}${p2.stdout}`);
  ok(wfRun(root, p2.status === 1 ? ['round', 'start', '--survivors', FIXTURE_WAIVER] : ['round', 'start'], extra), 'round start');
}

export function fakeLog(file) {
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
}

export { HOOKS, HEAVY_LIB, childEnv, tmp, gitRepo, procStart, sleep, heldEntry, entry, spawnSync };
