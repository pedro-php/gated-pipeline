#!/usr/bin/env node
// night-run — the machine queue of deferred pipeline runs (feature night-run).
// A run is deferred with `wf.mjs defer --at <hora>`; this module owns the queue file, its
// commands, the systemd units and (dispatch run) the tick that launches `claude --bg` sessions.
//
//   node .claude/hooks/night-run.mjs status                     # JSON: parallel + one line per entry
//   node .claude/hooks/night-run.mjs queue move <slug|root> <n> # only `queued` entries
//   node .claude/hooks/night-run.mjs queue at <slug|root> <hora>
//   node .claude/hooks/night-run.mjs queue cancel <slug|root>
//   node .claude/hooks/night-run.mjs config parallel <1-6>
//   node .claude/hooks/night-run.mjs install | uninstall        # systemd user timer, every 10 min
//   node .claude/hooks/night-run.mjs dispatch                   # one tick (run by the timer)
//
// Queue file: <git-common-dir>/gated-night/queue.json (NIGHT_QUEUE_DIR overrides), edited only
// under the mutex <dir>/queue.lock/ and written to a temp file + rename (R-1). Directory 0700,
// files 0600. This module never writes under the pipeline state dir of a worktree and never runs
// merge-approved.mjs, git merge or git push (R-3). Queue `reason` is always a fixed text; the
// output of claude/systemctl goes to stderr only (R-4).

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { engineScript } from './plugin-root.mjs';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  heavyStepRunning,
  pidAlive as pidAliveAt,
  pidStartOf,
  withLockSync as withMutexSync,
} from './heavy-slot.mjs';
import { docSection, isPageUrl, isPlaceholder, readState } from './state.mjs';
import { L } from './locale.mjs';

const DEFAULT_PARALLEL = 3;
const UNIT = 'gated-night';

// ------------------------------------------------------------------- clock

export function nowDate() {
  return process.env.NIGHT_RUN_NOW ? new Date(process.env.NIGHT_RUN_NOW) : new Date();
}

// `HH:MM` → next occurrence (equal to now counts as past); `YYYY-MM-DD HH:MM` → that instant,
// refused when past; `now` → now. Anything else (or a date the calendar would normalise) throws.
export function parseAt(text, now = nowDate()) {
  const s = typeof text === 'string' ? text : '';
  if (s === 'now') return new Date(now);
  let m = s.match(/^(\d{2}):(\d{2})$/);
  if (m) {
    const [h, min] = [Number(m[1]), Number(m[2])];
    if (h > 23 || min > 59) throw new Error('invalid time');
    // A wall time the local zone skips (DST) normalises to another hour; it is refused only when
    // it is the NEXT occurrence (today's skipped slot still ahead, or tomorrow's after today passed).
    const build = (dayOffset) => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, min, 0, 0);
      return { d, real: d.getHours() === h && d.getMinutes() === min };
    };
    const today = build(0);
    // An existing slot is ahead when its instant is (this keeps the first of two ambiguous ones).
    // A skipped slot has no instant — its normalised one lands after the gap — so it is ahead only
    // while the local wall clock is still before it, i.e. before the gap (no wall time inside it).
    const ahead = today.real
      ? today.d > now
      : now.getHours() * 60 + now.getMinutes() < h * 60 + min;
    if (ahead) {
      if (!today.real) throw new Error('invalid time');
      return today.d;
    }
    const tomorrow = build(1);
    if (!tomorrow.real) throw new Error('invalid time');
    return tomorrow.d;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  if (!m) throw new Error('invalid time');
  const [y, mo, da, h, min] = m.slice(1).map(Number);
  const d = new Date(y, mo - 1, da, h, min, 0, 0);
  if (
    d.getFullYear() !== y ||
    d.getMonth() !== mo - 1 ||
    d.getDate() !== da ||
    d.getHours() !== h ||
    d.getMinutes() !== min
  )
    throw new Error('invalid time');
  if (d < now) throw new Error('already past');
  return d;
}

// ------------------------------------------------------------------- paths

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd: cwd ?? process.cwd(), encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}

function commonDir(cwd) {
  return git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
}

export function mainRootOf(cwd) {
  const common = commonDir(cwd);
  return common ? dirname(realpathSync(common)) : resolve(cwd ?? process.cwd());
}

export function nightQueueDir(opts = {}) {
  if (opts.dir) return opts.dir;
  if (process.env.NIGHT_QUEUE_DIR) return process.env.NIGHT_QUEUE_DIR;
  const common = commonDir(opts.cwd);
  if (!common) throw new Error('not inside a git repository');
  return join(common, 'gated-night');
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

// ------------------------------------------------------------------- queue

const queueFile = (dir) => join(dir, 'queue.json');

export function readNightQueue(opts = {}) {
  const file = queueFile(nightQueueDir(opts));
  if (!existsSync(file)) return { entries: [] };
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || !Array.isArray(data.entries)) throw new Error('shape');
    return { entries: data.entries };
  } catch {
    throw new Error(`unreadable queue: ${file}`);
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// The proven mutex of heavy-slot.mjs (owner pid + start time, forming age by the lock's mtime,
// stale lock moved to a tombstone and re-checked, release only while still ours).
const withLockSync = withMutexSync;

// Read-modify-write under queue.lock. `mutator(entries)` returns the new array (or mutates in
// place and returns nothing). Returns the written entries.
export function writeNightQueue(mutator, opts = {}) {
  const dir = nightQueueDir(opts);
  ensureDir(dir);
  chmodSync(dir, 0o700);
  return withLockSync(join(dir, 'queue.lock'), () => {
    const { entries } = readNightQueue({ dir });
    const next = mutator(entries) ?? entries;
    const tmp = join(dir, `queue.json.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify({ entries: next }, null, 2), { mode: 0o600 });
    renameSync(tmp, queueFile(dir));
    return next;
  });
}

export function readNightConfig(opts = {}) {
  const file = join(nightQueueDir(opts), 'config.json');
  try {
    const n = JSON.parse(readFileSync(file, 'utf8')).parallel;
    return { parallel: Number.isInteger(n) && n >= 1 && n <= 6 ? n : DEFAULT_PARALLEL };
  } catch {
    return { parallel: DEFAULT_PARALLEL };
  }
}

function writeParallel(n, opts = {}) {
  const dir = nightQueueDir(opts);
  ensureDir(dir);
  const tmp = join(dir, `config.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ parallel: n }, null, 2), { mode: 0o600 });
  renameSync(tmp, join(dir, 'config.json'));
}

// ------------------------------------------------------------------- units

export function unitFiles({ mainRoot, node, path }) {
  const service = [
    '[Unit]',
    'Description=gated-pipeline night run dispatcher (one tick)',
    '',
    '[Service]',
    'Type=oneshot',
    // the sessions `claude --bg` starts outlive the tick: on exit only the tick itself is killed,
    // not the rest of the unit's cgroup
    'KillMode=process',
    `WorkingDirectory=${mainRoot}`,
    `ExecStart=${node} ${engineScript(mainRoot, "night-run")} dispatch`,
    `Environment=PATH=${path}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
  const timer = [
    '[Unit]',
    'Description=gated-pipeline night run dispatcher timer',
    '',
    '[Timer]',
    'OnCalendar=*:0/10',
    'Persistent=true',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');
  return { service, timer };
}

function systemdDir() {
  return process.env.NIGHT_RUN_SYSTEMD_DIR || join(homedir(), '.config', 'systemd', 'user');
}

// Runs systemctl --user <args>; throws with its output (for stderr) on a non-zero exit.
function systemctl(args) {
  const bin = process.env.NIGHT_RUN_SYSTEMCTL || 'systemctl';
  const r = spawnSync(bin, ['--user', ...args], { encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    const out = `${r.stderr || ''}${r.stdout || ''}` || r.error?.message || '';
    throw new Error(`systemctl --user ${args.join(' ')} failed: ${out}`.trim());
  }
}

function install() {
  const dir = systemdDir();
  mkdirSync(dir, { recursive: true });
  const { service, timer } = unitFiles({
    mainRoot: mainRootOf(),
    node: process.execPath,
    path: process.env.PATH ?? '',
  });
  writeFileSync(join(dir, `${UNIT}.service`), service);
  writeFileSync(join(dir, `${UNIT}.timer`), timer);
  systemctl(['daemon-reload']);
  systemctl(['enable', '--now', `${UNIT}.timer`]);
}

function uninstall() {
  const dir = systemdDir();
  systemctl(['disable', '--now', `${UNIT}.timer`]);
  for (const ext of ['service', 'timer']) rmSync(join(dir, `${UNIT}.${ext}`), { force: true });
  systemctl(['daemon-reload']);
}

// ------------------------------------------------------------------- status

const DOC_NAME_RE = /^(\d{4}-\d{2}-\d{2})-(.+)\.md$/;

// The doc of the entry's item, identified by the slug and nothing looser. The active state names
// it only while the worktree's active item is this one (after `finish`, another item may have
// started there). Otherwise it is searched in the three folders by its exact name
// `YYYY-MM-DD-<slug>.md` — a suffix would also match `…-mencionar-<slug>.md` — and, when a slug
// was reused, the newest date wins.
function docOf(entry) {
  const state = readState(entry.root);
  const rel = state?.slug === entry.slug ? state.artifacts?.doc : null;
  if (rel) {
    const abs = join(entry.root, rel);
    if (existsSync(abs)) return abs;
  }
  const hits = [];
  for (const folder of ['features', 'fixes', 'hotfixes', 'retires']) {
    const docs = join(entry.root, 'docs', folder);
    let names = [];
    try {
      names = readdirSync(docs);
    } catch {
      continue; // folder absent
    }
    for (const name of names) {
      const m = name.match(DOC_NAME_RE);
      if (m && m[2] === entry.slug) hits.push({ date: m[1], file: join(docs, name) });
    }
  }
  hits.sort((a, b) => b.date.localeCompare(a.date));
  return hits[0]?.file ?? null;
}

// The summary page the entry's item recorded (`wf page summary`): its state, or its newest archive.
function recordedSummary(entry) {
  const own = readState(entry.root);
  if (own?.slug === entry.slug) return isPageUrl(own.pages?.summary) ? own.pages.summary : null;
  const dir = join(entry.root, '.claude', 'state', 'archive');
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json')).sort().reverse();
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const s = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (s?.slug === entry.slug) return isPageUrl(s.pages?.summary) ? s.pages.summary : null;
    } catch {
      /* an unreadable archive: the next one */
    }
  }
  return null;
}

function pageOf(entry) {
  try {
    const recorded = recordedSummary(entry);
    if (recorded) return recorded;
    const file = docOf(entry);
    if (!file) return null;
    const section = docSection(readFileSync(file, 'utf8'), L('heading.publishedSummary'));
    if (!section || isPlaceholder(section)) return null;
    const link = section.match(/https?:\/\/claude\.ai\/\S+/)?.[0];
    return link ? link.replace(/[)>\].,;]+$/, '') : null;
  } catch {
    return null;
  }
}

export function statusJson(opts = {}) {
  const { entries } = readNightQueue(opts);
  return {
    parallel: readNightConfig(opts).parallel,
    entries: entries.map((e) => {
      const line = { slug: e.slug, status: e.status, at: e.at ?? null, nudges: e.nudges ?? 0 };
      const open = e.status === 'queued' || e.status === 'running' || e.status === 'failed';
      const reason =
        e.reason ?? (open && e.root && !existsSync(e.root) ? 'worktree gone' : undefined);
      if (reason) line.reason = reason;
      line.attach = `claude attach gated-${e.slug}`;
      line.page = pageOf(e);
      return line;
    }),
  };
}

// ------------------------------------------------------------------- queue commands

// The worktree path wins over the slug; an ambiguous slug or a started run is refused.
function pick(entries, key) {
  const byRoot = entries.filter((e) => e.root === key || e.root === resolve(key));
  const hits = byRoot.length ? byRoot : entries.filter((e) => e.slug === key);
  if (!hits.length) throw new Error(`${key} is not in the queue`);
  if (hits.length > 1) throw new Error(`ambiguous slug: ${key} — use the worktree path`);
  if (hits[0].status !== 'queued') throw new Error('the night run already started');
  return hits[0];
}

function queueCommand(args, opts = {}) {
  const [sub, key, arg] = args;
  const USAGE = 'usage: queue move <slug> <n> | queue at <slug> <time> | queue cancel <slug>';
  if (!['move', 'at', 'cancel'].includes(sub) || !key) throw new Error(USAGE);
  if (sub === 'move') {
    if (!/^\d+$/.test(arg ?? '') || Number(arg) < 1) throw new Error('invalid position');
    writeNightQueue((entries) => {
      const target = pick(entries, key);
      const rest = entries.filter((e) => e !== target);
      rest.splice(Math.min(Number(arg), rest.length + 1) - 1, 0, target);
      return rest;
    }, opts);
  } else if (sub === 'at') {
    const at = parseAt(arg, nowDate()).toISOString();
    writeNightQueue((entries) => {
      pick(entries, key).at = at;
    }, opts);
  } else if (sub === 'cancel') {
    writeNightQueue((entries) => {
      const target = pick(entries, key);
      return entries.filter((e) => e !== target);
    }, opts);
  } else {
    throw new Error(USAGE);
  }
}

// ------------------------------------------------------------------- dispatch

const NUDGE_AFTER_MS = 30 * 60e3;
const MAX_NUDGES = 6;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

const FORBIDDEN =
  'Never ask the merge question and never run merge-approved.mjs, git merge or git push: the user decides the merge in the morning.';

export function runPrompt(slug) {
  return [
    `Night run of the item "${slug}".`,
    `Run \`${gcli("wf")} resume\` and follow the pipeline until \`finish\`.`,
    FORBIDDEN,
    `If there is no way forward, run \`${gcli("wf")} bail "<reason>"\`.`,
    `After \`finish\`, send one push with the PushNotification tool containing only: the slug "${slug}", the decision of the published page (MERGE, MERGE WITH CONDITIONS or DO NOT MERGE) and the link of the summary. Nothing from the doc, logs or tests.`,
  ].join('\n');
}

export function nudgePrompt(slug) {
  return [
    `The night run of the item "${slug}" stopped. Continue it.`,
    `Run \`${gcli("wf")} resume\` and carry on until \`finish\`, or run \`${gcli("wf")} bail "<reason>"\` if there is no way forward.`,
    FORBIDDEN,
    `After \`finish\`, send one push with the PushNotification tool containing only the slug "${slug}", the decision of the published page (MERGE, MERGE WITH CONDITIONS or DO NOT MERGE) and the link of the summary.`,
  ].join('\n');
}

export const launchArgs = (slug, prompt) => [
  '--bg',
  '-n',
  `gated-${slug}`,
  '--remote-control',
  `gated-${slug}`,
  '--permission-mode',
  'auto',
  prompt,
];

export const resumeArgs = (slug, sessionId, prompt) => [
  '--bg',
  '--resume',
  sessionId,
  '--remote-control',
  `gated-${slug}`,
  '--permission-mode',
  'auto',
  prompt,
];

export function transcriptDir(cwd, home) {
  return join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
}

// "none" | "nudge" | "fail" — the nudge rule of AC-9. `sessionState` null = absent from the list.
export function nudgeDecision({ sessionState, heavyAlive, silentMs, sinceNudgeMs, nudges }) {
  const stopped = sessionState === null || sessionState === 'blocked' || sessionState === 'done';
  if (!stopped || heavyAlive) return 'none';
  if (silentMs < NUDGE_AFTER_MS || sinceNudgeMs < NUDGE_AFTER_MS) return 'none';
  return nudges >= MAX_NUDGES ? 'fail' : 'nudge';
}

// Largest mtime of <sessionId>.jsonl and everything under <sessionId>/ — stat only, never content.
function newestMtime(base, sessionId) {
  let max = null;
  const take = (p) => {
    try {
      const st = statSync(p);
      if (max === null || st.mtimeMs > max) max = st.mtimeMs;
      return st.isDirectory();
    } catch {
      return false;
    }
  };
  const walk = (dir) => {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) if (take(join(dir, n))) walk(join(dir, n));
  };
  take(join(base, `${sessionId}.jsonl`));
  walk(join(base, sessionId));
  return max;
}

// dispatch.lock holds `<pid>:<start time>`; a bare `<pid>` (older format) is checked by pid only.
function lockHolderAlive(file) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8').trim();
  } catch {
    return false;
  }
  const [pidText, startText] = text.split(':');
  const pid = Number(pidText);
  if (!pid) return false;
  if (startText === undefined) return pidAlive(pid);
  return pidAliveAt(pid, Number(startText));
}

// Takes dispatch.lock (a file holding the pid); false when a live process holds it.
function takeDispatchLock(file) {
  // Check-and-reclaim runs under a mutex, so a stale pid is never removed after another
  // process has already re-taken the lock.
  return withLockSync(`${file}.guard`, () => {
    for (let i = 0; i < 2; i++) {
      try {
        const start = pidStartOf(process.pid);
        const body = start === null ? String(process.pid) : `${process.pid}:${start}`;
        writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
        return true;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (lockHolderAlive(file)) return false;
        rmSync(file, { force: true });
      }
    }
    return false;
  });
}

function worktreeRoots(cwd) {
  const out = git(['worktree', 'list', '--porcelain'], cwd);
  const roots = new Set();
  for (const line of out.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    try {
      roots.add(realpathSync(line.slice(9)));
    } catch {
      // listed but gone
    }
  }
  return roots;
}

// The tick runs inside dispatch.lock, so every claude call is bounded: a hung one would hold the
// lock and freeze every later tick. `--bg` (launch, resume) gets more time than `agents`/`stop`;
// NIGHT_RUN_CLAUDE_TIMEOUT_MS (a positive number of ms) replaces both.
const BG_TIMEOUT_MS = 120e3;
const CALL_TIMEOUT_MS = 60e3;

export function claudeTimeoutMs(args, env = process.env) {
  const raw = env.NIGHT_RUN_CLAUDE_TIMEOUT_MS;
  // digits only, a positive integer spawnSync accepts (<= 2^31 - 1)
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const override = Number(raw);
    if (override > 0 && override <= 2147483647) return override;
  }
  return args[0] === '--bg' ? BG_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

// The one way the tick calls claude. ok = exited 0 before its timeout; a timeout kills it
// (SIGKILL, stdio closed) and counts as a failed call. Tool output goes to stderr only (R-4):
// stdout is handed back on success, for the caller to parse.
function callClaude(claude, args, cwd) {
  const r = spawnSync(claude, args, {
    cwd,
    encoding: 'utf8',
    timeout: claudeTimeoutMs(args),
    killSignal: 'SIGKILL',
  });
  if (r.stderr) process.stderr.write(r.stderr);
  const ok = !r.error && r.status === 0;
  if (!ok) {
    if (r.stdout) process.stderr.write(r.stdout);
    if (r.error) process.stderr.write(`claude ${args[0]}: ${r.error.message}\n`);
  }
  return { ok, stdout: ok ? (r.stdout ?? '') : '' };
}

function listAgents(claude) {
  const r = callClaude(claude, ['agents', '--json', '--all']);
  if (!r.ok) return null;
  try {
    const list = JSON.parse(r.stdout);
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

// The bgId `--bg` prints: its first 8-hex-digit token; null when the call failed or printed none.
function bgIdOf(r) {
  return r.ok ? (r.stdout.match(/(?<![0-9A-Za-z])[0-9a-f]{8}(?![0-9A-Za-z])/)?.[0] ?? null) : null;
}

// Whether a session's cwd is the entry's worktree — the one match adoption and the nudge's stop
// guard share. Both sides by real path; a side that does not resolve (gone, dangling link) by its
// resolve() text, which never equals the real path of an existing root, so a session whose cwd
// does not resolve is never in a worktree that exists. Not a non-empty string → no match.
function inWorktree(cwd, root) {
  if (typeof cwd !== 'string' || !cwd || typeof root !== 'string' || !root) return false;
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(cwd) === real(root);
}

// Adopts a session the queue lost track of: named gated-<slug>, running in the entry's real
// root, started no earlier than 120 s before launchedAt. Returns {id, sessionId} or null.
function adoptSession(list, e, launchedMs) {
  try {
    realpathSync(e.root);
  } catch {
    return null; // a root that does not resolve has no session in it
  }
  let best = null;
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    if (!a.id || !a.sessionId || a.name !== `gated-${e.slug}`) continue;
    if (typeof a.startedAt !== 'number' || !Number.isFinite(a.startedAt)) continue;
    if (a.startedAt < launchedMs - 120e3) continue;
    if (!inWorktree(a.cwd, e.root)) continue;
    if (best === null || a.startedAt > best.startedAt) best = a;
  }
  return best ? { id: best.id, sessionId: best.sessionId } : null;
}

export function dispatchTick({ now = nowDate(), dir, claude = 'claude', home = homedir() } = {}) {
  const result = { launched: [], nudged: [], done: [], failed: [] };
  ensureDir(dir);
  const lock = join(dir, 'dispatch.lock');
  if (!takeDispatchLock(lock)) return { ...result, busy: true };
  try {
    const opts = { dir };
    const { entries } = readNightQueue(opts);
    if (!entries.length) return result;
    const { parallel } = readNightConfig(opts);
    const nowIso = now.toISOString();
    // each change is persisted at once, matched by slug + root, so a crash never loses a bgId
    const patch = (e, fields) => {
      Object.assign(e, fields);
      writeNightQueue((all) => {
        const hit = all.find((x) => x.slug === e.slug && x.root === e.root);
        if (hit) Object.assign(hit, fields);
      }, opts);
    };
    const fail = (e, reason) => {
      patch(e, { status: 'failed', reason, finishedAt: nowIso });
      result.failed.push(e.slug);
    };
    let agents; // lazy; null = the list could not be read
    const getAgents = (fresh = false) => {
      if (agents === undefined || fresh) agents = listAgents(claude);
      return agents;
    };

    for (const e of entries.filter((x) => x.status === 'running')) {
      if (!e.root || !existsSync(e.root)) {
        fail(e, 'worktree gone');
        continue;
      }
      const state = readState(e.root);
      // after `finish` another item may have started in this worktree: the entry's run is over
      if (!state || state.stage === 'done' || (state.slug ?? state.item) !== e.slug) {
        patch(e, { status: 'done', finishedAt: nowIso });
        result.done.push(e.slug);
        continue;
      }
      const list = getAgents();
      if (list === null) continue; // cannot tell whether the session is stopped
      if (!e.bgId) {
        const found = adoptSession(list, e, Date.parse(e.launchedAt) || now.getTime());
        if (found) patch(e, { bgId: found.id, sessionId: found.sessionId });
      }
      const agent = e.bgId ? list.find((a) => a.id === e.bgId) : undefined;
      if (!e.sessionId && agent?.sessionId) patch(e, { sessionId: agent.sessionId });
      const launchedMs = Date.parse(e.launchedAt) || now.getTime();
      const newest = e.sessionId ? newestMtime(transcriptDir(e.root, home), e.sessionId) : null;
      const lastWrite = newest === null ? launchedMs : Math.min(newest, now.getTime());
      const decision = nudgeDecision({
        sessionState: agent ? agent.state : null,
        heavyAlive: heavyStepRunning(e.root),
        silentMs: now.getTime() - lastWrite,
        sinceNudgeMs: now.getTime() - (Date.parse(e.lastNudgeAt) || launchedMs),
        nudges: e.nudges ?? 0,
      });
      if (decision === 'fail') {
        fail(e, 'stopped after 6 nudges');
      } else if (decision === 'nudge') {
        if (!e.sessionId) {
          fail(e, 'session not found');
          continue;
        }
        // A session listed here is stopped before it is resumed (AC-10): `--resume` of a live
        // session starts a copy, two sessions in one worktree. While it is live (not `done`), a
        // stop that fails (or times out) ends this nudge with no resume and bgId/sessionId
        // untouched; like a failed resume (AC-10 c) the attempt is counted, so the next one waits
        // 30 min and the 6-nudge cap still applies. A `done` session already exited: there is no
        // copy to fear, and the CLI refuses `stop` on it, so its failed stop does not block.
        // "Listed here" is the same real-path match adoption used (a symlink on either side).
        const listedHere = Boolean(agent) && inWorktree(agent.cwd, e.root);
        const stopOk = !listedHere || callClaude(claude, ['stop', e.bgId], e.root).ok;
        const stopped = stopOk || agent.state === 'done';
        const bgId = stopped
          ? bgIdOf(callClaude(claude, resumeArgs(e.slug, e.sessionId, nudgePrompt(e.slug)), e.root))
          : null;
        patch(e, { nudges: (e.nudges ?? 0) + 1, lastNudgeAt: nowIso, ...(bgId ? { bgId } : {}) });
        if (stopped) result.nudged.push(e.slug);
      }
    }

    let running = entries.filter((x) => x.status === 'running').length;
    let roots = null;
    for (const e of entries) {
      if (running >= parallel) break;
      if (e.status !== 'queued' || !(Date.parse(e.at) <= now.getTime())) continue;
      if (!e.root || !existsSync(e.root)) {
        fail(e, 'worktree gone');
        continue;
      }
      roots ??= worktreeRoots(process.cwd());
      let real = null;
      try {
        real = realpathSync(e.root);
      } catch {
        // handled below
      }
      const state = readState(e.root);
      if (!SLUG_RE.test(e.slug ?? '') || !real || !roots.has(real) || state?.slug !== e.slug) {
        fail(e, 'worktree does not match');
        continue;
      }
      // Claim under queue.lock before spawning: a cancel/move that arrives during the launch sees
      // `running` and is refused. The snapshot may be stale, so re-check it is still queued and due.
      let claimed = false;
      writeNightQueue((all) => {
        const hit = all.find((x) => x.slug === e.slug && x.root === e.root);
        if (hit && hit.status === 'queued' && Date.parse(hit.at) <= now.getTime()) {
          Object.assign(hit, { status: 'running', launchedAt: nowIso, bgId: null, sessionId: null });
          claimed = true;
        }
      }, opts);
      if (!claimed) continue;
      Object.assign(e, { status: 'running', launchedAt: nowIso, bgId: null, sessionId: null });
      const launched = callClaude(claude, launchArgs(e.slug, runPrompt(e.slug)), e.root);
      let bgId = bgIdOf(launched);
      let adopted = null;
      if (!bgId && launched.ok) {
        const list = getAgents(true);
        adopted = list ? adoptSession(list, e, now.getTime()) : null;
        bgId = adopted?.id ?? null;
      }
      if (!bgId) {
        fail(e, 'launch failed');
        patch(e, { launchedAt: undefined, bgId: undefined, sessionId: undefined });
        continue;
      }
      const sessionId = adopted
        ? adopted.sessionId
        : (getAgents(true)?.find((a) => a.id === bgId)?.sessionId ?? null);
      patch(e, { bgId, sessionId });
      result.launched.push(e.slug);
      running++;
    }
    return result;
  } finally {
    rmSync(lock, { force: true });
  }
}

// ------------------------------------------------------------------- CLI

export function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'status') {
      process.stdout.write(`${JSON.stringify(statusJson(), null, 2)}\n`);
    } else if (cmd === 'queue') {
      queueCommand(rest);
    } else if (cmd === 'config') {
      if (rest[0] !== 'parallel' || !/^[1-6]$/.test(rest[1] ?? ''))
        throw new Error('parallel is an integer from 1 to 6');
      writeParallel(Number(rest[1]));
    } else if (cmd === 'install') {
      install();
    } else if (cmd === 'uninstall') {
      uninstall();
    } else if (cmd === 'dispatch') {
      const r = dispatchTick({
        now: nowDate(),
        dir: nightQueueDir(),
        claude: process.env.NIGHT_RUN_CLAUDE || 'claude',
        home: homedir(),
      });
      if (r.busy) process.stderr.write('tick in progress\n');
      else process.stdout.write(`${JSON.stringify(r)}\n`);
    } else {
      throw new Error(
        'usage: night-run.mjs status | queue … | config parallel <n> | install | uninstall | dispatch',
      );
    }
    return 0;
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 1;
  }
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl) && basename(mainArgv1) === 'night-run.mjs') {
  process.exitCode = main(process.argv.slice(2));
}
